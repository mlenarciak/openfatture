import type { IdentityService, IdentityInput } from '../src/identity-check.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryKV, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { changeDirectBinding, keys, queuedReviews, readReview, reviewDecision, reviewKey, tenantScope, type ReviewTarget } from '../src/repo/index.js';
import { evidenceKey, reviewInbox, uploadForm, UPLOAD_LIFETIME, REVIEW_LIFETIME, type ReviewFile, type ReviewFiles } from '../src/review-files.js';
import type { S3Client } from '@aws-sdk/client-s3';
import { CURRENT_LEGAL_VERSIONS } from '../src/v1/consents.js';
import { harness, NOW, pathF } from './support/companies.js';

const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const vat = '12345678903';
const taxCode = 'RSSMRA85T10A562S';
const base = '/v1/company/vat_review';
const exampleId = 'vfy_01JZ8X2Q4M7N3P5R6S7T8V9W0X';
const files = (['front', 'back', 'certificate'] as const).map((slot, i): ReviewFile => ({
  slot, content_type: 'image/jpeg', sha256: 'abc'[i]!.repeat(64), bytes: 214 + i,
}));
const cert = { proof: 'certificate', profile_version: 1, files, acknowledge: true };
const manual = { ...cert, proof: 'manual', vat_number: vat, files: files.slice(0, 2) };
const credentials = { accessKeyId: 'example', secretAccessKey: 'example-key', sessionToken: 'example-short-session' };
const decision = (id: string) => ({ id, verdict: 'verified' as const, operator: '1'.repeat(64), evidenceSha256: '2'.repeat(64) });

async function setup<K extends KeyValueStore = MemoryKV>({ subject = 'owner', allow = true, consent = true } = {}, database?: K, identityCheck?: IdentityService) {
  let time = NOW.getTime();
  const clock = () => new Date(time);
  const inbox = {
    forms: vi.fn<ReviewFiles['forms']>(async (id, items, now) => items.map(f => uploadForm('private-test', 'eu-south-1', credentials, now, id, f))),
    complete: vi.fn<ReviewFiles['complete']>(async () => true),
    erase: vi.fn<ReviewFiles['erase']>(async () => undefined),
  };
  const kv = (database ?? new MemoryKV({ clock: () => time })) as K;
  const t = harness(kv, { now: clock, ...(identityCheck ? { identityCheck } : {}), ...(allow ? { reviewFiles: inbox } : {}) });
  apps.push(t.app);
  const create = async () => t.create(subject, pathF({ profile: { identity: { ...pathF().profile.identity, vat_number: vat, tax_code: taxCode } } }));
  const company = await create();
  const scope = tenantScope({ account: company.account, company: company.id, mode: 'live' });
  const headers = (user = subject, mode = 'live', id = company.id) => t.as(user, { 'openfatture-company': id, 'openfatture-mode': mode });
  if (consent) {
    const res = await t.call({ method: 'POST', url: '/v1/me/consents', headers: t.as(subject), payload: {
      terms_version: CURRENT_LEGAL_VERSIONS.terms, privacy_version: CURRENT_LEGAL_VERSIONS.privacy,
      onerous_clauses_version: CURRENT_LEGAL_VERSIONS.onerous_clauses,
    } });
    expect(res.statusCode, res.body).toBe(200);
  }
  const get = (auth = headers()) => t.call({ method: 'GET', url: base, headers: auth });
  const prepare = (payload: object = cert, auth = headers()) => t.call({ method: 'POST', url: base + '/uploads', headers: auth, payload });
  const change = (id: string, action = 'submit', auth = headers()) => t.call({ method: 'POST', url: base, headers: auth, payload: { id, action } });
  const current = async (): Promise<ReviewTarget> => ({ company: (await t.repository.company(scope))!, profile: (await t.repository.profile(scope))!,
    current: (await readReview(t.repository, scope))!, scope });
  const submit = async (input: object = cert) => {
    const upload = await prepare(input);
    expect(upload.statusCode, upload.body).toBe(200);
    const id = upload.json().id as string;
    const pending = await change(id);
    expect(pending.statusCode, pending.body).toBe(200);
    expect(pending.json().status).toBe('pending');
    return id;
  };
  return { ...t, company, get, headers, prepare, change, submit, scope, current, inbox, clock, advance: (ms: number) => { time += ms; }, createAnother: create };
}

describe('private personal evidence', () => {
  it('signs the key, exact checksum, size, encryption and expiry for each file, without download access', async () => {
    const t = await setup();
    const res = await t.prepare();
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body).not.toContain('example-key');
    const { id, forms, expires_at } = res.json();
    expect(forms).toHaveLength(3);
    for (const [i, file] of files.entries()) {
      const { fields, url } = forms[i];
      expect(url).toBe('https://private-test.s3.eu-south-1.amazonaws.com/');
      expect(fields.key).toBe(evidenceKey(id, file.slot));
      expect(fields['x-amz-checksum-sha256']).toBe(Buffer.from(file.sha256, 'hex').toString('base64'));
      expect(fields['x-amz-server-side-encryption']).toBe('AES256');
      expect(fields['x-amz-signature']).toMatch(/^[a-f0-9]{64}$/);
      const policy = JSON.parse(Buffer.from(fields.policy, 'base64').toString());
      expect(policy.expiration).toBe(expires_at);
      expect(Date.parse(expires_at) - NOW.getTime()).toBe(UPLOAD_LIFETIME);
      expect(policy.conditions).toContainEqual(['content-length-range', file.bytes, file.bytes]);
      for (const [k, v] of Object.entries(fields)) if (!['x-amz-signature', 'policy'].includes(k)) expect(policy.conditions).toContainEqual({ [k]: v });
      expect(JSON.stringify(policy)).not.toContain(t.scope.company);
    }
    const view = await t.get();
    expect(view.json().status).toBe('uploading');
    for (const secret of ['example-short-session', 'sha256', vat, 'forms', 'proof/', 'certificate']) expect(view.body).not.toContain(secret);
    expect(JSON.stringify(t.kv.snapshot())).not.toContain('example-short-session');
    t.inbox.complete.mockResolvedValueOnce(false);
    expect((await t.change(id)).statusCode).toBe(409);
    expect((await t.change(id, 'withdraw')).json().status).toBe('withdrawn');
    expect(t.inbox.erase).toHaveBeenCalledWith(id, files);
    expect((await t.change(id)).statusCode).toBe(409);
    expect(await t.kv.get(keys.vatClaim(vat))).toBeUndefined();
  });

  it('the manual option replaces only the certificate and checks the live VAT number', async () => {
    const t = await setup();
    for (const invalid of [{ ...manual, vat_number: '00000000000' }, { ...cert, vat_number: vat }, { ...manual, files },
      { ...manual, files: files.slice(1) }, { ...cert, files: [files[0], files[0], files[2]] },
      { ...cert, files: [{ ...files[0], sha256: files[1]!.sha256 }, ...files.slice(1)] }, { ...manual, acknowledge: false },
      { ...manual, operator: true }, { ...manual, files: [{ ...files[0], bytes: 5242881 }, files[1]] }]) {
      const response = await t.prepare(invalid);
      expect(response.statusCode, response.body).toBe(422);
      expect(response.body).not.toContain(vat);
    }
    expect((await t.prepare({ ...manual, profile_version: 2 })).statusCode).toBe(409);
    expect(t.inbox.forms).not.toHaveBeenCalled();
    const id = await t.submit(manual);
    expect((await t.change(id)).json().status).toBe('pending');
    expect((await t.change(id, 'verified')).statusCode).toBe(422);
    expect((await t.prepare()).statusCode).toBe(409);
    const row = await t.kv.get(reviewKey(t.scope));
    expect(row?.gsi2pk).toBe('OPSQ#verification');
    expect(JSON.stringify(row)).not.toContain(vat);
    expect((await t.repository.company(t.scope))?.vat_verification.state).toBe('pending');
    expect(await t.repository.directBinding(t.scope)).toBeUndefined();
    expect(await t.kv.get(keys.vatClaim(vat))).toBeUndefined();
  });

  it('restricts every route to the selected live owner, never an account admin or a key', async () => {
    const t = await setup();
    await t.join(t.company, 'coworker', 'admin');
    const key = t.key({ account: t.company.account, company: t.company.id }, 'live');
    const other = await t.create('other');
    for (const auth of [t.headers('coworker'), t.headers(key), t.headers('owner', 'test'), t.headers('owner', 'live', other.id)]) {
      for (const reply of [await t.get(auth), await t.prepare(cert, auth), await t.change(exampleId, 'submit', auth)]) {
        expect([403, 404], reply.body).toContain(reply.statusCode);
      }
    }
    expect(t.inbox.forms).not.toHaveBeenCalled();
    for (const opts of [{ subject: 'unverified' }, { allow: false }]) {
      const denied = await setup(opts);
      expect((await denied.prepare()).statusCode).toBe(403);
      expect(denied.inbox.forms).not.toHaveBeenCalled();
    }
    const stale = await setup({ consent: false });
    expect((await stale.prepare()).json().code).toBe('legal_version_outdated');
    expect(stale.inbox.forms).not.toHaveBeenCalled();
  });

  it('checks expiry and changed versions, supports retry and rejects stale upload receipts', async () => {
    const t = await setup();
    const first = (await t.prepare()).json().id;
    t.advance(UPLOAD_LIFETIME);
    expect((await t.change(first)).statusCode).toBe(409);
    expect((await t.get()).json().status).toBe('expired');
    const next = await t.submit();
    expect((await t.change(first, 'withdraw')).statusCode).toBe(409);
    const target = await t.current();
    t.advance(REVIEW_LIFETIME);
    await expect(reviewDecision(t.repository, target, decision(next), t.clock())).rejects.toThrow();
    expect((await t.get()).json().status).toBe('expired');
    expect((await t.prepare()).statusCode).toBe(200);
    expect(t.inbox.erase).toHaveBeenCalledTimes(2);
  });

  it('an approval reserves the VAT without activating, and subsequent mandate binding checks that exact claim', async () => {
    const t = await setup();
    const id = await t.submit();
    const snapshot = await t.current();
    await reviewDecision(t.repository, snapshot, decision(id), t.clock());
    const approved = await t.current();
    expect(approved.company.vat_verification.state).toBe('verified');
    expect(approved.company.live_status).toBe('inactive');
    expect(approved.company.live_adapter).toBeUndefined();
    expect((await t.kv.get(reviewKey(t.scope)))?.gsi2pk).toBeUndefined();
    expect(approved.current?.record.files).toEqual([]);
    expect(await t.repository.directBinding(t.scope)).toBeUndefined();
    expect((await t.change(id, 'withdraw')).statusCode).toBe(409);
    const account = { action: 'activate' as const, companyVersion: approved.company.version,
      profileVersion: approved.profile.version, evidenceSha256: 'e'.repeat(64), taxCode, vat };
    await t.kv.put({ ...keys.vatClaim(vat), company: 'different', owner: 'different' });
    await expect(changeDirectBinding(t.repository, t.scope, account)).rejects.toThrow();
    await t.kv.put({ ...keys.vatClaim(vat), company: t.company.id, owner: t.company.id });
    await changeDirectBinding(t.repository, t.scope, account);
    expect((await t.repository.directBinding(t.scope))?.vat).toBe(vat);
  });

  it('allows the owner to discard stale evidence and edit the live identity after a profile change', async () => {
    const t = await setup();
    const id = await t.submit();
    const response = await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: t.headers(),
      payload: { seat: { street_number: '24' } } });
    expect(response.statusCode, response.body).toBe(200);
    const changed = (await t.get()).json();
    expect(changed).toMatchObject({ status: 'changed', id, can_withdraw: true, expires_at: null });
    await expect(reviewDecision(t.repository, await t.current(), decision(id), t.clock())).rejects.toThrow();
    expect((await t.change(id, 'withdraw')).json()).toMatchObject({ status: 'withdrawn', can_withdraw: false });
    expect(t.inbox.erase).toHaveBeenCalledWith(id, files);
    const edit = await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: t.headers(),
      payload: { identity: { name: { first_name: 'Updated' } } } });
    expect(edit.statusCode).toBe(200);
  });

  it('pins owner membership and the privacy acknowledgement and stops the legacy path during uploads', async () => {
    const t = await setup();
    const id = (await t.prepare()).json().id;
    const target = await t.current();
    expect(target.current?.record.privacy_version).toBe(CURRENT_LEGAL_VERSIONS.privacy);
    await expect(changeDirectBinding(t.repository, t.scope, {
      action: 'activate', companyVersion: target.company.version, profileVersion: target.profile.version, evidenceSha256: 'e'.repeat(64), taxCode, vat,
    })).rejects.toThrow();
    const member = (await t.kv.get(keys.companyMember(t.scope, 'owner')))!;
    await t.kv.put({ ...member, created: new Date(NOW.getTime() + 1000).toISOString() });
    expect((await t.change(id)).statusCode).toBe(409);
    expect((await t.change(id, 'withdraw')).json().status).toBe('withdrawn');
    expect(await t.kv.get(keys.vatClaim(vat))).toBeUndefined();
  });

  it('resubmission after a rejection is a fresh review with a new id and exact versions', async () => {
    const t = await setup();
    const id = await t.submit();
    await reviewDecision(t.repository, await t.current(), { ...decision(id), verdict: 'rejected' }, t.clock());
    expect((await t.get()).json().status).toBe('rejected');
    expect((await t.current()).current?.record.files).toEqual([]);
    const fresh = await t.submit(manual);
    expect(fresh).not.toBe(id);
    expect((await t.change(id, 'withdraw')).statusCode).toBe(409);
    expect((await t.get()).json().status).toBe('pending');
    expect(await t.kv.get(keys.vatClaim(vat))).toBeUndefined();
  });

  it('requests deletion even on interrupted transfers, scopes throttling to the UTC day and permits withdrawal', async () => {
    const t = await setup();
    t.inbox.erase.mockRejectedValueOnce(new Error('storage offline'));
    for (let i = 0; i < 6; i++) {
      const upload = await t.prepare();
      expect(upload.statusCode, upload.body).toBe(200);
      const { id } = upload.json();
      expect((await t.change(id, 'withdraw')).json().status).toBe('withdrawn');
      expect((await t.change(id, 'withdraw')).json().status).toBe('withdrawn');
    }
    const blocked = await t.prepare();
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBe(14 * 3600);
    expect(t.inbox.erase).toHaveBeenCalledTimes(6);
    t.advance(14 * 3600_000);
    expect((await t.prepare()).statusCode).toBe(200);
  });

  it('locks the holder while pending and after verification, yet leaves the test profile editable', async () => {
    const t = await setup();
    const id = await t.submit();
    const patch = (mode = 'live') => t.call({ method: 'PATCH', url: '/v1/company/profile', headers: t.headers('owner', mode),
      payload: { identity: { name: { first_name: 'Invalidated' } } } });
    expect((await patch()).statusCode).toBe(422);
    await reviewDecision(t.repository, await t.current(), decision(id), t.clock());
    expect((await patch()).statusCode).toBe(422);
    expect((await patch('test')).statusCode).toBe(200);
    expect((await t.current()).profile.profile.identity.name).toEqual(pathF().profile.identity.name);
  });

  it.each(['owner', 'company', 'profile', 'duplicate', 'withdraw'] as const)('transactionally fences %s before deciding', async kind => {
    const t = await setup();
    const id = await t.submit();
    const snapshot = await t.current();
    const key = kind === 'owner' ? keys.companyMember(t.scope, 'owner') : kind === 'profile' ? keys.profile(t.scope) : keys.company(t.scope);
    if (kind === 'duplicate') await t.kv.put({ ...keys.vatClaim(vat), company: 'elsewhere', owner: 'elsewhere' });
    else if (kind === 'withdraw') await t.change(id, 'withdraw');
    else await t.kv.put({ ...(await t.kv.get(key))!, ...(kind === 'owner' ? { role: 'viewer' } : { version: 42 }) });
    await expect(reviewDecision(t.repository, snapshot, decision(id), t.clock())).rejects.toThrow();
    expect((await t.repository.company(t.scope))?.vat_verification.state).not.toBe('verified');
    expect((await t.kv.get(keys.vatClaim(vat)))?.company).not.toBe(t.scope.company);
  });

  it('uses only the opaque prefix and refuses truncated, short and missing object listings', async () => {
    const send = vi.fn();
    const store = reviewInbox('test', { send } as unknown as S3Client);
    const objects = files.map(file => ({ Key: evidenceKey(exampleId, file.slot), Size: file.bytes }));
    for (const listing of [{}, { Contents: objects.slice(0, 2) }, { Contents: objects, IsTruncated: true },
      { Contents: objects.map(obj => ({ ...obj, Size: 1 })) }]) {
      send.mockResolvedValueOnce(listing);
      expect(await store.complete(exampleId, files)).toBe(false);
    }
    send.mockResolvedValueOnce({ Contents: objects });
    expect(await store.complete(exampleId, files)).toBe(true);
    expect(send.mock.calls[0]![0].input).toEqual({ Bucket: 'test', Prefix: 'proof/' + exampleId + '/', MaxKeys: 4 });
    expect(() => evidenceKey('../outside', 'back')).toThrow();
  });
});

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(endpoint)('DynamoDB enforces one winner across tenants for the same VAT and fences cancellation and later activation', async () => {
  const local = await createLocalLedger(endpoint!);
  try {
    const kv = new DynamoKV({ table: local.table, client: local.client });
    const first = await setup({ subject: 'first' }, kv);
    const second = await setup({ subject: 'second' }, kv);
    expect(first.scope.account).not.toBe(second.scope.account);
    const tenants = [first, second];
    const ids = await Promise.all([first.submit(), second.submit(manual)]);
    const targets = await Promise.all(tenants.map(t => t.current()));
    const queued = async () => {
      const seen: string[] = [];
      for await (const target of queuedReviews(kv, first.repository)) seen.push(target.current.record.id);
      return seen.sort();
    };
    await expect.poll(queued).toEqual([...ids].sort());
    const results = await Promise.allSettled(tenants.map((t, i) => reviewDecision(t.repository, targets[i]!, decision(ids[i]!), t.clock())));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const wi = results.findIndex(r => r.status === 'fulfilled');
    const winner = tenants[wi]!, other = tenants[1 - wi]!;
    expect((await kv.get(keys.vatClaim(vat)))?.company).toBe(winner.company.id);
    expect((await other.current()).company.vat_verification.state).toBe('pending');
    expect((await other.change(ids[1 - wi]!, 'withdraw')).json().status).toBe('withdrawn');
    expect((await winner.change(ids[wi]!, 'withdraw')).statusCode).toBe(409);
    expect(await winner.repository.directBinding(winner.scope)).toBeUndefined();
    const verified = await winner.current();
    expect(verified.company.live_status).toBe('inactive');
    await changeDirectBinding(winner.repository, winner.scope, { action: 'activate', vat, taxCode,
      companyVersion: verified.company.version, profileVersion: verified.profile.version, evidenceSha256: '3'.repeat(64) }, winner.clock());
    expect(await winner.repository.directBinding(winner.scope)).toBeDefined();
    expect(await other.repository.directBinding(other.scope)).toBeUndefined();
    await expect.poll(queued).toEqual([]);
  } finally { await local.drop(); }
}, 30_000);

const hosted = { profile_version: 1, proof: 'identity', files: [{ ...files[2], content_type: 'application/pdf' }],
  acknowledge: true, identity_consent: 'selfie-v1' };
const session = 'vs_abcdefgh1234';
const capture = 'https://verify.stripe.com/start/exampleOnly';
const automatic = async () => {
  const check = vi.fn<IdentityService['check']>(async ({ request, correlation, session: bound }) => ({
    request, correlation, session, ...(bound ? { status: 'verified', evidence: '2'.repeat(64) } : { status: 'capture', url: capture }),
  }));
  const erase = vi.fn<IdentityService['erase']>(async () => undefined);
  const t = await setup({}, new MemoryKV(), { check, erase });
  return { ...t, check, erase, identify: (id: string) => t.change(id, 'identify') };
};

describe('self-service VAT ownership', () => {
  it('requires a separate decision and a single signed PDF descriptor, and stays off without the service', async () => {
    const off = await setup();
    expect((await off.prepare(hosted)).statusCode).toBe(403);
    const t = await automatic();
    expect((await t.get()).json()).toMatchObject({ identity_available: true, identity_pending: false });
    for (const payload of [{ ...hosted, identity_consent: undefined }, { ...cert, identity_consent: hosted.identity_consent },
      { ...hosted, files }, { ...hosted, files: [files[2]] }, { ...hosted, files: [{ ...hosted.files[0], slot: 'back' }] }]) {
      expect((await t.prepare(payload)).statusCode).toBeGreaterThanOrEqual(400);
    }
    expect(t.inbox.forms).not.toHaveBeenCalled();
    expect(t.check).not.toHaveBeenCalled();
  });

  it('binds a hosted check to one request, keeps the URL out of storage and reserves only the verified VAT claim', async () => {
    const t = await automatic();
    const id = await t.submit(hosted);
    expect(t.check).not.toHaveBeenCalled();
    expect((await t.get()).json()).toMatchObject({ identity_pending: true });
    await expect(reviewDecision(t.repository, await t.current(), decision(id), t.clock())).rejects.toThrow();
    const next = await t.identify(id);
    expect(next.statusCode, next.body).toBe(200);
    expect(next.headers['cache-control']).toBe('private, no-store');
    expect(next.json()).toMatchObject({ id, status: 'pending', capture_url: capture });
    expect(next.body).not.toContain(session);
    expect((await t.get()).body).not.toContain(capture);
    expect(JSON.stringify(t.kv.snapshot())).not.toContain(capture);
    const first = t.check.mock.calls[0]![0];
    for (const privateValue of [vat, taxCode, 'Giulia', t.company.id, t.company.account, 'owner']) expect(JSON.stringify(first)).not.toContain(privateValue);
    expect(first.session).toBeUndefined();
    const result = await t.identify(id);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({ status: 'verified', can_withdraw: false });
    expect(t.check.mock.calls[1]?.[0]).toMatchObject({ session, request: id, correlation: first.correlation });
    expect(t.erase).toHaveBeenCalledWith(id, session);
    expect(t.inbox.erase).toHaveBeenCalledWith(id, hosted.files);
    const record = await t.current();
    expect(record.company.vat_verification).toMatchObject({ state: 'verified', method: 'document_selfie' });
    expect(record.company.live_status).toBe('inactive');
    expect(record.current!.record.files).toEqual([]);
    expect(record.current!.record.identity_session).toBeUndefined();
    expect(await t.repository.directBinding(t.scope)).toBeUndefined();
    expect(await t.kv.get(keys.vatClaim(vat))).toMatchObject({ owner: t.company.id });
    expect((await t.identify(id)).statusCode).toBe(409);
    expect(t.check).toHaveBeenCalledTimes(2);
  });

  it.each(['session', 'correlation', 'request', 'url', 'unexpected', 'early'] as const)('rejects a mismatched %s in the worker response', async (field) => {
    const t = await automatic();
    const id = await t.submit(hosted);
    const pinned = field === 'session';
    if (pinned) await t.identify(id);
    t.check.mockImplementationOnce(async (input: IdentityInput) => ({
      request: input.request, correlation: input.correlation, session: pinned ? 'vs_different' : session,
      ...(pinned || field === 'early' ? { status: 'verified', evidence: '0'.repeat(64) } : { status: 'capture', url: capture }),
      ...({ session: {}, request: { request: exampleId }, correlation: { correlation: 'd'.repeat(64) },
        url: { url: 'https://verify.stripe.com.example.invalid/start/foo' }, unexpected: { extra: 'opaque' }, early: {} }[field]),
    }));
    expect((await t.identify(id)).statusCode).toBe(503);
    expect(await t.kv.get(keys.vatClaim(vat))).toBeUndefined();
  });

  it('prevents a client verdict, a subsequent owner and an expired or stale result from claiming the VAT number', async () => {
    const t = await automatic();
    const id = await t.submit(hosted);
    const posted = await t.call({ method: 'POST', url: base, headers: t.headers(), payload: { id, action: 'identify', verified: true, session } });
    expect(posted.statusCode).toBeGreaterThanOrEqual(400);
    expect((await t.change(id, 'identify', t.headers('other'))).statusCode).toBeGreaterThanOrEqual(400);
    expect(t.check).not.toHaveBeenCalled();
    await t.identify(id);
    t.check.mockImplementationOnce(async ({ request, correlation }) => {
      t.advance(REVIEW_LIFETIME + 1);
      return { request, correlation, session, status: 'verified', evidence: 'a'.repeat(64) };
    });
    expect((await t.identify(id)).statusCode).toBe(409);
    expect(await t.kv.get(keys.vatClaim(vat))).toBeUndefined();
    expect((await t.get()).json()).toMatchObject({ status: 'expired', can_withdraw: true });
  });

  it('rejects a decision concurrent with withdrawal and requests erasure', async () => {
    const t = await automatic();
    const id = await t.submit(hosted);
    await t.identify(id);
    t.check.mockImplementationOnce(async ({ request, correlation }) => {
      expect((await t.change(id, 'withdraw')).statusCode).toBe(200);
      return { request, correlation, session, status: 'verified', evidence: 'a'.repeat(64) };
    });
    expect((await t.identify(id)).statusCode).toBe(409);
    expect(t.erase).toHaveBeenCalledWith(id, session);
    expect(await t.kv.get(keys.vatClaim(vat))).toBeUndefined();
    expect((await t.get()).json()).toMatchObject({ status: 'withdrawn' });
  });

  it('keeps processing pending and closes an unsuccessful check with no reservation or exposed reason', async () => {
    const t = await automatic();
    const id = await t.submit(hosted);
    await t.identify(id);
    t.check.mockImplementationOnce(async ({ request, correlation }) => ({ request, correlation, session, status: 'processing' }));
    expect((await t.identify(id)).json()).toMatchObject({ status: 'pending', identity_pending: true });
    t.check.mockImplementationOnce(async ({ request, correlation }) => ({ request, correlation, session, status: 'mismatch', evidence: '1'.repeat(64) }));
    const rejected = await t.identify(id);
    expect(rejected.json()).toMatchObject({ status: 'rejected' });
    expect(rejected.body).not.toContain('evidence');
    expect(await t.kv.get(keys.vatClaim(vat))).toBeUndefined();
    expect(t.erase).toHaveBeenCalledOnce();
  });
});

it.each(['membership', 'profile', 'company', 'withdrawal'] as const)('rejects a service verdict concurrent with a change to %s', async category => {
  const t = await automatic();
  const id = await t.submit(hosted);
  await t.identify(id);
  t.check.mockImplementationOnce(async ({ request, correlation }) => {
    if (category === 'withdrawal') await t.change(id, 'withdraw');
    else {
      const key = category === 'membership' ? keys.companyMember(t.scope, 'owner')
        : category === 'profile' ? keys.profile(t.scope) : keys.company(t.scope);
      const old = (await t.kv.get(key))!;
      await t.kv.put({ ...old, version: Number(old.version ?? 0) + 1 });
    }
    return { request, correlation, session, status: 'verified', evidence: '2'.repeat(64) };
  });
  expect((await t.identify(id)).statusCode).toBe(409);
  expect(await t.kv.get(keys.vatClaim(vat))).toBeUndefined();
  expect(await t.repository.directBinding(t.scope)).toBeUndefined();
});

it('does not disclose a URL for a withdrawn case even if the worker has already created a session', async () => {
  const t = await automatic();
  const id = await t.submit(hosted);
  t.check.mockImplementationOnce(async ({ request, correlation }) => {
    await t.change(id, 'withdraw');
    return { request, correlation, status: 'capture', session, url: capture };
  });
  const result = await t.identify(id);
  expect(result.statusCode).toBe(409);
  expect(result.body).not.toContain(capture);
  expect(await t.kv.get(keys.vatClaim(vat))).toBeUndefined();
});

it('does not accept an unchecked identity result or retry a terminal mismatch on transport error', async () => {
  const t = await automatic();
  const id = await t.submit(hosted);
  t.check.mockRejectedValueOnce(new Error('protected details'));
  const failure = await t.identify(id);
  expect(failure.statusCode).toBe(503);
  expect(failure.body).not.toContain('protected details');
  expect((await t.get()).json()).toMatchObject({ status: 'pending', identity_started: false });
  t.check.mockImplementationOnce(async ({ request, correlation }) => ({ request, correlation, status: 'mismatch', evidence: 'a'.repeat(64) }));
  expect((await t.identify(id)).json()).toMatchObject({ status: 'rejected', can_withdraw: false });
  expect(t.erase).not.toHaveBeenCalled();
  expect(t.inbox.erase).toHaveBeenCalledWith(id, hosted.files);
  expect(await t.kv.get(keys.vatClaim(vat))).toBeUndefined();
});

it.runIf(endpoint)('DynamoDB fences simultaneous selfie approvals and preserves the proof method after a separate mandate', async () => {
  const local = await createLocalLedger(endpoint!);
  try {
    const kv = new DynamoKV({ table: local.table, client: local.client });
    const check: IdentityService['check'] = async ({ request, session: bound, correlation }) =>
      ({ request, correlation, session: bound ?? 'vs_' + request.slice(4), ...(bound
        ? { status: 'verified', evidence: 'b'.repeat(64) } : { status: 'capture', url: capture }) });
    const erase = vi.fn<IdentityService['erase']>(async () => undefined);
    const tenants = await Promise.all(['first', 'second'].map(subject => setup({ subject }, kv, { check, erase })));
    const ids = await Promise.all(tenants.map(t => t.submit(hosted)));
    const launch = () => Promise.all(tenants.map((t, i) => t.change(ids[i]!, 'identify')));
    for (const result of await launch()) expect(result.json()).toMatchObject({ identity_pending: true, identity_started: true, capture_url: capture });
    const decisions = await launch();
    expect(decisions.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const wi = decisions.findIndex(r => r.statusCode === 200);
    const winner = tenants[wi]!, other = tenants[1 - wi]!;
    expect((await kv.get(keys.vatClaim(vat)))?.company).toBe(winner.company.id);
    expect(erase).toHaveBeenCalledOnce();
    expect((await other.current()).company.vat_verification.state).toBe('pending');
    expect((await other.change(ids[1 - wi]!, 'withdraw')).statusCode).toBe(200);
    const verified = await winner.current();
    expect(verified.company.live_status).toBe('inactive');
    expect(verified.company.vat_verification.method).toBe('document_selfie');
    expect(await winner.repository.directBinding(winner.scope)).toBeUndefined();
    await changeDirectBinding(winner.repository, winner.scope, { action: 'activate', vat, taxCode,
      companyVersion: verified.company.version, profileVersion: verified.profile.version, evidenceSha256: '3'.repeat(64) }, winner.clock());
    expect((await winner.repository.directBinding(winner.scope))?.company.vat_verification).toEqual(verified.company.vat_verification);
    expect(await other.repository.directBinding(other.scope)).toBeUndefined();
  } finally { await local.drop(); }
}, 30_000);

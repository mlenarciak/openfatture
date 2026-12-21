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

async function setup<K extends KeyValueStore = MemoryKV>({ subject = 'owner', allow = true, consent = true } = {}, database?: K) {
  let time = NOW.getTime();
  const clock = () => new Date(time);
  const inbox = {
    forms: vi.fn<ReviewFiles['forms']>(async (id, items, now) => items.map(f => uploadForm('private-test', 'eu-south-1', credentials, now, id, f))),
    complete: vi.fn<ReviewFiles['complete']>(async () => true),
    erase: vi.fn<ReviewFiles['erase']>(async () => undefined),
  };
  const kv = (database ?? new MemoryKV({ clock: () => time })) as K;
  const t = harness(kv, { now: clock, ...(allow ? { reviewFiles: inbox } : {}) });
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

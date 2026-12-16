import { afterAll, beforeAll, afterEach, describe, expect, it } from 'vitest';
import { when, type Item, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { FORFETTARIO_DEFAULTS, isSyntheticProfile, rulePackFor, todayInRome } from '@openfatture/domain';
import { accountCreationGuardKey, accountScope, creationIdempotencyKey, keys, membershipItems, operatorFlagsKey, tenantScope } from '../src/repo/index.js';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';
import { harness, NOW, pathF, PERSON } from './support/companies.js';

// PR-25 acceptance (plan §8.2): accounts, companies, memberships, modes, per-mode fiscal profiles and sandboxes.
const apps: Array<ReturnType<typeof harness>> = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(entry => entry.app.close())); });
const setup = () => { const entry = harness(); apps.push(entry); return entry; };
const problem = (response: { statusCode: number; json: () => any }, code: keyof typeof PROBLEM_CATALOG) => {
  expect({ status: response.statusCode, code: response.json().code }).toEqual({ status: PROBLEM_CATALOG[code].status, code });
  return response.json();
};
const partitionOf = (items: Item[], suffix: string) => items.filter(item => item.pk.endsWith(suffix));

describe('POST /v1/companies: the §4.7 transaction', () => {
  it('creates Path F\'s forfettario: an RF19 live profile and its test copy, inactive, with the creator\'s memberships and both seeds', async () => {
    const { call, as, create, kv } = setup();
    const company = await create('alice');
    expect(company).toMatchObject({ object: 'company', sandbox_only: false, live_status: 'inactive', vat_verification: { state: 'unverified' }, live_adapter: null, display_name: 'Giulia Esempio' });
    const headers = (mode: string) => as('alice', { 'openfatture-company': company.id, 'openfatture-mode': mode });
    for (const mode of ['live', 'test']) {
      const profile = (await call({ url: '/v1/company/profile', headers: headers(mode) })).json();
      expect(profile).toMatchObject({ object: 'fiscal_profile', company: company.id, livemode: mode === 'live', version: 1, profile: { segment: 'forfettario', tax_regime: 'RF19', identity: { vat_number: PERSON.vat_number } } });
      // The [U] settings Path F does not ask are the server's defaults, and say so.
      expect(profile.profile.forfettario).toEqual({ ...FORFETTARIO_DEFAULTS, inps_recharge: { enabled: true, rate: '4.00' } });
      expect(profile.uncertain_settings.filter((setting: { id: string }) => ['U-05', 'U-19', 'U-20', 'U-23'].includes(setting.id)).map((setting: { is_default: boolean }) => setting.is_default)).toEqual([true, true, true, true]);
      expect(profile.pending_cockpit_cards).toContain('activity');
    }
    const me = (await call({ url: '/v1/me', headers: as('alice') })).json();
    expect(me.memberships).toEqual({
      accounts: [{ id: company.account, name: 'Giulia Esempio', kind: 'standard', role: 'account_owner' }],
      companies: [{ id: company.id, account: company.account, display_name: 'Giulia Esempio', sandbox_only: false, live_status: 'inactive', role: 'owner' }],
    });
    const items = kv.snapshot();
    // The default series starts at the next number Path F asked for, in both modes; the sandbox clock is test's.
    for (const mode of ['live', 'test']) expect(partitionOf(items, `#${mode}`).find(item => item.sk.startsWith('SERCTR#'))).toMatchObject({ next: 7, year: 2026 });
    // Each mode has its own series: objects never cross modes.
    const series = ['live', 'test'].map(mode => partitionOf(items, `#${mode}`).find(item => item.sk.startsWith('SER#'))!.sk);
    expect(series[0]).not.toBe(series[1]);
    expect(items.filter(item => item.sk === 'CLOCK').map(item => item.pk)).toEqual([`CMP#${company.id}#test`]);
    // One company.created event and one audit record, in the live partition (the unit's), queued for the router.
    const outbox = items.filter(item => /^(EVT|AUD)#/.test(item.sk));
    expect(outbox.map(item => [item.pk, item.sk.slice(0, 4)]).sort()).toEqual([[`CMP#${company.id}#live`, 'AUD#'], [`CMP#${company.id}#live`, 'EVT#']]);
    expect(outbox.find(item => item.sk.startsWith('EVT#'))).toMatchObject({ type: 'company.created', livemode: true, actor: { type: 'user', subject: 'alice' }, data: { object: { id: company.id } } });
  });

  it('refuses RF01 or VAT defaults for segment F, and writes nothing', async () => {
    const { call, as, kv } = setup();
    const rf01 = await call({ method: 'POST', url: '/v1/companies', headers: as('alice'), payload: pathF({ profile: { tax_regime: 'RF01' } }) });
    expect(problem(rf01, 'validation_failed').errors).toEqual(expect.arrayContaining([expect.objectContaining({ pointer: '/profile/tax_regime', code: 'profile.segment.regime_mismatch' })]));
    const vat = await call({ method: 'POST', url: '/v1/companies', headers: as('alice'), payload: pathF({ profile: { ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I' } } }) });
    expect(problem(vat, 'validation_failed').errors).toEqual(expect.arrayContaining([expect.objectContaining({ pointer: '/profile/ordinario', code: 'profile.ordinario.not_applicable' })]));
    const missing = await call({ method: 'POST', url: '/v1/companies', headers: as('alice'), payload: { profile: { segment: 'forfettario' } } });
    expect(problem(missing, 'validation_failed').errors).toEqual(expect.arrayContaining([expect.objectContaining({ pointer: '/profile/identity', code: 'required' })]));
    expect(kv.snapshot()).toEqual([]);
  });

  it('is idempotent: a retry with the same key and body replays, a concurrent one too, another body is refused', async () => {
    const { call, as } = setup();
    const post = (body: unknown, key = 'onboarding-1') => call({ method: 'POST', url: '/v1/companies', headers: as('alice', { 'idempotency-key': key }), payload: body as object });
    const first = await post(pathF());
    expect(first.statusCode).toBe(201);
    const again = await post(pathF());
    expect([again.statusCode, again.headers['idempotent-replayed'], again.json().id]).toEqual([201, 'true', first.json().id]);
    problem(await post(pathF({ next_invoice_number: 8 })), 'idempotency_key_reused');
    const [a, b] = await Promise.all([post(pathF(), 'onboarding-2'), post(pathF(), 'onboarding-2')]);
    expect([a.statusCode, b.statusCode, [a.headers['idempotent-replayed'], b.headers['idempotent-replayed']].filter(Boolean)]).toEqual([201, 201, ['true']]);
    expect(a.json().id).toBe(b.json().id);
    const list = (await call({ url: '/v1/companies', headers: as('alice') })).json();
    expect(list.data.map((company: { id: string }) => company.id).sort()).toEqual([first.json().id, a.json().id].sort());
    problem(await post(pathF(), 'x'.repeat(256)), 'invalid_request');
    // The fingerprint is of the request as created: defaults spelled out are the same request.
    const spelled = await post(pathF({ profile: { forfettario: { ...FORFETTARIO_DEFAULTS, inps_recharge: { enabled: true, rate: '4.00' } } }, sandbox_only: false }), 'onboarding-1');
    expect([spelled.statusCode, spelled.headers['idempotent-replayed'], spelled.json().id]).toEqual([201, 'true', first.json().id]);
    expect((await post(pathF({ display_name: 'Giulia Esempio' }), 'onboarding-1')).headers['idempotent-replayed']).toBe('true');
  });

  it('replays a session\'s creation whatever accounts it holds since, but never to a user who lost the company', async () => {
    const { call, as, create, repository } = setup();
    const post = (sub: string, key: string) => call({ method: 'POST', url: '/v1/companies', headers: as(sub, { 'idempotency-key': key }), payload: pathF() });
    const erin = (await post('erin', 'e-1')).json();
    const other = await create('frank');
    const scope = tenantScope({ account: other.account, company: other.id, mode: 'live' });
    const grant = repository.unitOfWork(scope, { type: 'user', subject: 'frank' }, { administer: 'account' });
    for (const item of membershipItems(accountScope(other.account), 'erin', 'account_owner', NOW.toISOString())) grant.put(item);
    await grant.commit({ event: { type: 'company.updated', object: { object: 'company', id: other.id } }, audit: { action: 'account.member.add', target: 'erin' } });
    // Erin now owns two accounts: a new creation must name one, the replay of the first does not.
    problem(await post('erin', 'e-2'), 'account_required');
    expect((await post('erin', 'e-1')).json().id).toBe(erin.id);
    // Removed from the company and its account, she no longer sees it, not even through a replay.
    const mine = tenantScope({ account: erin.account, company: erin.id, mode: 'live' });
    const removal = repository.unitOfWork(mine, { type: 'user', subject: 'erin' }, { administer: 'account' });
    for (const key of [keys.companyMember(mine, 'erin'), keys.membership('erin', mine), keys.accountMember(mine, 'erin'), keys.membership('erin', accountScope(erin.account))]) removal.delete(key);
    await removal.commit({ event: { type: 'company.updated', object: { object: 'company', id: erin.id } }, audit: { action: 'member.remove', target: 'erin' } });
    problem(await post('erin', 'e-1'), 'resource_not_found');
  });

  it('makes one account of two concurrent first creations, the second created in it', async () => {
    const { call, as, repository } = setup();
    // Both requests read the user's memberships before either commits, as two Lambdas would.
    const memberships = repository.memberships.bind(repository);
    const waiting: Array<() => void> = [];
    Object.defineProperty(repository, 'memberships', { configurable: true, value: async (sub: string) => {
      const result = await memberships(sub);
      if (waiting.length < 2) await new Promise<void>(resolve => { waiting.push(resolve); if (waiting.length === 2) waiting.forEach(release => release()); });
      return result;
    } });
    const post = (body: object) => call({ method: 'POST', url: '/v1/companies', headers: as('carla'), payload: body });
    const [a, b] = await Promise.all([post(pathF()), post({ sandbox_only: true, preset: 'srl' })]);
    delete (repository as { memberships?: unknown }).memberships;
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(a.json().account).toBe(b.json().account);
    const me = (await call({ url: '/v1/me', headers: as('carla') })).json();
    expect(me.memberships.accounts).toEqual([expect.objectContaining({ id: a.json().account, role: 'account_owner' })]);
    expect((await call({ url: '/v1/companies', headers: as('carla') })).json().data).toHaveLength(2);
  });

  it('stores a start-up attestation with the server\'s provenance, and only from a signed-in person', async () => {
    const { call, as, create, key } = setup();
    const answers = { no_activity_in_prior_three_years: true, not_mere_continuation: true, predecessor_revenue_within_limit: true };
    const company = await create('alice', pathF({ profile: { cockpit: { startup_rate: '5.00', startup_attestation: { answers } } } }));
    const profile = (await call({ url: '/v1/company/profile', headers: as('alice', { 'openfatture-company': company.id, 'openfatture-mode': 'live' }) })).json();
    expect(profile.profile.cockpit.startup_attestation).toEqual({ attested_by: 'alice', attested_at: NOW.toISOString(), rules_version: rulePackFor(todayInRome(NOW)).version, answers });
    const forged = await call({ method: 'POST', url: '/v1/companies', headers: as('alice'), payload: pathF({ profile: { cockpit: { startup_attestation: { answers, attested_by: 'mallory' } } } }) });
    problem(forged, 'validation_failed');
    // A later change keeps the stored attestation; a new one in a patch gets new provenance; a forged one is refused.
    const patchLive = (method: string, payload?: object) => call({ method: method as 'PATCH', url: '/v1/company/profile', headers: as('alice', { 'openfatture-company': company.id, 'openfatture-mode': 'live' }), ...(payload ? { payload } : {}) });
    expect((await patchLive('PATCH', { seat: { street_number: '15' } })).json().profile.cockpit.startup_attestation).toEqual(profile.profile.cockpit.startup_attestation);
    const reattested = (await patchLive('PATCH', { cockpit: { startup_rate: '15.00', startup_attestation: { answers: { ...answers, not_mere_continuation: false } } } })).json().profile.cockpit;
    expect(reattested.startup_attestation).toMatchObject({ attested_by: 'alice', answers: { not_mere_continuation: false } });
    problem(await patchLive('PATCH', { cockpit: { startup_attestation: { answers, attested_by: 'mallory' } } }), 'validation_failed');
    expect((await patchLive('PATCH', { cockpit: { startup_attestation: null, startup_rate: '15.00' } })).json().profile.cockpit).toEqual({ startup_rate: '15.00' });
    const live = key({ account: company.account }, 'live', ['companies:write']);
    const byKey = await call({ method: 'POST', url: '/v1/companies', headers: as(live, { 'idempotency-key': 'k' }), payload: pathF({ profile: { cockpit: { startup_attestation: { answers } } } }) });
    expect(problem(byKey, 'permission_denied').errors).toEqual([expect.objectContaining({ pointer: '/profile/cockpit/startup_attestation', code: 'person_required' })]);
  });

  it('creates a developer sandbox with a synthetic identity, sandbox_only and no live partition', async () => {
    const { call, as, create, kv } = setup();
    const first = await create('dev', { sandbox_only: true, preset: 'forfettario_professional', account_name: 'Integrazione' });
    const second = await create('dev', { sandbox_only: true, preset: 'forfettario_professional' });
    expect([first.sandbox_only, second.account]).toEqual([true, first.account]);
    const profiles = await Promise.all([first, second].map(async company => (await call({ url: '/v1/company/profile', headers: as('dev', { 'openfatture-company': company.id, 'openfatture-mode': 'test' }) })).json()));
    for (const profile of profiles) expect(isSyntheticProfile(profile.profile)).toBe(true);
    expect(profiles[0].profile.identity.vat_number).not.toBe(profiles[1].profile.identity.vat_number);
    const items = kv.snapshot();
    expect(items.filter(item => item.pk.endsWith('#live') || item.sk === 'PROFILE#live')).toEqual([]);
    expect((await call({ url: '/v1/me', headers: as('dev') })).json().memberships.accounts).toEqual([expect.objectContaining({ name: 'Integrazione', kind: 'developer' })]);
    problem(await call({ url: '/v1/company', headers: as('dev', { 'openfatture-company': first.id, 'openfatture-mode': 'live' }) }), 'sandbox_only');
    problem(await call({ method: 'POST', url: '/v1/company/profile/test/reset_from_live', headers: as('dev', { 'openfatture-company': first.id, 'openfatture-mode': 'test' }) }), 'sandbox_only');
    // A sandbox's settings change from test: it has no live partition to write to.
    const renamed = await call({ method: 'PATCH', url: `/v1/companies/${first.id}`, headers: as('dev'), payload: { display_name: 'Prova API' } });
    expect([renamed.statusCode, renamed.json().display_name]).toEqual([200, 'Prova API']);
    expect(kv.snapshot().filter(item => item.pk.endsWith('#live'))).toEqual([]);
  });

  it('creates in the account the user owns, asks which one with several, and finds no account the user holds no role in', async () => {
    const { call, as, create, repository } = setup();
    const first = await create('alice');
    const second = await create('alice', pathF({ display_name: 'Seconda' }));
    expect(second.account).toBe(first.account);
    const other = await create('bob');
    problem(await call({ method: 'POST', url: '/v1/companies', headers: as('alice'), payload: pathF({ account: other.account }) }), 'resource_not_found');
    // Alice also becomes an account admin of Bob's account: now she must say which.
    const scope = tenantScope({ account: other.account, company: other.id, mode: 'live' });
    const unit = repository.unitOfWork(scope, { type: 'user', subject: 'bob' }, { administer: 'account' });
    for (const item of membershipItems(accountScope(other.account), 'alice', 'account_admin', NOW.toISOString())) unit.put(item);
    await unit.commit({ event: { type: 'company.updated', object: { object: 'company', id: other.id } }, audit: { action: 'account.member.add', target: 'alice' } });
    // A creation still goes to the account she owns; a list must say which.
    expect((await create('alice', pathF({ display_name: 'Terza' }))).account).toBe(first.account);
    problem(await call({ url: '/v1/companies', headers: as('alice') }), 'account_required');
    const intoBob = await create('alice', pathF({ account: other.account }));
    expect(intoBob.account).toBe(other.account);
    expect((await call({ url: '/v1/me', headers: as('alice') })).json().memberships.companies.find((entry: { id: string }) => entry.id === intoBob.id).role).toBe('admin');
    // An account admin is admin on the account's companies, without a company membership.
    expect((await call({ url: `/v1/companies/${other.id}`, headers: as('alice') })).statusCode).toBe(200);
    // An account admin of someone else's account who owns none onboards her own business in her own account (§2.1.2).
    const nina = membershipItems(accountScope(other.account), 'nina', 'account_admin', NOW.toISOString());
    const join = repository.unitOfWork(scope, { type: 'user', subject: 'bob' }, { administer: 'account' });
    for (const item of nina) join.put(item);
    await join.commit({ event: { type: 'company.updated', object: { object: 'company', id: other.id } }, audit: { action: 'account.member.add', target: 'nina' } });
    const own = await create('nina', pathF({ display_name: 'Nina' }));
    expect(own.account).not.toBe(other.account);
    expect((await call({ url: '/v1/me', headers: as('nina') })).json().memberships.accounts.map((account: { role: string }) => account.role).sort()).toEqual(['account_admin', 'account_owner']);
  });

  it('takes a real company only from a session or a live account key, a sandbox from a session or a test key, never from a company key', async () => {
    const { call, as, create, key } = setup();
    const company = await create('alice');
    const post = (credential: string, body: object, headers: Record<string, string> = {}) => call({ method: 'POST', url: '/v1/companies', headers: as(credential, headers), payload: body });
    const testKey = key({ account: company.account }, 'test'), liveKey = key({ account: company.account }, 'live');
    expect(problem(await post(testKey, pathF()), 'live_credentials_required').errors).toEqual([expect.objectContaining({ pointer: '/sandbox_only', code: 'live_credentials_required' })]);
    expect(problem(await post(liveKey, { sandbox_only: true, preset: 'srl' }, { 'idempotency-key': 'a' }), 'sandbox_only').errors).toEqual([expect.objectContaining({ pointer: '/sandbox_only', code: 'test_credentials_required' })]);
    // A bad preset is one item, on the preset.
    expect(problem(await post('alice', { sandbox_only: true, preset: 'nope' }), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/preset' })]);
    problem(await post(liveKey, pathF()), 'idempotency_key_required');
    problem(await post(key({ account: company.account, company: company.id }, 'live'), pathF(), { 'idempotency-key': 'b' }), 'permission_denied');
    problem(await post(key({ account: company.account }, 'live', ['companies:read']), pathF(), { 'idempotency-key': 'c' }), 'permission_denied');
    const byKey = await post(liveKey, pathF(), { 'idempotency-key': 'd' });
    expect([byKey.statusCode, byKey.json().account]).toEqual([201, company.account]);
    expect((await post(liveKey, pathF(), { 'idempotency-key': 'd' })).headers['idempotent-replayed']).toBe('true');
    expect((await post(testKey, { sandbox_only: true, preset: 'srl' })).statusCode).toBe(201);
    // A key belongs to the account and is no member: the company it created lists no member, and the account's people reach it.
    expect((await call({ url: `/v1/companies/${byKey.json().id}`, headers: as('alice') })).statusCode).toBe(200);
    // A live account key lists the account's sandboxes and reads their (shared) metadata, but changes them only from test.
    const sandbox = await create('alice', { sandbox_only: true, preset: 'srl' });
    expect((await call({ url: `/v1/companies/${sandbox.id}`, headers: as(liveKey) })).statusCode).toBe(200);
    problem(await call({ method: 'PATCH', url: `/v1/companies/${sandbox.id}`, headers: as(liveKey), payload: { display_name: 'x' } }), 'sandbox_only');
  });
});

describe('company selection and modes (§2.2, API-08)', () => {
  it('needs OpenFatture-Company on company-scoped session calls, but not on GET /v1/me or POST /v1/companies', async () => {
    const { call, as, create } = setup();
    const company = await create('alice');
    for (const url of ['/v1/company', '/v1/company/profile']) problem(await call({ url, headers: as('alice', { 'openfatture-mode': 'live' }) }), 'company_required');
    problem(await call({ method: 'POST', url: '/v1/company/profile/test/reset_from_live', headers: as('alice', { 'openfatture-mode': 'live' }) }), 'company_required');
    expect((await call({ url: '/v1/me', headers: as('alice') })).statusCode).toBe(200);
    expect((await call({ method: 'POST', url: '/v1/companies', headers: as('alice'), payload: pathF() })).statusCode).toBe(201);
    expect((await call({ url: `/v1/companies/${company.id}`, headers: as('alice') })).statusCode).toBe(200);
  });

  it('needs OpenFatture-Mode on company-scoped session calls, with no default', async () => {
    const { call, as, create } = setup();
    const company = await create('alice');
    problem(await call({ url: '/v1/company', headers: as('alice', { 'openfatture-company': company.id }) }), 'mode_required');
    expect(problem(await call({ url: '/v1/company', headers: as('alice', { 'openfatture-company': company.id, 'openfatture-mode': 'Live' }) }), 'invalid_request').errors).toEqual([expect.objectContaining({ parameter: 'OpenFatture-Mode' })]);
    expect(problem(await call({ url: '/v1/company', headers: as('alice', { 'openfatture-company': 'cmp_x', 'openfatture-mode': 'live' }) }), 'invalid_request').errors).toEqual([expect.objectContaining({ parameter: 'OpenFatture-Company' })]);
  });

  it('refuses a company key naming another company (403 company_mismatch) and a key sending another mode (400 mode_mismatch)', async () => {
    const { call, as, create, key } = setup();
    const company = await create('alice');
    const sibling = await create('alice', pathF({ display_name: 'Sorella' }));
    const own = key({ account: company.account, company: company.id }, 'test');
    problem(await call({ url: '/v1/company', headers: as(own, { 'openfatture-company': sibling.id }) }), 'company_mismatch');
    problem(await call({ url: '/v1/company', headers: as(own, { 'openfatture-mode': 'live' }) }), 'mode_mismatch');
    expect((await call({ url: '/v1/company', headers: as(own, { 'openfatture-company': company.id, 'openfatture-mode': 'test' }) })).json().id).toBe(company.id);
    expect((await call({ url: '/v1/company', headers: as(own) })).json().id).toBe(company.id);
    // An account key names the company; without the header there is none.
    const account = key({ account: company.account }, 'test');
    problem(await call({ url: '/v1/company', headers: as(account) }), 'company_required');
    expect((await call({ url: '/v1/company', headers: as(account, { 'openfatture-company': sibling.id }) })).json().id).toBe(sibling.id);
  });

  it('answers a cross-account probe with 404, never 403, whatever the credential', async () => {
    const { call, as, create, key } = setup();
    const mine = await create('alice');
    const theirs = await create('bob');
    const probes = [
      { url: `/v1/companies/${theirs.id}`, headers: as('alice') },
      { method: 'PATCH' as const, url: `/v1/companies/${theirs.id}`, headers: as('alice'), payload: { display_name: 'Presa' } },
      { url: '/v1/company', headers: as('alice', { 'openfatture-company': theirs.id, 'openfatture-mode': 'live' }) },
      { url: '/v1/company/profile', headers: as('alice', { 'openfatture-company': theirs.id, 'openfatture-mode': 'test' }) },
      { url: '/v1/company', headers: as(key({ account: mine.account }, 'live'), { 'openfatture-company': theirs.id }) },
      { url: `/v1/companies/${theirs.id}`, headers: as(key({ account: mine.account, company: mine.id }, 'live')) },
      { url: `/v1/companies?account=${theirs.account}`, headers: as('alice') },
      { url: '/v1/companies/cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD', headers: as('alice') },
      { url: '/v1/companies/not-an-id', headers: as('alice') },
    ];
    for (const probe of probes) problem(await call(probe), 'resource_not_found');
  });
});

describe('fiscal profiles per mode (SEC-02)', () => {
  it('checks a test profile edit against its ETag, even on a concurrent retry', async () => {
    const { call, as, create } = setup();
    const company = await create('alice');
    const url = '/v1/company/profile';
    const headers = as('alice', { 'openfatture-company': company.id, 'openfatture-mode': 'test' });
    const read = await call({ url, headers });
    expect(read.headers.etag).toBe('"1"');
    const update = (email: string, version = '"1"') => call({ method: 'PATCH', url, headers: { ...headers, 'if-match': version }, payload: { contacts: { email } } });
    const results = await Promise.all(['one@example.invalid', 'two@example.invalid'].map(email => update(email)));
    const changed = results.find(response => response.statusCode === 200)!;
    expect(changed.headers.etag).toBe('"2"');
    problem(results.find(response => response.statusCode !== 200)!, 'precondition_failed');
    const email = changed.json().profile.contacts.email;
    problem(await update(email, 'W/"2"'), 'precondition_failed');
    expect((await update(email, '"2"')).headers.etag).toBe('"2"');
    expect((await call({ url, headers })).json().profile.contacts.email).toBe(email);
  });

  it('writes the live profile only with live credentials; the test copy alone changes in test, and reset_from_live copies live over it', async () => {
    const { call, as, create, key } = setup();
    const company = await create('alice');
    const session = (mode: string) => as('alice', { 'openfatture-company': company.id, 'openfatture-mode': mode });
    const patch = (headers: Record<string, string>, mode: string | undefined, payload: object) => call({ method: 'PATCH', url: `/v1/company/profile${mode ? `?mode=${mode}` : ''}`, headers, payload });
    const rivalsaOff = { forfettario: { inps_recharge: { enabled: false } } };
    problem(await patch(session('test'), 'live', rivalsaOff), 'live_credentials_required');
    problem(await patch(as(key({ account: company.account, company: company.id }, 'test')), 'live', rivalsaOff), 'live_credentials_required');
    problem(await call({ url: '/v1/company/profile?mode=live', headers: session('test') }), 'live_credentials_required');
    const test = await patch(session('test'), undefined, rivalsaOff);
    expect([test.statusCode, test.json().livemode, test.json().version, test.json().profile.forfettario.inps_recharge.enabled]).toEqual([200, false, 2, false]);
    const live = (await call({ url: '/v1/company/profile', headers: session('live') })).json();
    expect([live.version, live.profile.forfettario.inps_recharge.enabled]).toEqual([1, true]);
    // A live session also reads the test copy.
    expect((await call({ url: '/v1/company/profile?mode=test', headers: session('live') })).json().version).toBe(2);
    problem(await call({ method: 'POST', url: '/v1/company/profile/test/reset_from_live', headers: session('test') }), 'live_credentials_required');
    const reset = await call({ method: 'POST', url: '/v1/company/profile/test/reset_from_live', headers: session('live') });
    expect([reset.statusCode, reset.json().livemode, reset.json().version, reset.json().profile]).toEqual([200, false, 3, live.profile]);
    // Again, with nothing to copy: no new version.
    expect((await call({ method: 'POST', url: '/v1/company/profile/test/reset_from_live', headers: session('live') })).json().version).toBe(3);
    const changed = await patch(as(key({ account: company.account, company: company.id }, 'live')), undefined, { contacts: { email: 'nuova@example.invalid' } });
    expect([changed.statusCode, changed.json().livemode, changed.json().profile.contacts.email]).toEqual([200, true, 'nuova@example.invalid']);
  });

  it('validates the merged profile, accepts application/merge-patch+json, and removes members set to null', async () => {
    const { call, as, create } = setup();
    const company = await create('alice');
    const headers = as('alice', { 'openfatture-company': company.id, 'openfatture-mode': 'live' });
    const rf01 = await call({ method: 'PATCH', url: '/v1/company/profile', headers, payload: { tax_regime: 'RF01' } });
    expect(problem(rf01, 'validation_failed').errors).toEqual(expect.arrayContaining([expect.objectContaining({ pointer: '/tax_regime', code: 'profile.segment.regime_mismatch' })]));
    const merged = await call({ method: 'PATCH', url: '/v1/company/profile', headers: { ...headers, 'content-type': 'application/merge-patch+json' }, payload: JSON.stringify({ bank_accounts: null, seat: { street_number: '14' } }) });
    expect([merged.statusCode, merged.json().profile.bank_accounts, merged.json().profile.seat.street_number, merged.json().profile.seat.city]).toEqual([200, [], '14', 'Roma']);
    problem(await call({ method: 'PATCH', url: '/v1/company/profile', headers, payload: { identity: null } }), 'validation_failed');
  });

  it('takes back a profile as it was read, makes no version of a no-op, and keeps a sandbox\'s identity synthetic', async () => {
    const { call, as, create, kv } = setup();
    const answers = { no_activity_in_prior_three_years: true, not_mere_continuation: true, predecessor_revenue_within_limit: true };
    const company = await create('alice', pathF({ profile: { cockpit: { startup_rate: '5.00', startup_attestation: { answers } } } }));
    const headers = as('alice', { 'openfatture-company': company.id, 'openfatture-mode': 'live' });
    const read = (await call({ url: '/v1/company/profile', headers })).json();
    const events = () => kv.snapshot().filter(item => item.sk.startsWith('EVT#')).length;
    const before = events();
    // The whole profile sent back unchanged: no change, no version, no event (the stored attestation is not a new one).
    for (const payload of [read.profile, {}]) {
      const same = await call({ method: 'PATCH', url: '/v1/company/profile', headers, payload });
      expect([same.statusCode, same.json().version]).toEqual([200, 1]);
    }
    expect(events()).toBe(before);
    const changed = await call({ method: 'PATCH', url: '/v1/company/profile', headers, payload: { ...read.profile, seat: { ...read.profile.seat, street_number: '20' } } });
    expect([changed.statusCode, changed.json().version, changed.json().profile.cockpit.startup_attestation]).toEqual([200, 2, read.profile.cockpit.startup_attestation]);
    // A sandbox never takes a real-looking identity.
    const sandbox = await create('alice', { sandbox_only: true, preset: 'forfettario_professional' });
    // A checksum-valid partita IVA outside the synthetic office code (199): PERSON's, with office 001.
    const digits = `${PERSON.vat_number.slice(0, 7)}001`.split('').map(Number);
    const sum = digits.reduce((total, digit, index) => total + (index % 2 ? (digit * 2 > 9 ? digit * 2 - 9 : digit * 2) : digit), 0);
    const outside = `${digits.join('')}${(10 - sum % 10) % 10}`;
    const real = await call({ method: 'PATCH', url: '/v1/company/profile', headers: as('alice', { 'openfatture-company': sandbox.id, 'openfatture-mode': 'test' }), payload: { identity: { vat_number: outside } } });
    expect(problem(real, 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/identity', code: 'sandbox_identity_synthetic' })]);
  });
});

describe('companies and settings', () => {
  it('lists an account\'s companies in pages with a signed cursor and a Link header; a user with no account gets an empty list', async () => {
    const { call, as, create } = setup();
    const created = [];
    for (let n = 0; n < 3; n++) created.push(await create('alice', pathF({ display_name: `Azienda ${n}` })));
    const first = await call({ url: '/v1/companies?limit=2', headers: as('alice') });
    expect([first.json().data.length, first.json().has_more]).toEqual([2, true]);
    expect(first.headers.link).toMatch(/^<\/v1\/companies\?limit=2&cursor=[^>]+>; rel="next"$/);
    const second = (await call({ url: `/v1/companies?limit=2&cursor=${encodeURIComponent(first.json().next_cursor)}`, headers: as('alice') })).json();
    // By company ID: creation order, to the millisecond (these share one).
    expect([...first.json().data, ...second.data].map((company: { id: string }) => company.id)).toEqual(created.map(company => company.id).sort());
    expect(second).toMatchObject({ has_more: false, next_cursor: null });
    problem(await call({ url: `/v1/companies?cursor=${encodeURIComponent(first.json().next_cursor.slice(0, -2))}`, headers: as('alice') }), 'invalid_cursor');
    expect((await call({ url: '/v1/companies', headers: as('nobody') })).json()).toEqual({ object: 'list', data: [], has_more: false, next_cursor: null });
  });

  it('renames a company from live credentials, never from a test credential, and emits company.updated in live', async () => {
    const { call, as, create, key, kv } = setup();
    const company = await create('alice');
    problem(await call({ method: 'PATCH', url: '/v1/company', headers: as(key({ account: company.account, company: company.id }, 'test')), payload: { display_name: 'Test' } }), 'live_credentials_required');
    problem(await call({ method: 'PATCH', url: '/v1/company', headers: as('alice', { 'openfatture-company': company.id, 'openfatture-mode': 'test' }), payload: { display_name: 'Test' } }), 'live_credentials_required');
    const renamed = await call({ method: 'PATCH', url: '/v1/company', headers: as('alice', { 'openfatture-company': company.id, 'openfatture-mode': 'live' }), payload: { display_name: 'Studio Esempio' } });
    expect([renamed.statusCode, renamed.json().display_name]).toEqual([200, 'Studio Esempio']);
    problem(await call({ method: 'PATCH', url: `/v1/companies/${company.id}`, headers: as('alice'), payload: { sandbox_only: true } }), 'validation_failed');
    const events = kv.snapshot().filter(item => item.sk.startsWith('EVT#') && item.type === 'company.updated');
    expect(events).toEqual([expect.objectContaining({ pk: `CMP#${company.id}#live`, data: { object: expect.objectContaining({ display_name: 'Studio Esempio' }) } })]);
  });

  it('keeps sandbox_only and the account\'s operator flags out of reach of the account\'s own people', async () => {
    const { call, as, create, repository, kv } = setup();
    const company = await create('alice');
    const live = tenantScope({ account: company.account, company: company.id, mode: 'live' });
    const commit = { event: { type: 'company.updated' as const, object: { object: 'company' } }, audit: { action: 'x', target: 'y' } };
    const unit = (actor: { type: 'user'; subject: string } | { type: 'system'; name: string } = { type: 'user', subject: 'alice' }, on = live) => repository.unitOfWork(on, actor, { administer: 'account' });
    expect(() => unit().update(keys.company(live), { set: { sandbox_only: true } })).toThrow(/sandbox_only/);
    // The flags live in the account's OPERATOR item, which only a system actor writes; never in its PROFILE.
    const flags = { ...operatorFlagsKey(live), tenant: { account: live.account }, platform_pilot: true, activation_link_cap: 1 };
    expect(() => unit().put(flags)).toThrow(/operator only/);
    expect(() => unit().delete(operatorFlagsKey(live))).toThrow(/operator only/);
    expect(() => unit().update(keys.account(live), { set: { platform_pilot: true } })).toThrow(/OPERATOR item/);
    await unit({ type: 'system', name: 'operator-console' }).put(flags).commit({ ...commit, audit: { action: 'account.pilot', target: company.account } });
    // The account owner's own writes to the account item leave them alone, and the account still reads (GET /v1/me).
    const account = (await repository.account(accountScope(company.account)))!;
    await unit().put({ ...keys.account(live), tenant: { account: live.account }, ...account, name: 'Rinominato' }).commit(commit);
    expect((await call({ url: '/v1/me', headers: as('alice') })).json().memberships.accounts).toEqual([expect.objectContaining({ name: 'Rinominato' })]);
    expect(await kv.get(operatorFlagsKey(live))).toMatchObject({ platform_pilot: true, activation_link_cap: 1 });
    // A rewrite of the company item keeps its sandbox_only (the condition fails if it differs) and always states it.
    const stored = (await repository.company(live))!;
    const meta = { ...keys.company(live), tenant: { account: live.account, company: live.company, mode: 'shared' } };
    await expect(unit().put({ ...meta, ...stored, sandbox_only: true }).commit(commit)).rejects.toMatchObject({ labels: ['operation 0'] });
    const { sandbox_only: _omitted, ...withoutFlag } = stored;
    expect(() => unit().put({ ...meta, ...withoutFlag })).toThrow(/says whether it is a sandbox/);
    // Only the offboarding path (a system actor) deletes a company item: never a re-creation that would drop sandbox_only.
    expect(() => unit().delete(keys.company(live))).toThrow(/offboarding/);
  });

  it('holds a sandbox to test and a real company to live in the unit of work, whatever the handler', async () => {
    const { create, repository } = setup();
    const real = await create('alice');
    const sandbox = await create('alice', { sandbox_only: true, preset: 'srl' });
    const scope = (company: { id: string; account: string }, mode: 'test' | 'live') => tenantScope({ account: company.account, company: company.id, mode });
    const alice = { type: 'user', subject: 'alice' } as const;
    const commit = { event: { type: 'company.updated' as const, object: { object: 'company' } }, audit: { action: 'x', target: 'y' } };
    // A sandbox unit that only checks the company item still needs a sandbox: a real company's members stay its own.
    const intrusion = repository.unitOfWork(scope(real, 'test'), alice, { administer: 'company', sandbox: true })
      .check(keys.company(scope(real, 'test')), when.itemPresent)
      .put({ ...keys.companyMember(scope(real, 'test'), 'mallory'), tenant: { account: real.account, company: real.id, mode: 'shared' }, role: 'owner' }, { when: { op: 'not_exists', attr: 'pk' } });
    await expect(intrusion.commit(commit)).rejects.toMatchObject({ labels: ['operation 0'] });
    expect(await repository.companyRole(scope(real, 'test'), 'mallory')).toBeUndefined();
    // A live unit never acts on a sandbox: neither its company item nor its (absent) live partition.
    await expect(repository.unitOfWork(scope(sandbox, 'live'), alice, { administer: 'company' }).update(keys.company(scope(sandbox, 'live')), { set: { display_name: 'Live' } }).commit(commit)).rejects.toMatchObject({ labels: ['operation 0'] });
    await expect(repository.unitOfWork(scope(sandbox, 'live'), alice).put({ ...keys.entity(scope(sandbox, 'live'), 'CUS', 'cus_01JF9B6Z3V8Q4W2N7R5T0YXKCC'), tenant: { account: sandbox.account, company: sandbox.id, mode: 'live' } }).commit(commit)).rejects.toMatchObject({ labels: ['company'] });
    // A sandbox is created only by its test unit, and a test API key creates nothing else.
    const fresh = (mode: 'test' | 'live') => tenantScope({ account: real.account, company: `cmp_${'0'.repeat(25)}2`, mode });
    const company = (mode: 'test' | 'live', sandbox_only: boolean) => ({ ...keys.company(fresh(mode)), tenant: { account: real.account, company: fresh(mode).company, mode: 'shared' }, object: 'company', id: fresh(mode).company, account: real.account, sandbox_only, live_status: 'inactive', vat_verification: { state: 'unverified' } });
    const absent = { when: { op: 'not_exists', attr: 'pk' } } as const;
    expect(() => repository.unitOfWork(fresh('live'), alice, { administer: 'account' }).put(company('live', true), absent)).toThrow(/created by a test-mode unit/);
    expect(() => repository.unitOfWork(fresh('test'), { type: 'api_key', key: 'key_01JF9B6Z3V8Q4W2N7R5T0YXKCE', agent: false }, { administer: 'account' }).put(company('test', false), absent)).toThrow(/test API key creates only developer sandboxes/);
  });

  it('holds the unit of work\'s PR-25 rules: creation records, sandbox units and pre-scope reads', async () => {
    const { create, repository, kv } = setup();
    const company = await create('alice');
    const live = tenantScope({ account: company.account, company: company.id, mode: 'live' });
    const test = tenantScope({ account: company.account, company: company.id, mode: 'test' });
    const alice = { type: 'user', subject: 'alice' } as const;
    const record = (owner: { subject: string } | { account: string; mode: 'test' | 'live' }) => ({ put: { ...creationIdempotencyKey(owner, 'POST', '/v1/companies', 'k'), state: 'done' }, when: { op: 'not_exists', attr: 'pk' } } as const);
    const commit = { event: { type: 'company.updated' as const, object: { object: 'company' } }, audit: { action: 'x', target: 'y' } };
    // Only with the company it creates, only the actor's own record, and never as a business operation.
    await expect(repository.unitOfWork(live, alice, { administer: 'company' }).update(keys.company(live), { set: { display_name: 'X' } }).commit({ ...commit, idempotency: record({ subject: 'alice' }) })).rejects.toThrow(/only with the company it creates/);
    expect(() => repository.unitOfWork(live, alice, { administer: 'account' }).include(record({ subject: 'alice' }))).toThrow(/never a business operation/);
    const fresh = tenantScope({ account: company.account, company: `cmp_${'0'.repeat(25)}1`, mode: 'live' });
    const creating = () => repository.unitOfWork(fresh, alice, { administer: 'account' }).put({ ...keys.company(fresh), tenant: { account: fresh.account, company: fresh.company, mode: 'shared' }, object: 'company', id: fresh.company, account: fresh.account, sandbox_only: false, live_status: 'inactive', vat_verification: { state: 'unverified' } }, { when: { op: 'not_exists', attr: 'pk' } });
    await expect(creating().commit({ ...commit, idempotency: record({ subject: 'mallory' }) })).rejects.toThrow(/acting user's/);
    await expect(creating().commit({ ...commit, idempotency: { put: { ...record({ subject: 'alice' }).put } } })).rejects.toThrow(/put once/);
    // A sandbox unit is a test unit, and its writes hold only while the company is a sandbox.
    expect(() => repository.unitOfWork(live, alice, { administer: 'company', sandbox: true })).toThrow(/test-mode unit/);
    await expect(repository.unitOfWork(test, alice, { administer: 'company', sandbox: true }).update(keys.company(test), { set: { display_name: 'Finta sandbox' } }).commit(commit)).rejects.toMatchObject({ labels: ['operation 0'] });
    expect(() => repository.unitOfWork(test, alice, { administer: 'company' }).update(keys.company(test), { set: { display_name: 'X' } })).toThrow(/never changes what live reads/);
    // A company item whose stamp names another account or company is not found before a scope exists.
    const meta = (await kv.get(keys.company(live)))!;
    await kv.put({ ...meta, tenant: { account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA', company: company.id, mode: 'shared' } });
    expect(await repository.companyRecord(company.id)).toBeUndefined();
    expect(await repository.companyRecord('cmp_bad')).toBeUndefined();
  });
});

describe('edges of creation, sandboxes and memberships', () => {
  it('takes over a creation guard left by an account the user no longer owns', async () => {
    const { call, as, create, repository } = setup();
    const first = await create('gus');
    const scope = tenantScope({ account: first.account, company: first.id, mode: 'live' });
    const removal = repository.unitOfWork(scope, { type: 'user', subject: 'gus' }, { administer: 'account' });
    for (const key of [keys.accountMember(scope, 'gus'), keys.membership('gus', accountScope(first.account))]) removal.delete(key);
    await removal.commit({ event: { type: 'company.updated', object: { object: 'company', id: first.id } }, audit: { action: 'account.member.remove', target: 'gus' } });
    // Two concurrent creations, both past the memberships read before either commits: one takes the guard over, the
    // other then creates in the account it made.
    const memberships = repository.memberships.bind(repository);
    const waiting: Array<() => void> = [];
    Object.defineProperty(repository, 'memberships', { configurable: true, value: async (sub: string) => {
      const result = await memberships(sub);
      if (waiting.length < 2) await new Promise<void>(resolve => { waiting.push(resolve); if (waiting.length === 2) waiting.forEach(release => release()); });
      return result;
    } });
    const [a, b] = await Promise.all([call({ method: 'POST', url: '/v1/companies', headers: as('gus'), payload: pathF() }), call({ method: 'POST', url: '/v1/companies', headers: as('gus'), payload: { sandbox_only: true, preset: 'srl' } })]);
    delete (repository as { memberships?: unknown }).memberships;
    expect([a.statusCode, b.statusCode, a.json().account === b.json().account, a.json().account === first.account]).toEqual([201, 201, true, false]);
  });

  it('makes an account admin who creates in someone else\'s account the company\'s admin, never its owner', async () => {
    const { call, as, create, repository } = setup();
    const bob = await create('bob');
    const scope = tenantScope({ account: bob.account, company: bob.id, mode: 'live' });
    const unit = repository.unitOfWork(scope, { type: 'user', subject: 'bob' }, { administer: 'account' });
    for (const item of membershipItems(accountScope(bob.account), 'nina', 'account_admin', NOW.toISOString())) unit.put(item);
    await unit.commit({ event: { type: 'company.updated', object: { object: 'company', id: bob.id } }, audit: { action: 'account.member.add', target: 'nina' } });
    const made = await create('nina', pathF({ account: bob.account, display_name: 'Per Bob' }));
    const me = (await call({ url: '/v1/me', headers: as('nina') })).json();
    expect(me.memberships.companies).toEqual([
      expect.objectContaining({ id: made.id, role: 'admin' }), expect.objectContaining({ id: bob.id, role: 'admin' }),
    ]);
  });

  it('reads /v1 memberships only, beside the legacy /api items under USER#', async () => {
    const { call, as, create, kv } = setup();
    await create('lena');
    await kv.put({ pk: 'USER#lena', sk: 'MEMBERSHIP#company_demo', role: 'admin' });
    expect((await call({ url: '/v1/me', headers: as('lena') })).json().memberships.accounts).toHaveLength(1);
    expect((await call({ method: 'POST', url: '/v1/companies', headers: as('lena'), payload: pathF({ display_name: 'Seconda' }) })).statusCode).toBe(201);
  });

  it('lists only accounts whose own member item confirms the user\'s role', async () => {
    const { call, as, create, kv } = setup();
    const bob = await create('bob');
    // A mirror without its MEMBER# item (stale, or planted) changes nothing.
    await kv.put(membershipItems(accountScope(bob.account), 'vic', 'account_owner', NOW.toISOString()).find(item => item.pk.startsWith('USER#'))!);
    expect((await call({ url: '/v1/companies', headers: as('vic') })).json()).toEqual({ object: 'list', data: [], has_more: false, next_cursor: null });
  });

  it('keeps a sandbox\'s members in both directions, its tax code synthetic, and its creation out of live', async () => {
    const { call, as, create, join, key, repository } = setup();
    const sandbox = await create('dev', { sandbox_only: true, preset: 'srl' });
    await join(sandbox, 'sam', 'member');
    expect((await call({ url: '/v1/me', headers: as('sam') })).json().memberships.companies).toEqual([expect.objectContaining({ id: sandbox.id, role: 'member' })]);
    // A live key reads its account's sandbox through both routes; a session that asks for live is refused.
    const liveKey = key({ account: sandbox.account }, 'live');
    expect((await call({ url: '/v1/company', headers: as(liveKey, { 'openfatture-company': sandbox.id }) })).statusCode).toBe(200);
    problem(await call({ url: `/v1/companies/${sandbox.id}`, headers: as('dev', { 'openfatture-mode': 'live' }) }), 'sandbox_only');
    // An 11-digit tax code outside the synthetic range is refused like a real partita IVA.
    const digits = `${PERSON.vat_number.slice(0, 7)}001`.split('').map(Number);
    const sum = digits.reduce((total, digit, index) => total + (index % 2 ? (digit * 2 > 9 ? digit * 2 - 9 : digit * 2) : digit), 0);
    const outside = `${digits.join('')}${(10 - sum % 10) % 10}`;
    const patched = await call({ method: 'PATCH', url: '/v1/company/profile', headers: as('dev', { 'openfatture-company': sandbox.id, 'openfatture-mode': 'test' }), payload: { identity: { tax_code: outside } } });
    expect(problem(patched, 'validation_failed').errors).toEqual([expect.objectContaining({ code: 'sandbox_identity_synthetic' })]);
    // A unit that creates a sandbox writes nothing live reads.
    const fresh = tenantScope({ account: sandbox.account, company: `cmp_${'0'.repeat(25)}3`, mode: 'test' });
    const live = tenantScope({ ...fresh, mode: 'live' });
    const unit = repository.unitOfWork(fresh, { type: 'user', subject: 'dev' }, { administer: 'account' })
      .put({ ...keys.entity(live, 'SER', 'ser_01JF9B6Z3V8Q4W2N7R5T0YXKCF'), tenant: { account: live.account, company: live.company, mode: 'live' } }, { when: when.itemAbsent })
      .put({ ...keys.company(fresh), tenant: { account: fresh.account, company: fresh.company, mode: 'shared' }, object: 'company', id: fresh.company, account: fresh.account, sandbox_only: true, live_status: 'inactive', vat_verification: { state: 'unverified' } }, { when: when.itemAbsent });
    await expect(unit.commit({ event: { type: 'company.created', object: { object: 'company' } }, audit: { action: 'x', target: 'y' } })).rejects.toThrow(/no live partition/);
  });

  it('puts a creation\'s records once, as exactly the records of that creation', async () => {
    const { create, repository } = setup();
    const company = await create('alice');
    const fresh = tenantScope({ account: company.account, company: `cmp_${'0'.repeat(25)}4`, mode: 'live' });
    const alice = { type: 'user', subject: 'alice' } as const;
    const nowSeconds = Math.floor(NOW.getTime() / 1000);
    const commit = { event: { type: 'company.created' as const, object: { object: 'company' } }, audit: { action: 'x', target: 'y' } };
    const creating = () => repository.unitOfWork(fresh, alice, { administer: 'account' }).put({ ...keys.company(fresh), tenant: { account: fresh.account, company: fresh.company, mode: 'shared' }, object: 'company', id: fresh.company, account: fresh.account, sandbox_only: false, live_status: 'inactive', vat_verification: { state: 'unverified' } }, { when: when.itemAbsent });
    const record = (extra: object, condition = when.or(when.itemAbsent, { op: 'le', attr: 'ttl', value: nowSeconds })) => ({ put: { ...creationIdempotencyKey({ subject: 'alice' }, 'POST', '/v1/companies', 'k'), state: 'done', status: 201, resource_id: fresh.company, fingerprint: 'f', created: NOW.toISOString(), ttl: nowSeconds + 72 * 3600, ...extra }, when: condition });
    // Over a record that has not expired, for another company, or with other attributes: refused.
    await expect(creating().commit({ ...commit, idempotency: record({}, when.or(when.itemAbsent, { op: 'le', attr: 'ttl', value: 9e15 })) })).rejects.toThrow(/put once/);
    await expect(creating().commit({ ...commit, idempotency: record({ resource_id: company.id }) })).rejects.toThrow(/names the company it creates/);
    await expect(creating().commit({ ...commit, idempotency: record({ note: 'x' }) })).rejects.toThrow(/names the company it creates/);
    const guard = (extra: object) => ({ ...accountCreationGuardKey('alice'), account: fresh.account, created: NOW.toISOString(), ttl: nowSeconds + 72 * 3600, ...extra });
    expect(() => creating().put(guard({ account: company.account === fresh.account ? 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA' : fresh.account, ttl: nowSeconds + 9e6 }), { when: when.itemAbsent })).toThrow(/names the unit's account/);
    expect(() => creating().put(guard({}), { when: when.or(when.itemAbsent, { op: 'le', attr: 'ttl', value: 9e15 }) })).toThrow(/put once/);
  });

  it('names an invalid sandbox_only as a value outside the allowed ones', async () => {
    const { call, as } = setup();
    const response = await call({ method: 'POST', url: '/v1/companies', headers: as('alice'), payload: { sandbox_only: 'true', preset: 'srl' } });
    expect(problem(response, 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/sandbox_only', code: 'invalid_value' })]);
  });
});

// The same transaction, conditions and reads on DynamoDB Local (always in CI): boolean conditions, absent-or-expired
// idempotency records, the account-partition list and the membership query.
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(process.env.CI === 'true')('runs on DynamoDB Local in CI', () => expect(endpoint).toBeTruthy());
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
describe.runIf(!!endpoint)('on DynamoDB Local', () => {
  const dynamo = () => { const entry = harness<KeyValueStore>(new DynamoKV({ table: ledger!.table, client: ledger!.client, clock: () => NOW.getTime() })); apps.push(entry as never); return entry; };

  it('creates, replays, lists, reads per mode and patches as on memory', { timeout: 60_000 }, async () => {
    const { call, as, create, repository } = dynamo();
    const post = (body: object, key: string) => call({ method: 'POST', url: '/v1/companies', headers: as('dyn-alice', { 'idempotency-key': key }), payload: body });
    const [a, b] = await Promise.all([post(pathF(), 'dyn-1'), post(pathF(), 'dyn-1')]);
    expect([a.statusCode, b.statusCode, a.json().id]).toEqual([201, 201, b.json().id]);
    const company = a.json();
    problem(await post(pathF({ next_invoice_number: 2 }), 'dyn-1'), 'idempotency_key_reused');
    const headers = (mode: string) => as('dyn-alice', { 'openfatture-company': company.id, 'openfatture-mode': mode });
    expect((await call({ url: '/v1/company/profile', headers: headers('test') })).json()).toMatchObject({ livemode: false, profile: { tax_regime: 'RF19' } });
    const patched = await call({ method: 'PATCH', url: '/v1/company/profile', headers: headers('live'), payload: { seat: { street_number: '9' } } });
    expect([patched.statusCode, patched.json().version]).toEqual([200, 2]);
    const renamed = await call({ method: 'PATCH', url: '/v1/company', headers: headers('live'), payload: { display_name: 'Su DynamoDB' } });
    expect(renamed.json().display_name).toBe('Su DynamoDB');
    const sandbox = await create('dyn-alice', { sandbox_only: true, preset: 'srl' });
    expect((await call({ method: 'PATCH', url: `/v1/companies/${sandbox.id}`, headers: as('dyn-alice'), payload: { display_name: 'Sandbox DDB' } })).json().display_name).toBe('Sandbox DDB');
    expect(await repository.profile(tenantScope({ account: sandbox.account, company: sandbox.id, mode: 'live' }))).toBeUndefined();
    const list = (await call({ url: '/v1/companies?limit=1', headers: as('dyn-alice') })).json();
    expect([list.data.length, list.has_more]).toEqual([1, true]);
    expect((await call({ url: '/v1/me', headers: as('dyn-alice') })).json().memberships.companies.map((entry: { id: string }) => entry.id).sort()).toEqual([company.id, sandbox.id].sort());
  });

  it('makes one account of concurrent first creations', { timeout: 60_000 }, async () => {
    const { call, as } = dynamo();
    const post = (body: object) => call({ method: 'POST', url: '/v1/companies', headers: as('dyn-carla'), payload: body });
    const created = await Promise.all([post(pathF()), post({ sandbox_only: true, preset: 'srl' }), post({ sandbox_only: true, preset: 'forfettario_trader' })]);
    expect(created.map(response => response.statusCode)).toEqual([201, 201, 201]);
    expect(new Set(created.map(response => response.json().account)).size).toBe(1);
    expect((await call({ url: '/v1/me', headers: as('dyn-carla') })).json().memberships.accounts).toHaveLength(1);
  });
});

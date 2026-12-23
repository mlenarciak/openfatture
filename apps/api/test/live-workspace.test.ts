import { afterEach, expect, it, vi } from 'vitest';
import { type KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createPresetProfile } from '@openfatture/domain';
import { accountScope, changeDirectBinding, directBindingKey, keys, membershipItems, tenantScope } from '../src/repo/index.js';
import { EXAMPLE_INPUT } from '../src/v1/invoice-schemas.js';
import { approve, date, path as deliveryPath, product, url as noteUrl } from './support/delivery-notes.js';
import { harness, NOW, pathF } from './support/companies.js';

const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(apps.splice(0).map(app => app.close())); });
const root = '/v1/live_workspace';
const vat = '12345678903';
const personal = 'RSSMRA85T10A562S';
const evidence = 'a'.repeat(64);

type TestStore = (clock: () => number) => KeyValueStore;
async function setup(store?: TestStore, business = false, channel = true) {
  let now = NOW;
  const h = harness(store?.(() => now.getTime()), { directSdi: channel, now: () => now });
  apps.push(h.app);
  const preset = business ? createPresetProfile('srl') : pathF().profile;
  const taxCode = business ? vat : personal;
  const identity = { ...preset.identity, vat_number: vat, tax_code: taxCode,
    ...(business ? { name: { denomination: 'Esempio SRL' } } : {}) };
  const c = await h.create('owner', { profile: { ...preset, identity } });
  const scope = tenantScope({ account: c.account, company: c.id, mode: 'live' });
  const bind = async (action: 'activate' | 'suspend' | 'resume') => {
    now = new Date(now.getTime() + 1000);
    await changeDirectBinding(h.repository, scope, {
      action, vat, taxCode, evidenceSha256: evidence,
      companyVersion: (await h.repository.company(scope))!.version, profileVersion: (await h.repository.profile(scope))!.version,
    }, now);
  };
  const headers = (name = 'owner', mode = 'live', company = c.id) => h.as(name, { 'openfatture-company': company, 'openfatture-mode': mode });
  const read = (name?: string, mode?: string, company?: string) => h.call({ url: root, headers: headers(name, mode, company) });
  const invite = async (name: string, scopes: string[], end?: string) => {
    const response = await h.call({ method: 'POST', url: '/v1/companies/' + c.id + '/invitations', headers: h.as('owner'),
      payload: { email: name + '@example.invalid', role: 'member', scopes, access_expires_at: end } });
    expect(response.statusCode).toBe(201);
    const id = response.json().invitation.id;
    expect((await h.call({ method: 'POST', url: '/v1/me/invitations/' + id + '/accept', headers: h.as(name) })).statusCode).toBe(204);
  };
  return { ...h, c, bind, scope, headers, read, invite, setTime: (value: string) => { now = new Date(value); } };
}

it.each([false, true])('requires the complete activation and refreshes the revision on suspension and resumption (company=%s)', async business => {
  const h = await setup(undefined, business);
  expect((await h.read()).json().code).toBe('live_mode_not_activated');
  await h.bind('activate');
  const current = await h.read();
  expect(current.statusCode, current.body).toBe(200);
  expect(current.headers['cache-control']).toContain('no-store');
  expect(current.json()).toEqual({ object: 'live_workspace', livemode: true, company: h.c.id, account: h.c.account, subject: 'owner',
    role: 'owner', scopes: null, profile_version: 1, access_expires_at: null, revision: expect.stringMatching(/^[a-f0-9]{64}$/) });
  for (const privateValue of [vat, personal, evidence, 'Esempio SRL', '@']) expect(current.body).not.toContain(privateValue);
  expect((await h.read()).json()).toEqual(current.json());
  await h.bind('suspend');
  expect((await h.read()).statusCode).toBe(403);
  await h.bind('resume');
  expect((await h.read()).json().revision).not.toBe(current.json().revision);
});

it('never accepts a key, a test selection, a sandbox, an anonymous user, a foreign company, or a member without a workspace section', async () => {
  const h = await setup();
  await h.bind('activate');
  await h.invite('dispatcher', ['invoices:send']);
  const sandbox = await h.create('owner', { sandbox_only: true, preset: 'srl' });
  const key = h.key({ account: h.c.account, company: h.c.id }, 'live');
  const binding = vi.spyOn(h.repository, 'directBinding');
  expect((await h.call({ url: root })).statusCode).toBe(401);
  expect((await h.read(key)).statusCode).toBe(403);
  expect((await h.read('stranger')).statusCode).toBe(404);
  expect((await h.read('owner', 'test')).json().code).toBe('live_credentials_required');
  expect((await h.read('owner', 'live', sandbox.id)).json().code).toBe('sandbox_only');
  expect((await h.read('dispatcher')).statusCode).toBe(403);
  expect((await h.call({ url: root, headers: h.as('owner') })).statusCode).toBe(400);
  expect(binding).not.toHaveBeenCalled();
});

it('admits a quote-only reviewer without granting invoice or profile access', async () => {
  const h = await setup(undefined, true);
  await h.bind('activate');
  await h.invite('reviewer', ['quotes:decide']);
  const view = await h.read('reviewer');
  expect(view.json()).toMatchObject({ role: 'member', scopes: ['quotes:decide'], profile_version: null });
  const headers = h.headers('reviewer');
  expect((await h.call({ url: '/v1/quotes', headers })).statusCode).toBe(200);
  for (const url of ['/v1/invoices', '/v1/company/profile', '/v1/customers', '/v1/received_invoices']) {
    expect((await h.call({ url, headers })).statusCode).toBe(403);
  }
});

async function delegated(store?: TestStore) {
  const h = await setup(store, true);
  await h.bind('activate');
  const end = '2026-12-07T10:01:00.000Z';
  await h.invite('supplier', ['received_invoices:read'], end);
  const active = await h.read('supplier');
  expect(active.statusCode).toBe(200);
  expect(active.json()).toMatchObject({ subject: 'supplier', role: 'member', scopes: ['received_invoices:read'],
    access_expires_at: end, profile_version: null });
  expect(active.body).not.toContain(vat);
  for (const path of ['/v1/invoices', '/v1/company/profile', '/v1/receiving_route']) {
    expect((await h.call({ url: path, headers: h.headers('supplier') })).statusCode).toBe(403);
  }
  const permissions = await h.call({ method: 'PATCH', url: '/v1/companies/' + h.c.id + '/members/supplier',
    headers: h.as('owner', { 'if-match': '"1"' }), payload: { role: 'viewer' } });
  expect(permissions.statusCode).toBe(200);
  const viewer = (await h.read('supplier')).json();
  expect(viewer).toMatchObject({ role: 'viewer', scopes: null, profile_version: 1, access_expires_at: end });
  expect(viewer.revision).not.toBe(active.json().revision);
  h.setTime(end);
  expect((await h.read('supplier')).statusCode).toBe(404);
  const unit = h.repository.unitOfWork(h.scope, { type: 'user', subject: 'owner' }, { administer: 'account' });
  for (const item of membershipItems(accountScope(h.c.account), 'supplier', 'account_admin', NOW.toISOString())) unit.put(item);
  await unit.commit({ event: { type: 'company.updated', object: { object: 'company', id: h.c.id } },
    audit: { action: 'account.member.add', target: 'supplier' } });
  expect((await h.read('supplier')).json()).toMatchObject({ role: 'admin', scopes: null, profile_version: 1, access_expires_at: null });
}

it('keeps inbox-only sessions out of fiscal data, ends access at the exact deadline and rechecks independent account administration', () => delegated());
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(endpoint)('enforces effective live access on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await delegated(clock => new DynamoKV({ clock, client: local.client, table: local.table })); } finally { await local.drop(); }
});

it('rejects a disabled channel, missing activation proof and a lost VAT claim', async () => {
  const offline = await setup(undefined, false, false);
  await offline.bind('activate');
  expect((await offline.read()).json().code).toBe('live_transmission_unavailable');
  const h = await setup();
  await h.bind('activate');
  const key = directBindingKey(h.scope);
  const row = (await h.kv.get(key))!;
  await h.kv.put({ ...row, evidence_sha256: 'not-evidence' });
  expect((await h.read()).statusCode).toBe(409);
  await h.kv.put(row);
  await h.kv.delete(keys.vatClaim(vat));
  expect((await h.read()).statusCode).toBe(409);
});

it('does not return an obsolete role when membership changes while checking the live mandate', async () => {
  const h = await setup();
  await h.bind('activate');
  await h.join(h.c, 'advisor', 'viewer');
  const read = h.repository.directBinding.bind(h.repository);
  vi.spyOn(h.repository, 'directBinding').mockImplementationOnce(async scope => {
    const result = await read(scope);
    const change = await h.call({ method: 'PATCH', url: '/v1/companies/' + h.c.id + '/members/advisor',
      headers: h.as('owner', { 'if-match': '"1"' }), payload: { role: 'accountant' } });
    expect(change.statusCode).toBe(200);
    return result;
  });
  const response = await h.read('advisor');
  expect(response.json().code).toBe('access_changed');
  expect(response.statusCode).toBe(409);
});

it('requires a current active direct company at live DDT issue without granting warehouse staff invoice rights', async () => {
  const h = await setup(undefined, true);
  await h.bind('activate');
  await h.invite('warehouse', ['delivery_notes:issue', 'customers:read']);
  await h.invite('reader', ['delivery_notes:read']);
  expect((await h.read('reader')).statusCode).toBe(200);
  const post = (url: string, payload: object, name?: string) => h.call({ method: 'POST', url, payload, headers: h.headers(name) });
  const buyer = await post('/v1/customers', EXAMPLE_INPUT.customer);
  expect(buyer.statusCode, buyer.body).toBe(201);
  const draft = await post(deliveryPath, { reference: 'LIVE-42', details: {
    date, customer: buyer.json().id, lines: [product()],
    shipping: { cause: 'sale', transport_by: 'buyer', packages: 1, appearance: 'Cartone', destination: EXAMPLE_INPUT.customer.address },
  } });
  expect(draft.statusCode, draft.body).toBe(201);
  const note = draft.json();
  expect(note.livemode).toBe(true);
  const issue = () => post(noteUrl(note) + '/issue', approve(note), 'warehouse');
  await h.bind('suspend');
  const paused = await issue();
  expect(paused.json().code).toBe('live_mode_not_activated');
  await h.bind('resume');
  const result = await issue();
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json()).toMatchObject({ number: 'OF-DDT-2026-000001', livemode: true, issuance: { actor: { id: 'warehouse' } } });
  expect((await h.call({ url: '/v1/invoices', headers: h.headers('warehouse') })).statusCode).toBe(403);
  expect((await h.call({ url: '/v1/invoices', headers: h.headers() })).json().data).toEqual([]);
  expect((await h.call({ url: deliveryPath, headers: h.headers('owner', 'test') })).json().data).toEqual([]);
});

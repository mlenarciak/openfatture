import { afterEach, expect, it } from 'vitest';
import { type KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { changeDirectBinding, keys, tenantScope } from '../src/repo/index.js';
import { harness, NOW, pathF } from './support/companies.js';

const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const root = '/v1/receiving_route';
const history = root + '/registrations';
const vat = '12345678903';
const taxCode = 'RSSMRA85T10A562S';
const code = 'XY123AB';
const day = '2026-12-07';
const digest = '6'.repeat(64);

async function setup(kv?: KeyValueStore, recipientCode = code, active = true) {
  let now = NOW;
  const t = harness(kv, { directSdi: true, recipientCode, now: () => now });
  apps.push(t.app);
  const c = await t.create('owner', pathF({ profile: { identity: { ...pathF().profile.identity, vat_number: vat, tax_code: taxCode } } }));
  const scope = tenantScope({ account: c.account, company: c.id, mode: 'live' });
  const bind = async (action: 'activate' | 'suspend' | 'resume') => {
    now = new Date(now.getTime() + 1000);
    await changeDirectBinding(t.repository, scope, {
      action, vat, taxCode, evidenceSha256: 'a'.repeat(64),
      companyVersion: (await t.repository.company(scope))!.version, profileVersion: (await t.repository.profile(scope))!.version,
    }, now);
  };
  if (active) await bind('activate');
  const headers = (name = 'owner', mode = 'live', company = c.id) => t.as(name, { 'openfatture-company': company, 'openfatture-mode': mode });
  const read = (url = root, name = 'owner', mode = 'live', company = c.id) => t.call({ url, headers: headers(name, mode, company) });
  const submit = (payload: Record<string, unknown>, name = 'owner', mode = 'live', company = c.id) =>
    t.call({ url: history, method: 'POST', headers: headers(name, mode, company), payload });
  const request = async () => {
    const route = await read();
    expect(route.statusCode).toBe(200);
    return {
      vat_number: vat, recipient_code: code, route_token: route.json().route_token, checked_on: day,
      observation: 'registered', portal_reviewed: true, evidence_sha256: digest,
    };
  };
  return { ...t, c, bind, scope, read, request, submit };
}

it('keeps test data independent and never infers registration from the active binding or a deployed code', async () => {
  const t = await setup(undefined, code, false);
  const before = await t.read(root, 'owner', 'test');
  expect(before.json()).toMatchObject({
    state: 'simulation', registration: 'not_applicable', recipient_code: null, effective_vat_number: null, activated_at: null,
  });
  expect((await t.read()).json()).toMatchObject({ state: 'inactive', registration: 'unknown', recipient_code: null });
  await t.bind('activate');
  const active = await t.read();
  expect(active.headers['cache-control']).toContain('no-store');
  expect(active.json()).toMatchObject({
    state: 'ready', profile_vat_number: vat, effective_vat_number: vat, registration: 'unknown', registration_version: 0,
    activation_evidence_recorded: true, recipient_code: code, livemode: true, company: t.c.id,
  });
  expect(active.body).not.toContain('a'.repeat(64));
  expect(active.body).not.toContain(taxCode);
  expect((await t.read(root, 'owner', 'test')).json()).toEqual(before.json());
  for (const invalid of ['', '0000000', 'XXXXXXX', 'INVALID_FORMAT']) {
    const missing = await setup(undefined, invalid);
    expect((await missing.read()).json()).toMatchObject({ state: 'unavailable', recipient_code: null, effective_vat_number: null });
    expect((await missing.submit(await missing.request())).statusCode).toBe(409);
  }
});

it('allows scoped observation reads, restricts evidence to direct managers and recording to a live owner', async () => {
  const t = await setup();
  const body = await t.request();
  const owner = { company: t.c.id, account: t.c.account };
  const full = ['company:read', 'received_invoices:read'];
  const scoped = t.key(owner, 'live', full);
  expect((await t.read(root, scoped)).json().state).toBe('ready');
  expect((await t.read(root, t.key(owner, 'test', full), 'test')).json().state).toBe('simulation');
  for (const credential of [t.key(owner, 'live', full, true), t.key(owner, 'live'), ...full.map(scope => t.key(owner, 'live', [scope]))]) {
    expect((await t.read(root, credential)).statusCode).toBe(403);
  }
  await t.join(t.c, 'admin', 'admin');
  await t.join(t.c, 'viewer', 'viewer');
  expect((await t.read(history, 'admin')).statusCode).toBe(200);
  for (const credential of ['viewer', scoped]) expect((await t.read(history, credential)).statusCode).toBe(403);
  for (const credential of ['viewer', 'admin', scoped]) expect((await t.submit(body, credential)).statusCode).toBe(403);
  expect((await t.read(root, 'elsewhere')).statusCode).toBe(404);
  expect((await t.submit(body, 'elsewhere')).statusCode).toBe(404);
  expect((await t.read(history, 'owner', 'test')).statusCode).toBe(403);
  expect((await t.submit(body, 'owner', 'test')).statusCode).toBe(403);
  expect((await t.read(history)).json().data).toEqual([]);
});

it('rejects stale, foreign and unsupported evidence and stores an append-only owner history without changing the route', async () => {
  const t = await setup();
  const body = await t.request();
  for (const wrong of [{ recipient_code: 'XY123AC' }, { vat_number: '00000000001' }, { route_token: '9'.repeat(64) }]) {
    expect((await t.submit({ ...body, ...wrong })).statusCode).toBe(409);
  }
  for (const wrong of [{ checked_on: '2026-12-08' }, { checked_on: '2026-12-01' }, { portal_reviewed: false },
    { evidence_sha256: 'bad' }, { address: 'extra' }, { recipient_code: '0000000' }]) {
    expect((await t.submit({ ...body, ...wrong })).statusCode).toBe(422);
  }
  const confirmed = await t.submit(body);
  expect(confirmed.statusCode).toBe(201);
  expect(confirmed.json()).toMatchObject({ observation: 'registered', version: 1, recorded_by: 'owner', evidence_sha256: digest });
  expect((await t.submit(body)).json()).toEqual(confirmed.json());
  const state = await t.read();
  expect(state.json()).toMatchObject({ state: 'ready', registration: 'registered', checked_on: day, registration_version: 1 });
  expect(state.body).not.toContain(digest);
  const other = { ...body, observation: 'elsewhere' };
  expect((await t.submit(other)).statusCode).toBe(409);
  expect((await t.submit({ ...other, route_token: state.json().route_token })).statusCode).toBe(201);
  expect((await t.read()).json()).toMatchObject({ state: 'ready', registration: 'elsewhere', registration_version: 2 });
  const page = (await t.read(history + '?limit=1')).json();
  expect(page.has_more).toBe(true);
  expect(page.data.map((record: { version: number }) => record.version)).toEqual([2]);
  const next = history + '?limit=1&cursor=' + encodeURIComponent(page.next_cursor);
  expect((await t.read(next)).json().data).toEqual([confirmed.json()]);
  expect((await t.repository.directBinding(t.scope))?.vat).toBe(vat);
  const token = await t.request();
  await t.bind('suspend');
  expect((await t.read()).json()).toMatchObject({ state: 'suspended', recipient_code: null, registration: 'stale' });
  expect((await t.submit(token)).statusCode).toBe(409);
  await t.bind('resume');
  expect((await t.read()).json()).toMatchObject({ state: 'ready', registration: 'stale' });
  expect((await t.submit(token)).statusCode).toBe(409);
  expect((await t.submit({ ...await t.request(), observation: 'none' })).statusCode).toBe(201);
  const head = await t.kv.get(keys.routeHead(t.scope));
  await t.kv.put({ ...head!, sha256: '0'.repeat(64) });
  expect((await t.read()).statusCode).toBe(503);
});

async function race(kv?: KeyValueStore) {
  const t = await setup(kv);
  const first = await t.request();
  const replies = await Promise.all([t.submit(first), t.submit(first)]);
  expect(replies.map(row => row.statusCode).sort()).toEqual([200, 201]);
  const second = await t.request();
  const competing = await Promise.all([t.submit(second), t.submit({ ...second, observation: 'elsewhere' })]);
  expect(competing.map(row => row.statusCode).sort()).toEqual([201, 409]);
  expect((await t.read(history)).json().data).toHaveLength(2);
}

it('checks the route token atomically under concurrent observations', () => race());
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(endpoint)('fences the owner, active binding and observation version on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await race(new DynamoKV({ client: local.client, table: local.table })); } finally { await local.drop(); }
});

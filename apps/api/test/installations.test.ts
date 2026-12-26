import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryKV, when, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { createPresetProfile } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryArtifacts } from '../src/artifacts.js';
import { keys, partition, stampOf, tenantScope, UnitOfWorkConflict } from '../src/repo/index.js';
import { canonical } from '../src/v1/canonical.js';
import { sha256 } from '../src/v1/invoice-files.js';
import { harness, NOW } from './support/companies.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const root = '/v1/app_installations';
const credentials = '/v1/api_keys';
const month = '/v1/usage?period=2026-12';
const summary = '/v1/usage/summary?period=2026-12';
const desired = { name: 'Orders', publisher: 'Example Software', reference: 'orders-1',
  scopes: ['invoices:write', 'customers:read', 'usage:read'], expires_at: null };
const keyInput = { name: 'App server', scopes: ['invoices:read', 'usage:read'], mode: 'test', expires_at: null };
async function setup(dynamo = false) {
  let ms = NOW.getTime();
  const clock = () => ms;
  const store: KeyValueStore = dynamo ? new DynamoKV({ table: ledger!.table, client: ledger!.client, clock }) : new MemoryKV({ clock });
  const h = harness(store, { worker: handle, artifacts: new MemoryArtifacts(), now: () => new Date(ms) });
  apps.push(h.app);
  const c = await h.create('first', { profile: createPresetProfile('srl') });
  const second = await h.create('second', { profile: createPresetProfile('srl') });
  const scope = tenantScope({ account: c.account, company: c.id, mode: 'test' });
  const headers = (sub = 'first', id = c.id, mode = 'test') => h.as(sub, { 'openfatture-company': id, 'openfatture-mode': mode });
  const owner = headers();
  const other = headers('second', second.id);
  const send = (url: string, payload: object, auth = owner) => h.call({ url, method: 'POST', payload, headers: auth });
  const get = (url: string, auth = owner) => h.call({ url, headers: auth });
  const revoke = (id: string, auth: Record<string, string> = owner) => h.call({ method: 'DELETE', url: root + '/' + id, headers: auth });
  const grant = async (input: object = {}, auth = owner) => {
    const response = await send(root, { ...desired, ...input }, auth);
    expect(response.statusCode, response.body).toBe(201);
    return response.json().id as string;
  };
  const issue = async (installation: string, input: object = {}, auth = owner) => {
    const response = await send(credentials, { ...keyInput, installation, ...input }, auth);
    expect(response.statusCode).toBe(201);
    return response.json() as { key: { id: string; installation: string }; secret: string };
  };
  return { ...h, grant, get, send, revoke, issue, headers, owner, other, c, scope, second, advance: (seconds: number) => { ms += seconds * 1000; } };
}

for (const dynamo of endpoint ? [false, true] : [false]) describe(dynamo ? 'app consent on DynamoDB Local' : 'app consent in memory', () => {
  it('pins two owners to independent grants. Retirement kills all child secrets and a stale writer but retains history', async () => {
    const t = await setup(dynamo);
    const [a, b] = await Promise.all([t.grant(), t.grant({}, t.other)]);
    expect(a).not.toBe(b);
    const url = root + '/' + a;
    expect((await t.get(url)).json()).toMatchObject({ company: t.c.id, created_by: 'first', status: 'active', version: 1 });
    expect((await t.get(url, t.other)).statusCode).toBe(404);
    expect((await t.revoke(a, t.other)).statusCode).toBe(404);
    expect((await t.get(root, t.headers('first', t.c.id, 'live'))).json().data).toEqual([]);
    const same = await t.send(root, { ...desired, scopes: [...desired.scopes].reverse() });
    expect(same.statusCode).toBe(200);
    expect(same.json().id).toBe(a);
    expect((await t.send(root, { ...desired, name: 'other app' })).json().code).toBe('installation_conflict');
    const one = await t.issue(a);
    const two = await t.issue(a);
    const third = await t.issue(b, {}, t.other);
    const newSecret = (await t.send(credentials + '/' + one.key.id + '/roll', { overlap_hours: 2 })).json().secret;
    expect(one.key.installation).toBe(a);
    const subset = await t.get(credentials + '?installation=' + a);
    expect(subset.json().data).toHaveLength(2);
    expect(subset.body).not.toContain(third.key.id);
    expect((await t.get(credentials + '?owner=account&installation=' + a)).statusCode).toBe(422);
    const first = await t.get(credentials + '?installation=' + a + '&limit=1');
    expect(first.headers.link).toContain('installation=' + a);
    expect((await t.get(credentials + '?cursor=' + encodeURIComponent(first.json().next_cursor))).statusCode).toBe(400);
    for (const token of [one.secret, two.secret, newSecret]) {
      const me = await t.get('/v1/me', t.as(token));
      expect(me.json().credential).toMatchObject({ installation: a, company: t.c.id, livemode: false });
      expect((await t.get('/v1/invoices', t.as(token))).statusCode).toBe(200);
    }
    const before = t.repository.unitOfWork(t.scope, { type: 'api_key', key: one.key.id, agent: false, installation: a });
    const target = keys.entity(t.scope, 'CUS', 'cus_01JF9B6Z3V8Q4W2N7R5T0YXKCB');
    before.put({ ...target, tenant: stampOf(t.scope) }, { when: when.itemAbsent });
    expect((await t.revoke(a, { ...t.owner, 'if-match': '"88"' })).statusCode).toBe(412);
    expect((await t.revoke(a)).statusCode).toBe(204);
    expect((await t.revoke(a)).statusCode).toBe(204);
    await expect(before.commit({ event: { type: 'customer.created', object: { id: a } },
      audit: { action: 'customer.create', target: a } })).rejects.toBeInstanceOf(UnitOfWorkConflict);
    expect(await t.kv.get(target)).toBeUndefined();
    for (const token of [one.secret, two.secret, newSecret]) expect((await t.get('/v1/me', t.as(token))).statusCode).toBe(401);
    expect((await t.get('/v1/me', t.as(third.secret))).statusCode).toBe(200);
    expect((await t.get(credentials + '/' + one.key.id)).json().status).toBe('disabled');
    expect((await t.send(credentials + '/' + one.key.id + '/roll', {})).statusCode).toBe(409);
    expect((await t.send(credentials, { ...keyInput, installation: a })).statusCode).toBe(403);
    expect((await t.send(root, desired)).json()).toMatchObject({ id: a, status: 'revoked', revoked_by: 'first', version: 2 });
    expect((await t.get(root)).json().data).toHaveLength(1);
    expect((await t.get(url)).headers.etag).toBe('"2"');
  }, 30000);
});

it('requires explicit owner consent, validates policy and expires the grant even when the secret previously worked', async () => {
  const t = await setup();
  await t.join(t.c, 'admin', 'admin');
  await t.join(t.c, 'advisor', 'accountant');
  const admin = t.headers('admin');
  const advisor = t.headers('advisor');
  const until = new Date(NOW.getTime() + 3600000).toISOString();
  const a = await t.grant({ expires_at: until });
  expect((await t.send(root, desired, admin)).statusCode).toBe(403);
  expect((await t.revoke(a, admin)).statusCode).toBe(403);
  expect((await t.get(root, admin)).statusCode).toBe(200);
  expect((await t.get(root, advisor)).statusCode).toBe(403);
  expect((await t.get(month, advisor)).statusCode).toBe(200);
  const denied = [
    { scopes: ['keys:create'] }, { scopes: ['company:write'] }, { scopes: ['received_invoices:review'] }, { scopes: ['invoices:read', 'invoices:read'] },
    { scopes: [] }, { reference: 'of_test_sensitive' }, { expires_at: '2021-01-01T00:00:00Z' },
  ];
  for (const input of denied) expect((await t.send(root, { ...desired, reference: 'invalid', ...input })).statusCode).toBe(422);
  const req = { ...keyInput, installation: a, expires_at: until };
  for (const input of [{ scopes: ['invoices:send'] }, { expires_at: null }, { agent: true },
    { expires_at: new Date(NOW.getTime() + 3600001).toISOString() }, { kind: 'management', scopes: ['keys:read'] }]) {
    expect((await t.send(credentials, { ...req, ...input })).statusCode).toBe(403);
  }
  expect((await t.send(credentials, { ...req, mode: 'live' })).statusCode).toBe(404);
  expect((await t.send(credentials, req, admin)).statusCode).toBe(403);
  expect((await t.send(credentials, req, t.other)).statusCode).toBe(404);
  expect((await t.send(credentials + '?owner=account', req)).statusCode).toBe(403);
  const key = await t.issue(a, { expires_at: until });
  expect((await t.send(credentials + '/' + key.key.id + '/roll', {}, admin)).statusCode).toBe(403);
  expect((await t.get(root, t.as(key.secret))).statusCode).toBe(403);
  expect((await t.get(month, t.as(key.secret))).statusCode).toBe(200);
  t.advance(3600);
  expect((await t.get(month, t.as(key.secret))).statusCode).toBe(401);
  expect((await t.get(root + '/' + a)).json().status).toBe('expired');
});

it('limits monthly activity to the current grant and records the installation and key in the audit', async () => {
  const t = await setup();
  const scopes = ['usage:read', 'received_invoices:read', 'received_invoices:review'];
  const a = await t.grant({ scopes });
  const b = await t.grant({ scopes, reference: 'orders-2' });
  const key = await t.issue(a, { scopes });
  const token = t.as(key.secret);
  const send = (sdi_id: string, auth = token) => t.send('/v1/test_helpers/received_invoices',
    { sdi_id, file_name: 'example.xml', sample: 'domestic' }, auth);
  const simulated = await send('1001');
  expect(simulated.statusCode, simulated.body).toBe(201);
  expect((await send('1001')).statusCode).toBe(200);
  expect((await send('1002', t.owner)).statusCode).toBe(201);
  expect((await t.get(month, token)).json()).toMatchObject({ page_units: 0, data: [{ resource: simulated.json().id,
    key: key.key.id, installation: a, period: '2026-12', units: 0, chargeable: false, kind: 'inbound_received' }] });
  expect((await t.get(month + '&installation=' + b, token)).statusCode).toBe(403);
  expect((await t.get(month, t.other)).json().data).toEqual([]);
  expect((await t.get(month)).json().data).toHaveLength(2);
  const page = await t.get(month + '&limit=1');
  expect(page.json().has_more).toBe(true);
  expect(page.headers.link).toContain('period=2026-12');
  const next = '&limit=1&cursor=' + encodeURIComponent(page.json().next_cursor);
  expect((await t.get(month + next)).json().data).toHaveLength(1);
  expect((await t.get(month + next, token)).statusCode).toBe(400);
  const records = (await t.get(month, token)).json().data;
  const visible = await t.get(summary, token);
  expect(visible.headers['cache-control']).toContain('no-store');
  const group = { company: t.c.id, period: '2026-12', livemode: false, installation: a };
  expect(visible.json()).toMatchObject({ object: 'usage_summary', ...group, chargeable: false,
    records_sha256: sha256(canonical({ ...group, records })),
    days: [{ date: '2026-12-07', records: 1, via_installation: 1, units: 0 }],
    totals: { outbound_queued: 0, inbound_received: 1, via_installation: 1, direct: 0, records: 1, units: 0 } });
  expect(visible.json()).toEqual((await t.get(summary + '&installation=' + a)).json());
  expect((await t.get(summary + '&installation=' + b, token)).statusCode).toBe(403);
  expect((await t.get(summary + '&installation=' + a, t.other)).statusCode).toBe(404);
  expect((await t.get(summary, t.other)).json().totals.records).toBe(0);
  expect((await t.get(summary)).json()).toMatchObject({ installation: null, totals: { records: 2, via_installation: 1, direct: 1 } });
  const audit = (await t.kv.query({ pk: partition(t.scope), sk: { prefix: 'AUD#' }, consistent: true })).items;
  const entry = audit.find(row => row.target === simulated.json().id)!;
  expect(entry.actor).toEqual({ type: 'api_key', key: key.key.id, agent: false, installation: a });
  expect(JSON.stringify(audit)).not.toContain(key.secret);
  await t.revoke(a);
  expect((await t.get(month + '&installation=' + a)).json().data).toHaveLength(1);
  expect((await t.get(summary + '&installation=' + a)).json()).toEqual(visible.json());
  expect((await t.get(summary, token)).statusCode).toBe(401);
  const legacy = t.key({ account: t.c.account, company: t.c.id }, 'test', null);
  expect((await t.get(month, t.as(legacy))).statusCode).toBe(403);
  expect((await t.get(summary, t.as(legacy))).statusCode).toBe(403);
});

it('uses the Rome month at midnight and keeps the original connection reference through a racing retry', async () => {
  const t = await setup();
  const scopes = ['usage:read', 'received_invoices:read', 'received_invoices:review'];
  const results = await Promise.all([t.send(root, { ...desired, scopes }), t.send(root, { ...desired, scopes })]);
  expect(results.map(response => response.statusCode).sort()).toEqual([200, 201]);
  const id = results[0]!.json().id;
  expect(results[1]!.json().id).toBe(id);
  const a = await t.issue(id, { scopes });
  const simulate = async (sdi_id: string) => {
    const response = await t.send('/v1/test_helpers/received_invoices', { sdi_id, file_name: 'example.xml', sample: 'domestic' }, t.as(a.secret));
    expect(response.statusCode).toBe(201);
    return response.json().id;
  };
  t.advance((Date.parse('2026-12-31T22:59:59Z') - NOW.getTime()) / 1000);
  const december = await simulate('1101');
  t.advance(1);
  const january = await simulate('1102');
  const next = '/v1/usage?period=2027-01';
  expect((await t.get(month)).json().data).toMatchObject([{ resource: december }]);
  expect((await t.get(next)).json().data).toMatchObject([{ resource: january }]);
  expect((await t.get('/v1/usage?period=2026-13')).statusCode).toBe(400);
  expect((await t.get(summary)).json().days).toMatchObject([{ date: '2026-12-31', records: 1 }]);
  expect((await t.get('/v1/usage/summary?period=2027-01')).json().days).toMatchObject([{ date: '2027-01-01', records: 1 }]);
  expect((await t.get('/v1/usage/summary?period=2027-13')).statusCode).toBe(400);
  const operation = { name: 'Member', scopes: ['members:read'], kind: 'management', expires_at: null };
  const key = await t.send(credentials, operation);
  expect((await t.send(root, desired, t.as(key.json().secret))).statusCode).toBe(403);
});

it('checks the parent again if the owner disconnects during a usage report', async () => {
  const t = await setup();
  const id = await t.grant();
  const key = await t.issue(id);
  const read = t.repository.list.bind(t.repository);
  let calls = 0;
  vi.spyOn(t.repository, 'list').mockImplementation(async (codec, input) => {
    if (input.binding.list === 'period_source' && ++calls === 2) await t.revoke(id);
    return read(codec, input);
  });
  const response = await t.get(summary, t.as(key.secret));
  expect(response.statusCode).toBe(401);
  expect(response.json()).not.toHaveProperty('totals');
});

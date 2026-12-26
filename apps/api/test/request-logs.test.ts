import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { MemoryKV } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { keys } from '../src/repo/index.js';
import { books, saleInput, sales } from './support/books.js';
import { NOW } from './support/companies.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
const logs = '/v1/request_logs';
const trace = { 'openfatture-trace': 'record' };
const me = '/v1/me';

for (const backend of ['memory', 'dynamo'] as const) {
  it.runIf(backend === 'memory' || !!endpoint)(backend + ' · record only explicitly traced calls with the server ID and expire after seven days', async () => {
    const clock = () => NOW.getTime();
    const store = backend === 'dynamo' ? new DynamoKV({ table: ledger!.table, client: ledger!.client, clock }) : new MemoryKV({ clock });
    const t = await books(store);
    const issued = await t.post('/v1/api_keys', { name: 'Test trace', scopes: ['invoices:read'], mode: 'test', expires_at: null });
    expect(issued.statusCode).toBe(201);
    const { key, secret } = issued.json();
    const auth = { authorization: 'Bearer ' + secret };
    const forged = 'req_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
    const supplied = { ...auth, ...trace, 'request-id': forged, 'user-agent': 'private-agent' };
    const raw = await t.get(me + '?ignore=private-text', supplied);
    expect(raw.statusCode).toBe(200);
    const id = raw.headers['request-id'] as string;
    expect(id).not.toBe(forged);
    const res = await t.get(logs + '/' + id);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const row = {
      id, api_key_id: key.id, object: 'request_log', company: t.company.id, livemode: false, method: 'GET', status: 200,
      operation_id: 'retrieveMe', duration_ms: expect.any(Number), api_version: '2026-12-01', idempotent_replayed: false,
      recorded_at: NOW.toISOString(), expires_at: '2026-12-14T10:00:00.000Z',
    };
    expect(res.json()).toEqual(row);
    const address = keys.entity(t.scope, 'REQ', id);
    const saved = await store.get(address);
    expect(saved).toEqual({ ...row, ...address, tenant: { account: t.company.account, company: t.company.id, mode: 'test' }, ttl: Date.parse(row.expires_at) / 1000 });
    for (const value of ['private-text', 'private-agent', secret, forged]) expect(JSON.stringify(saved)).not.toContain(value);
    const ignore = [
      { ...auth }, { ...auth, 'openfatture-trace': 'true' }, { ...auth, 'openfatture-trace': 'record, record' },
      { ...trace, ...t.as() }, { ...trace, ...t.as(t.key({ account: t.company.account }, 'test')) },
    ];
    for (const headers of ignore) expect((await t.get(me, headers)).statusCode).toBe(200);
    expect((await t.get('/v1/meta/rules', { ...auth, ...trace })).statusCode).toBe(200);
    expect((await t.get('/v1/missing', { ...auth, ...trace })).statusCode).toBe(404);
    const badVersion = { ...auth, ...trace, 'openfatture-version': '1998-01-01' };
    expect((await t.get(me, badVersion)).statusCode).toBe(400);
    const wrongMode = { ...auth, ...trace, 'openfatture-mode': 'live' };
    const wrongCompany = { ...auth, ...trace, 'openfatture-company': 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB' };
    expect((await t.get(me, wrongMode)).json().code).toBe('mode_mismatch');
    expect((await t.get(me, wrongCompany)).json().code).toBe('company_mismatch');
    expect((await t.call({ method: 'DELETE', url: '/v1/api_keys/' + key.id, headers: t.as() })).statusCode).toBe(204);
    expect((await t.get(me, { ...auth, ...trace })).statusCode).toBe(401);
    expect((await t.get(logs)).json().data).toEqual([row]);
    t.advance(7);
    expect((await t.get(logs + '/' + id)).statusCode).toBe(404);
    expect((await t.get(logs)).json().data).toEqual([]);
  });
}

it('separates the authenticated key company and mode, allows administrators and refuses all keys and ordinary members', async () => {
  const t = await books();
  const live = t.key({ account: t.company.account, company: t.company.id }, 'live');
  const data = await t.get(me, { authorization: 'Basic ' + Buffer.from(live + ':').toString('base64'), ...trace });
  expect(data.statusCode).toBe(200);
  const target = logs + '/' + data.headers['request-id'];
  const b = await t.create('other', { sandbox_only: true, preset: 'srl' });
  await t.join(t.company, 'admin', 'admin');
  await t.join(t.company, 'viewer', 'viewer');
  expect((await t.get(target, t.as('admin', 'live'))).json()).toMatchObject({ livemode: true, company: t.company.id });
  expect((await t.get(target, t.as('viewer', 'live'))).statusCode).toBe(403);
  expect((await t.get(logs, t.as('viewer', 'live'))).statusCode).toBe(403);
  expect((await t.get(target, t.as(live, 'live'))).statusCode).toBe(403);
  expect((await t.get(logs, t.as(live, 'live'))).statusCode).toBe(403);
  expect((await t.get(target)).statusCode).toBe(404);
  expect((await t.get(logs)).json().data).toEqual([]);
  expect((await t.get(target, t.as('other', 'test', b.id))).statusCode).toBe(404);
  expect((await t.get(target, t.as('other', 'live'))).statusCode).toBe(404);
  expect((await t.get(logs, { authorization: 'Bearer user:owner' })).statusCode).toBe(400);
});

it('captures validation and permission outcomes and the operation name without retaining request bodies, concrete paths or errors', async () => {
  const kv = new MemoryKV({ clock: () => NOW.getTime() });
  const t = await books(kv);
  const headers = { ...trace, ...t.keyFor('customers:read') };
  const sensitive = 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
  expect((await t.get(sales + '/' + sensitive, headers)).statusCode).toBe(403);
  expect((await t.post(sales, { description: 'private-body' }, { ...trace, ...t.keyFor('invoices:write') })).statusCode).toBe(422);
  const list = await t.get(logs);
  expect(list.json().data).toEqual(expect.arrayContaining([
    expect.objectContaining({ status: 403, method: 'GET', operation_id: 'retrieveInvoice' }),
    expect.objectContaining({ status: 422, method: 'POST', operation_id: 'createInvoice' }),
  ]));
  const saved = kv.snapshot().filter(item => item.object === 'request_log');
  expect(saved).toHaveLength(2);
  expect(JSON.stringify(saved)).not.toMatch(/private-body|validation_failed|permission_denied|inv_01JF/);
  const key = list.json().data.find((row: { status: number }) => row.status === 403).api_key_id;
  const filtered = await t.get(logs + '?status=403&method=GET&operation_id=retrieveInvoice&api_key_id=' + key);
  expect(filtered.json().data).toEqual([expect.objectContaining({ status: 403 })]);
  expect((await t.get(logs + '?api_key_id=not-a-key')).statusCode).toBe(400);
  expect((await t.get(logs + '?unknown_field=1')).statusCode).toBe(400);
  expect((await t.get(logs + '?method=TRACE')).statusCode).toBe(400);
  expect((await t.get(logs + '?cursor=')).statusCode).toBe(400);
});

it('resumes empty pages and binds the cursor to exact filters, mode and business', async () => {
  const t = await books();
  for (let n = 0; n < 3; n++) expect((await t.get(me, { ...trace, ...t.keyFor('invoices:read') })).statusCode).toBe(200);
  const listed = (await t.get(logs)).json().data;
  expect(listed).toHaveLength(3);
  const ids = listed.map((row: { id: string }) => row.id);
  expect(ids).toEqual([...ids].sort().reverse());
  const url = logs + '?limit=1&api_key_id=' + listed[2].api_key_id;
  const page = await t.get(url);
  expect(page.json()).toMatchObject({ data: [], has_more: true });
  const cursor = '&cursor=' + page.json().next_cursor;
  expect(page.headers.link).toContain(cursor);
  const b = await t.create('other', { sandbox_only: true, preset: 'srl' });
  for (const headers of [t.as('owner', 'live'), t.as('other', 'test', b.id)]) {
    expect((await t.get(url + cursor, headers)).json().code).toBe('invalid_cursor');
  }
  expect((await t.get(url + '&method=GET' + cursor)).json().code).toBe('invalid_cursor');
  const second = await t.get(url + cursor);
  expect(second.json()).toMatchObject({ data: [], has_more: true });
  const third = await t.get(url + '&cursor=' + second.json().next_cursor);
  expect(third.json()).toEqual({ object: 'list', data: [listed[2]], has_more: false, next_cursor: null });
});

it('distinguishes a replay from a second write and cannot block a command when diagnostic storage fails or stalls', async () => {
  const t = await books();
  const auth = { ...trace, ...t.keyFor('invoices:read', 'invoices:write', 'customers:read'), 'idempotency-key': 'sensitive-reference' };
  const once = await t.post(sales, saleInput, auth);
  expect(once.statusCode).toBe(201);
  const again = await t.post(sales, saleInput, auth);
  expect(again.json().id).toBe(once.json().id);
  expect(again.headers['idempotent-replayed']).toBe('true');
  const list = await t.get(logs);
  expect(list.json().data).toHaveLength(2);
  expect(list.body).not.toContain('sensitive-reference');
  expect(list.json().data).toContainEqual(expect.objectContaining({ id: again.headers['request-id'], idempotent_replayed: true }));
  const record = vi.spyOn(t.repository.requestLog, 'record').mockRejectedValueOnce(new Error('private-error')).mockImplementationOnce(() => new Promise(() => {}));
  const retry = { ...auth, 'idempotency-key': 'another-reference' };
  const saved = await t.post(sales, { ...saleInput, client_reference_id: 'second-sale' }, retry);
  expect(saved.statusCode).toBe(201);
  const repeated = await t.post(sales, { ...saleInput, client_reference_id: 'second-sale' }, retry);
  expect(repeated.statusCode).toBe(201);
  expect(repeated.json().id).toBe(saved.json().id);
  expect(record).toHaveBeenCalledTimes(2);
  expect((await t.get(sales)).json().data).toHaveLength(2);
  expect((await t.get(logs)).json().data).toHaveLength(2);
});

it('does not trace a management credential and excludes mismatched tenant stamps and extended expiries', async () => {
  const kv = new MemoryKV({ clock: () => NOW.getTime() });
  const t = await books(kv);
  const management = await t.post('/v1/api_keys', { kind: 'management', scopes: ['keys:read'], name: 'Manager', expires_at: null });
  expect(management.statusCode).toBe(201);
  const auth = { ...trace, authorization: 'Bearer ' + management.json().secret };
  expect((await t.get(me, auth)).statusCode).toBe(200);
  expect((await t.get(logs, auth)).statusCode).toBe(403);
  expect((await t.get(logs)).json().data).toEqual([]);

  const res = await t.get(me, { ...t.keyFor('invoices:read'), ...trace });
  const id = String(res.headers['request-id']);
  const initial = (await kv.get(keys.entity(t.scope, 'REQ', id)))!;
  const tenant = { account: t.company.account, company: t.company.id, mode: 'test' };
  const expose = await t.get(logs + '/' + id);
  expect(expose.statusCode).toBe(200);
  for (const invalid of [{ tenant: { account: tenant.account } }, { tenant: { ...tenant, mode: 'shared' } },
    { tenant: { ...tenant, company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB' } }, { livemode: true },
    { operation_id: 'retrieveMe?private-data' }, { ttl: Number(initial.ttl) + 3600, expires_at: '2026-12-14T11:00:00.000Z' }]) {
    await kv.put({ ...initial, ...invalid });
    expect((await t.get(logs + '/' + id)).statusCode).toBe(404);
    expect((await t.get(logs)).json().data).toEqual([]);
  }
  await kv.put({ ...initial, extra: 'private' });
  expect((await t.get(logs + '/' + id)).json()).toEqual(expose.json());
});

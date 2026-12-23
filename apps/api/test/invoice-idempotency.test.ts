import { afterEach, describe, expect, it } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryKV, type Key, type KeyValueStore, type WriteOp } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { MemoryArtifacts } from '../src/artifacts.js';
import { ProviderWorker } from '../src/handlers/provider-worker.js';
import { memoryWorkerArtifacts } from '../src/provider-artifacts.js';
import { JobStore, tenantScope } from '../src/repo/index.js';
import { EXAMPLE_INPUT } from '../src/v1/invoice-schemas.js';
import { harness, NOW } from './support/companies.js';

const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const root = '/v1/invoices';
const sale = { ...EXAMPLE_INPUT, date: '2026-12-07', series: 'FV', client_reference_id: 'sales:42' };
const retry = { 'idempotency-key': 'unique-billing-action' };
const original = { ...retry, 'if-match': '"1"' };

class LostResponse extends MemoryKV {
  lose?: 'numbered' | 'done';
  override async transact(ops: readonly WriteOp[]) {
    await super.transact(ops);
    if (this.lose && ops.some(op => 'put' in op && op.put.sk === 'IDEMP' && op.put.state === this.lose)) {
      this.lose = undefined;
      throw new Error('test failure after a committed transaction');
    }
  }
}

async function setup(store?: KeyValueStore) {
  let clock = NOW.getTime();
  const now = () => new Date(clock);
  const kv = store ?? new MemoryKV({ clock: () => clock });
  const artifacts = new MemoryArtifacts();
  const queue: Key[] = [];
  const worker = new ProviderWorker({ jobs: new JobStore(kv, { clock: () => clock }), now, artifacts: memoryWorkerArtifacts(artifacts), log: () => {} });
  const api = harness(kv, { worker: handle, artifacts, now, dispatchJob: key => queue.push(key) });
  apps.push(api.app);
  const company = await api.create('owner', { profile: createPresetProfile('srl') });
  const headers = api.as('owner', { 'openfatture-company': company.id, 'openfatture-mode': 'test' });
  const post = (url: string, payload: object = {}, extra: Record<string, string> = retry) =>
    api.call({ method: 'POST', url, headers: { ...headers, ...extra }, payload });
  const get = async (url: string) => (await api.call({ url, headers })).json();
  const key = (...scopes: string[]) => api.as(api.key({ company: company.id, account: company.account }, 'test', scopes));
  const run = async () => { while (queue.length) { clock++; await worker.run(queue.shift()!); } };
  return { ...api, company, get, headers, keyFor: key, post, queue, run, advance: (delta: number) => { clock += delta; } };
}

async function race(kv?: KeyValueStore) {
  const t = await setup(kv);
  const payload = { ...sale, client_reference_id: undefined };
  const writes = await Promise.all(Array.from({ length: 5 }, () => t.post(root, payload)));
  const successes = writes.filter(w => w.statusCode === 201);
  expect(successes.length, writes.map(w => w.body.slice(0, 100)).join('\n')).toBeGreaterThan(0);
  expect(successes.filter(w => !w.headers['idempotent-replayed'])).toHaveLength(1);
  for (const w of writes.filter(w => w.statusCode !== 201)) {
    expect(w.statusCode, w.body).toBe(409);
    expect(w.json().code).toBe('idempotency_request_in_progress');
    expect(w.headers['retry-after']).toBe('1');
  }
  const created = await t.post(root, payload);
  expect(created.statusCode, created.body).toBe(201);
  const url = root + '/' + created.json().id;
  expect(created.headers).toMatchObject({ 'idempotent-replayed': 'true', location: url, etag: '"1"' });
  expect(new Set(successes.map(w => w.json().id))).toEqual(new Set([created.json().id]));
  const calls = await Promise.all([1, 2, 3].map(() => t.post(url + '/send', { finalize: true }, original)));
  const sent = await t.post(url + '/send', { finalize: true }, original);
  expect(sent.statusCode, sent.body).toBe(200);
  expect(sent.headers['idempotent-replayed']).toBe('true');
  expect(sent.json().transmission).toEqual({ number: 1, state: 'queued' });
  expect(calls.filter(r => r.statusCode === 200 && !r.headers['idempotent-replayed'])).toHaveLength(1);
  expect(t.queue).toHaveLength(1);
  expect((await t.get('/v1/numbering_series')).data[0].next_number).toBe('2');
  expect((await t.get(url + '/transmissions')).data).toHaveLength(1);
}

describe('idempotent invoice commands', () => {
  it('creates, numbers and queues once under concurrent requests', () => race());
  it.runIf(process.env[DYNAMODB_ENDPOINT_ENV])('commits both steps atomically with the request state on DynamoDB Local', async () => {
    const local = await createLocalLedger(process.env[DYNAMODB_ENDPOINT_ENV]!);
    try { await race(new DynamoKV({ client: local.client, table: local.table, clock: () => NOW.getTime() })); }
    finally { await local.drop(); }
  });

  it('replays the same invoice with its current version and the same dispatch acknowledgement', async () => {
    const t = await setup();
    const create = await t.post(root, sale);
    expect(create.statusCode, create.body).toBe(201);
    const url = root + '/' + create.json().id;
    const reordered = Object.fromEntries(Object.entries(sale).reverse());
    const again = await t.post(root, reordered);
    expect(again.statusCode, again.body).toBe(201);
    expect(again.json().id).toBe(create.json().id);
    expect(again.headers['idempotent-replayed']).toBe('true');
    const changed = await t.post(root, { ...sale, notes: ['Different'] });
    expect(changed.statusCode).toBe(422);
    expect(changed.json().code).toBe('idempotency_key_reused');
    const numbered = await t.post(url + '/finalize', {}, original);
    expect(numbered.statusCode, numbered.body).toBe(200);
    const final = await t.post(url + '/finalize', {}, original);
    expect(final.json().number).toBe(numbered.json().number);
    expect(final.headers).toMatchObject({ etag: '"2"', 'idempotent-replayed': 'true' });
    expect((await t.post(url + '/finalize', {}, { ...retry, 'if-match': '"2"' })).json().code).toBe('idempotency_key_reused');
    const sendOnly = { ...retry, ...t.keyFor('invoices:send'), 'if-match': '"2"' };
    const queued = await t.post(url + '/send', {}, sendOnly);
    expect(queued.statusCode, queued.body).toBe(200);
    await t.run();
    const repeated = await t.post(url + '/send', {}, sendOnly);
    expect(repeated.headers['idempotent-replayed']).toBe('true');
    expect(repeated.json()).toStrictEqual(queued.json());
    const current = await t.post(root, sale);
    expect(current.json()).toMatchObject({ id: create.json().id, status: 'delivered', number: '1' });
    expect(current.headers.etag).toBe('"' + current.json().version + '"');
    for (const kind of ['credit_note', 'debit_note']) {
      const path = url + '/' + kind;
      const note = await t.post(path);
      expect(note.statusCode, note.body).toBe(201);
      const replay = await t.post(path);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.json().id).toBe(note.json().id);
    }
    expect(t.queue).toHaveLength(0);
  });

  it('scopes an operation to one credential, company, path and mode and rechecks access', async () => {
    const t = await setup();
    const saleNoRef = { ...sale, client_reference_id: undefined };
    const first = await t.post(root, saleNoRef);
    const second = await t.post(root, saleNoRef, { ...retry, ...t.keyFor('invoices:write') });
    const another = await t.create('owner', { profile: createPresetProfile('srl') });
    const third = await t.post(root, saleNoRef, { ...retry, 'openfatture-company': another.id });
    for (const response of [first, second, third]) expect(response.statusCode, response.body).toBe(201);
    expect(new Set([first, second, third].map(r => r.json().id)).size).toBe(3);
    const otherMode = await t.post(root, saleNoRef, { ...retry, 'openfatture-mode': 'live' });
    expect(otherMode.headers['idempotent-replayed']).toBeUndefined();
    expect(otherMode.body).not.toContain(first.json().id);
    const noAccess = await t.post(root, saleNoRef, { ...retry, ...t.keyFor('invoices:read') });
    expect(noAccess.statusCode).toBe(403);
    const issued = await t.post('/v1/api_keys', { name: 'Sync', mode: 'test', scopes: ['invoices:write'], expires_at: null }, {});
    expect(issued.statusCode).toBe(201);
    const secret = issued.json().secret;
    const action = () => t.post(root, saleNoRef, { ...retry, ...t.as(secret) });
    expect((await action()).statusCode).toBe(201);
    expect((await action()).headers['idempotent-replayed']).toBe('true');
    const revoked = await t.call({ method: 'DELETE', url: '/v1/api_keys/' + issued.json().key.id, headers: t.headers });
    expect(revoked.statusCode).toBeLessThan(300);
    expect((await action()).statusCode).toBe(401);
  });

  it('rejects invalid header lengths, frees a failed validation and expires replay without weakening the durable reference', async () => {
    const t = await setup();
    for (const value of ['', 'a'.repeat(256)]) {
      const bad = await t.post(root, sale, { 'idempotency-key': value });
      expect(bad.statusCode, bad.body).toBe(400);
    }
    const invalid = await t.post(root, { ...sale, lines: [] });
    expect(invalid.statusCode).toBe(422);
    const first = await t.post(root, sale);
    expect(first.statusCode, first.body).toBe(201);
    t.advance(72 * 3600000 - 1000);
    expect((await t.post(root, sale)).headers['idempotent-replayed']).toBe('true');
    t.advance(2000);
    const expired = await t.post(root, sale);
    expect(expired.statusCode, expired.body).toBe(409);
    expect(expired.json().code).toBe('duplicate_client_reference');
  });

  it('never recreates a deleted draft on replay', async () => {
    const t = await setup();
    const first = await t.post(root, sale);
    const deleted = await t.call({ method: 'DELETE', url: root + '/' + first.json().id, headers: t.headers });
    expect(deleted.statusCode, deleted.body).toBeLessThan(300);
    const replay = await t.post(root, sale);
    expect(replay.statusCode, replay.body).toBe(404);
  });

  it('fences expired work and keeps the successor when a late failure is cleaned up', async () => {
    const t = await setup();
    const scope = tenantScope({ account: t.company.account, company: t.company.id, mode: 'test' });
    const start = NOW.getTime();
    const claim = (ms: number) => t.repository.requests.acquire(scope, root, 'a'.repeat(64), 'b'.repeat(64), start + ms);
    const first = await claim(0);
    expect((await claim(59_999)).state).toBe('busy');
    t.advance(60_000);
    const next = await claim(60_000);
    if (first.state !== 'locked' || next.state !== 'locked') throw Error('Expected two successive leases');
    const success = { status: 201 as const, resource_id: 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCF', version: 1 };
    await expect(t.kv.transact([first.lease.finish(success, start + 100)])).rejects.toThrow();
    await first.lease.release();
    await t.kv.transact([next.lease.finish(success, start + 60_100)]);
    await first.lease.release();
    expect(await claim(61_000)).toMatchObject({ state: 'done', result: success });
  });

  it('requires fresh approval when an interrupted send was reopened before the retry', async () => {
    const kv = new LostResponse({ clock: () => NOW.getTime() });
    const t = await setup(kv);
    const url = root + '/' + (await t.post(root, sale)).json().id;
    kv.lose = 'numbered';
    await t.post(url + '/send', { finalize: true }, original);
    const reopened = await t.post(url + '/reopen', {}, {});
    expect(reopened.statusCode, reopened.body).toBe(200);
    const stale = await t.post(url + '/send', { finalize: true }, original);
    expect(stale.statusCode, stale.body).toBe(412);
    expect(t.queue).toHaveLength(0);
  });

  it.each(['numbered', 'done'] as const)('recovers after losing the %s response, including the original If-Match', async stage => {
    const kv = new LostResponse({ clock: () => NOW.getTime() });
    const t = await setup(kv);
    const path = root + '/' + (await t.post(root, sale)).json().id + '/send';
    kv.lose = stage;
    const lost = await t.post(path, { finalize: true }, original);
    expect(lost.statusCode, lost.body).toBeGreaterThanOrEqual(500);
    expect((await t.post(path, { finalize: true, expected_total: '0.00' }, original)).json().code).toBe('idempotency_key_reused');
    const recovered = await t.post(path, { finalize: true }, original);
    expect(recovered.statusCode, recovered.body).toBe(200);
    expect(recovered.json().transmission.number).toBe(1);
    expect((await t.get('/v1/numbering_series')).data[0].next_number).toBe('2');
    expect((await t.get(path.replace('/send', '/transmissions'))).data).toHaveLength(1);
    expect(t.queue).toHaveLength(stage === 'numbered' ? 1 : 0);
  });
});

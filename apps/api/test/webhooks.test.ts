import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Webhook } from 'standardwebhooks';
import { createPresetProfile } from '@openfatture/domain';
import { MemoryKV, type Key, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { keys, partition, tenantScope } from '../src/repo/index.js';
import { Outbox, outboxItem } from '../src/repo/outbox.js';
import { EXAMPLE_INPUT } from '../src/v1/invoice-schemas.js';
import { subscribers } from '../src/repo/webhooks.js';
import { dueDeliveries } from '../src/repo/webhook-queue.js';
import { alertRunner } from '../src/repo/webhook-alerts.js';
import { deliveryWorker } from '../src/repo/webhook-delivery.js';
import { pin, type Envelope, type Post } from '../src/webhooks/transport.js';
import type { SigningVault } from '../src/webhooks/secrets.js';
import { harness, NOW } from './support/companies.js';

const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { vi.useRealTimers(); await Promise.all(apps.splice(0).map(app => app.close())); });
const endpoints = '/v1/webhook_endpoints';
const deliveries = '/v1/webhook_deliveries';
const events = '/v1/events';
const url = 'https://hooks.example.com/revenue';
const config = { url, enabled_events: ['invoice.created'] };
const ips = ['93.184.216.34'];

async function setup(store?: KeyValueStore) {
  let ms = NOW.getTime();
  const clock = () => ms;
  const kv = store ?? new MemoryKV({ clock });
  const vaultValues = new Map<string, string>();
  const vault: SigningVault = {
    seal: async (scope, endpoint, version, secret) => {
      const key = randomUUID();
      vaultValues.set([scope.account, scope.company, scope.mode, endpoint, version, key].join('/'), secret);
      return key;
    },
    open: async (scope, endpoint, version, key) => {
      const value = vaultValues.get([scope.account, scope.company, scope.mode, endpoint, version, key].join('/'));
      if (!value) throw new Error('Unbound key');
      return value;
    },
  };
  const resolve = vi.fn(async () => ips);
  const fiscal: Key[] = [];
  const h = harness(kv, { webhookAlerts: true, now: () => new Date(ms), webhooks: { resolve, vault }, dispatchJob: key => fiscal.push(key) });
  apps.push(h.app);
  const company = await h.create('owner', { profile: createPresetProfile('srl') });
  const scope = tenantScope({ account: company.account, company: company.id, mode: 'test' });
  const owner = h.as('owner', { 'openfatture-company': company.id, 'openfatture-mode': 'test' });
  const key = (...scopes: string[]) => h.as(h.key({ account: company.account, company: company.id }, 'test', scopes));
  const get = (path: string, headers = owner) => h.call({ url: path, headers });
  const send = (path: string, payload?: object, headers = owner) =>
    h.call({ method: 'POST', url: path, headers, ...(payload ? { payload } : {}) });
  const patch = (path: string, payload: object, version = 1) => h.call({ method: 'PATCH', url: path, payload,
    headers: { ...owner, 'if-match': '"' + version + '"', 'content-type': 'application/merge-patch+json' } });
  const create = async (target = url) => {
    const response = await send(endpoints, { ...config, url: target });
    expect(response.statusCode, response.body).toBe(201);
    return response.json();
  };
  const outbox = new Outbox(kv, { clock, subscribers: subscribers(kv) });
  const dispatch = async (id: string) => outbox.dispatch(outboxItem((await kv.get(keys.entity(scope, 'EVT', id)))!)!);
  const invoice = async () => {
    ms++;
    const response = await send('/v1/invoices', { ...EXAMPLE_INPUT, date: '2026-12-07', series: 'FV',
      client_reference_id: randomUUID(), notes: ['DO NOT DISCLOSE'] });
    expect(response.statusCode, response.body).toBe(201);
    const list = (await get(events + '?type=invoice.created')).json();
    const event = list.data.at(-1);
    expect(event.data.id).toBe(response.json().id);
    await dispatch(event.id);
    return event;
  };
  const attempts: Array<{ key: Key; delay: number }> = [];
  const retry = async (key: Key, delay: number) => { attempts.push({ key, delay }); };
  const calls: Envelope[] = [];
  const worker = (post: Post = async () => 204) => deliveryWorker({ kv, clock, resolve, vault, retry, post: async (target, payload, signal) => {
    calls.push(payload);
    return post(target, payload, signal);
  } });
  const deliveryKey = (endpoint: string, event: string) => keys.delivery(scope, endpoint, event);
  return { h, scope, company, get, send, patch, create, invoice, dispatch, deliveryKey, calls, key, owner, fiscal, kv,
    worker, retry, attempts, clock, advance: (seconds: number) => { ms += seconds * 1000; }, resolve, vault };
}

async function cycle(store?: KeyValueStore) {
  const h = await setup(store);
  const first = await h.create();
  const path = endpoints + '/' + first.id;
  expect(first.secret).toMatch(/^whsec_/);
  expect((await h.get(path)).body).not.toContain('secret"');
  expect((await h.get(endpoints)).body).not.toContain(first.secret);
  expect((await h.send(endpoints, config)).statusCode).toBe(409);
  expect((await h.send(endpoints, { ...config, enabled_events: [] })).statusCode).toBe(422);
  const original = await h.invoice();
  const delivery = h.deliveryKey(first.id, original.id);
  expect(await h.dispatch(original.id)).toBe('already');
  const list = await h.get(deliveries);
  expect(list.json().data, list.body).toHaveLength(1);
  const receipt = list.json().data[0];
  const worker = h.worker();
  await Promise.all([worker.run(delivery), worker.run(delivery)]);
  expect(h.calls).toHaveLength(1);
  const payload = h.calls[0]!;
  expect(payload.headers['webhook-id']).toBe(original.id);
  expect(payload.body).not.toContain('DO NOT DISCLOSE');
  expect(Object.keys(original.data)).toEqual(['id', 'version', 'revision']);
  expect(original.data.revision).toBe(1);
  const attempt = await h.get(deliveries + '/' + receipt.id);
  expect(attempt.json()).toMatchObject({ state: 'delivered', attempts: [{ result: 'ok', status_code: 204, secret_version: 1 }] });
  const rotation = await h.send(path + '/roll_secret', { overlap_seconds: 300 });
  expect(rotation.statusCode, rotation.body).toBe(200);
  expect(rotation.json().secret).not.toBe(first.secret);
  const replay = await h.send(deliveries + '/' + receipt.id + '/replay');
  expect(replay.statusCode, replay.body).toBe(202);
  expect(replay.json()).toMatchObject({ replay_of: receipt.id, event: original.id });
  expect(replay.json().id).not.toBe(receipt.id);
  await worker.run(h.deliveryKey(first.id, replay.json().id));
  const again = h.calls[1]!;
  expect(again.body).toEqual(payload.body);
  expect(again.headers['webhook-id']).toEqual(payload.headers['webhook-id']);
  expect(again.headers['openfatture-delivery']).not.toEqual(payload.headers['openfatture-delivery']);
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(h.clock());
    for (const secret of [first.secret, rotation.json().secret]) {
      expect(new Webhook(secret).verify(again.body, again.headers)).toEqual(original);
      expect(() => new Webhook(secret).verify(again.body + ' ', again.headers)).toThrow();
    }
  } finally { vi.useRealTimers(); }
  h.advance(301);
  const redeliver = await h.send(events + '/' + original.id + '/redeliver', { endpoint: first.id });
  expect(redeliver.statusCode, redeliver.body).toBe(202);
  await worker.run(h.deliveryKey(first.id, redeliver.json().id));
  expect(h.calls[2]!.headers['webhook-signature']?.split(' ')).toHaveLength(1);
  const pause = await h.patch(path, { status: 'paused' }, 2);
  expect(pause.statusCode, pause.body).toBe(200);
  expect((await h.patch(path, { status: 'enabled' }, 2)).statusCode).toBe(412);
  expect((await h.send(path + '/test')).statusCode).toBe(409);
  expect((await h.send(events + '/' + original.id + '/redeliver', { endpoint: first.id })).statusCode).toBe(409);
  expect((await h.send(deliveries + '/' + receipt.id + '/replay')).statusCode).toBe(409);
  expect((await h.patch(path, { status: 'enabled' }, 3)).statusCode).toBe(200);
  const test = await h.send(path + '/test');
  expect(test.statusCode, test.body).toBe(202);
  await h.dispatch(test.json().event);
  const probe = h.deliveryKey(first.id, test.json().event);
  await worker.run(probe);
  expect(JSON.parse(h.calls.at(-1)!.body)).toMatchObject({ type: 'webhook_endpoint.test', data: { id: first.id } });
  expect((await h.get(events + '/' + test.json().event)).statusCode).toBe(404);
  const remove = () => h.h.call({ method: 'DELETE', url: path, headers: h.owner });
  expect((await remove()).statusCode).toBe(200);
  expect((await remove()).statusCode).toBe(404);
  expect((await h.get(path)).statusCode).toBe(404);
  expect((await h.get(deliveries + '?endpoint=' + first.id)).json().data).toHaveLength(4);
  expect((await h.get(events + '/' + original.id)).json()).toEqual(original);
  expect(h.fiscal).toHaveLength(0);
  expect(JSON.stringify((await h.kv.query({ pk: partition(h.scope) })).items)).not.toContain('whsec_');
}

describe('event feed and isolated delivery', () => {
  it('creates, signs, rotates, replays, tests, pauses and removes an endpoint without fiscal effects', () => cycle());
  it.runIf(process.env[DYNAMODB_ENDPOINT_ENV])('commits fan-out and leases on DynamoDB Local', async () => {
    const local = await createLocalLedger(process.env[DYNAMODB_ENDPOINT_ENV]!);
    try { await cycle(new DynamoKV({ client: local.client, table: local.table, clock: () => NOW.getTime() })); }
    finally { await local.drop(); }
  }, 30_000);

  it('paginates and resumes by event, with permission, cursor, company and mode boundaries', async () => {
    const h = await setup();
    const first = await h.create();
    const a = await h.invoice();
    const b = await h.invoice();
    const key = h.key('events:read', 'invoices:read');
    const list = (await h.get(events + '?limit=1', key)).json();
    expect(list.data).toEqual([a]);
    expect(list.has_more).toBe(true);
    expect((await h.get(events + '?after=' + a.id, key)).json().data).toEqual([b]);
    expect((await h.get(events + '?cursor=' + list.next_cursor, key)).json().data).toEqual([b]);
    expect((await h.get(events + '?type=invoice.created&cursor=' + list.next_cursor, key)).statusCode).toBe(400);
    expect((await h.get(events, h.key('invoices:read'))).statusCode).toBe(403);
    expect((await h.get(events, h.key('events:read'))).json().data).toEqual([]);
    expect((await h.get(events + '/' + a.id, h.key('events:read', 'customers:read'))).statusCode).toBe(404);
    const other = await h.h.create('other');
    for (const headers of [h.h.as('other', { 'openfatture-company': other.id, 'openfatture-mode': 'test' }),
      h.h.as('owner', { 'openfatture-company': h.company.id, 'openfatture-mode': 'live' })]) {
      expect((await h.get(events + '/' + a.id, headers)).statusCode).toBe(404);
      expect((await h.get(endpoints + '/' + first.id, headers)).statusCode).toBe(404);
      expect((await h.get(events + '?cursor=' + list.next_cursor, headers)).statusCode).toBe(400);
    }
    const blocked = h.key('customers:read', 'webhooks:write');
    expect((await h.send(endpoints, config, blocked)).statusCode).toBe(403);
    expect((await h.get(endpoints, key)).statusCode).toBe(403);
    expect((await h.get(deliveries, key)).statusCode).toBe(403);
    const log = (await h.get(deliveries)).json().data;
    expect((await h.get(deliveries + '/' + log[0].id, blocked)).statusCode).toBe(404);
    expect((await h.send(endpoints + '/' + first.id + '/roll_secret', {}, key)).statusCode).toBe(403);
    expect((await h.send(deliveries + '/' + log[0].id + '/replay', undefined, h.key('invoices:read', 'webhooks:write'))).statusCode).toBe(403);
    h.advance(30 * 86_400 + 1);
    expect((await h.get(events + '/' + b.id)).statusCode).toBe(404);
    expect((await h.get(deliveries)).json().data).toEqual([]);
  });
});

describe('webhook delivery boundaries', () => {
  it('only connects to public HTTPS, validates every DNS answer and rejects rebinding at send time', async () => {
    for (const bad of ['http://hooks.example.com', 'https://hooks.example.com:8443/path', 'https://user@example.com',
      'https://127.0.0.1', 'https://0x7f000001/', 'https://localhost/', 'https://internal.local/',
      'https://hooks.example.com/?secret=foo', 'https://hooks.example.com#x', 'https://hooks.example.com\\@internal.local/']) {
      await expect(pin(bad, async () => ips)).rejects.toThrow();
    }
    for (const local of ['127.1.1.1', '0.0.0.0', '::', '::1', 'fe80::1', 'fd00::1', '10.0.0.1', '172.16.0.1',
      '192.168.10.31', '100.100.100.100', '169.254.169.254', '192.0.0.1', '192.0.2.1', '198.18.0.1', '203.0.113.1',
      '::ffff:127.0.0.1', '64:ff9b::a00:1', '2001:db8::1', '224.0.0.1', 'ff02::1']) {
      await expect(pin(url, async () => [...ips, local]), local).rejects.toThrow();
    }
    const h = await setup();
    expect((await h.send(endpoints, { ...config, url: 'http://hooks.example.com' })).statusCode).toBe(422);
    const first = await h.create();
    const event = await h.invoice();
    h.resolve.mockResolvedValueOnce(['127.0.0.1']);
    await h.worker().run(h.deliveryKey(first.id, event.id));
    expect(h.calls).toHaveLength(0);
    expect((await h.get(deliveries)).json().data[0]).toMatchObject({ state: 'pending', attempts: [{ result: 'unsafe_url' }] });
    expect(h.attempts[0]!.delay).toBe(5);
  });

  it('repairs a missed queue message, follows no redirects and redrives only when due', async () => {
    const h = await setup();
    const first = await h.create();
    const original = await h.invoice();
    const key = h.deliveryKey(first.id, original.id);
    expect(await dueDeliveries(h.kv, h.retry, h.clock())).toBe(1);
    expect(h.attempts[0]).toEqual({ key, delay: 0 });
    const worker = h.worker(async target => {
      expect(target).toEqual({ address: ips[0], host: 'hooks.example.com', path: '/revenue' });
      return [302, 500, 503, 204][h.calls.length - 1]!;
    });
    for (const seconds of [5, 300, 1800]) {
      await worker.run(key);
      const n = h.calls.length;
      await worker.run(key);
      expect(h.calls).toHaveLength(n);
      expect(await dueDeliveries(h.kv, h.retry, h.clock())).toBe(0);
      h.advance(seconds);
    }
    expect(h.attempts.map(entry => entry.delay)).toEqual([0, 5, 300]);
    expect(await dueDeliveries(h.kv, h.retry, h.clock())).toBe(1);
    await worker.run(key);
    expect((await h.get(deliveries)).json().data[0]).toMatchObject({
      state: 'delivered', attempt: 4, attempts: [{ status_code: 302 }, { status_code: 500 }, { status_code: 503 }, { status_code: 204 }],
    });
    expect(new Set(h.calls.map(item => item.headers['webhook-id'])).size).toBe(1);
    expect(new Set(h.calls.map(item => item.headers['webhook-timestamp'])).size).toBe(4);
    expect(new Set(h.calls.map(item => item.body)).size).toBe(1);
    expect(h.fiscal).toHaveLength(0);
  });

  it('disables a gone endpoint with an audit event and cancels pending work', async () => {
    const h = await setup();
    const first = await h.create();
    const a = await h.invoice();
    const b = await h.invoice();
    const worker = h.worker(async () => 410);
    await worker.run(h.deliveryKey(first.id, a.id));
    expect((await h.get(endpoints + '/' + first.id)).json()).toMatchObject({ status: 'disabled', disabled_reason: 'gone' });
    await worker.run(h.deliveryKey(first.id, b.id));
    expect(h.calls).toHaveLength(1);
    const logs = (await h.get(deliveries)).json().data;
    expect(logs.map((row: { state: string }) => row.state).sort()).toEqual(['cancelled', 'failed']);
    const events = await h.kv.query({ pk: partition(h.scope), sk: { prefix: 'EVT#' } });
    expect(events.items.filter(item => item.type === 'webhook_endpoint.disabled')).toHaveLength(1);
    const alerts = '/v1/webhook_notifications';
    expect((await h.send(alerts, { enabled: true, locale: 'en', version: 0 })).statusCode).toBe(200);
    const send = vi.fn(async () => true);
    const runner = alertRunner({ kv: h.kv, clock: h.clock, verified: async () => 'verified@example.invalid', send });
    expect(await runner.sweep()).toMatchObject({ accepted: 1 });
    expect(send.mock.calls).toEqual([['verified@example.invalid', 'en']]);
    expect((await h.get(endpoints + '/' + first.id)).json()).not.toHaveProperty('disabled_incident');
    const fixed = await h.patch(endpoints + '/' + first.id, { status: 'enabled' }, 2);
    expect(fixed.statusCode).toBe(200);
    expect(await h.kv.get(keys.entity(h.scope, 'WE', first.id))).not.toHaveProperty('disabled_incident');
  });

  it('bounds contention to two slots per endpoint, with independent progress and a stale completion fence', async () => {
    const h = await setup();
    const slow = await h.create();
    const fast = await h.create(url + '/other');
    const ids = [(await h.invoice()).id, (await h.invoice()).id, (await h.invoice()).id];
    let unblock!: () => void;
    const slowGate = new Promise<void>(ready => { unblock = ready; });
    const pending = h.worker(async () => { await slowGate; return 500; });
    const [a, b, c] = ids.map(id => h.deliveryKey(slow.id, id));
    const runs = [pending.run(a!), pending.run(b!)];
    try {
      await vi.waitFor(() => expect(h.calls).toHaveLength(2));
      await h.worker().run(c!);
      expect(h.calls).toHaveLength(2);
      await h.worker().run(h.deliveryKey(fast.id, ids[0]));
      expect(h.calls).toHaveLength(3);
      h.advance(31);
      await h.worker().run(a!);
      expect(h.calls).toHaveLength(4);
    } finally { unblock(); await Promise.all(runs); }
    expect(await h.kv.get(a!)).toMatchObject({ state: 'delivered', attempts: [{ result: 'interrupted' }, { result: 'ok' }] });
    await h.worker().run(c!);
    expect(await h.kv.get(c!)).toMatchObject({ state: 'delivered' });
  });

  it('opens the circuit after five failures and disables sustained failures after five days', async () => {
    const h = await setup();
    const endpoint = await h.create();
    const worker = h.worker(async () => 500);
    for (let i = 0; i < 6; i++) await worker.run(h.deliveryKey(endpoint.id, (await h.invoice()).id));
    expect(h.calls).toHaveLength(5);
    expect((await h.get(endpoints + '/' + endpoint.id)).json().status).toBe('enabled');
    h.advance(5 * 86_400 + 60);
    await worker.run(h.deliveryKey(endpoint.id, (await h.invoice()).id));
    expect((await h.get(endpoints + '/' + endpoint.id)).json()).toMatchObject({ status: 'disabled', disabled_reason: 'failed' });
  });

  it('rechecks the authorizing grant and stops deliveries on key revocation', async () => {
    const h = await setup();
    const issued = await h.send('/v1/api_keys', { name: 'Webhook issuer', mode: 'test', scopes: ['webhooks:write', 'invoices:read'], expires_at: null });
    expect(issued.statusCode, issued.body).toBe(201);
    const caller = h.h.as(issued.json().secret);
    const created = await h.send(endpoints, config, caller);
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id;
    const worker = h.worker();
    await worker.run(h.deliveryKey(id, (await h.invoice()).id));
    expect(h.calls).toHaveLength(1);
    const before = await h.invoice();
    const revoke = await h.h.call({ method: 'DELETE', url: '/v1/api_keys/' + issued.json().key.id, headers: h.owner });
    expect(revoke.statusCode).toBe(204);
    await worker.run(h.deliveryKey(id, before.id));
    expect(h.calls).toHaveLength(1);
    expect((await h.get(endpoints + '/' + id)).json()).toMatchObject({ status: 'disabled', disabled_reason: 'grant_revoked' });
    expect((await h.get(events + '/' + before.id)).statusCode).toBe(200);
  });

  it('enforces a transactional cap, deduplicates normalized URLs and frees a slot only on deletion', async () => {
    const h = await setup();
    const a = await h.create();
    expect((await h.send(endpoints, { ...config, url: 'https://HOOKS.EXAMPLE.com:443/revenue' })).statusCode).toBe(409);
    for (let i = 1; i < 15; i++) await h.create(url + '/' + i);
    const result = await Promise.all([h.send(endpoints, { ...config, url: url + '/a' }), h.send(endpoints, { ...config, url: url + '/b' })]);
    expect(result.map(item => item.statusCode).sort()).toEqual([201, 409]);
    expect((await h.send(endpoints, { ...config, url: url + '/more' })).json().code).toBe('webhook_endpoint_limit');
    expect((await h.get(endpoints)).json().data).toHaveLength(16);
    await h.h.call({ method: 'DELETE', url: endpoints + '/' + a.id, headers: h.owner });
    await h.create();
  });
});

it('binds webhook access to an installation, cancels pending callbacks and prevents takeover on re-enable', async () => {
  const t = await setup();
  const scopes = ['webhooks:write', 'webhooks:replay', 'invoices:read'];
  const grant = (await t.send('/v1/app_installations', { name: 'Orders', publisher: 'Example', reference: 'erp-1', scopes, expires_at: null })).json();
  const issued = (await t.send('/v1/api_keys', { name: 'App', mode: 'test', installation: grant.id, scopes, expires_at: null })).json();
  const app = t.h.as(issued.secret);
  const customer = await t.create();
  const hook = await t.send(endpoints, { ...config, url: url + '/erp' }, app);
  expect(hook.statusCode).toBe(201);
  const own = hook.json();
  expect(own.installation).toBe(grant.id);
  const path = endpoints + '/' + own.id;
  expect((await t.get(endpoints, app)).json().data.map((row: { id: string }) => row.id)).toEqual([own.id]);
  expect((await t.get(endpoints + '/' + customer.id, app)).statusCode).toBe(404);
  const event = await t.invoice();
  const list = (await t.get(deliveries, app)).json();
  expect(list.data).toHaveLength(1);
  expect(list.data[0].endpoint).toBe(own.id);
  const customerDelivery = (await t.get(deliveries + '?endpoint=' + customer.id)).json().data[0];
  expect((await t.get(deliveries + '/' + customerDelivery.id, app)).statusCode).toBe(404);
  expect((await t.send(deliveries + '/' + customerDelivery.id + '/replay', {}, app)).statusCode).toBe(404);
  expect((await t.patch(path, { status: 'paused' })).statusCode).toBe(200);
  expect((await t.patch(path, { status: 'enabled' }, 2)).statusCode).toBe(200);
  const disconnected = await t.h.call({ method: 'DELETE', url: '/v1/app_installations/' + grant.id, headers: t.owner });
  expect(disconnected.statusCode, disconnected.body).toBe(204);
  expect((await t.get(path)).json()).toMatchObject({ status: 'disabled', disabled_reason: 'grant_revoked', version: 4 });
  expect((await t.patch(path, { status: 'enabled' }, 4)).statusCode).toBe(409);
  expect((await t.get(path, app)).statusCode).toBe(401);
  const worker = t.worker();
  await worker.run(t.deliveryKey(own.id, event.id));
  expect(t.calls).toHaveLength(0);
  await worker.run(t.deliveryKey(customer.id, event.id));
  expect(t.calls).toHaveLength(1);
  expect((await t.get(deliveries + '/' + list.data[0].id)).json().state).toBe('cancelled');
});

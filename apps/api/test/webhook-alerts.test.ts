import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryKV, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { keys, partition, tenantScope } from '../src/repo/index.js';
import { alertRunner, type AlertPorts } from '../src/repo/webhook-alerts.js';
import { harness, NOW } from './support/companies.js';

const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const url = '/v1/webhook_notifications';
const hooks = '/v1/webhook_endpoints';
const target = 'verified@example.invalid';
const yes = { enabled: true, locale: 'it', version: 0 };
const no = { enabled: false, locale: 'it', version: 1 };

async function setup(store?: KeyValueStore) {
  let ms = NOW.getTime();
  const clock = () => ms;
  const kv = store ?? new MemoryKV({ clock });
  const build = (available: boolean) => {
    const h = harness(kv, { webhookAlerts: available, now: () => new Date(ms), webhooks: {
      resolve: async () => ['93.184.216.34'], vault: { seal: async () => randomUUID(), open: async () => { throw new Error('No dispatch'); } },
    } });
    apps.push(h.app);
    return h;
  };
  const h = build(true);
  const company = await h.create('owner');
  const scope = tenantScope({ account: company.account, company: company.id, mode: 'test' });
  const key = keys.webhookAlerts(scope, 'owner');
  const member = keys.companyMember(scope, 'owner');
  const as = (sub = 'owner', mode = 'test') => h.as(sub, { 'openfatture-company': company.id, 'openfatture-mode': mode });
  const read = (headers = as()) => h.call({ url, headers });
  const write = (payload: object, headers = as()) => h.call({ url, method: 'POST', payload, headers });
  const enable = async () => {
    const r = await write(yes);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ version: 1, enabled: true });
  };
  const hook = async () => {
    const r = await h.call({ url: hooks, method: 'POST', headers: as(),
      payload: { url: 'https://hooks.example.com/' + randomUUID(), enabled_events: ['invoice.delivered'] } });
    expect(r.statusCode, r.body).toBe(201);
    return keys.entity(scope, 'WE', r.json().id);
  };
  const disable = async (reason = 'failed') => {
    const item = await hook();
    await kv.update(item, { set: { status: 'disabled', disabled_incident: randomUUID(), disabled_reason: reason }, add: { version: 1 } });
    return item;
  };
  const verified = vi.fn(async (_subject: string): Promise<string | undefined> => target);
  const send = vi.fn(async (_email: string, _locale: 'it' | 'en') => true);
  const runner = (ports: Partial<AlertPorts> = {}) => alertRunner({ kv, clock, verified, send, ...ports });
  return { h, kv, build, company, scope, key, member, as, read, write, enable, hook, disable, verified, send, runner,
    advance: (minutes: number) => { ms += minutes * 60_000; } };
}

it('requires a current owner session and verified mailbox to enable, never stores or returns an address', async () => {
  const t = await setup();
  const first = await t.read();
  expect(first.headers['cache-control']).toBe('private, no-store');
  expect(first.json()).toMatchObject({ enabled: false, available: true, livemode: false, version: 0, last_result: null });
  await t.h.join(t.company, 'operator', 'admin');
  await t.h.join(t.company, 'unverified', 'owner');
  for (const sub of ['operator', t.h.key({ account: t.company.account, company: t.company.id }, 'test', ['webhooks:write'])]) {
    expect((await t.read(t.as(sub))).statusCode).toBe(403);
    expect((await t.write(yes, t.as(sub))).statusCode).toBe(403);
  }
  expect((await t.read(t.as('stranger'))).statusCode).toBe(404);
  expect((await t.write(yes, t.as('unverified'))).json()).toMatchObject({ code: 'verified_email_required' });
  expect((await t.write({ ...yes, email: target })).statusCode).toBeGreaterThanOrEqual(400);
  const results = await Promise.all([t.write(yes), t.write(yes)]);
  expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
  expect((await t.read(t.as('unverified'))).json()).toMatchObject({ version: 0 });
  expect((await t.read(t.as('owner', 'live'))).json()).toMatchObject({ enabled: false, livemode: true, version: 0 });
  expect((await t.read()).body).not.toMatch(/subject|revision|email|@|seen|grant|gsi/);
  expect(JSON.stringify(await t.kv.get(t.key))).not.toContain('@');
  const events = await t.kv.query({ pk: partition(t.scope), sk: { prefix: 'EVT#' } });
  expect(events.items.filter(item => item.type === 'webhook_notification.updated')).toHaveLength(1);
});

it('permits opt-out with the deployment off and drops the queue entry', async () => {
  const t = await setup();
  const off = t.build(false);
  const write = (payload: object) => off.call({ method: 'POST', headers: t.as(), url, payload });
  expect((await write(yes)).json()).toMatchObject({ code: 'webhook_alerts_unavailable' });
  await t.enable();
  expect((await off.call({ url, headers: t.as() })).json()).toMatchObject({ enabled: true, available: false });
  expect((await write(no)).json()).toMatchObject({ enabled: false, version: 2 });
  expect(await t.kv.get(t.key)).not.toHaveProperty('gsi2pk');
  expect(await t.runner().process(t.key)).toBe('stale');
  expect((await t.write(yes)).statusCode).toBe(409);
});

async function compete(store?: KeyValueStore) {
  const t = await setup(store);
  const one = await t.disable('gone');
  await t.disable('grant_revoked');
  await t.enable();
  const results = await Promise.all([t.runner().process(t.key), t.runner().process(t.key)]);
  expect(results.sort()).toEqual(['accepted', 'stale']);
  expect(t.send.mock.calls).toEqual([[target, 'it']]);
  expect(t.verified).toHaveBeenCalledWith('owner');
  expect((await t.read()).json()).toMatchObject({ last_result: 'accepted', last_attempted_at: NOW.toISOString(), version: 1 });
  expect(await t.runner().process(t.key)).toBe('stale');
  await t.kv.update(one, { set: { description: 'same incident' }, add: { version: 1 } });
  t.advance(61);
  expect(await t.runner().sweep()).toMatchObject({ quiet: 1, failed: 0 });
  // Repaired then disabled between checks, even within the same timestamp.
  await t.kv.update(one, { set: { disabled_incident: randomUUID() }, add: { version: 2 } });
  t.advance(16);
  expect(await t.runner().sweep()).toMatchObject({ accepted: 1, failed: 0 });
  expect(t.send).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(await t.kv.get(t.key))).not.toContain('@');
}

it('coalesces multiple incidents and only one concurrent worker can send', () => compete());
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(endpoint)('fences membership, incidents and consent atomically on DynamoDB Local', async () => {
  const ledger = await createLocalLedger(endpoint!);
  try { await compete(new DynamoKV({ client: ledger.client, table: ledger.table, clock: () => NOW.getTime() })); }
  finally { await ledger.drop(); }
}, 30_000);

for (const change of ['opt-out', 'demotion', 'rejoin', 'repair', 'company', 'language'] as const) {
  it('blocks an obsolete reservation when the mailbox lookup races with ' + change, async () => {
    const t = await setup();
    await t.enable();
    const hook = await t.disable();
    const verified = async () => {
      switch (change) {
        case 'opt-out': expect((await t.write(no)).statusCode).toBe(200); break;
        case 'demotion': await t.kv.update(t.member, { set: { role: 'admin' } }); break;
        case 'rejoin': await t.kv.update(t.member, { set: { created: new Date(NOW.getTime() + 1).toISOString() } }); break;
        case 'repair': await t.kv.update(hook, { set: { status: 'enabled', disabled_reason: null }, add: { version: 1 } }); break;
        case 'company': await t.kv.update(keys.company(t.scope), { add: { version: 1 } }); break;
        case 'language': expect((await t.write({ ...yes, version: 1, locale: 'en' })).statusCode).toBe(200); break;
      }
      return target;
    };
    expect(await t.runner({ verified }).process(t.key)).toBe('stale');
    expect(t.send).not.toHaveBeenCalled();
    if (change === 'language') {
      expect(await t.runner().process(t.key)).toBe('accepted');
      expect(t.send.mock.calls).toEqual([[target, 'en']]);
    } else if (change === 'rejoin' || change === 'demotion') {
      expect(await t.runner().process(t.key)).toBe('retired');
      expect(await t.kv.get(t.key)).not.toHaveProperty('gsi2pk');
      expect(t.verified).not.toHaveBeenCalled();
      if (change === 'rejoin') {
        expect((await t.read()).json()).toMatchObject({ version: 1, renewal_required: true, enabled: false, last_result: null });
        expect((await t.write({ ...yes, version: 1 })).json()).toMatchObject({ enabled: true, version: 2, renewal_required: false });
      }
    }
  });
}

it('does no identity lookups for active or manually paused hooks, retries only pre-send identity failures', async () => {
  const t = await setup();
  await t.enable();
  await t.hook();
  const second = await t.hook();
  await t.kv.update(second, { set: { status: 'paused' } });
  expect(await t.runner().sweep()).toMatchObject({ quiet: 1 });
  expect(t.verified).not.toHaveBeenCalled();
  await t.disable();
  t.verified.mockRejectedValueOnce(new Error('private identity error')).mockResolvedValueOnce(undefined);
  t.advance(16);
  expect(await t.runner().sweep()).toMatchObject({ failed: 1 });
  expect(await t.runner().process(t.key)).toBe('stale');
  t.advance(16);
  expect(await t.runner().sweep()).toMatchObject({ pending: 1 });
  expect((await t.read()).json()).toMatchObject({ verification_pending: true, last_attempted_at: null, last_result: null });
  expect(t.send).not.toHaveBeenCalled();
  t.advance(16);
  expect(await t.runner().sweep()).toMatchObject({ accepted: 1 });
  expect((await t.read()).json()).toMatchObject({ verification_pending: false, last_result: 'accepted' });
  expect(JSON.stringify(await t.kv.get(t.key))).not.toMatch(/@|private identity error/);
});

it('does not retry an uncertain provider acceptance, including after switching off then back on', async () => {
  const t = await setup();
  await t.enable();
  await t.disable();
  t.send.mockRejectedValueOnce(new Error('private provider error'));
  expect(await t.runner().process(t.key)).toBe('unconfirmed');
  expect((await t.read()).json()).toMatchObject({ last_result: 'unconfirmed' });
  expect((await t.write(no)).statusCode).toBe(200);
  expect((await t.write({ ...yes, version: 2 })).statusCode).toBe(200);
  t.advance(61);
  expect(await t.runner().process(t.key)).toBe('quiet');
  expect(t.send).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(await t.kv.get(t.key))).not.toMatch(/@|private provider error/);
});

it('does not restore a preference disabled during the outbound request', async () => {
  const t = await setup();
  await t.enable();
  await t.disable();
  const send = async () => {
    expect((await t.write(no)).statusCode).toBe(200);
    return true;
  };
  expect(await t.runner({ send }).process(t.key)).toBe('accepted');
  expect((await t.read()).json()).toMatchObject({ last_result: 'unconfirmed', enabled: false, version: 2 });
  expect(await t.kv.get(t.key)).not.toHaveProperty('gsi2pk');
});

it('rejects projected keys from other record types and substituted subjects without looking up an identity', async () => {
  const t = await setup();
  await t.enable();
  await t.disable();
  await expect(t.runner().process(t.member)).rejects.toThrow('Invalid alert key');
  const forged = keys.webhookAlerts(t.scope, 'other');
  await t.kv.put({ ...(await t.kv.get(t.key))!, ...forged });
  await expect(t.runner().process(forged)).rejects.toThrow('Invalid webhook notification preference');
  expect(await t.runner().sweep(() => true)).toMatchObject({ stopped: true });
  expect(t.verified).not.toHaveBeenCalled();
  expect(t.send).not.toHaveBeenCalled();
});

it('checks only the correct business, mode and owner and respects the interval between messages', async () => {
  const t = await setup();
  await t.enable();
  await t.h.join(t.company, 'alternate', 'owner');
  await t.write({ ...yes, locale: 'en' }, t.as('alternate', 'live'));
  await t.disable();
  expect(await t.runner().sweep()).toMatchObject({ accepted: 1, quiet: 1 });
  expect(t.verified.mock.calls).toEqual([['owner']]);
  await t.disable();
  t.advance(16);
  expect(await t.runner().sweep()).toMatchObject({ accepted: 0 });
  t.advance(45);
  expect(await t.runner().sweep()).toMatchObject({ accepted: 1 });
  expect(t.verified.mock.calls).toEqual([['owner'], ['owner']]);
});

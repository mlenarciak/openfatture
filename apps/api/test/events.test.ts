import { marshall } from '@aws-sdk/util-dynamodb';
import type { DynamoDBRecord } from 'aws-lambda';
import { afterAll, describe, expect, it } from 'vitest';
import { InvalidRequestError, MemoryKV, when, type Item, type Key, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { createPresetProfile } from '@openfatture/domain/presets';
import { route, type RouterDeps } from '../src/handlers/stream-router.js';
import { archiveKey, s3Archive, scheduledTime, tick, type ArchiveObject, type SchedulerDeps } from '../src/handlers/scheduler.js';
import {
  accountItem, auditBufferPartition, companyItem, gsi2, InvalidKeyError, keys, MalformedOutboxItem, messageKey, Outbox, outboxItem, profileItem, Repository, shardOf, stampOf,
  tenantScope, type QueueMessage, type TenantScope,
} from '../src/repo/index.js';
import { ulid } from '../src/v1/context.js';

// PR-21 acceptance (plan §8.2, §4.4, §4.9): one dispatch per outbox item however often it is seen, the sweep for what
// the router never saw, the fast path of jobs and deliveries, poison records, and the daily audit archive. Every suite
// runs on MemoryKV and, when OPENFATTURE_DYNAMODB_ENDPOINT is set (always in CI), on DynamoDB Local.
const T0 = Date.UTC(2026, 11, 7, 9);
const MINUTE = 60_000;
/** The sweep and archive tests scan and query a shared DynamoDB Local table: room for a loaded CI runner. */
const SLOW_TEST_MS = 30_000;
let seed = 0;
const id = (prefix: string) => { seed++; return `${prefix}_${ulid(T0 + seed, new Uint8Array(10).fill(seed % 256))}`; };
const actor = { type: 'user', subject: 'synthetic-user-1' } as const;
const timestamps = { created: '2026-12-07T09:00:00.000Z', updated: '2026-12-07T09:00:00.000Z', version: 1 };

const clock = { now: T0 };
// A fresh store per setup: the audit buffers and the archive cursor are global items, shared by a whole table.
const backends: Array<[string, () => Promise<KeyValueStore>]> = [['MemoryKV', async () => new MemoryKV({ clock: () => clock.now })]];
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(process.env.CI === 'true')('runs on DynamoDB Local in CI', () => expect(endpoint).toBeTruthy());
const tables: Array<Awaited<ReturnType<typeof createLocalLedger>>> = [];
if (endpoint) backends.push(['DynamoKV (DynamoDB Local)', async () => {
  const ledger = await createLocalLedger(endpoint);
  tables.push(ledger);
  return new DynamoKV({ table: ledger.table, client: ledger.client, clock: () => clock.now });
}]);
afterAll(async () => { for (const ledger of tables) await ledger.drop(); });

/** A Lambda stream record of an item's insert, as DynamoDB Streams delivers it with `NEW_IMAGE`. */
let sequence = 100;
export const insert = (item: Item): DynamoDBRecord => ({
  eventID: `event-${++sequence}`, eventName: 'INSERT', eventSource: 'aws:dynamodb',
  dynamodb: { Keys: marshall({ pk: item.pk, sk: item.sk }) as never, NewImage: marshall(item, { removeUndefinedValues: true }) as never, SequenceNumber: String(sequence), StreamViewType: 'NEW_IMAGE' },
});

async function setup(store: () => Promise<KeyValueStore>, subscribers?: (scope: TenantScope) => Promise<readonly string[]>) {
  clock.now = T0;
  const kv = await store();
  const repository = new Repository(kv, { clock: () => clock.now });
  const outbox = new Outbox(kv, { clock: () => clock.now, ...(subscribers ? { subscribers } : {}) });
  const sent: QueueMessage[] = [];
  const logs: Array<Record<string, unknown>> = [];
  const deps: RouterDeps = { outbox, send: async message => { sent.push(message); }, log: entry => logs.push(entry) };
  const scope = tenantScope({ account: id('acct'), company: id('cmp'), mode: 'test' });
  const absent = { when: when.itemAbsent };
  const company = await repository.unitOfWork(scope, actor, { administer: 'account' })
    .put(accountItem(scope, { object: 'account', id: scope.account, name: 'Studio Sintetico', kind: 'standard', ...timestamps }), absent)
    .put(companyItem(scope, { object: 'company', id: scope.company, account: scope.account, display_name: 'Sintetica', sandbox_only: false, live_status: 'inactive', vat_verification: { state: 'unverified' }, ...timestamps }), absent)
    .put(profileItem(scope, { object: 'fiscal_profile', company: scope.company, livemode: false, profile: createPresetProfile('forfettario_professional'), updated: timestamps.updated, version: 1 }), absent)
    .commit({ event: { type: 'company.created', object: { object: 'company', id: scope.company } }, audit: { action: 'company.create', target: scope.company } });
  /** One customer created in its own unit: its event, audit record and customer item. */
  const customer = async () => {
    const customerId = id('cus');
    const item = { ...keys.entity(scope, 'CUS', customerId), tenant: stampOf(scope), object: 'customer', id: customerId, name: 'Cliente Sintetico' };
    const written = await repository.unitOfWork(scope, actor).put(item, absent).commit({ event: { type: 'customer.created', object: { object: 'customer', id: customerId } }, audit: { action: 'customer.create', target: customerId } });
    return { ...written, customer: item };
  };
  const eventItem = async (eventId: string) => (await kv.get(keys.entity(scope, 'EVT', eventId)))!;
  const auditItem = async (auditId: string) => (await kv.get(keys.entity(scope, 'AUD', auditId)))!;
  const buffer = async (day: string) => (await kv.query({ pk: auditBufferPartition(day), limit: 1000 })).items;
  return { kv, repository, outbox, sent, logs, deps, scope, company, customer, eventItem, auditItem, buffer };
}

describe.each(backends)('events core on %s', (_name, store) => {
  it('a unit of work queues its event and audit record in UNDISP#, and refuses unknown types and business UNDISP# writes', async () => {
    const { repository, scope, company, eventItem, auditItem } = await setup(store);
    const event = await eventItem(company.event), audit = await auditItem(company.audit);
    for (const item of [event, audit]) {
      expect(item.gsi2pk).toBe(`UNDISP#${shardOf(item)}`);
      expect(item.gsi2sk).toBe(`2026-12-07T09:00:00.000Z#${item.pk}#${item.sk}`);
      expect(item.dispatched_at).toBeUndefined();
    }
    expect(typeof event.ttl).toBe('number');
    expect(audit.ttl).toBeUndefined();
    const unit = () => repository.unitOfWork(scope, actor).put({ ...keys.entity(scope, 'CUS', id('cus')), tenant: stampOf(scope), object: 'customer' });
    await expect(unit().commit({ event: { type: 'invoice.exploded' as never, object: {} }, audit: { action: 'x', target: 'y' } })).rejects.toThrow(InvalidRequestError);
    // Audit details stay small, so the record's archive line always fits an item.
    await expect(unit().commit({ event: { type: 'customer.created', object: {} }, audit: { action: 'x', target: 'y', details: { note: 'x'.repeat(16 * 1024) } } })).rejects.toThrow(/at most 16384 bytes/);
    await expect(unit().commit({ event: { type: 'customer.created', object: {} }, audit: { action: 'x', target: '"'.repeat(9000) } })).rejects.toThrow(/at most 16384 bytes/);
    const customer = keys.entity(scope, 'CUS', id('cus'));
    expect(() => repository.unitOfWork(scope, actor).put({ ...customer, tenant: stampOf(scope), gsi2pk: 'UNDISP#0', gsi2sk: `2026-12-07T09:00:00.000Z#${customer.pk}#${customer.sk}` })).toThrow(InvalidKeyError);
  });

  it('the router dispatches an event and an audit record exactly once, and buffers the audit line for the day', async () => {
    const { deps, logs, scope, company, customer, eventItem, auditItem, buffer } = await setup(store);
    const second = await customer();
    clock.now = T0 + 5_000;
    const records = [insert(await eventItem(company.event)), insert(await auditItem(company.audit)), insert(second.customer), insert(await eventItem(second.event)), insert(await auditItem(second.audit))];
    expect(await route(deps, records)).toEqual({ dispatched: 4, already: 0, queued: 0, deferred: 0, ignored: 1 });
    expect(logs.find(entry => entry.msg === 'router.unexpected_record')).toEqual({ level: 'error', msg: 'router.unexpected_record', eventName: 'INSERT', eventID: records[2]!.eventID, sequence: records[2]!.dynamodb!.SequenceNumber });
    for (const item of [await eventItem(company.event), await auditItem(company.audit)]) {
      expect(item.dispatched_at).toBe('2026-12-07T09:00:05.000Z');
      expect(item.gsi2pk).toBeUndefined();
      expect(item.gsi2sk).toBeUndefined();
    }
    const lines = (await buffer('2026-12-07')).map(item => JSON.parse(item.line as string));
    expect(lines).toHaveLength(2);
    expect(lines.find(line => line.id === company.audit)).toEqual({ object: 'audit_record', id: company.audit, at: '2026-12-07T09:00:00.000Z', account: scope.account, company: scope.company, livemode: false, action: 'company.create', target: scope.company, actor });
    // A retried batch (bisection, a retry after a timeout) or the sweep changes nothing more.
    clock.now = T0 + 9_000;
    expect(await route(deps, records)).toMatchObject({ dispatched: 0, already: 4 });
    expect(await buffer('2026-12-07')).toHaveLength(2);
    expect((await eventItem(company.event)).dispatched_at).toBe('2026-12-07T09:00:05.000Z');
  });

  it('fans an event out to one pending DLV# per subscribed endpoint, whose inserts take the WebhookDeliveries fast path', async () => {
    const endpoints = [id('we'), id('we')];
    const { kv, deps, sent, scope, company, eventItem } = await setup(store, async () => [...endpoints, endpoints[0]!]);
    await route(deps, [insert(await eventItem(company.event))]);
    const deliveries = await Promise.all(endpoints.map(endpoint => kv.get(keys.delivery(scope, endpoint, company.event))));
    expect(deliveries.map(item => [item!.state, item!.attempt, item!.event_type, item!.next_attempt_at, item!.tenant])).toEqual(endpoints.map(() => ['pending', 0, 'company.created', '2026-12-07T09:00:00.000Z', stampOf(scope)]));
    expect(deliveries[0]!.ttl).toBe(Math.floor(T0 / 1000) + 30 * 86_400);
    // Due in AP17 too, so the DUE# sweep (PR-35) sends a delivery whose fast-path message is lost.
    expect(deliveries[0]).toMatchObject(gsi2('DUE', shardOf(deliveries[0]!), '2026-12-07T09:00:00.000Z', deliveries[0]!));
    expect(await route(deps, deliveries.map(item => insert(item!)))).toMatchObject({ queued: 2 });
    expect(sent.map(message => [message.queue, message.delaySeconds, messageKey(message.body)])).toEqual(deliveries.map(item => ['deliveries', 0, { kind: 'delivery', key: { pk: item!.pk, sk: item!.sk } }]));
    // A delivery that exists already (a redelivery) is kept, and the event is still marked.
    const { kv: kv2, deps: deps2, scope: scope2, customer } = await setup(store, async () => endpoints);
    const later = await customer();
    await kv2.put({ ...keys.delivery(scope2, endpoints[1]!, later.event), tenant: stampOf(scope2), state: 'delivered' });
    const event = (await kv2.get(keys.entity(scope2, 'EVT', later.event)))!;
    expect(await route(deps2, [insert(event)])).toMatchObject({ dispatched: 1 });
    expect((await kv2.get(keys.delivery(scope2, endpoints[1]!, later.event)))!.state).toBe('delivered');
    expect((await kv2.get(keys.delivery(scope2, endpoints[0]!, later.event)))!.state).toBe('pending');
  });

  it('sends a JOB# insert to the Outbox, delayed up to 15 minutes; later work waits for the DUE# sweep (PR-35)', async () => {
    const { outbox, scope } = await setup(store);
    const job = (next?: string) => outboxItem({ ...keys.job(scope, 'send', id('job')), tenant: stampOf(scope), state: 'queued', ...(next ? { next_attempt_at: next } : {}) })!;
    expect(outbox.message(job())).toMatchObject({ queue: 'outbox', delaySeconds: 0 });
    expect(outbox.message(job('2026-12-07T09:01:30.500Z'))!.delaySeconds).toBe(91);
    expect(outbox.message(job('2026-12-07T09:15:00.000Z'))!.delaySeconds).toBe(900);
    expect(outbox.message(job('2026-12-07T09:15:01.000Z'))).toBeUndefined();
    expect(outbox.message(job('2026-12-07T08:00:00.000Z'))!.delaySeconds).toBe(0);
    const message = outbox.message(job())!;
    expect(messageKey(message.body)).toMatchObject({ kind: 'job' });
    for (const forged of ['{', '{"kind":"job","pk":"CMP#x","sk":"JOB#a#b"}', JSON.stringify({ ...JSON.parse(message.body), kind: 'delivery' }), JSON.stringify({ ...JSON.parse(message.body), extra: 1 })]) expect(messageKey(forged)).toBeUndefined();
  });

  it('a malformed outbox item fails the batch at that record (a poison record for StreamFailures); bisection isolates it', async () => {
    const { deps, company, customer, eventItem, auditItem } = await setup(store);
    const second = await customer();
    const good = [insert(await eventItem(company.event)), insert(await auditItem(company.audit)), insert(await eventItem(second.event)), insert(await auditItem(second.audit))];
    // The same event with another mode's stamp: no unit of work writes that.
    const forged = await eventItem(second.event);
    const poison = insert({ ...forged, tenant: { ...(forged.tenant as object), mode: 'live' } });
    await expect(route(deps, [good[0]!, poison, good[2]!])).rejects.toThrow(MalformedOutboxItem);
    // Lambda's mapping (bisectBatchOnFunctionError, maximumRetryAttempts 10): a failing batch is split in two and
    // each half retried, until the failing record is alone; it then goes to the on-failure destination.
    const failures: DynamoDBRecord[] = [];
    const invoke = async (batch: DynamoDBRecord[], retries = 0): Promise<void> => {
      try { await route(deps, batch); } catch {
        if (batch.length > 1) { const half = Math.ceil(batch.length / 2); await invoke(batch.slice(0, half)); await invoke(batch.slice(half)); return; }
        if (retries < 10) return invoke(batch, retries + 1);
        failures.push(...batch);
      }
    };
    await invoke([good[0]!, good[1]!, poison, good[2]!, good[3]!]);
    expect(failures).toEqual([poison]);
    for (const item of [await eventItem(company.event), await auditItem(company.audit), await eventItem(second.event), await auditItem(second.audit)]) expect(item.dispatched_at).toBeDefined();
  });

  it('the sweep dispatches what the router never saw, only after 2 minutes, from the scan fallback or GSI2', async () => {
    for (const source of ['scan', 'gsi2'] as const) {
      const { kv, deps, outbox, scope, customer, eventItem } = await setup(store);
      const second = await customer();
      // A stray item in UNDISP# (only the unit writes the queue, so this cannot happen through it) is skipped.
      const stray = { ...keys.entity(scope, 'CUS', id('cus')), tenant: stampOf(scope), object: 'customer' };
      await kv.put({ ...stray, gsi2pk: 'UNDISP#0', gsi2sk: `2026-12-07T08:00:00.000Z#${stray.pk}#${stray.sk}` });
      const logs: Array<Record<string, unknown>> = [];
      const scheduler: SchedulerDeps = { outbox, source, archive: async () => undefined, clock: () => clock.now, log: entry => logs.push(entry) };
      clock.now = T0 + MINUTE + 59_000;
      expect((await tick(scheduler, { scheduled: '2026-12-07T09:01:00Z' })).sweep).toBeUndefined(); // not a sweep minute
      expect((await tick(scheduler, { scheduled: '2026-12-07T09:00:00Z' })).sweep).toEqual({ seen: 1, dispatched: 0, already: 0, skipped: 1, failed: 0, truncated: false }); // younger than 2 minutes
      clock.now = T0 + 2 * MINUTE + 1;
      // Too close to the Lambda timeout: the sweep reads nothing and says so.
      expect((await tick({ ...scheduler, remaining: () => 9_000 }, { scheduled: '2026-12-07T09:05:00Z' })).sweep).toEqual({ seen: 0, dispatched: 0, already: 0, skipped: 0, failed: 0, truncated: true });
      // Two units: two events and two audit records.
      expect((await tick(scheduler, { scheduled: '2026-12-07T09:05:00Z' })).sweep).toEqual({ seen: 5, dispatched: 4, already: 0, skipped: 1, failed: 0, truncated: false });
      expect(logs.some(entry => entry.msg === 'sweep.skipped' && JSON.stringify(entry.key) === JSON.stringify([stray.pk, stray.sk]))).toBe(true);
      expect((await eventItem(second.event)).dispatched_at).toBe('2026-12-07T09:02:00.001Z');
      expect((await tick(scheduler, { scheduled: '2026-12-07T09:10:00Z' })).sweep).toMatchObject({ seen: 1, dispatched: 0 });
      // The router, late, finds them dispatched.
      expect(await route(deps, [insert(await eventItem(second.event))])).toMatchObject({ already: 1 });
    }
  }, SLOW_TEST_MS);

  it('a scan sweep that stops saves its page, the next resumes there, and one that reaches the end starts over', async () => {
    const { kv, outbox, customer } = await setup(store);
    await customer();
    const read = async (stopAfter = Infinity) => {
      const seen: string[] = [];
      for await (const item of outbox.undispatched('2027-01-01T00:00:00.000Z', 'scan', { limit: 1 })) { seen.push(`${item.pk} ${item.sk}`); if (seen.length >= stopAfter) break; }
      return seen;
    };
    const all = await read();
    expect(all.length).toBeGreaterThanOrEqual(4);
    expect((await kv.get(keys.sweepCursor()))?.after_pk).toBeUndefined();
    expect(await read(3)).toEqual(all.slice(0, 3));
    expect(await kv.get(keys.sweepCursor())).toMatchObject({ after_pk: expect.any(String), after_sk: expect.any(String) });
    expect(await read()).toEqual(all.slice(2));
    expect((await kv.get(keys.sweepCursor()))?.after_pk).toBeUndefined();
    expect(await read()).toEqual(all);
    // A cursor that cannot be saved never hides why the scan failed.
    const failing = { get: (key: Key) => kv.get(key), scan: async () => { throw new Error('scan failed') }, put: async () => { throw new Error('put failed') } } as unknown as KeyValueStore;
    await expect((async () => { for await (const item of new Outbox(failing).undispatched('2027-01-01T00:00:00.000Z', 'scan')) void item; })()).rejects.toThrow('scan failed');
  }, SLOW_TEST_MS);

  it('archives each closed UTC day once, in governance mode for 11 years, and resumes after a failure', async () => {
    const { deps, outbox, company, customer, eventItem, auditItem, buffer } = await setup(store);
    const second = await customer();
    const archived: ArchiveObject[] = [];
    let failing = false;
    const scheduler: SchedulerDeps = { outbox, source: 'scan', clock: () => clock.now, log: () => undefined, archive: async object => { if (failing) throw new Error('S3 down'); archived.push(object); } };
    clock.now = T0 + 1_000;
    await route(deps, [insert(await auditItem(company.audit)), insert(await auditItem(second.audit)), insert(await eventItem(company.event))]);
    expect(await buffer('2026-12-07')).toHaveLength(2);
    expect(await outbox.archivedThrough()).toBeUndefined();
    // Without a cursor, archiving starts with the oldest complete buffer (89 days back, the TTL has begun on the 90th),
    // 31 days a run; a day without records leaves no object.
    clock.now = Date.UTC(2026, 11, 7, 23, 59);
    const first = (await tick(scheduler, { scheduled: '2026-12-07T23:59:00Z' })).archive!.days;
    expect([first.length, first[0]]).toEqual([31, { day: '2026-09-09', lines: 0 }]);
    expect((await tick(scheduler, { scheduled: '2026-12-07T23:59:00Z' })).archive!.days).toHaveLength(31);
    expect((await tick(scheduler, { scheduled: '2026-12-07T23:59:00Z' })).archive!.days.at(-1)).toEqual({ day: '2026-12-06', lines: 0 });
    expect(await outbox.archivedThrough()).toBe('2026-12-06');
    // 7 December closes ten minutes after midnight.
    clock.now = Date.UTC(2026, 11, 8, 0, 9, 59);
    await tick(scheduler, { scheduled: '2026-12-08T00:09:00Z' });
    expect(archived).toEqual([]);
    // A late audit record is buffered on the day it is mirrored: 8 December.
    const late = await customer();
    clock.now = Date.UTC(2026, 11, 8, 0, 10);
    await route(deps, [insert(await auditItem(late.audit))]);
    failing = true;
    await expect(tick(scheduler, { scheduled: '2026-12-08T00:10:00Z' })).rejects.toThrow(AggregateError);
    expect(await outbox.archivedThrough()).toBe('2026-12-06');
    failing = false;
    await tick(scheduler, { scheduled: '2026-12-08T00:11:00Z' });
    const [day] = archived;
    expect(archived).toHaveLength(1);
    expect(day!.key).toBe('audit/2026/12/2026-12-07.jsonl');
    expect(day!.body.endsWith('\n')).toBe(true);
    expect(day!.body.trimEnd().split('\n').map(line => JSON.parse(line).id).sort()).toEqual([company.audit, second.audit].sort());
    expect(day!.retainUntil.toISOString()).toBe('2037-12-08T00:10:00.000Z');
    expect(await outbox.archivedThrough()).toBe('2026-12-07');
    await tick(scheduler, { scheduled: '2026-12-08T00:12:00Z' });
    expect(archived).toHaveLength(1);
    clock.now = Date.UTC(2026, 11, 9, 0, 10);
    await tick(scheduler, { scheduled: '2026-12-09T00:10:00Z' });
    expect(archived.map(object => object.key)).toEqual(['audit/2026/12/2026-12-07.jsonl', 'audit/2026/12/2026-12-08.jsonl']);
    expect(JSON.parse(archived[1]!.body).id).toBe(late.audit);
  }, SLOW_TEST_MS);
});

describe('the scheduler payload and the archive object', () => {
  it('takes exactly {"scheduled": "<UTC instant>"}', () => {
    expect(scheduledTime({ scheduled: '2026-12-08T00:10:00Z' })).toBe(Date.UTC(2026, 11, 8, 0, 10));
    for (const payload of [undefined, {}, { scheduled: 'tomorrow' }, { scheduled: '2026-12-08T00:10:00+01:00' }, { scheduled: '2026-12-08T00:10:00Z', run: true }, ['2026-12-08T00:10:00Z']]) {
      expect(() => scheduledTime(payload), JSON.stringify(payload)).toThrow(TypeError);
    }
  });

  it('puts the JSONL in governance mode with its retain-until date and a SHA-256 checksum (the bucket policy and Object Lock require them)', async () => {
    const sent: unknown[] = [];
    const put = s3Archive({ send: async (command: { input: unknown }) => { sent.push(command.input); return {}; } } as never, 'fiscal-archive-bucket');
    await put({ key: archiveKey('2026-12-07'), body: '{"id":"aud_1"}\n', retainUntil: new Date('2037-12-08T00:10:00.000Z') });
    expect(sent).toEqual([{
      Bucket: 'fiscal-archive-bucket', Key: 'audit/2026/12/2026-12-07.jsonl', Body: '{"id":"aud_1"}\n', ContentType: 'application/x-ndjson; charset=utf-8',
      ChecksumAlgorithm: 'SHA256', ObjectLockMode: 'GOVERNANCE', ObjectLockRetainUntilDate: new Date('2037-12-08T00:10:00.000Z'),
    }]);
  });
});

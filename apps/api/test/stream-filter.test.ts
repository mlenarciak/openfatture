import { DescribeStreamCommand, DynamoDBStreamsClient, GetRecordsCommand, GetShardIteratorCommand, type _Record } from '@aws-sdk/client-dynamodb-streams';
import { marshall } from '@aws-sdk/util-dynamodb';
import type { DynamoDBRecord } from 'aws-lambda';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { when } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { createPresetProfile } from '@openfatture/domain/presets';
import { route } from '../src/handlers/stream-router.js';
import { accountItem, companyItem, keys, Outbox, profileItem, Repository, stampOf, tenantScope } from '../src/repo/index.js';
import { STREAM_ROUTER_FILTER } from '../src/repo/stream-filter.js';
import { ulid } from '../src/v1/context.js';

// PR-21 acceptance: the event-source mapping's filter (repo/stream-filter.ts, the object infra/src/events.ts deploys)
// lets only INSERTs of outbox items in a mode partition reach the router: never a TTL REMOVE, never a MODIFY such as
// the router's own dispatch mark, never another item's image. The evaluator implements the subset of Lambda's
// EventBridge pattern syntax the filter uses, and rejects any other construct so the test cannot pass vacuously.

type Matcher = string | { prefix: string } | { suffix: string };
function matches(pattern: unknown, value: unknown): boolean {
  if (Array.isArray(pattern)) {
    return pattern.some((matcher: Matcher) => {
      if (typeof matcher === 'string') return value === matcher;
      const [operator, operand, ...rest] = Object.entries(matcher).flat();
      if (rest.length || typeof operand !== 'string') throw new Error(`Unsupported matcher ${JSON.stringify(matcher)}`);
      if (operator === 'prefix') return typeof value === 'string' && value.startsWith(operand);
      if (operator === 'suffix') return typeof value === 'string' && value.endsWith(operand);
      throw new Error(`Unsupported matcher ${JSON.stringify(matcher)}`);
    });
  }
  if (!pattern || typeof pattern !== 'object') throw new Error(`Unsupported pattern ${JSON.stringify(pattern)}`);
  // Every field of the pattern must be present and match (AND); a missing field never matches.
  return !!value && typeof value === 'object' && Object.entries(pattern).every(([name, inner]) => matches(inner, (value as Record<string, unknown>)[name]));
}
/** What Lambda delivers: records the filter admits, as JSON (the SDK's attribute values have the same shape). */
const admitted = (records: readonly unknown[]) => records.filter(record => matches(STREAM_ROUTER_FILTER, JSON.parse(JSON.stringify(record))));

const T0 = Date.UTC(2026, 11, 7, 9);
const scope = tenantScope({ account: `acct_${ulid(T0, new Uint8Array(10).fill(1))}`, company: `cmp_${ulid(T0, new Uint8Array(10).fill(2))}`, mode: 'live' });
const image = (item: Record<string, unknown>) => marshall(item, { removeUndefinedValues: true });
const change = (eventName: 'INSERT' | 'MODIFY' | 'REMOVE', item: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ eventName, ...extra, dynamodb: { Keys: image({ pk: item.pk, sk: item.sk }), ...(eventName === 'REMOVE' ? {} : { NewImage: image(item) }), StreamViewType: 'NEW_IMAGE' } });

describe('the stream router filter', () => {
  const event = { ...keys.entity(scope, 'EVT', `evt_${ulid(T0)}`), tenant: stampOf(scope), object: 'event' };
  it('admits INSERTs of EVT#, AUD#, JOB# and DLV# in a mode partition, and nothing else', () => {
    const job = keys.job(scope, 'send', `job_${ulid(T0)}`), delivery = keys.delivery(scope, `we_${ulid(T0)}`, event.sk.slice(4)), audit = keys.entity(scope, 'AUD', `aud_${ulid(T0)}`);
    const test = tenantScope({ ...scope, mode: 'test' });
    const admittedRecords = [change('INSERT', event), change('INSERT', { ...audit }), change('INSERT', { ...job }), change('INSERT', { ...delivery }), change('INSERT', { ...keys.entity(test, 'EVT', `evt_${ulid(T0)}`) })];
    const refused = [
      // TTL expiry: a service REMOVE, with no new image.
      change('REMOVE', event, { userIdentity: { type: 'Service', principalId: 'dynamodb.amazonaws.com' } }),
      change('REMOVE', event),
      // The router's dispatch mark, and any other update of an outbox item.
      change('MODIFY', { ...event, dispatched_at: '2026-12-07T09:00:01.000Z' }),
      // Customer data and every other item type of the partition.
      change('INSERT', { ...keys.entity(scope, 'CUS', `cus_${ulid(T0)}`), name: 'Cliente Sintetico' }),
      change('INSERT', { ...keys.entity(scope, 'INV', `inv_${ulid(T0)}`) }),
      // Outbox prefixes outside a mode partition: the company and account partitions, a global item.
      change('INSERT', { pk: keys.company(scope).pk, sk: audit.sk }),
      change('INSERT', { pk: keys.account(scope).pk, sk: event.sk }),
      change('INSERT', { pk: keys.providerToken('aruba', 'prod', 'live').pk, sk: event.sk }),
      change('INSERT', { pk: keys.idempotency(scope, 'POST', '/v1/customers', 'k').pk, sk: event.sk }),
      // The daily audit buffer and the archive cursor, which the router itself writes.
      change('INSERT', { ...keys.auditBuffer('2026-12-07', '2026-12-07T09:00:00.000Z', audit), line: '{}' }),
      change('INSERT', { ...keys.auditArchiveCursor(), day: '2026-12-06' }),
    ];
    expect(admitted(admittedRecords)).toHaveLength(admittedRecords.length);
    expect(admitted(refused)).toEqual([]);
  });

  it('the evaluator refuses constructs the filter does not use', () => {
    expect(() => matches({ a: [{ 'anything-but': ['x'] }] }, { a: 'y' })).toThrow('Unsupported');
    expect(() => matches({ a: 'x' }, { a: 'x' })).toThrow('Unsupported');
  });
});

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(process.env.CI === 'true')('runs on DynamoDB Local in CI', () => expect(endpoint).toBeTruthy());

describe.skipIf(!endpoint)('the Ledger stream on DynamoDB Local', () => {
  let ledger: Awaited<ReturnType<typeof createLocalLedger>>;
  let streams: DynamoDBStreamsClient;
  const iterators = new Map<string, string | undefined>();
  beforeAll(async () => {
    ledger = await createLocalLedger(endpoint!, { stream: true });
    streams = new DynamoDBStreamsClient({ endpoint, region: 'eu-south-1', credentials: { accessKeyId: 'local', secretAccessKey: 'local' } });
  });
  afterAll(async () => { streams?.destroy(); await ledger?.drop(); });

  /** Every record written since the previous call, across the stream's shards. */
  async function newRecords(): Promise<_Record[]> {
    const { StreamDescription } = await streams.send(new DescribeStreamCommand({ StreamArn: ledger.streamArn }));
    const records: _Record[] = [];
    for (const shard of StreamDescription?.Shards ?? []) {
      let iterator = iterators.get(shard.ShardId!) ?? (await streams.send(new GetShardIteratorCommand({ StreamArn: ledger.streamArn, ShardId: shard.ShardId, ShardIteratorType: 'TRIM_HORIZON' }))).ShardIterator;
      for (let empty = 0; iterator && empty < 2;) {
        const page = await streams.send(new GetRecordsCommand({ ShardIterator: iterator }));
        records.push(...page.Records ?? []);
        empty = page.Records?.length ? 0 : empty + 1;
        iterator = page.NextShardIterator;
      }
      iterators.set(shard.ShardId!, iterator);
    }
    return records;
  }

  it('a unit of work produces exactly one router invocation per EVT#, and the dispatch produces none', async () => {
    const kv = new DynamoKV({ table: ledger.table, client: ledger.client, clock: () => T0 });
    const repository = new Repository(kv, { clock: () => T0 });
    const absent = { when: when.itemAbsent };
    const timestamps = { created: '2026-12-07T09:00:00.000Z', updated: '2026-12-07T09:00:00.000Z', version: 1 };
    await repository.unitOfWork(scope, { type: 'user', subject: 'synthetic-user-1' }, { administer: 'account' })
      .put(accountItem(scope, { object: 'account', id: scope.account, name: 'Studio Sintetico', kind: 'standard', ...timestamps }), absent)
      .put(companyItem(scope, { object: 'company', id: scope.company, account: scope.account, display_name: 'Sintetica', sandbox_only: false, live_status: 'inactive', vat_verification: { state: 'unverified' }, ...timestamps }), absent)
      .put(profileItem(scope, { object: 'fiscal_profile', company: scope.company, livemode: true, profile: createPresetProfile('forfettario_professional'), updated: timestamps.updated, version: 1 }), absent)
      .commit({ event: { type: 'company.created', object: { object: 'company', id: scope.company } }, audit: { action: 'company.create', target: scope.company } });
    const customer = `cus_${ulid(T0 + 1)}`;
    await repository.unitOfWork(scope, { type: 'user', subject: 'synthetic-user-1' })
      .put({ ...keys.entity(scope, 'CUS', customer), tenant: stampOf(scope), object: 'customer', id: customer, name: 'Cliente Sintetico' }, absent)
      .commit({ event: { type: 'customer.created', object: { object: 'customer', id: customer } }, audit: { action: 'customer.create', target: customer } });

    const written = await newRecords();
    expect(written.map(record => record.eventName)).toEqual(Array(written.length).fill('INSERT'));
    const first = admitted(written) as DynamoDBRecord[];
    const sortKeys = first.map(record => record.dynamodb!.Keys!.sk!.S!.slice(0, 4)).sort();
    expect(sortKeys).toEqual(['AUD#', 'AUD#', 'EVT#', 'EVT#']);
    expect(written.length).toBe(4 + 4); // account, company, profile and customer stay out

    const sent: unknown[] = [];
    expect(await route({ outbox: new Outbox(kv, { clock: () => T0 + 1_000 }), send: async message => { sent.push(message); }, log: () => undefined }, first))
      .toEqual({ dispatched: 4, already: 0, queued: 0, deferred: 0, ignored: 0 });
    // The marks are MODIFYs and the buffer lines global INSERTs: nothing reaches the router again.
    const dispatched = await newRecords();
    expect(dispatched.map(record => record.eventName).sort()).toEqual(['INSERT', 'INSERT', 'MODIFY', 'MODIFY', 'MODIFY', 'MODIFY']);
    expect(admitted(dispatched)).toEqual([]);
    // Deleting an event (as TTL eventually does) is a REMOVE without a new image.
    const event = first.find(record => record.dynamodb!.Keys!.sk!.S!.startsWith('EVT#'))!;
    await kv.delete({ pk: event.dynamodb!.Keys!.pk!.S!, sk: event.dynamodb!.Keys!.sk!.S! });
    const removed = await newRecords();
    expect(removed.map(record => record.eventName)).toEqual(['REMOVE']);
    expect(admitted(removed)).toEqual([]);
    expect(sent).toEqual([]);
  });
});

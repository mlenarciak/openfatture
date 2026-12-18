/**
 * The outbox side of the repository (plan §4.4, §4.9, ADR-0028), for the two system processes without a tenant scope:
 * the stream router and the scheduler.
 *
 * A unit of work writes its `EVT#` event and its `AUD#` audit record in the `UNDISP#` queue (keys.ts `undispatched`).
 * Dispatching one is a single transaction that does its work and marks it (`dispatched_at`, queue attributes
 * removed) on the condition that it is not marked yet, so it happens once however often the router and the sweep see
 * the item: an event gets one `DLV#` delivery per subscribed endpoint (none before PR-41), an audit record one line in
 * the buffer of the day it is mirrored (`AUDBUF#<UTC day>`), which the scheduler writes to `FiscalArchive/audit/`.
 * `JOB#` and `DLV#` inserts get the fast path to their queue; their state lives in the item (PR-35, PR-41).
 *
 * Everything here starts from an item's key, checked against the §4.5 shapes: a mode partition `CMP#<cmp>#<mode>`, an
 * outbox sort key, and a tenant stamp that names the same company and mode. Nothing else is read or written.
 */
import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { ConditionFailedError, TransactionConflictError, when, type Item, type Key, type KeyValueStore, type WriteOp } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { isEventType, type EventType } from '../events/types.js';
import { auditBufferPartition, gsi2, keys, shardOf, WORK_SHARDS } from './keys.js';
import { ACCOUNT_ID, COMPANY_ID, OBJECT_ID, stampOf, tenantScope, type Mode, type TenantScope } from './scope.js';
import { ttlFor } from './ttl.js';

export type OutboxKind = 'event' | 'audit' | 'job' | 'delivery';
/** An outbox item with the scope its key and stamp name. */
export interface OutboxRecord { readonly kind: OutboxKind; readonly scope: TenantScope; readonly item: Item }
/** An outbox key whose item is not what the unit of work writes: a bug, so the router fails on it (StreamFailures). */
export class MalformedOutboxItem extends Error { override name = 'MalformedOutboxItem'; }

const inner = (pattern: RegExp) => pattern.source.slice(1, -1);
const ID = inner(OBJECT_ID);
const MODE_PARTITION = new RegExp(`^CMP#(${inner(COMPANY_ID)})#(test|live)$`);
const SORT_KEYS: ReadonlyArray<readonly [OutboxKind, RegExp]> = [
  ['event', new RegExp(`^EVT#(evt_${ID.slice(ID.indexOf('_') + 1)})$`)],
  ['audit', new RegExp(`^AUD#(aud_${ID.slice(ID.indexOf('_') + 1)})$`)],
  ['job', new RegExp(`^JOB#[a-z][a-z0-9_]{0,31}#(${ID})$`)],
  ['delivery', new RegExp(`^DLV#(${ID})#(${ID})$`)],
];
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const instant = (value: unknown): value is string => typeof value === 'string' && ISO_INSTANT.test(value) && !Number.isNaN(Date.parse(value));
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
/** The UTC calendar day of an instant: audit buffers and archive objects are per UTC day (ADR-0028). */
export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * The outbox record an item is, or `undefined` when its key is no outbox key of a mode partition. A key that is one,
 * on an item the unit of work would not have written (another tenant's stamp, a missing type), throws.
 */
export function outboxItem(item: Item): OutboxRecord | undefined {
  const partition = typeof item?.pk === 'string' ? MODE_PARTITION.exec(item.pk) : null;
  const match = partition && typeof item.sk === 'string' ? SORT_KEYS.map(([kind, pattern]) => [kind, pattern.exec(item.sk)] as const).find(([, found]) => found) : undefined;
  if (!partition || !match) return undefined;
  const [kind, found] = match as readonly [OutboxKind, RegExpExecArray];
  const [, company, mode] = partition as unknown as [string, string, Mode];
  const malformed = (what: string): never => { throw new MalformedOutboxItem(`${kind} ${item.pk} ${item.sk}: ${what}`); };
  const stamp = record(item.tenant) ? item.tenant : malformed('no tenant stamp');
  if (Object.keys(stamp).sort().join() !== 'account,company,mode' || stamp.company !== company || stamp.mode !== mode || typeof stamp.account !== 'string' || !ACCOUNT_ID.test(stamp.account)) malformed('the stamp does not name its partition');
  if (kind === 'event' && !(item.object === 'event' && item.id === found[1] && isEventType(item.type) && instant(item.created))) malformed('not an event of the catalogue');
  if (kind === 'audit' && !(item.id === found[1] && instant(item.at) && typeof item.action === 'string' && typeof item.target === 'string' && record(item.actor))) malformed('not an audit record');
  return { kind, scope: tenantScope({ account: stamp.account as string, company, mode }), item };
}

/** The outbox record of a stream record: only an `INSERT` with its new image (the filter admits nothing else). */
export function streamOutboxRecord(change: { eventName?: string; dynamodb?: { NewImage?: Record<string, unknown> } }): OutboxRecord | undefined {
  const image = change?.eventName === 'INSERT' ? change.dynamodb?.NewImage : undefined;
  return image ? outboxItem(unmarshall(image as Record<string, AttributeValue>) as Item) : undefined;
}

/** The endpoints subscribed to an event type. No webhook endpoint exists before PR-41, which reads them here. */
export type Subscribers = (scope: TenantScope, type: EventType) => Promise<readonly string[]>;
export const noSubscribers: Subscribers = async () => [];
/** §5.4: at most 16 endpoints per company, so a fan-out fits one transaction. */
export const MAX_ENDPOINTS = 16;
/** SQS `DelaySeconds` tops out at 15 minutes; later work waits for the scheduler's `DUE#` sweep (PR-35). */
export const MAX_DELAY_SECONDS = 900;
export interface QueueMessage { readonly queue: 'outbox' | 'deliveries'; readonly body: string; readonly delaySeconds: number }
export type UndispatchedSource = 'scan' | 'gsi2';
const ATTEMPTS = 3;

export class Outbox {
  readonly #kv: KeyValueStore;
  readonly #clock: () => number;
  readonly #subscribers: Subscribers;

  constructor(kv: KeyValueStore, options: { clock?: () => number; subscribers?: Subscribers } = {}) {
    this.#kv = kv;
    this.#clock = options.clock ?? Date.now;
    this.#subscribers = options.subscribers ?? noSubscribers;
  }

  /**
   * Dispatches an event or an audit record once: `dispatched` when this call did it, `already` when it was dispatched
   * before (by the router or the sweep) or no longer exists.
   */
  async dispatch(outbox: OutboxRecord): Promise<'dispatched' | 'already'> {
    const { kind, scope, item } = outbox;
    if (kind !== 'event' && kind !== 'audit') throw new TypeError(`A ${kind} is queued, not dispatched`);
    const now = this.#clock();
    const key: Key = { pk: item.pk, sk: item.sk };
    const mark: WriteOp = { update: key, changes: { set: { dispatched_at: new Date(now).toISOString() }, remove: ['gsi2pk', 'gsi2sk'] }, when: when.and(when.itemPresent, when.notExists('dispatched_at')) };
    let work: WriteOp[];
    if (kind === 'event') {
      const endpoints = [...new Set(await this.#subscribers(scope, item.type as EventType))];
      if (endpoints.length > MAX_ENDPOINTS) throw new Error(`An event fans out to at most ${MAX_ENDPOINTS} endpoints`);
      work = endpoints.map(endpoint => ({ put: deliveryItem(scope, endpoint, item, now), when: when.itemAbsent }));
    } else {
      work = [{ put: { ...keys.auditBuffer(utcDay(now), item.at as string, key), line: auditLine(outbox), ...ttlFor('auditBuffer', now) }, when: when.itemAbsent }];
    }
    for (let attempt = 1; ; attempt++) {
      try {
        await this.#kv.transact([...work, mark]);
        return 'dispatched';
      } catch (error) {
        if (error instanceof TransactionConflictError && attempt < ATTEMPTS) { await new Promise(resolve => setTimeout(resolve, 20 * attempt)); continue; }
        if (!(error instanceof ConditionFailedError)) throw error;
        // The mark failed: dispatched before, or the item is gone (expired). Either way there is nothing left to do.
        if (error.failed.includes(work.length)) return 'already';
        // Deliveries that exist already (a redelivery, PR-41) are kept; the rest still commit with the mark. A buffer
        // line cannot exist without its mark, so for an audit record this is a bug.
        const rest = work.filter((_, index) => !error.failed.includes(index));
        if (kind === 'audit' || rest.length === work.length) throw error;
        work = rest;
      }
    }
  }

  /** The fast-path message of a `JOB#` or `DLV#` insert, or `undefined` when it is due in more than 15 minutes. */
  message(outbox: OutboxRecord): QueueMessage | undefined {
    const { kind, item } = outbox;
    if (kind !== 'job' && kind !== 'delivery') throw new TypeError(`A ${kind} is dispatched, not queued`);
    const due = instant(item.next_attempt_at) ? Date.parse(item.next_attempt_at) : this.#clock();
    const delaySeconds = Math.max(0, Math.ceil((due - this.#clock()) / 1000));
    if (delaySeconds > MAX_DELAY_SECONDS) return undefined;
    return { queue: kind === 'job' ? 'outbox' : 'deliveries', body: messageBody(kind, item), delaySeconds };
  }

  /**
   * AP19: outbox items still undispatched that entered the queue before `before` (an ISO instant), at most `limit`
   * evaluated items per page. `scan` is the fallback until GSI2 exists (PR-35 flips the source once PR-26's index is `ACTIVE`).
   * `stop` is asked before every page, so a sweep of a large table ends before its Lambda's timeout. A scan that stops
   * saves the page it was on, and the next scan starts there (its items are dispatched once anyway); a scan that reaches
   * the end starts the next one from the beginning.
   */
  async *undispatched(before: string, source: UndispatchedSource, options: { limit?: number; stop?: () => boolean } = {}): AsyncGenerator<Item> {
    if (!instant(before)) throw new TypeError('before is an ISO instant');
    const { limit = 1000, stop = () => false } = options;
    if (source === 'scan') {
      const filter = when.and(when.beginsWith('gsi2pk', 'UNDISP#'), when.lt('gsi2sk', before));
      const saved = await this.#kv.get(keys.sweepCursor());
      let after: Key | undefined = typeof saved?.after_pk === 'string' && typeof saved.after_sk === 'string' ? { pk: saved.after_pk, sk: saved.after_sk } : undefined;
      let finished = false;
      let failure: unknown;
      try {
        while (!stop()) {
          const page = await this.#kv.scan({ filter, limit, ...(after ? { after: { pk: after.pk, sk: after.sk } } : {}) });
          yield* page.items;
          if (!page.next) { finished = true; return; }
          after = { pk: String(page.next.pk), sk: String(page.next.sk) };
        }
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        // Put, never deleted: the scheduler's role writes items, it deletes none. A failed put never hides the scan's error.
        try {
          await this.#kv.put({ ...keys.sweepCursor(), ...(!finished && after ? { after_pk: after.pk, after_sk: after.sk } : {}) });
        } catch (error) {
          if (failure === undefined) throw error;
        }
      }
      return;
    }
    for (let shard = 0; shard < WORK_SHARDS; shard++) {
      for (let after: Record<string, string> | undefined; !stop();) {
        const page = await this.#kv.query({ index: 'gsi2', pk: `UNDISP#${shard}`, sk: { lt: before }, limit, ...(after ? { after } : {}) });
        for (const entry of page.items) {
          const item = await this.#kv.get({ pk: entry.pk, sk: entry.sk });
          if (item) yield item;
        }
        if (!page.next) break;
        after = page.next;
      }
    }
  }

  /** The last UTC day written to the archive, if any. */
  async archivedThrough(): Promise<string | undefined> {
    const cursor = await this.#kv.get(keys.auditArchiveCursor());
    return typeof cursor?.day === 'string' ? cursor.day : undefined;
  }

  /** The JSONL lines of one day's audit buffer, ordered by the records' time. */
  async auditLines(day: string): Promise<string[]> {
    const lines: string[] = [];
    for (let after: Record<string, string> | undefined; ;) {
      const page = await this.#kv.query({ pk: auditBufferPartition(day), limit: 1000, ...(after ? { after } : {}) });
      for (const item of page.items) if (typeof item.line === 'string') lines.push(item.line);
      if (!page.next) return lines;
      after = page.next;
    }
  }

  /** Records that `day` is archived (in `object`, or empty), if the cursor still says `previous`: else it throws. */
  async markArchived(previous: string | undefined, day: string, object: string | undefined): Promise<void> {
    await this.#kv.put({ ...keys.auditArchiveCursor(), day, ...(object ? { object } : {}), updated: new Date(this.#clock()).toISOString() },
      previous === undefined ? when.itemAbsent : when.eq('day', previous));
  }
}

/**
 * A pending delivery of an event to one endpoint (§4.4): the router's insert sends it to `WebhookDeliveries`, and it is
 * due in AP17 (`DUE#`), so the scheduler's due sweep (PR-35) sends it again if that message is lost.
 */
function deliveryItem(scope: TenantScope, endpoint: string, event: Item, now: number): Item {
  const created = new Date(now).toISOString();
  const key = keys.delivery(scope, endpoint, event.id as string);
  return {
    ...key, ...gsi2('DUE', shardOf(key), created, key), tenant: stampOf(scope), object: 'webhook_delivery', endpoint, event: event.id, event_type: event.type,
    state: 'pending', attempt: 0, next_attempt_at: created, created, ...ttlFor('delivery', now),
  };
}

/** One JSONL line of the audit archive: the record as the unit wrote it, with its company and mode, in a fixed order. */
function auditLine({ scope, item }: OutboxRecord): string {
  return JSON.stringify({
    object: 'audit_record', id: item.id, at: item.at, account: scope.account, company: scope.company, livemode: scope.mode === 'live',
    action: item.action, target: item.target, actor: item.actor, ...(item.details !== undefined ? { details: item.details } : {}),
  });
}

/** The key a queue message names, checked like a stream record's (for the PR-35 and PR-41 consumers). */
/** The body of a queue message: the kind and the key of the item, nothing else (§4.4: queues hold keys only). */
export const messageBody = (kind: 'job' | 'delivery', key: Key) => JSON.stringify({ kind, pk: key.pk, sk: key.sk });

/** Route a production job without giving the sandbox worker permission to read live partitions. */
export function isLiveJobKey(key: Key) {
  return MODE_PARTITION.exec(key.pk)?.[2] === 'live' && SORT_KEYS.some(([kind, pattern]) => kind === 'job' && pattern.test(key.sk));
}

export function messageKey(body: string): { kind: 'job' | 'delivery'; key: Key } | undefined {
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return undefined; }
  if (!record(parsed) || Object.keys(parsed).sort().join() !== 'kind,pk,sk' || typeof parsed.pk !== 'string' || typeof parsed.sk !== 'string') return undefined;
  const partition = MODE_PARTITION.test(parsed.pk);
  const kind = SORT_KEYS.find(([, pattern]) => pattern.test(parsed.sk as string))?.[0];
  return partition && (kind === 'job' || kind === 'delivery') && kind === parsed.kind ? { kind, key: { pk: parsed.pk, sk: parsed.sk } } : undefined;
}

/** The outbox of a deployment: DynamoDB (`TABLE_NAME`), which the router and the scheduler always have. */
export function outboxFromEnv(env: NodeJS.ProcessEnv = process.env): Outbox {
  if (!env.TABLE_NAME) throw new Error('TABLE_NAME is required');
  return new Outbox(new DynamoKV({ table: env.TABLE_NAME }));
}

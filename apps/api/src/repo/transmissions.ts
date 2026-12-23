/**
 * Transmissions (plan §3.8, §4.4, §4.5 AP11, AP17; PR-35): the attempt items `TX#<inv>#<n>` that `send` creates, the
 * `JOB#` items the provider worker runs, the invoice status derived from the attempts, and the worker's own reads and
 * writes (`JobStore`), which no tenant request reaches.
 *
 * - An attempt is PR-22's `TransmissionAttempt` (packages/providers), kept whole under `attempt` with a `version`
 *   that every write checks.
 * - A job holds `state`, `fence`, `lease_until`, `next_attempt_at` and, for the sandbox, the provider events not due
 *   yet on the sandbox clock (`events`). While it is not done it sits in GSI2's `DUE#` queue by `next_attempt_at`, so
 *   the scheduler's due sweep can send it again (PR-35b); the stream router sends a new job to the Outbox at once.
 * - The worker claims a job with a lease and a fence (a conditional update that raises `fence`): every later write of
 *   that run checks the fence, so a run whose lease ran out and was taken over writes nothing.
 * - The sandbox's memory of SdI (`SandboxRegistry`, PR-22) lives in the company's test partition (`SBX#`), written
 *   by the worker alone; sandbox file names and IdSdIs never reach the global `FNAME#`, `PREF#` or `SDIID#` items.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ConditionFailedError, TransactionConflictError, when, type Item, type Key, type KeyValueStore, type Page, type Value, type WriteOp } from '@openfatture/storage';
import type { DerivedTransmission, TransmissionAttempt } from '@openfatture/providers/attempts';
import type { ProviderEvent } from '@openfatture/providers/contract';
import type { HeldInvoice, SandboxAnswer, SandboxRegistry } from '@openfatture/providers/sandbox';
import type { EventType } from '../events/types.js';
import { invoiceRecordSchema, INVOICE_ID, type InvoiceRecord } from './invoices.js';
import { entityOf, fiscalProfileRecordSchema } from './entities.js';
import { gsi2, keys, partition, shardOf } from './keys.js';
import { outboxItem } from './outbox.js';
import { stampOf, type TenantScope } from './scope.js';
import { UnitOfWork, type Actor } from './unit-of-work.js';

const timestamp = z.iso.datetime();
export const JOB_ID = /^job_[0-9A-HJKMNP-TV-Z]{26}$/;
export const JOB_KINDS = ['send', 'sandbox_notification'] as const;
export type JobKind = typeof JOB_KINDS[number];
/** How long a claimed job is the claimant's: the worker's 60-second timeout and a margin. */
export const JOB_LEASE_MS = 90_000;
/** The attempts of one invoice (§3.8 shows "attempt 2 of 2"); `send` refuses another beyond it. */
export const MAX_ATTEMPTS = 50;

/** AP11: an attempt item, its `TransmissionAttempt` and the version every write checks. */
export function transmissionItem(scope: TenantScope, attempt: TransmissionAttempt, version: number): Item {
  return { ...keys.transmission(scope, attempt.invoice_id, attempt.number), tenant: stampOf(scope), object: 'transmission', version, attempt: JSON.parse(JSON.stringify(attempt)) as Value };
}
const transmissionRecordSchema = z.looseObject({ object: z.literal('transmission'), version: z.int().min(1), attempt: z.looseObject({ invoice_id: z.string().regex(INVOICE_ID), number: z.int().min(1), state: z.string() }) });
export interface StoredAttempt { readonly attempt: TransmissionAttempt; readonly version: number }
export function transmissionOf(item: Item): StoredAttempt {
  const parsed = entityOf(transmissionRecordSchema, item);
  return { attempt: parsed.attempt as unknown as TransmissionAttempt, version: parsed.version };
}
/** AP11: the attempts of an invoice, in order (`readAttempts` follows every page: an NS attempt may be 100 KB). */
export function transmissionsQuery(scope: TenantScope, invoice: string) {
  const { sk } = keys.transmission(scope, invoice, 1);
  return { pk: partition(scope), sk: { prefix: sk.slice(0, sk.lastIndexOf('#') + 1) }, limit: MAX_ATTEMPTS, consistent: true } as const;
}
/** Every item of the AP11 query, page after page (DynamoDB stops a page at 1 MB). */
export async function readAttempts(kv: Pick<KeyValueStore, 'query'>, scope: TenantScope, invoice: string): Promise<Item[]> {
  const items: Item[] = [];
  let after: Page['next'];
  do {
    const page = await kv.query({ ...transmissionsQuery(scope, invoice), ...(after ? { after } : {}) });
    items.push(...page.items);
    after = page.next;
  } while (after && items.length < MAX_ATTEMPTS + 1);
  return items;
}

/** A pending provider event, as a job keeps it until the (sandbox) clock reaches it. */
const providerEventSchema = z.looseObject({ type: z.enum(['outbound.state', 'outbound.message']), dedupe_key: z.string(), adapter: z.string(), occurred_at: z.string() });
export const jobRecordSchema = z.strictObject({
  object: z.literal('job'), id: z.string().regex(JOB_ID), kind: z.enum(JOB_KINDS), invoice: z.string().regex(INVOICE_ID), attempt: z.int().min(1),
  state: z.enum(['queued', 'done']), fence: z.int().min(0), lease_until: timestamp.optional(), next_attempt_at: timestamp,
  /** `send`: the provider events not due yet. */
  events: z.array(providerEventSchema).max(20).optional(),
  /** `sandbox_notification`: the outcome a test helper fires. */
  notification: z.strictObject({ type: z.enum(['RC', 'MC', 'NS']), errors: z.array(z.string().regex(/^\d{5}$/)).min(1).max(200).optional() }).optional(),
  reason: z.string().max(200).optional(), created: timestamp, updated: timestamp,
});
export type JobRecord = z.output<typeof jobRecordSchema>;

/** A job item: in the `DUE#` queue (AP17) by `next_attempt_at` until it is done. */
export function jobItem(scope: TenantScope, job: JobRecord): Item {
  const parsed = jobRecordSchema.parse(job);
  const key = keys.job(scope, parsed.kind, parsed.id);
  return { ...key, tenant: stampOf(scope), ...(parsed.state === 'queued' ? gsi2('DUE', shardOf(key), parsed.next_attempt_at, key) : {}), ...parsed } as Item;
}
export const jobKey = (scope: TenantScope, job: Pick<JobRecord, 'kind' | 'id'>) => keys.job(scope, job.kind, job.id);

/**
 * The invoice's transmission as its record keeps it (`sdi`, `status`, `fiscal_issuance`): `status_at` moves when the
 * status changes, `sent_at` is the first send's.
 */
export function transmissionSummary(derived: DerivedTransmission, attempts: readonly TransmissionAttempt[], prior: Pick<InvoiceRecord, 'status' | 'sdi'>, now: Date): Pick<InvoiceRecord, 'status' | 'sdi' | 'fiscal_issuance'> {
  const best = attempts.find(attempt => attempt.number === derived.best_attempt)!;
  const stamp = now.toISOString();
  const previous = prior.sdi;
  // Submitted and rejected both have no phase. A late NS must still start its own review clock.
  const same = prior.status === derived.status && previous !== undefined && previous.phase === derived.phase && previous.best_attempt === derived.best_attempt;
  const errors = derived.errors ?? [];
  return {
    status: derived.status, fiscal_issuance: derived.fiscal_issuance,
    sdi: {
      ...(derived.phase ? { phase: derived.phase } : {}), ...(derived.phase === 'queued' ? { scheduled_for: best.retry_at ?? stamp } : {}),
      best_attempt: derived.best_attempt, attempts: attempts.length, adapter: best.adapter,
      ...(best.file_name ? { file_name: best.file_name } : {}), ...(derived.sdi_id ? { sdi_id: derived.sdi_id } : {}),
      ...(derived.delivered_at ? { delivered_at: derived.delivered_at } : {}), ...(derived.available_at ? { available_at: derived.available_at } : {}),
      ...(errors.length ? { errors: errors.slice(0, 20).map(error => ({ code: error.code, origin: error.origin, ...(error.fatturapa_path ? { fatturapa_path: error.fatturapa_path.slice(0, 300) } : {}) })) } : {}),
      ...(errors.length > 20 ? { errors_truncated: true as const } : {}),
      ...(derived.issues?.length ? { issues: derived.issues.slice(0, 20).map(issue => ({ code: issue.code, message: { en: issue.message.en.slice(0, 1000), it: issue.message.it.slice(0, 1000) } })) } : {}),
      operator_alarm: derived.operator_alarm,
      ...(best.state === 'failed' && best.failure !== 'provider_rejected' ? { uncertain: true as const } : {}),
      status_at: previous && same && previous.status_at ? previous.status_at : stamp,
      sent_at: previous?.sent_at ?? stamp,
    },
  };
}

type Derived = Pick<DerivedTransmission, 'status' | 'phase'> | undefined;
/**
 * The `invoice.*` events of a sequence of derived states (§4.4, §3.8): `invoice.<status>` when the status changes,
 * and `invoice.queued` or `invoice.reconciling` when the phase becomes one of them. A send passes from no
 * transmission (or a failed one) to `submitting` and `queued`: `invoice.submitting`, then `invoice.queued`.
 */
export function transitionEvents(states: readonly Derived[]): EventType[] {
  const events: EventType[] = [];
  for (let index = 1; index < states.length; index++) {
    const [before, after] = [states[index - 1], states[index]];
    if (!after) continue;
    if (after.status !== before?.status) events.push(`invoice.${after.status}`);
    if ((after.phase === 'queued' || after.phase === 'reconciling') && after.phase !== before?.phase) events.push(`invoice.${after.phase}`);
  }
  return events;
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
/** The sandbox's SdI memory (`SBX#`, test partition): the answer to each attempt, the invoices held per number. */
const sandboxAnswerKey = (scope: TenantScope, idempotencyKey: string): Key => ({ pk: partition(scope), sk: `SBX#ANSWER#${sha256(idempotencyKey)}` });
const sandboxHeldKey = (scope: TenantScope, supplier: string, number: string): Key => ({ pk: partition(scope), sk: `SBX#HELD#${sha256(JSON.stringify([supplier, number]))}` });

/**
 * What the provider worker reads and writes (§4.4). A system process without a tenant credential: every scope comes
 * from the job item's own partition and stamp (`outboxItem`), and every business change is a unit of work of that
 * scope with the worker as its actor.
 */
export class JobStore {
  readonly #kv: KeyValueStore;
  readonly #clock: () => number;
  constructor(kv: KeyValueStore, options: { clock?: () => number } = {}) {
    this.#kv = kv;
    this.#clock = options.clock ?? Date.now;
  }

  /** The job a queue message names, with its scope; `undefined` when it is gone. A job of another shape throws. */
  async job(key: Key): Promise<{ scope: TenantScope; job: JobRecord } | undefined> {
    const item = await this.#kv.get(key);
    const record = item && outboxItem(item);
    if (!record) return undefined;
    if (record.kind !== 'job') throw new TypeError('Not a job');
    return { scope: record.scope, job: entityOf(jobRecordSchema, item) };
  }

  /**
   * Claims a job that is due and not leased: `fence` goes up by one, and the lease and the due time move to
   * `now + JOB_LEASE_MS`, so the due sweep leaves it alone meanwhile. `undefined` when another run holds it, it is
   * done, or it is not due.
   */
  async claim(scope: TenantScope, job: JobRecord, now: Date): Promise<JobRecord | undefined> {
    const key = jobKey(scope, job);
    const stamp = now.toISOString();
    const until = new Date(now.getTime() + JOB_LEASE_MS).toISOString();
    try {
      const item = await this.#kv.update(key, { set: { fence: job.fence + 1, lease_until: until, next_attempt_at: until, ...gsi2('DUE', shardOf(key), until, key), updated: stamp } },
        when.and(when.eq('fence', job.fence), when.eq('state', 'queued'), when.le('next_attempt_at', stamp), when.or(when.notExists('lease_until'), when.lt('lease_until', stamp))));
      return entityOf(jobRecordSchema, item);
    } catch (error) {
      if (error instanceof ConditionFailedError || error instanceof TransactionConflictError) return undefined;
      throw error;
    }
  }

  /** Ends a run without a business change: done, or due again at `next` (with the provider events still pending). */
  async release(scope: TenantScope, job: JobRecord, change: { next?: string; events?: readonly ProviderEvent[]; reason?: string }, now: Date): Promise<boolean> {
    const key = jobKey(scope, job);
    try {
      await this.#kv.update(key, jobRelease(key, change, now), when.eq('fence', job.fence));
      return true;
    } catch (error) {
      if (error instanceof ConditionFailedError) return false;
      throw error;
    }
  }

  async invoice(scope: TenantScope, id: string): Promise<InvoiceRecord | undefined> {
    const item = await this.#kv.get(keys.entity(scope, 'INV', id));
    return item ? entityOf(invoiceRecordSchema, item) : undefined;
  }

  /** One attempt, by its number (a single read: a waiting job checks it on every wake). */
  async attempt(scope: TenantScope, invoice: string, number: number): Promise<StoredAttempt | undefined> {
    const item = await this.#kv.get(keys.transmission(scope, invoice, number));
    return item ? transmissionOf(item) : undefined;
  }

  async attempts(scope: TenantScope, invoice: string): Promise<StoredAttempt[]> {
    return (await readAttempts(this.#kv, scope, invoice)).map(transmissionOf);
  }

  /**
   * A test helper's NS over a file the simulated SdI accepted (PR-35): SdI keeps no rejected file, so the sandbox
   * forgets it, and a corrected resend is not a duplicate (00404). Its answer becomes the NS, so a retried submit of
   * the attempt gets it too.
   */
  async sandboxReject(scope: TenantScope, idempotencyKey: string, errors: readonly unknown[]): Promise<void> {
    if (scope.mode !== 'test') throw new TypeError('The sandbox exists in test mode only');
    const key = sandboxAnswerKey(scope, idempotencyKey);
    const item = await this.#kv.get(key);
    const answer = item?.answer as { outcome?: string } | undefined;
    if (!item || !answer) return;
    const ops: WriteOp[] = [{ update: key, changes: { set: { answer: JSON.parse(JSON.stringify({ ...answer, outcome: 'NS', errors })) as Value } } }];
    if (typeof item.held === 'string') {
      const heldKey = { pk: partition(scope), sk: item.held };
      const held = await this.#kv.get(heldKey);
      const invoices = ((held?.invoices ?? []) as unknown as HeldInvoice[]).filter(entry => entry.idempotency_key !== idempotencyKey);
      if (held) ops.push({ update: heldKey, changes: { set: { invoices: JSON.parse(JSON.stringify(invoices)) as Value, version: (held.version as number) + 1 } }, when: when.eq('version', held.version as number) });
    }
    await this.#kv.transact(ops);
  }

  async profile(scope: TenantScope) {
    const item = await this.#kv.get(keys.profile(scope));
    return item ? entityOf(fiscalProfileRecordSchema, item).profile : undefined;
  }

  /** The sandbox clock's offset from real time (§2.2; 0 until a test helper advances it). */
  async clockOffset(scope: TenantScope): Promise<number> {
    const item = await this.#kv.get(keys.sandboxClock(scope));
    return typeof item?.offset_ms === 'number' ? item.offset_ms : 0;
  }

  /** Records the prepared file on the attempt before it is submitted (§4.2.1), if the run still holds the job. */
  async recordPrepared(scope: TenantScope, job: JobRecord, stored: StoredAttempt, attempt: TransmissionAttempt): Promise<StoredAttempt | undefined> {
    try {
      await this.#kv.transact([
        { put: transmissionItem(scope, attempt, stored.version + 1), when: when.eq('version', stored.version) },
        { check: jobKey(scope, job), when: when.eq('fence', job.fence) },
      ]);
      return { attempt, version: stored.version + 1 };
    } catch (error) {
      if (error instanceof ConditionFailedError || error instanceof TransactionConflictError) return undefined;
      throw error;
    }
  }

  /** A unit of work of the job's scope, the worker acting. */
  unitOfWork(scope: TenantScope, actor: Actor): UnitOfWork {
    return new UnitOfWork(this.#kv, scope, actor, { clock: this.#clock });
  }

  /** PR-22's registry of the simulated SdI, in the company's test partition. */
  sandboxRegistry(scope: TenantScope): SandboxRegistry {
    if (scope.mode !== 'test') throw new TypeError('The sandbox registry exists in test mode only');
    const kv = this.#kv;
    const own = (company: string) => { if (company !== scope.company) throw new TypeError('The sandbox registry belongs to one company'); };
    return {
      async answer(company, idempotencyKey) {
        own(company);
        const item = await kv.get(sandboxAnswerKey(scope, idempotencyKey));
        return item?.answer as unknown as SandboxAnswer | undefined;
      },
      async held(company, supplier, number) {
        own(company);
        const item = await kv.get(sandboxHeldKey(scope, supplier, number));
        return { invoices: (item?.invoices ?? []) as unknown as HeldInvoice[], version: typeof item?.version === 'number' ? item.version : 0 };
      },
      async record(company, entry) {
        own(company);
        const heldKey = entry.invoice ? sandboxHeldKey(scope, entry.invoice.supplier, entry.invoice.number) : undefined;
        const answer: Item = { ...sandboxAnswerKey(scope, entry.idempotency_key), tenant: stampOf(scope), answer: JSON.parse(JSON.stringify(entry.answer)) as Value, ...(heldKey ? { held: heldKey.sk } : {}) };
        const ops: WriteOp[] = [{ put: answer, when: when.itemAbsent }];
        if (entry.invoice && heldKey) {
          const key = heldKey;
          const held = await kv.get(key);
          const invoices = [...((held?.invoices ?? []) as unknown as HeldInvoice[]), entry.invoice];
          ops.push({ put: { ...key, tenant: stampOf(scope), invoices: JSON.parse(JSON.stringify(invoices)) as Value, version: entry.version + 1 }, when: entry.version === 0 ? when.itemAbsent : when.eq('version', entry.version) });
        }
        try {
          await kv.transact(ops);
          return true;
        } catch (error) {
          if (!(error instanceof ConditionFailedError || error instanceof TransactionConflictError)) throw error;
          // Answered already (a retried submit keeps its first answer), or another file of the number was decided first.
          return (await kv.get(answer)) !== undefined;
        }
      },
    };
  }
}

/** The job's changes at the end of a run: done (out of `DUE#`), or due again at `next`. */
export function jobRelease(key: Key, change: { next?: string; events?: readonly ProviderEvent[]; reason?: string }, now: Date) {
  const stamp = now.toISOString();
  const reason = change.reason ? { reason: change.reason.slice(0, 200) } : {};
  return change.next === undefined
    ? { set: { state: 'done', updated: stamp, ...reason }, remove: ['lease_until', 'events', 'gsi2pk', 'gsi2sk'] }
    : { set: { next_attempt_at: change.next, ...gsi2('DUE', shardOf(key), change.next, key), updated: stamp, ...reason, ...(change.events?.length ? { events: JSON.parse(JSON.stringify(change.events)) as Value } : {}) }, remove: ['lease_until', ...(change.events?.length ? [] : ['events'])] };
}

/** Acknowledgments are company/mode records alongside the original attempts, never operator decisions or jobs. */
export const transmissionAckKey = (scope: TenantScope, id: string): Key => ({
  pk: partition(scope), sk: 'TXACK#' + id,
});

export const exceptionInvoiceQuery = (scope: TenantScope, invoice?: string) => ({
  pk: partition(scope), sk: { prefix: 'INV#' + (invoice ?? '') }, order: 'desc' as const,
});

export function isTransmissionInvoice(scope: TenantScope, item: Item) {
  return typeof item.id === 'string' && INVOICE_ID.test(item.id) && item.object === 'invoice'
    && item.livemode === (scope.mode === 'live') && item.sk === keys.entity(scope, 'INV', item.id).sk && !!item.sdi;
}

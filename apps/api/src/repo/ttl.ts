/**
 * TTL helpers (plan §4.5: attribute `ttl`, epoch seconds). DynamoDB deletes an expired item up to days later, and the
 * storage port hides it from reads at once; a writer that takes over such a key uses `absentOrExpired`.
 */
import { when, type Condition, type Item, type WriteOp } from '@openfatture/storage';

export const TTL_SECONDS = {
  /** Short, explicitly requested company API diagnostics. */
  requestLog: 7 * 86_400,
  /** `IDEMP#` records (§2.2 "Idempotency"). */
  idempotency: 72 * 3600,
  /** `EVT#` items: events are readable through the API for 30 days (§4.4). */
  event: 30 * 86_400,
  /** `DLV#` webhook delivery state (§4.4). */
  delivery: 30 * 86_400,
  /** `INVITE#` invitations (§4.5). */
  invitation: 7 * 86_400,
  /**
   * `AUDBUF#` daily audit buffer lines (ADR-0028): the scheduler mirrors a day minutes after it ends; the margin covers
   * a scheduler outage, which `SchedulerErrors` and `SchedulerMissedRun` report long before.
   */
  auditBuffer: 90 * 86_400,
} as const;
export type TtlKind = keyof typeof TTL_SECONDS;

export const epochSeconds = (nowMs: number) => Math.floor(nowMs / 1000);
/** The `ttl` attribute of an item of this kind written at `nowMs`. */
export const ttlFor = (kind: TtlKind, nowMs: number) => ({ ttl: epochSeconds(nowMs) + TTL_SECONDS[kind] });
/** The key is free, or held by an item whose `ttl` has passed. */
export const absentOrExpired = (nowMs: number): Condition => when.expiredOr(when.itemAbsent, epochSeconds(nowMs));
/**
 * Takes over a key that an expired item may still hold (an idempotency record, an invitation), as a whole new item.
 * Always a put: an update would keep the expired item's other attributes and its past `ttl`.
 */
export const takeOver = (item: Item, nowMs: number): WriteOp => ({ put: item, when: absentOrExpired(nowMs) });

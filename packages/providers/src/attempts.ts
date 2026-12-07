/**
 * Transmission attempts (plan §3.8, SEC-06): each `send` creates `TX#<inv>#<n>`, a record of its own with the
 * prepared file, the provider's handle, the IdSdI, the provider state, the outcome and the notifications.
 * Everything here is a pure function of records; the core persists them.
 *
 * - The invoice status is **derived from the best attempt**, ranked delivered > not_delivered > submitted >
 *   in flight > rejected > failed. An NS on one attempt never overrides an RC or MC on another.
 * - An **NS 00404 on a resubmission** is `duplicate_of_earlier_attempt` when an earlier attempt may have
 *   reached SdI (SdI's uniqueness check ignores files it rejected): the invoice is not rejected, and the earlier
 *   attempt is looked up. The classification is computed from all attempts on every derivation, so it does not
 *   depend on the order notifications arrive in.
 * - **`reconciling`**: an `unknown` (or provider `duplicate`) submit outcome forces `reconcile()` before anything
 *   else. After **one** unsuccessful reconcile the attempt stays `reconciling` with an operator alarm, and nothing
 *   is resubmitted automatically; the operator chooses "resubmit the same bytes" or "mark failed".
 * - SdI's outcome is final for a file: once an attempt is delivered, not delivered or rejected, later events
 *   for it are ignored. SdI evidence still overrides a provider-side failure (an RC for a file marked failed wins).
 */
import type { CivilDate } from '@openfatture/domain';
import type { ArtifactRef, DeferReason, ProviderEvent, ProviderId, ProviderIssue, ProviderRef, ReconcileResult, SdiError, SdiMessageType, SubmitOutcome, UnknownReason } from './contract.js';
import { idempotencyKey } from './contract.js';

export type AttemptState = 'queued' | 'in_flight' | 'reconciling' | 'submitted' | 'delivered' | 'not_delivered' | 'rejected' | 'failed';

export interface AttemptNotification {
  readonly type: SdiMessageType;
  readonly file_name: string;
  readonly xml: ArtifactRef;
  readonly dedupe_key: string;
}

export interface TransmissionAttempt {
  readonly invoice_id: string;
  /** From 1: `TX#<invoice>#<number>`. */
  readonly number: number;
  readonly adapter: ProviderId;
  readonly idempotency_key: string;
  readonly state: AttemptState;
  /** The prepared bytes (their sha256 is in the ref); set before the first submit. */
  readonly prepared?: ArtifactRef;
  readonly file_name?: string;
  readonly ref?: ProviderRef;
  readonly sdi_id?: string;
  readonly provider_state?: string;
  /** `queued` after a deferral: not before this instant. */
  readonly retry_at?: string;
  readonly defer_reason?: DeferReason;
  readonly unknown_reason?: UnknownReason | 'provider_duplicate';
  readonly reconcile_attempts: number;
  /** Set when a reconcile found nothing: the operator decides (SEC-06). */
  readonly operator_alarm: boolean;
  /** `provider_rejected`: refused synchronously, never sent. `operator_marked_failed`: the operator's decision after reconciling. */
  readonly failure?: 'provider_rejected' | 'operator_marked_failed';
  readonly issues?: readonly ProviderIssue[];
  /** The NS errors. */
  readonly errors?: readonly SdiError[];
  readonly delivered_at?: string;
  readonly available_on?: CivilDate;
  readonly notifications: readonly AttemptNotification[];
  /** Dedupe keys of the events applied. */
  readonly applied: readonly string[];
  readonly created_at: string;
  readonly updated_at: string;
}

export function newAttempt(input: { readonly invoice_id: string; readonly number: number; readonly adapter: ProviderId; readonly now: Date }): TransmissionAttempt {
  const at = input.now.toISOString();
  return {
    invoice_id: input.invoice_id, number: input.number, adapter: input.adapter, idempotency_key: idempotencyKey(input.invoice_id, input.number),
    state: 'queued', reconcile_attempts: 0, operator_alarm: false, notifications: [], applied: [], created_at: at, updated_at: at,
  };
}

export class AttemptTransitionError extends Error {
  constructor(readonly from: AttemptState, readonly action: string) {
    super(`Cannot ${action} an attempt in state ${from}`);
    this.name = 'AttemptTransitionError';
  }
}

const touch = (attempt: TransmissionAttempt, now: Date, change: Partial<TransmissionAttempt>): TransmissionAttempt => ({ ...attempt, ...change, updated_at: now.toISOString() });

/** Applies `submit()`'s answer to a `queued` attempt. `accepted.events` are applied separately, each when due. */
export function applySubmitOutcome(attempt: TransmissionAttempt, outcome: SubmitOutcome, now: Date): TransmissionAttempt {
  if (attempt.state !== 'queued') throw new AttemptTransitionError(attempt.state, 'submit');
  switch (outcome.kind) {
    case 'accepted':
      return touch(attempt, now, { state: 'in_flight', ref: outcome.ref, provider_state: 'accepted', retry_at: undefined, defer_reason: undefined, ...(outcome.ref.file_name ? { file_name: outcome.ref.file_name } : {}) });
    case 'validated':
      throw new AttemptTransitionError(attempt.state, 'record a dry run as');
    case 'duplicate':
      return touch(attempt, now, { state: 'reconciling', unknown_reason: 'provider_duplicate', ...(outcome.existing ? { ref: outcome.existing } : {}) });
    case 'rejected':
      return touch(attempt, now, { state: 'failed', failure: 'provider_rejected', issues: outcome.issues });
    case 'deferred':
      return touch(attempt, now, { defer_reason: outcome.reason, retry_at: outcome.retry_after_ms === undefined ? undefined : new Date(now.getTime() + outcome.retry_after_ms).toISOString() });
    case 'unknown':
      return touch(attempt, now, { state: 'reconciling', unknown_reason: outcome.reason });
  }
}

/** Applies `reconcile()`'s answer. A miss keeps the attempt `reconciling` and raises the operator alarm. */
export function applyReconcile(attempt: TransmissionAttempt, result: ReconcileResult, now: Date): TransmissionAttempt {
  const lookup = attempt.state === 'failed' && attempt.failure === 'operator_marked_failed';
  if (attempt.state !== 'reconciling' && !lookup) throw new AttemptTransitionError(attempt.state, 'reconcile');
  const reconcile_attempts = attempt.reconcile_attempts + 1;
  if (result.found) return touch(attempt, now, { state: 'in_flight', ref: result.found, reconcile_attempts, operator_alarm: false, failure: undefined, ...(result.found.sdi_id ? { sdi_id: result.found.sdi_id } : {}) });
  return touch(attempt, now, { reconcile_attempts, operator_alarm: attempt.state === 'reconciling' || attempt.operator_alarm });
}

export type OperatorDecision = 'resubmit_same_bytes' | 'mark_failed';

/** The operator's choice for an attempt whose reconcile found nothing (console, SEC-06). */
export function applyOperatorDecision(attempt: TransmissionAttempt, decision: OperatorDecision, now: Date): TransmissionAttempt {
  if (attempt.state !== 'reconciling' || !attempt.operator_alarm) throw new AttemptTransitionError(attempt.state, decision);
  if (decision === 'mark_failed') return touch(attempt, now, { state: 'failed', failure: 'operator_marked_failed', operator_alarm: false });
  // The same attempt, the same bytes and the same idempotency key: a provider duplicate guard (Aruba 0034) recognises it.
  return touch(attempt, now, { state: 'queued', operator_alarm: false, reconcile_attempts: 0, unknown_reason: undefined });
}

export type NextAction = 'submit' | 'reconcile' | 'await_operator' | 'await_events' | 'none';

/** What the provider worker does next with an attempt. Never `submit` for a reconciling attempt. */
export function nextAction(attempt: TransmissionAttempt): NextAction {
  switch (attempt.state) {
    case 'queued': return 'submit';
    case 'reconciling': return attempt.reconcile_attempts === 0 ? 'reconcile' : 'await_operator';
    case 'in_flight': case 'submitted': return 'await_events';
    default: return 'none';
  }
}

const SDI_FINAL: ReadonlySet<AttemptState> = new Set(['delivered', 'not_delivered', 'rejected']);
const MESSAGE_STATE: Partial<Record<SdiMessageType, AttemptState>> = { RC: 'delivered', MC: 'not_delivered', NS: 'rejected' };

/** Applies a provider event to its attempt: deduped by key; stale or out-of-order events are ignored. */
export function applyEvent(attempt: TransmissionAttempt, event: ProviderEvent): TransmissionAttempt {
  if (attempt.applied.includes(event.dedupe_key) || SDI_FINAL.has(attempt.state)) return attempt;
  const now = new Date(event.occurred_at);
  const applied = [...attempt.applied, event.dedupe_key];
  const sdi_id = event.ref.sdi_id ?? attempt.sdi_id;
  if (event.type === 'outbound.state') {
    const from = attempt.state;
    if (event.state === 'submitted' && from !== 'submitted') return touch(attempt, now, { state: 'submitted', provider_state: event.provider_status, applied, operator_alarm: false, failure: undefined, ...(sdi_id ? { sdi_id } : {}) });
    if (event.state === 'transmission_failed' && (from === 'queued' || from === 'in_flight' || from === 'reconciling')) return touch(attempt, now, { state: 'failed', failure: 'provider_rejected', provider_state: event.provider_status, applied });
    if (event.state === 'accepted' && (from === 'queued' || from === 'reconciling')) return touch(attempt, now, { state: 'in_flight', provider_state: event.provider_status, applied, operator_alarm: false });
    return { ...attempt, applied };
  }
  const { message } = event;
  const notifications = [...attempt.notifications, { type: message.type, file_name: message.file_name, xml: message.xml, dedupe_key: event.dedupe_key }];
  const state = MESSAGE_STATE[message.type];
  if (!state) return touch(attempt, now, { notifications, applied });
  return touch(attempt, now, {
    state, notifications, applied, sdi_id: message.sdi_id, operator_alarm: false, failure: undefined,
    ...(message.errors ? { errors: message.errors } : {}), ...(message.delivered_at ? { delivered_at: message.delivered_at } : {}), ...(message.available_on ? { available_on: message.available_on } : {}),
  });
}

// ---------------------------------------------------------------------------------------------
// Classification and the derived invoice status
// ---------------------------------------------------------------------------------------------

/** An attempt that may sit in SdI's uniqueness registry: SdI holds every file it did not reject. */
const mayHaveReachedSdi = (attempt: TransmissionAttempt) =>
  attempt.state === 'in_flight' || attempt.state === 'reconciling' || attempt.state === 'submitted' || attempt.state === 'delivered' || attempt.state === 'not_delivered'
  || (attempt.state === 'failed' && attempt.failure === 'operator_marked_failed');

const RANK: Readonly<Record<AttemptState, number>> = { delivered: 7, not_delivered: 6, submitted: 5, in_flight: 4, queued: 4, reconciling: 4, rejected: 2, failed: 1 };
/** A duplicate ranks above a rejection and below anything in flight. */
const DUPLICATE_RANK = 3;

/** For an NS 00404 on a resubmission: the earlier attempt SdI found as the original, if any. */
export function duplicateOf(attempt: TransmissionAttempt, attempts: readonly TransmissionAttempt[]): number | undefined {
  if (attempt.state !== 'rejected' || attempt.number < 2 || !attempt.errors?.some(error => error.code === '00404')) return undefined;
  const earlier = attempts.filter(other => other.invoice_id === attempt.invoice_id && other.number < attempt.number && mayHaveReachedSdi(other));
  return earlier.sort((a, b) => RANK[b.state] - RANK[a.state] || b.number - a.number)[0]?.number;
}

export type InvoiceTransmissionStatus = 'submitting' | 'submitted' | 'delivered' | 'not_delivered' | 'rejected' | 'transmission_failed';
export type FiscalIssuance = 'not_issued' | 'pending' | 'issued';

export interface DerivedTransmission {
  readonly status: InvoiceTransmissionStatus;
  /** While `submitting`. */
  readonly phase?: 'queued' | 'in_flight' | 'reconciling';
  readonly fiscal_issuance: FiscalIssuance;
  readonly best_attempt: number;
  /** NS 00404 resubmissions and the earlier attempt each one points at. */
  readonly duplicates: readonly { readonly attempt: number; readonly of: number }[];
  /** Earlier attempts a duplicate points at whose outcome is not known: look them up (reconcile). */
  readonly lookup: readonly number[];
  readonly operator_alarm: boolean;
  readonly sdi_id?: string;
  readonly delivered_at?: string;
  readonly available_on?: CivilDate;
  readonly errors?: readonly SdiError[];
}

const STATUS: Readonly<Record<AttemptState, InvoiceTransmissionStatus>> = {
  queued: 'submitting', in_flight: 'submitting', reconciling: 'submitting', submitted: 'submitted', delivered: 'delivered', not_delivered: 'not_delivered', rejected: 'rejected', failed: 'transmission_failed',
};

/** The invoice's transmission status from its attempts, or `undefined` before the first send. Order of `attempts` does not matter. */
export function deriveTransmission(attempts: readonly TransmissionAttempt[]): DerivedTransmission | undefined {
  if (attempts.length === 0) return undefined;
  const duplicates = attempts.flatMap(attempt => {
    const of = duplicateOf(attempt, attempts);
    return of === undefined ? [] : [{ attempt: attempt.number, of }];
  }).sort((a, b) => a.attempt - b.attempt);
  const isDuplicate = new Set(duplicates.map(entry => entry.attempt));
  const rank = (attempt: TransmissionAttempt) => (isDuplicate.has(attempt.number) ? DUPLICATE_RANK : RANK[attempt.state]);
  const best = [...attempts].sort((a, b) => rank(b) - rank(a) || b.number - a.number)[0]!;
  const byNumber = new Map(attempts.map(attempt => [attempt.number, attempt]));
  const lookup = [...new Set(duplicates.map(entry => entry.of))].filter(number => {
    const state = byNumber.get(number)!.state;
    return state === 'reconciling' || state === 'failed';
  }).sort((a, b) => a - b);
  const duplicate = isDuplicate.has(best.number);
  const status = duplicate ? 'submitting' : STATUS[best.state];
  const phase = duplicate ? 'reconciling' : status === 'submitting' ? (best.state as 'queued' | 'in_flight' | 'reconciling') : undefined;
  const fiscal_issuance: FiscalIssuance = status === 'delivered' || status === 'not_delivered' ? 'issued' : status === 'submitting' || status === 'submitted' ? 'pending' : 'not_issued';
  return {
    status, ...(phase ? { phase } : {}), fiscal_issuance, best_attempt: best.number, duplicates, lookup, operator_alarm: attempts.some(attempt => attempt.operator_alarm),
    ...(best.sdi_id ? { sdi_id: best.sdi_id } : {}), ...(best.delivered_at ? { delivered_at: best.delivered_at } : {}), ...(best.available_on ? { available_on: best.available_on } : {}),
    ...(status === 'rejected' && best.errors ? { errors: best.errors } : {}),
  };
}

/** A new attempt may start only after a rejection or a transmission failure, never while one is open. */
export function canSendAgain(attempts: readonly TransmissionAttempt[]): boolean {
  const derived = deriveTransmission(attempts);
  return derived === undefined || derived.status === 'rejected' || derived.status === 'transmission_failed';
}

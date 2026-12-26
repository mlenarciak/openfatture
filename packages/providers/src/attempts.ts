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
 *   depend on the order notifications arrive in. If the lookup finds nothing, the operator decides.
 * - **`reconciling`**: an `unknown` (or provider `duplicate`) submit outcome forces `reconcile()` before anything
 *   else. After **one** unsuccessful reconcile the attempt stays `reconciling` with an operator alarm, and nothing
 *   is resubmitted automatically; the operator chooses "resubmit the same bytes" or "mark failed". A `probable`
 *   match is never taken on trust: the operator confirms or rejects it.
 * - SdI's outcome is final for a file: once an attempt is delivered, not delivered or rejected, later events that
 *   would change its state are ignored. SdI evidence still overrides a provider-side failure (an RC for a file
 *   marked failed wins), so importing the receipt of an attempt marked failed is how its outcome comes back.
 * - Every event names its file, and must belong to the attempt (adapter, file name, IdSdI, receipt name). A receipt
 *   whose `Hash` differs from the prepared file is kept but flagged (`hash_mismatch`, an alarm, §3.7), except for a
 *   provider that signs the file, whose receipts hash the signed `.p7m`.
 * - B2B only: PA outcomes (EC01, EC02, DT, AT, and `contested`) arrive with v1.1. Notifications that do not change
 *   the state (NE, DT, AT) are kept even after a final outcome.
 */
import type { CivilDate } from '@openfatture/domain';
import type { ArtifactRef, DeferReason, Mode, ProviderEvent, ProviderId, ProviderIssue, ProviderRef, ReconcileResult, SdiError, SdiMessageType, SubmitOutcome, TestScenario, UnknownReason } from './contract.js';
import { idempotencyKey } from './contract.js';

export type AttemptState = 'queued' | 'in_flight' | 'reconciling' | 'submitted' | 'delivered' | 'not_delivered' | 'rejected' | 'failed';

/**
 * Why an attempt failed. `provider_rejected`: refused synchronously, never sent. `provider_failed`: the provider
 * reported a failure after accepting the file (Aruba "Errore elaborazione"), so it may have reached SdI.
 * `operator_marked_failed`: the operator's decision after reconciling.
 */
export type AttemptFailure = 'provider_rejected' | 'provider_failed' | 'operator_marked_failed';

export interface AttemptNotification {
  /** Observation recorded by the receiving channel, independent of DataOraConsegna. */
  readonly observed_at?: string;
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
  /** Test mode: the simulation asked for, kept so a retried submit gets the same answer and the console can show it. */
  readonly test_scenario?: TestScenario;
  /** The provider signs the file (Aruba): receipts hash the signed `.p7m`, not `prepared`. */
  readonly provider_signs?: boolean;
  /** A receipt's `Hash` differs from the prepared file (§3.7): shown to the user, with an operator alarm. */
  readonly hash_mismatch?: boolean;
  /** The operator has looked into the hash mismatch: it stays shown, the alarm goes. */
  readonly hash_mismatch_acknowledged?: boolean;
  /** The prepared bytes (their sha256 is in the ref); set before the first submit. */
  readonly prepared?: ArtifactRef;
  /** Observed milestones only. An outcome may arrive before the acknowledgment, and older attempts have no separate times. */
  readonly dispatch_started_at?: string;
  readonly provider_accepted_at?: string;
  readonly sdi_acknowledged_at?: string;
  readonly file_name?: string;
  readonly ref?: ProviderRef;
  readonly sdi_id?: string;
  readonly provider_state?: string;
  /** `queued` after a deferral: not before this instant. */
  readonly retry_at?: string;
  readonly defer_reason?: DeferReason;
  readonly unknown_reason?: UnknownReason | 'provider_duplicate';
  readonly reconcile_attempts: number;
  /** Set when a reconcile found nothing or only a probable match: the operator decides (SEC-06). */
  readonly operator_alarm: boolean;
  /** A `probable` reconcile match, waiting for the operator. */
  readonly candidate?: ProviderRef;
  /** A failed attempt that a later 00404 points at, looked up without result. */
  readonly lookup_missed?: boolean;
  /** The operator ruled this attempt's 00404 a plain rejection. */
  readonly duplicate_dismissed?: boolean;
  readonly failure?: AttemptFailure;
  readonly issues?: readonly ProviderIssue[];
  /** The NS errors. */
  readonly errors?: readonly SdiError[];
  readonly delivered_at?: string;
  /** MC: DataMessaADisposizione (`sdi.available_at`). */
  readonly available_at?: CivilDate;
  readonly notifications: readonly AttemptNotification[];
  /** Dedupe keys of the events applied. */
  readonly applied: readonly string[];
  readonly created_at: string;
  readonly updated_at: string;
}

export function newAttempt(input: {
  readonly invoice_id: string; readonly number: number; readonly adapter: ProviderId; readonly now: Date; readonly test_scenario?: TestScenario;
  /** The adapter's `capabilities.signing === 'provider'`. */
  readonly provider_signs?: boolean;
}): TransmissionAttempt {
  const at = input.now.toISOString();
  return {
    invoice_id: input.invoice_id, number: input.number, adapter: input.adapter, idempotency_key: idempotencyKey(input.invoice_id, input.number),
    state: 'queued', ...(input.test_scenario ? { test_scenario: input.test_scenario } : {}), ...(input.provider_signs ? { provider_signs: true } : {}),
    reconcile_attempts: 0, operator_alarm: false, notifications: [], applied: [], created_at: at, updated_at: at,
  };
}

export class AttemptTransitionError extends Error {
  constructor(readonly from: AttemptState, readonly action: string) {
    super(`Cannot ${action} an attempt in state ${from}`);
    this.name = 'AttemptTransitionError';
  }
}

/** An event that does not belong to the attempt it was routed to: the core drops it and raises an alarm. */
export class AttemptEventMismatchError extends Error {
  constructor(readonly field: 'adapter' | 'file_name' | 'sdi_id' | 'receipt_name', readonly dedupe_key: string) {
    super(`Event ${dedupe_key} does not belong to this attempt (${field})`);
    this.name = 'AttemptEventMismatchError';
  }
}

const touch = (attempt: TransmissionAttempt, now: Date, change: Partial<TransmissionAttempt>): TransmissionAttempt => ({ ...attempt, ...change, updated_at: now.toISOString() });
/** Deferrals no amount of waiting fixes: the attempt waits for the operator. */
const OPERATOR_DEFERRALS: ReadonlySet<DeferReason> = new Set(['binding_inactive', 'storage_full', 'quota_exhausted']);
/** How long a provider or auth outage without a `retry_after` waits before the next submit. */
export const DEFAULT_OUTAGE_WAIT_MS = 15 * 60_000;
const RESOLVED: Partial<TransmissionAttempt> = { operator_alarm: false, failure: undefined, candidate: undefined, lookup_missed: undefined };

/** Applies `submit()`'s answer to a `queued` attempt. `accepted.events` are applied separately, each when due. */
export function applySubmitOutcome(attempt: TransmissionAttempt, outcome: SubmitOutcome, now: Date): TransmissionAttempt {
  if (attempt.state !== 'queued') throw new AttemptTransitionError(attempt.state, 'submit');
  switch (outcome.kind) {
    case 'accepted':
      return touch(attempt, now, { state: 'in_flight', ref: outcome.ref, provider_state: 'accepted', provider_accepted_at: outcome.accepted_at, retry_at: undefined, defer_reason: undefined, ...(outcome.ref.file_name ? { file_name: outcome.ref.file_name } : {}) });
    case 'validated':
      throw new AttemptTransitionError(attempt.state, 'record a dry run as');
    case 'duplicate':
      return touch(attempt, now, { state: 'reconciling', unknown_reason: 'provider_duplicate', retry_at: undefined, defer_reason: undefined, ...(outcome.existing ? { ref: outcome.existing } : {}) });
    case 'rejected':
      return touch(attempt, now, { state: 'failed', failure: 'provider_rejected', issues: outcome.issues, retry_at: undefined, defer_reason: undefined });
    case 'deferred': {
      // A deferral only a person can fix raises the alarm (Aruba 0093, 0097: §4.2.4); an outage without a hint waits a while.
      const operator = OPERATOR_DEFERRALS.has(outcome.reason);
      const wait = outcome.retry_after_ms ?? (outcome.reason === 'provider_unavailable' || outcome.reason === 'auth_unavailable' ? DEFAULT_OUTAGE_WAIT_MS : undefined);
      return touch(attempt, now, { defer_reason: outcome.reason, operator_alarm: operator, retry_at: wait === undefined ? undefined : new Date(now.getTime() + wait).toISOString() });
    }
    case 'unknown':
      return touch(attempt, now, { state: 'reconciling', unknown_reason: outcome.reason, retry_at: undefined, defer_reason: undefined });
  }
}

const foundRef = (found: ProviderRef): Partial<TransmissionAttempt> => ({ ref: found, ...(found.file_name ? { file_name: found.file_name } : {}), ...(found.sdi_id ? { sdi_id: found.sdi_id } : {}) });

/**
 * Applies `reconcile()`'s answer to a `reconciling` attempt, or to a failed one a later 00404 points at (`lookup`).
 * A certain match resumes the attempt; a probable one waits for the operator; a miss raises the operator alarm.
 */
export function applyReconcile(attempt: TransmissionAttempt, result: ReconcileResult, now: Date): TransmissionAttempt {
  const lookup = attempt.state === 'failed' && (attempt.failure === 'operator_marked_failed' || attempt.failure === 'provider_failed');
  if ((attempt.state !== 'reconciling' && !lookup) || attempt.candidate) throw new AttemptTransitionError(attempt.state, 'reconcile');
  const reconcile_attempts = attempt.reconcile_attempts + 1;
  if (result.found && result.confidence === 'certain') return touch(attempt, now, { state: 'in_flight', ...RESOLVED, ...foundRef(result.found), reconcile_attempts });
  if (result.found) return touch(attempt, now, { candidate: result.found, reconcile_attempts, operator_alarm: true });
  return touch(attempt, now, lookup ? { reconcile_attempts, lookup_missed: true } : { reconcile_attempts, operator_alarm: true });
}

export type OperatorDecision =
  /** A reconciling attempt with nothing found: submit the same bytes under the same key (a provider duplicate guard recognises them). */
  | 'resubmit_same_bytes'
  /** A reconciling attempt with nothing found: it failed; a new attempt may follow. */
  | 'mark_failed'
  /** A probable reconcile match is the file. */
  | 'confirm_candidate'
  /** A probable reconcile match is not the file. */
  | 'reject_candidate'
  /** An NS 00404 classified as a duplicate is a plain rejection (the earlier attempt never reached SdI). */
  | 'dismiss_duplicate'
  /** A send deferred for a reason only a person can fix (`binding_inactive`, `storage_full`, `quota_exhausted`): try again. */
  | 'resume'
  /** The operator has looked into a receipt hash mismatch: it stays shown, the alarm goes. */
  | 'acknowledge_hash_mismatch';

/**
 * The operator's choice (console, SEC-06). Pass the invoice's `attempts` to accept only what `operatorChoices` offers
 * now, as the console endpoint must; without them only the attempt's own state is checked.
 */
export function applyOperatorDecision(attempt: TransmissionAttempt, decision: OperatorDecision, now: Date, attempts?: readonly TransmissionAttempt[]): TransmissionAttempt {
  const refuse = () => new AttemptTransitionError(attempt.state, decision);
  if (attempts && !operatorChoices(attempts).some(choice => choice.attempt === attempt.number && choice.decisions.includes(decision))) throw refuse();
  switch (decision) {
    case 'resubmit_same_bytes':
    case 'mark_failed':
      if (attempt.state !== 'reconciling' || !attempt.operator_alarm || attempt.candidate) throw refuse();
      return decision === 'mark_failed'
        ? touch(attempt, now, { state: 'failed', failure: 'operator_marked_failed', operator_alarm: false })
        // The same attempt, the same bytes and the same idempotency key.
        : touch(attempt, now, { state: 'queued', operator_alarm: false, reconcile_attempts: 0, unknown_reason: undefined });
    case 'confirm_candidate':
      if (!attempt.candidate) throw refuse();
      return touch(attempt, now, { state: 'in_flight', ...RESOLVED, ...foundRef(attempt.candidate) });
    case 'reject_candidate':
      if (!attempt.candidate) throw refuse();
      // A reconciling attempt keeps its alarm (resubmit or mark failed next); a looked-up failed attempt is a miss.
      return touch(attempt, now, attempt.state === 'reconciling' ? { candidate: undefined } : { candidate: undefined, operator_alarm: false, lookup_missed: true });
    case 'dismiss_duplicate':
      if (attempt.state !== 'rejected' || attempt.number < 2 || !attempt.errors?.some(error => error.code === '00404')) throw refuse();
      return touch(attempt, now, { duplicate_dismissed: true });
    case 'resume':
      if (attempt.state !== 'queued' || !attempt.defer_reason || !OPERATOR_DEFERRALS.has(attempt.defer_reason)) throw refuse();
      return touch(attempt, now, { defer_reason: undefined, retry_at: undefined, operator_alarm: false });
    case 'acknowledge_hash_mismatch':
      if (!attempt.hash_mismatch) throw refuse();
      return touch(attempt, now, { hash_mismatch_acknowledged: true });
  }
}

export type NextAction = 'submit' | 'wait' | 'reconcile' | 'await_operator' | 'await_events' | 'none';

/** What the provider worker does next with an attempt. Never `submit` for a reconciling attempt, nor before `retry_at`. */
export function nextAction(attempt: TransmissionAttempt, now: Date): NextAction {
  switch (attempt.state) {
    case 'queued':
      if (attempt.defer_reason && OPERATOR_DEFERRALS.has(attempt.defer_reason)) return 'await_operator';
      return attempt.retry_at !== undefined && Date.parse(attempt.retry_at) > now.getTime() ? 'wait' : 'submit';
    case 'reconciling': return attempt.reconcile_attempts === 0 && !attempt.candidate ? 'reconcile' : 'await_operator';
    case 'in_flight': case 'submitted': return 'await_events';
    default: return 'none';
  }
}

const SDI_FINAL: ReadonlySet<AttemptState> = new Set(['delivered', 'not_delivered', 'rejected']);
const MESSAGE_STATE: Partial<Record<SdiMessageType, AttemptState>> = { RC: 'delivered', MC: 'not_delivered', NS: 'rejected' };
const stemOf = (fileName: string) => fileName.replace(/\.(xml\.p7m|xml|zip)$/i, '');

function assertBelongs(attempt: TransmissionAttempt, event: ProviderEvent): void {
  const fail = (field: AttemptEventMismatchError['field']) => { throw new AttemptEventMismatchError(field, event.dedupe_key); };
  if (event.adapter !== attempt.adapter || event.ref.adapter !== attempt.adapter) fail('adapter');
  const fileName = event.ref.file_name;
  // An attempt whose submit outcome is unknown has no file name yet: the core routes the provider's event to it.
  if (!fileName || (attempt.file_name !== undefined && fileName !== attempt.file_name)) fail('file_name');
  const ids = [event.ref.sdi_id, event.type === 'outbound.message' ? event.message.sdi_id : undefined].filter((id): id is string => id !== undefined);
  if (ids.some(id => !/^\d{1,20}$/.test(id)) || new Set(ids).size > 1 || (attempt.sdi_id && ids.some(id => id !== attempt.sdi_id))) fail('sdi_id');
  if (event.type === 'outbound.message' && !event.message.file_name.startsWith(`${stemOf(fileName!)}_`)) fail('receipt_name');
}

/**
 * Applies a provider event to its attempt: deduped by key; stale events that would change a final state are ignored.
 * Throws `AttemptEventMismatchError` for an event that belongs to another file.
 */
export function applyEvent(attempt: TransmissionAttempt, event: ProviderEvent): TransmissionAttempt {
  if (attempt.applied.includes(event.dedupe_key)) return attempt;
  assertBelongs(attempt, event);
  const now = new Date(event.occurred_at);
  const applied = [...attempt.applied, event.dedupe_key];
  const final = SDI_FINAL.has(attempt.state);
  if (event.type === 'outbound.state') {
    if (final) return attempt;
    const from = attempt.state;
    const sdi_id = event.ref.sdi_id ?? attempt.sdi_id;
    if (event.state === 'submitted' && from !== 'submitted') return touch(attempt, now, { state: 'submitted', sdi_acknowledged_at: now.toISOString(), provider_state: event.provider_status, applied, ...RESOLVED, ...(sdi_id ? { sdi_id } : {}) });
    if (event.state === 'transmission_failed' && (from === 'queued' || from === 'in_flight' || from === 'reconciling')) return touch(attempt, now, { state: 'failed', ...RESOLVED, failure: 'provider_failed', provider_state: event.provider_status, applied });
    if (event.state === 'accepted' && (from === 'queued' || from === 'reconciling')) return touch(attempt, now, { state: 'in_flight', provider_accepted_at: now.toISOString(), provider_state: event.provider_status, applied, ...RESOLVED });
    return { ...attempt, applied };
  }
  const { message } = event;
  const state = MESSAGE_STATE[message.type];
  if (final && state) return attempt;
  const notifications = [...attempt.notifications, { observed_at: now.toISOString(), type: message.type, file_name: message.file_name, xml: message.xml, dedupe_key: event.dedupe_key }];
  const hash_mismatch = !attempt.provider_signs && attempt.prepared !== undefined && message.hash !== undefined && message.hash.toLowerCase() !== attempt.prepared.sha256.toLowerCase();
  const flagged = hash_mismatch ? { hash_mismatch: true } : {};
  if (!state) return touch(attempt, now, { notifications, applied, ...flagged });
  return touch(attempt, now, {
    state, notifications, applied, sdi_id: message.sdi_id, ...RESOLVED, ...flagged,
    ...(message.errors ? { errors: message.errors } : {}), ...(message.delivered_at ? { delivered_at: message.delivered_at } : {}), ...(message.available_at ? { available_at: message.available_at } : {}),
  });
}

// ---------------------------------------------------------------------------------------------
// Classification and the derived invoice status
// ---------------------------------------------------------------------------------------------

/** An attempt that may sit in SdI's uniqueness registry: SdI holds every file it did not reject. */
const mayHaveReachedSdi = (attempt: TransmissionAttempt) =>
  attempt.state === 'in_flight' || attempt.state === 'reconciling' || attempt.state === 'submitted' || attempt.state === 'delivered' || attempt.state === 'not_delivered'
  || (attempt.state === 'failed' && (attempt.failure === 'operator_marked_failed' || attempt.failure === 'provider_failed'));

const RANK: Readonly<Record<AttemptState, number>> = { delivered: 7, not_delivered: 6, submitted: 5, in_flight: 4, queued: 4, reconciling: 4, rejected: 2, failed: 1 };
/** A duplicate ranks above a rejection and below anything in flight. */
const DUPLICATE_RANK = 3;

/** For an NS 00404 on a resubmission: the earlier attempt SdI found as the original, if any. */
export function duplicateOf(attempt: TransmissionAttempt, attempts: readonly TransmissionAttempt[]): number | undefined {
  if (attempt.state !== 'rejected' || attempt.number < 2 || attempt.duplicate_dismissed || !attempt.errors?.some(error => error.code === '00404')) return undefined;
  const earlier = attempts.filter(other => other.invoice_id === attempt.invoice_id && other.number < attempt.number && mayHaveReachedSdi(other));
  return earlier.sort((a, b) => RANK[b.state] - RANK[a.state] || b.number - a.number)[0]?.number;
}

export type InvoiceTransmissionStatus = 'submitting' | 'submitted' | 'delivered' | 'not_delivered' | 'rejected' | 'transmission_failed';
/** `contested` is for PA EC02 (v1.1); B2B never produces it. */
export type FiscalIssuance = 'not_issued' | 'pending' | 'issued' | 'contested';

export interface DuplicateClassification {
  readonly attempt: number;
  readonly of: number;
  readonly classification: 'duplicate_of_earlier_attempt';
}

export interface DerivedTransmission {
  readonly status: InvoiceTransmissionStatus;
  /** While `submitting`. */
  readonly phase?: 'queued' | 'in_flight' | 'reconciling';
  readonly fiscal_issuance: FiscalIssuance;
  readonly best_attempt: number;
  /** NS 00404 resubmissions and the earlier attempt each one points at. */
  readonly duplicates: readonly DuplicateClassification[];
  /** Earlier failed attempts a duplicate may point at, not looked up yet: look each up once (`reconcile`). */
  readonly lookup: readonly number[];
  /** An attempt waits for the operator: a reconcile or the lookups found nothing, a probable match, a deferral, a receipt hash. */
  readonly operator_alarm: boolean;
  /** A receipt's `Hash` differs from the prepared file (§3.7). */
  readonly hash_mismatch: boolean;
  readonly sdi_id?: string;
  readonly delivered_at?: string;
  readonly available_at?: CivilDate;
  /** `rejected`: SdI's errors. */
  readonly errors?: readonly SdiError[];
  /** `transmission_failed`: why the provider refused or failed. */
  readonly issues?: readonly ProviderIssue[];
}

const STATUS: Readonly<Record<AttemptState, InvoiceTransmissionStatus>> = {
  queued: 'submitting', in_flight: 'submitting', reconciling: 'submitting', submitted: 'submitted', delivered: 'delivered', not_delivered: 'not_delivered', rejected: 'rejected', failed: 'transmission_failed',
};

const lookedUp = (attempt: TransmissionAttempt) => attempt.lookup_missed === true || attempt.candidate !== undefined;

/**
 * The earlier attempts a duplicate's original may be, when none of them is known to be at SdI: every earlier failed
 * attempt that may have reached it. Empty when an earlier attempt is in flight, reconciling or has an SdI outcome.
 */
function unknownOriginals(duplicate: number, attempts: readonly TransmissionAttempt[]): TransmissionAttempt[] {
  const earlier = attempts.filter(other => other.number < duplicate && mayHaveReachedSdi(other));
  return earlier.every(other => other.state === 'failed') ? earlier : [];
}

/** The invoice's transmission status from its attempts, or `undefined` before the first send. Order of `attempts` does not matter. */
export function deriveTransmission(attempts: readonly TransmissionAttempt[]): DerivedTransmission | undefined {
  if (attempts.length === 0) return undefined;
  const duplicates: DuplicateClassification[] = attempts.flatMap(attempt => {
    const of = duplicateOf(attempt, attempts);
    return of === undefined ? [] : [{ attempt: attempt.number, of, classification: 'duplicate_of_earlier_attempt' as const }];
  }).sort((a, b) => a.attempt - b.attempt);
  const isDuplicate = new Set(duplicates.map(entry => entry.attempt));
  const rank = (attempt: TransmissionAttempt) => (isDuplicate.has(attempt.number) ? DUPLICATE_RANK : RANK[attempt.state]);
  const best = [...attempts].sort((a, b) => rank(b) - rank(a) || b.number - a.number)[0]!;
  const unknown = duplicates.map(entry => unknownOriginals(entry.attempt, attempts));
  const lookup = [...new Set(unknown.flat().filter(original => !lookedUp(original)).map(original => original.number))].sort((a, b) => a - b);
  // Every original a duplicate may point at was looked up without a certain answer: the operator decides.
  const unresolved = unknown.some(originals => originals.length > 0 && originals.every(lookedUp));
  const hash_mismatch = attempts.some(attempt => attempt.hash_mismatch === true);
  const unacknowledged = attempts.some(attempt => attempt.hash_mismatch === true && !attempt.hash_mismatch_acknowledged);
  const duplicate = isDuplicate.has(best.number);
  const status = duplicate ? 'submitting' : STATUS[best.state];
  const phase = duplicate ? 'reconciling' : status === 'submitting' ? (best.state as 'queued' | 'in_flight' | 'reconciling') : undefined;
  const fiscal_issuance: FiscalIssuance = status === 'delivered' || status === 'not_delivered' ? 'issued' : status === 'submitting' || status === 'submitted' ? 'pending' : 'not_issued';
  return {
    status, ...(phase ? { phase } : {}), fiscal_issuance, best_attempt: best.number, duplicates, lookup,
    operator_alarm: unresolved || unacknowledged || attempts.some(attempt => attempt.operator_alarm), hash_mismatch,
    ...(best.sdi_id ? { sdi_id: best.sdi_id } : {}), ...(best.delivered_at ? { delivered_at: best.delivered_at } : {}), ...(best.available_at ? { available_at: best.available_at } : {}),
    ...(status === 'rejected' && best.errors ? { errors: best.errors } : {}), ...(status === 'transmission_failed' && best.issues ? { issues: best.issues } : {}),
  };
}

/**
 * The decisions the console offers, per attempt: only these are meaningful now. `dismiss_duplicate` appears only once
 * every original the duplicate may point at was looked up; the other way out of a duplicate is importing the
 * original's receipt (PR-43), which `applyEvent` accepts on a failed attempt.
 */
export function operatorChoices(attempts: readonly TransmissionAttempt[]): readonly { readonly attempt: number; readonly decisions: readonly OperatorDecision[] }[] {
  const derived = deriveTransmission(attempts);
  if (!derived) return [];
  return attempts.flatMap(attempt => {
    const decisions: OperatorDecision[] = [];
    if (attempt.candidate) decisions.push('confirm_candidate', 'reject_candidate');
    else if (attempt.state === 'reconciling' && attempt.operator_alarm) decisions.push('resubmit_same_bytes', 'mark_failed');
    if (attempt.state === 'queued' && attempt.defer_reason && OPERATOR_DEFERRALS.has(attempt.defer_reason)) decisions.push('resume');
    if (attempt.hash_mismatch && !attempt.hash_mismatch_acknowledged) decisions.push('acknowledge_hash_mismatch');
    if (derived.duplicates.some(entry => entry.attempt === attempt.number)) {
      const originals = unknownOriginals(attempt.number, attempts);
      if (originals.length > 0 && originals.every(original => original.lookup_missed)) decisions.push('dismiss_duplicate');
    }
    return decisions.length > 0 ? [{ attempt: attempt.number, decisions }] : [];
  }).sort((a, b) => a.attempt - b.attempt);
}

export type SendAgain = { readonly ok: true } | { readonly ok: false; readonly reason: 'open_attempt' | 'awaiting_operator' | 'already_issued' };

/**
 * Whether a new attempt may start: after a rejection or a transmission failure, never while one is open. An issued
 * invoice is never sent again in live mode; in test mode it may be, with a `test_scenario`, to rehearse a
 * resubmission (the quickstart's "resend with a test_scenario NS 00404"): the simulated SdI answers 00404 anyway.
 */
export function canSendAgain(attempts: readonly TransmissionAttempt[], options: { readonly mode: Mode; readonly test_scenario?: TestScenario }): SendAgain {
  const derived = deriveTransmission(attempts);
  if (derived === undefined || derived.status === 'rejected' || derived.status === 'transmission_failed') return { ok: true };
  if (derived.status === 'delivered' || derived.status === 'not_delivered') return options.mode === 'test' && options.test_scenario ? { ok: true } : { ok: false, reason: 'already_issued' };
  return { ok: false, reason: derived.operator_alarm ? 'awaiting_operator' : 'open_attempt' };
}

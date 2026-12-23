/**
 * The provider worker (plan §4.2.1, §4.4, §3.8, SEC-03, SEC-06; PR-35): the Outbox's consumer. A message names a
 * `JOB#` item (repo/outbox.ts `messageKey`); the item holds the job's state, so the message is always deleted and a
 * crash is the only redelivery (partial-batch responses: a message whose run threw goes back, the Outbox's
 * `maxReceiveCount` of 5 then reaches its dead-letter queue, whose alarm means a bug).
 *
 * A run claims the job with a lease and a fence (repo/transmissions.ts), so a duplicate message, a redelivery or the
 * due sweep never runs it twice at once; then, for a `send` job, what PR-22's `nextAction` says:
 * - `submit`: prepare the canonical render (the adapter rewrites `DatiTrasmissione` and names the file), store the
 *   prepared file and record it on the attempt, check the **last-line invariant** on those bytes (SEC-03: the
 *   issuer's identity and regime from the profile, the number and date, the mode, the SHA-256; a failure fails closed
 *   with an alarm and nothing is sent), then submit with the attempt's idempotency key (`invoiceId:attempt`: a
 *   retried submit gets the same answer, never a second file);
 * - `reconcile` after an `unknown` answer (one try, then the operator, SEC-06); `wait` until `retry_at`;
 * - the provider events of the answer apply when the (sandbox) clock reaches them; the rest wait on the job, which
 *   comes back when they are due (the Outbox's delay up to 15 minutes; beyond, the scheduler's due sweep).
 * Each change commits in one unit of work: the attempt, the invoice's derived status and the job, with the events of
 * every transition (`invoice.submitted`, `sdi_notification.received`, `invoice.delivered`, …) and an audit record.
 * A `sandbox_notification` job (a test helper) answers an attempt awaiting SdI with the receipt it asks for.
 *
 * Test jobs stay in the sandbox. Live jobs can only be delegated by key to the isolated production sender.
 * Logs name keys, states and codes, never a document.
 */
import type { Context, SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { isInvoiceRegimeAllowed, todayInRome, type CompanyFiscalProfile, type Invoice } from '@openfatture/domain';
import { childAt, childrenOf, hasTestModeMarker, localName, located, parseXml, textAt } from '@openfatture/fatturapa';
import {
  applyEvent, applyReconcile, applySubmitOutcome, assertSubmitOptions, AttemptEventMismatchError, deriveTransmission, nextAction,
  type InvoicingProvider, type ProviderContext, type ProviderEvent, type SubmitOutcome, type TransmissionAttempt,
} from '@openfatture/providers';
import { buildReceipt, sandboxNow, sandboxProvider, sandboxSdiId, sdiError, type SandboxContext } from '@openfatture/providers/sandbox';
import type { Key } from '@openfatture/storage';
import {
  documentOf, invoiceItem, invoiceRecordSchema, jobKey, jobRelease, isLiveJobKey, messageKey, transitionEvents, transmissionItem, transmissionSummary,
  JobStore, kvFromEnv, messageBody, UnitOfWorkConflict, MAX_EVENTS, type Actor, type EventInput, type InvoiceRecord, type JobRecord, type StoredAttempt, type TenantScope, type UnitOfWork,
} from '../repo/index.js';
import { s3WorkerArtifacts, type CompanyArtifacts, type WorkerArtifacts } from '../provider-artifacts.js';
import { eventObject } from '../v1/invoices.js';

/** The worker's audit actor (§4.9). */
export const WORKER_ACTOR: Actor = Object.freeze({ type: 'system', name: 'provider-worker' });
/** SQS delays a message at most this long: a later job comes back every 15 minutes until it is due (the due sweep is the safety net). */
const MAX_DELAY_SECONDS = 900;
/** A run that lost a race on the invoice (another job of it committed first) reads again, at most this often. */
const RUNS = 3;
/** A run takes well under 30 seconds: a batch stops claiming when less remains of the 60-second invocation. */
export const BATCH_RESERVE_MS = 30_000;
const encoder = new TextEncoder();

export type RunResult = 'done' | 'waiting' | 'missing' | 'leased' | 'not_due' | 'stale';
interface Provided { readonly provider: InvoicingProvider<never>; readonly context: (scope: TenantScope, clock: () => Date, artifacts: CompanyArtifacts) => ProviderContext }

export interface ProviderWorkerOptions {
  readonly jobs: JobStore;
  readonly artifacts: WorkerArtifacts;
  readonly now?: () => Date;
  /** Sends a job back to the Outbox after `delaySeconds` (≤ 900): the fast path of a wait; the due sweep is the safety net. */
  readonly requeue?: (key: Key, delaySeconds: number) => Promise<void>;
  readonly liveDispatch?: (key: Key) => Promise<void>;
  /** In-process sandbox. Tests pass fakes. */
  readonly provider?: (scope: TenantScope) => Provided;
  readonly log?: (entry: Record<string, unknown>) => void;
}

/** The sandbox, sealed (no network port, no secret, no file-name guard: PR-22), with the company's SdI memory. */
export function sandboxProvided(jobs: JobStore): (scope: TenantScope) => Provided {
  return scope => {
    if (scope.mode !== 'test') throw new Error('Live transmission has no adapter yet (PR-43, PR-44)');
    return {
      provider: sandboxProvider as unknown as InvoicingProvider<never>,
      context: (_scope, clock, artifacts): SandboxContext => ({ mode: 'test', clock, artifacts, sandbox: { company: scope.company, registry: jobs.sandboxRegistry(scope), speed: 'instant' } }),
    };
  };
}

const LAST_LINE_ISSUE = {
  code: 'last_line_invariant', source: 'provider' as const,
  message: { it: 'Il file preparato non corrisponde alla fattura finalizzata (emittente, numero, data, modalità o impronta): non è stato inviato e un operatore è stato avvisato.', en: 'The prepared file does not match the finalized invoice (issuer, number, date, mode or digest): it was not sent, and an operator was alerted.' },
};
const HELPER_HINT = { it: 'Esito simulato dalla sandbox con un test helper: il file potrebbe essere valido.', en: 'Outcome simulated by the sandbox with a test helper: the file itself may be valid.' };

/**
 * SEC-03, after `prepare()` and before `submit()`: the bytes about to be sent name the profile's issuer (P.IVA,
 * codice fiscale, regime), the invoice's number and date, one invoice, the scope's mode, and hash to the recorded
 * SHA-256. Returns the checks that failed (empty: send). A processing instruction inside the document is refused first:
 * the XML parser stops reading at one, which could hide what follows.
 */
export async function lastLineFailures(bytes: Uint8Array, expected: {
  sha256: string; profile: CompanyFiscalProfile; number: string; date: string; mode: 'test' | 'live';
  invoice: Pick<Invoice, 'operation_regime' | 'tax_regime' | 'document_type' | 'related_document' | 'customer_tax_ids'>;
}): Promise<string[]> {
  try {
    const digest = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
    if (digest !== expected.sha256) return ['sha256'];
    // UTF-8 only (what prepare() writes), no NUL (a UTF-16 file would hide markup from the text checks below), and
    // no processing instruction after the declaration: the parser stops reading at one, which could hide what follows.
    if (bytes.includes(0)) return ['encoding'];
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (text.replace(/^\uFEFF?<\?xml[^?]*\?>/, '').includes('<?') ) return ['processing_instruction'];
    if (/^\uFEFF?<\?xml[^?]*encoding=["'](?!utf-8["'])/i.test(text)) return ['encoding'];
    const root = await parseXml(bytes);
    const doc = located(root);
    if (localName(root.name) !== 'FatturaElettronica') return ['root'];
    const headers = childrenOf(doc, 'FatturaElettronicaHeader');
    const issuers = childrenOf(headers[0], 'CedentePrestatore');
    const issuer = childAt(issuers[0], 'DatiAnagrafici');
    const bodies = childrenOf(doc, 'FatturaElettronicaBody');
    const general = childAt(bodies[0], 'DatiGenerali', 'DatiGeneraliDocumento');
    const { identity } = expected.profile;
    const { invoice } = expected;
    const failed: string[] = [];
    if (headers.length !== 1 || issuers.length !== 1) failed.push('structure');
    if (textAt(issuer, 'IdFiscaleIVA', 'IdPaese') !== identity.country || textAt(issuer, 'IdFiscaleIVA', 'IdCodice') !== identity.vat_number) failed.push('issuer_vat');
    if (textAt(issuer, 'CodiceFiscale') !== identity.tax_code) failed.push('issuer_tax_code');
    // A profile with multiple activities still authorizes only the regime chosen on this invoice.
    if (!isInvoiceRegimeAllowed(expected.profile, invoice) || textAt(issuer, 'RegimeFiscale') !== invoice.tax_regime) failed.push('regime');
    const buyers = childrenOf(headers[0], 'CessionarioCommittente');
    const buyer = childAt(buyers[0], 'DatiAnagrafici');
    const ids = invoice.customer_tax_ids;
    if (buyers.length !== 1 || textAt(buyer, 'IdFiscaleIVA', 'IdPaese') !== ids.vat?.country ||
        textAt(buyer, 'IdFiscaleIVA', 'IdCodice') !== ids.vat?.id || textAt(buyer, 'CodiceFiscale') !== ids.tax_code) failed.push('buyer');
    if (textAt(general, 'TipoDocumento') !== invoice.document_type) failed.push('document_type');
    const links = childrenOf(childAt(bodies[0], 'DatiGenerali'), 'DatiFattureCollegate');
    const related = invoice.related_document;
    if (related ? links.length !== 1 || textAt(links[0], 'IdDocumento') !== related.number || textAt(links[0], 'Data') !== related.date : links.length !== 0) {
      failed.push('related_document');
    }
    if (bodies.length !== 1 || textAt(general, 'Numero') !== expected.number || textAt(general, 'Data') !== expected.date) failed.push('number_date');
    if (hasTestModeMarker(root) !== (expected.mode === 'test')) failed.push('mode');
    return failed;
  } catch {
    // Fail closed: bytes the check cannot read are never sent.
    return ['unreadable'];
  }
}

export class ProviderWorker {
  readonly #jobs: JobStore;
  readonly #artifacts: WorkerArtifacts;
  readonly #now: () => Date;
  readonly #requeue?: (key: Key, delaySeconds: number) => Promise<void>;
  readonly #liveDispatch?: ProviderWorkerOptions['liveDispatch'];
  readonly #provider: (scope: TenantScope) => Provided;
  readonly #log: (entry: Record<string, unknown>) => void;

  constructor(options: ProviderWorkerOptions) {
    this.#jobs = options.jobs;
    this.#artifacts = options.artifacts;
    this.#now = options.now ?? (() => new Date());
    this.#requeue = options.requeue;
    this.#liveDispatch = options.liveDispatch;
    this.#provider = options.provider ?? sandboxProvided(options.jobs);
    this.#log = options.log ?? (entry => console.log(JSON.stringify(entry)));
  }

  /**
   * An SQS batch: every message is deleted, except one whose run threw (a crash, retried by SQS), and those left when
   * less than `BATCH_RESERVE_MS` of the invocation remains (they come back after the visibility timeout, unclaimed).
   * Logs name the error's type only: a parser's message can quote the document.
   */
  async handle(event: SQSEvent, remaining: () => number = () => Number.POSITIVE_INFINITY): Promise<SQSBatchResponse> {
    const batchItemFailures: { itemIdentifier: string }[] = [];
    for (const record of event.Records) {
      if (remaining() < BATCH_RESERVE_MS) { batchItemFailures.push({ itemIdentifier: record.messageId }); continue; }
      const named = messageKey(record.body);
      if (this.#liveDispatch && named?.kind === 'job' && isLiveJobKey(named.key) && remaining() < 50_000) {
        // The dedicated sender can use 45 seconds. Let SQS retry the unclaimed key after the visibility window.
        batchItemFailures.push({ itemIdentifier: record.messageId });
        continue;
      }
      if (!named || named.kind !== 'job') { this.#log({ level: 'error', msg: 'worker.unexpected_message', messageId: record.messageId }); continue; }
      try {
        const result = await this.run(named.key);
        this.#log({ level: 'info', msg: 'worker.run', job: named.key.sk, result });
      } catch (error) {
        this.#log({ level: 'error', msg: 'worker.run_failed', job: named.key.sk, error: error instanceof Error ? error.name : 'Error' });
        batchItemFailures.push({ itemIdentifier: record.messageId });
      }
    }
    return { batchItemFailures };
  }

  /** Runs the job at `key` if it is due and nobody else runs it. */
  async run(key: Key): Promise<RunResult> {
    if (this.#liveDispatch && isLiveJobKey(key)) {
      await this.#liveDispatch(key);
      return 'done';
    }
    const found = await this.#jobs.job(key);
    if (!found || found.job.state === 'done') return found ? 'done' : 'missing';
    const { scope, job } = found;
    const now = this.#now();
    if (job.lease_until !== undefined && Date.parse(job.lease_until) > now.getTime()) return 'leased';
    const wait = Date.parse(job.next_attempt_at) - now.getTime();
    if (wait > 0) {
      // A send job waiting on the sandbox's events ends once its attempt is decided (a test helper fired its receipt).
      if (job.kind === 'send') {
        const attempt = (await this.#jobs.attempt(scope, job.invoice, job.attempt))?.attempt;
        if (!attempt || !['queued', 'in_flight', 'reconciling', 'submitted'].includes(attempt.state)) return (await this.#jobs.release(scope, job, { reason: 'decided' }, now)) ? 'done' : 'stale';
      }
      await this.#fastPath(key, wait);
      return 'not_due';
    }
    const claimed = await this.#jobs.claim(scope, job, now);
    if (!claimed) return 'leased';
    for (let run = 1; ; run++) {
      try {
        return claimed.kind === 'send' ? await this.#send(scope, claimed) : await this.#notify(scope, claimed);
      } catch (error) {
        // Another job of the invoice committed first (the fence still holds): read everything again.
        if (!(error instanceof UnitOfWorkConflict) || error.labels.includes('fence') || !error.labels.includes('version') || run === RUNS) {
          if (error instanceof UnitOfWorkConflict && error.labels.includes('fence')) return 'stale';
          throw error;
        }
      }
    }
  }

  async #fastPath(key: Key, waitMs: number) {
    if (this.#requeue) await this.#requeue(key, Math.min(MAX_DELAY_SECONDS, Math.max(0, Math.ceil(waitMs / 1000))));
  }

  /** The sandbox clock of a test scope (§2.2), real time in live. */
  async #clock(scope: TenantScope): Promise<{ clock: () => Date; offset: number }> {
    const offset = scope.mode === 'test' ? await this.#jobs.clockOffset(scope) : 0;
    return { clock: () => sandboxNow({ offset_ms: offset }, this.#now()), offset };
  }

  async #load(scope: TenantScope, job: JobRecord) {
    const [invoice, attempts] = await Promise.all([this.#jobs.invoice(scope, job.invoice), this.#jobs.attempts(scope, job.invoice)]);
    const current = attempts.find(entry => entry.attempt.number === job.attempt);
    return invoice && current ? { invoice, attempts, current } : undefined;
  }

  async #send(scope: TenantScope, job: JobRecord): Promise<RunResult> {
    const loaded = await this.#load(scope, job);
    if (!loaded) return this.#finish(scope, job, 'missing');
    const { invoice } = loaded;
    let stored = loaded.current;
    const { provider, context } = this.#provider(scope);
    const { clock, offset } = await this.#clock(scope);
    const files = this.#artifacts.company(scope);
    const ctx = context(scope, clock, files);
    let attempt = stored.attempt;
    const steps: { attempt: TransmissionAttempt; notification?: ProviderEvent }[] = [];
    let pending: ProviderEvent[] = (job.events ?? []) as unknown as ProviderEvent[];
    switch (nextAction(attempt, clock())) {
      case 'submit': {
        if (!attempt.prepared) {
          const canonical = await this.#artifacts.canonical(scope.company, invoice.artifacts!.canonical!.key);
          const prepared = await provider.prepare({ invoice_id: invoice.id, attempt: attempt.number, canonical }, ctx as never);
          const ref = await files.putPrepared(prepared.bytes);
          const recorded = await this.#jobs.recordPrepared(scope, job, stored, { ...attempt, prepared: ref, ...(prepared.file_name ? { file_name: prepared.file_name } : {}), updated_at: clock().toISOString() });
          if (!recorded) return 'stale';
          stored = recorded;
          attempt = recorded.attempt;
        }
        const profile = await this.#jobs.profile(scope);
        const failed = profile ? await lastLineFailures(await files.get(attempt.prepared!), { sha256: attempt.prepared!.sha256, profile, invoice: documentOf(invoice), number: invoice.numbering!.number, date: documentOf(invoice).date, mode: scope.mode }) : ['profile'];
        let outcome: SubmitOutcome;
        if (failed.length) {
          this.#log({ level: 'error', msg: 'worker.last_line_invariant', job: job.id, attempt: attempt.number, failed });
          outcome = { kind: 'rejected', issues: [LAST_LINE_ISSUE] };
        } else {
          const options = attempt.test_scenario ? { test_scenario: attempt.test_scenario } : {};
          assertSubmitOptions(scope.mode, attempt.adapter === 'sandbox' ? 'sandbox' : 'manual', options);
          outcome = await provider.submit({ invoice_id: invoice.id, attempt: attempt.number, idempotency_key: attempt.idempotency_key, prepared: attempt.prepared!, ...(attempt.file_name ? { file_name: attempt.file_name } : {}) }, options, ctx as never);
        }
        attempt = applySubmitOutcome(attempt, outcome, clock());
        if (failed.length) attempt = { ...attempt, operator_alarm: true };
        steps.push({ attempt });
        if (outcome.kind === 'accepted') pending = [...(outcome.events ?? [])];
        break;
      }
      case 'reconcile': {
        const result = await provider.reconcile({ invoice_id: invoice.id, attempt: attempt.number, idempotency_key: attempt.idempotency_key, prepared: attempt.prepared!, ...(attempt.file_name ? { file_name: attempt.file_name } : {}) }, ctx as never);
        attempt = applyReconcile(attempt, result, clock());
        steps.push({ attempt });
        break;
      }
      case 'wait': {
        const next = new Date(Date.parse(attempt.retry_at!) - offset).toISOString();
        await this.#jobs.release(scope, job, { next, reason: attempt.defer_reason ?? 'wait' }, this.#now());
        await this.#fastPath(jobKey(scope, job), Date.parse(next) - this.#now().getTime());
        return 'waiting';
      }
      case 'await_events': break;
      default: return this.#finish(scope, job, attempt.state);
    }
    // The provider's events, in order, once the clock reaches them; an event of another file is dropped with an alarm.
    const now = clock().getTime();
    const due = pending.filter(event => Date.parse(event.occurred_at) <= now).sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at));
    const later = pending.filter(event => Date.parse(event.occurred_at) > now);
    for (const event of due) {
      let next: TransmissionAttempt;
      try { next = applyEvent(attempt, event); } catch (error) {
        if (!(error instanceof AttemptEventMismatchError)) throw error;
        this.#log({ level: 'error', msg: 'worker.event_mismatch', job: job.id, field: error.field });
        continue;
      }
      if (next === attempt) continue;
      const notification = event.type === 'outbound.message' && next.notifications.length > attempt.notifications.length ? event : undefined;
      attempt = next;
      steps.push({ attempt, ...(notification ? { notification } : {}) });
    }
    const wake = later.length ? new Date(Math.min(...later.map(event => Date.parse(event.occurred_at))) - offset).toISOString() : undefined;
    if (!steps.length) {
      await this.#jobs.release(scope, job, wake ? { next: wake, events: later } : {}, this.#now());
      if (wake) await this.#fastPath(jobKey(scope, job), Date.parse(wake) - this.#now().getTime());
      return wake ? 'waiting' : 'done';
    }
    await this.#commit(scope, job, invoice, loaded.attempts, stored, steps, wake ? { next: wake, events: later } : {});
    if (wake) await this.#fastPath(jobKey(scope, job), Date.parse(wake) - this.#now().getTime());
    return wake ? 'waiting' : 'done';
  }

  /** A test helper's receipt for the attempt awaiting SdI (`POST /v1/test_helpers/invoices/{id}/sdi_notifications`). */
  async #notify(scope: TenantScope, job: JobRecord): Promise<RunResult> {
    const loaded = await this.#load(scope, job);
    const attempt = loaded?.current.attempt;
    // A retried NS request whose commit landed: the sandbox still forgets the file (idempotent).
    if (attempt?.state === 'rejected' && attempt.adapter === 'sandbox' && job.notification?.type === 'NS') {
      await this.#jobs.sandboxReject(scope, attempt.idempotency_key, attempt.errors ?? []);
      return this.#finish(scope, job, 'not_open');
    }
    if (!loaded || !attempt || (attempt.state !== 'submitted' && attempt.state !== 'in_flight') || attempt.adapter !== 'sandbox' || !attempt.prepared || !attempt.file_name || !job.notification) return this.#finish(scope, job, 'not_open');
    const { clock } = await this.#clock(scope);
    const files = this.#artifacts.company(scope);
    const at = clock();
    const { type, errors: codes } = job.notification;
    const sdi_id = attempt.sdi_id ?? await sandboxSdiId(attempt.invoice_id, attempt.number);
    const answered = await this.#jobs.sandboxRegistry(scope).answer(scope.company, attempt.idempotency_key);
    const errors = type === 'NS' ? (codes ?? []).map(code => sdiError(code, 'test_scenario', { hint: HELPER_HINT })) : undefined;
    const recipient = documentOf(loaded.invoice).delivery?.recipient_code;
    const receipt = buildReceipt({
      type, sdi_id, invoice_file_name: attempt.file_name, hash: attempt.prepared.sha256, received_at: new Date(answered?.received_at ?? attempt.updated_at), outcome_at: at,
      ...(recipient ? { recipient_code: recipient } : {}), ...(errors ? { errors } : {}), sequence: attempt.notifications.length + 1,
    });
    const xml = await files.put(encoder.encode(receipt.xml), 'application/xml');
    const ref = attempt.ref ?? { adapter: 'sandbox' as const, file_name: attempt.file_name, sdi_id };
    const event: ProviderEvent = {
      type: 'outbound.message', dedupe_key: `sandbox:${attempt.idempotency_key}:helper:${job.id}`, adapter: 'sandbox', occurred_at: at.toISOString(), raw: xml, ref,
      message: { type, file_name: receipt.file_name, sdi_id, xml, hash: attempt.prepared.sha256, ...(errors ? { errors } : {}), ...(type === 'RC' ? { delivered_at: at.toISOString() } : {}), ...(type === 'MC' ? { available_at: todayInRome(at) } : {}) },
    };
    const next = applyEvent(attempt, event);
    if (next === attempt) return this.#finish(scope, job, 'not_open');
    // The simulated SdI keeps what it decided: an RC or MC never overrides a file it rejects, and after a fired NS it
    // forgets the file (SdI keeps no rejected file), so a corrected resend is not a duplicate.
    if (type !== 'NS' && answered?.outcome === 'NS') return this.#finish(scope, job, 'sandbox_rejects');
    // The commit first (it holds only if no other outcome came in meanwhile), then the sandbox's memory; a retry after
    // a crash between the two finds the attempt rejected and forgets the file then (above).
    await this.#commit(scope, job, loaded.invoice, loaded.attempts, loaded.current, [{ attempt: next, notification: event }], {});
    if (type === 'NS') await this.#jobs.sandboxReject(scope, attempt.idempotency_key, errors ?? []);
    return 'done';
  }

  /**
   * One unit of work: the attempt (on its version), the invoice with its derived status (on its version), the job (on
   * the run's fence), and the events of each step: `sdi_notification.received` for a receipt, then `invoice.*` for
   * each transition (§4.4).
   */
  async #commit(scope: TenantScope, job: JobRecord, invoice: InvoiceRecord, attempts: readonly StoredAttempt[], stored: StoredAttempt, steps: readonly { attempt: TransmissionAttempt; notification?: ProviderEvent }[], change: { next?: string; events?: readonly ProviderEvent[] }) {
    return commitTransmission(this.#jobs.unitOfWork(scope, WORKER_ACTOR), scope, invoice, attempts, stored, steps, this.#now(), job, change);
  }

  /** Ends a run that changes nothing but the job. */
  async #finish(scope: TenantScope, job: JobRecord, reason: string): Promise<RunResult> {
    const released = await this.#jobs.release(scope, job, { reason }, this.#now());
    if (reason === 'missing') this.#log({ level: 'error', msg: 'worker.job_without_attempt', job: job.id });
    return released ? 'done' : 'stale';
  }
}

/**
 * Same versioned write for sandbox events, the direct handoff, the synchronous reply and asynchronous receipts.
 * A caller may add fences and a global filename claim to this exact transaction.
 */
export async function commitTransmission(
  unit: UnitOfWork, scope: TenantScope, invoice: InvoiceRecord, attempts: readonly StoredAttempt[], stored: StoredAttempt,
  steps: readonly { attempt: TransmissionAttempt; notification?: ProviderEvent }[], now: Date, job?: JobRecord,
  change: { next?: string; events?: readonly ProviderEvent[] } = {},
) {
  const others = attempts.filter(entry => entry.attempt.number !== stored.attempt.number).map(entry => entry.attempt);
  const stateOf = (attempt: TransmissionAttempt) => { const derived = deriveTransmission([...others, attempt])!; return { status: derived.status, phase: derived.phase }; };
  const final = steps.at(-1)!.attempt;
  const record = invoiceRecordSchema.parse({ ...invoice, ...transmissionSummary(deriveTransmission([...others, final])!, [...others, final], invoice.sdi, now), version: invoice.version + 1, updated: now.toISOString() });
  const object = eventObject(record);
  const events: EventInput[] = [];
  let previous = stateOf(stored.attempt);
  for (const step of steps) {
    const state = stateOf(step.attempt);
    const message = step.notification?.type === 'outbound.message' ? step.notification.message : undefined;
    if (message) events.push({ type: 'sdi_notification.received', object: { object: 'sdi_notification', invoice: invoice.id, revision: record.revision, version: record.version, attempt: step.attempt.number, type: message.type, file_name: message.file_name, sdi_id: message.sdi_id, livemode: scope.mode === 'live' } });
    events.push(...transitionEvents([previous, state]).map(type => ({ type, object })));
    previous = state;
  }
  // A change of an attempt that moves no status or phase (a rehearsal's outcome on an issued invoice, test mode).
  if (!events.some(event => event.type.startsWith('invoice.'))) events.push({ type: 'invoice.updated', object });
  unit.put(invoiceItem(scope, record), { when: whenVersion(invoice.version), label: 'version' });
  unit.put(transmissionItem(scope, final, stored.version + 1), { when: whenVersion(stored.version), label: 'version' });
  if (job) unit.update(jobKey(scope, job), jobRelease(jobKey(scope, job), change, now), { when: whenFence(job.fence), label: 'fence' });
  await unit.commit({
    // The last ones when a step passes more states than a commit holds: the final status is never dropped.
    event: events.slice(-MAX_EVENTS),
    audit: { action: 'invoice.transmission', target: invoice.id, details: { attempt: final.number, state: final.state, ...(final.sdi_id ? { sdi_id: final.sdi_id } : {}), ...(job ? { job: job.id } : {}) } },
  });
}

const whenVersion = (version: number) => ({ op: 'eq' as const, attr: 'version', value: version });
const whenFence = (fence: number) => ({ op: 'eq' as const, attr: 'fence', value: fence });

/**
 * The Lambda entry (infra/src/events.ts): the Ledger (`TABLE_NAME`), Workspace (`WORKSPACE_BUCKET`) and the
 * Outbox (`OUTBOX_QUEUE_URL`), to send a waiting job back with a delay.
 */
let lambdaWorker: ProviderWorker | undefined;
export async function handler(event: SQSEvent, context?: Pick<Context, 'getRemainingTimeInMillis'>): Promise<SQSBatchResponse> {
  lambdaWorker ??= await (async () => {
    const { SQSClient, SendMessageCommand } = await import('@aws-sdk/client-sqs');
    const { WORKSPACE_BUCKET, OUTBOX_QUEUE_URL } = process.env;
    if (!process.env.TABLE_NAME || !WORKSPACE_BUCKET || !OUTBOX_QUEUE_URL) throw new Error('TABLE_NAME, WORKSPACE_BUCKET and OUTBOX_QUEUE_URL are required');
    const sqs = new SQSClient({});
    const sender = process.env.SDI_SENDER_FUNCTION;
    const liveDispatch = async (key: Key) => {
      const { LambdaClient, InvokeCommand } = await import('@aws-sdk/client-lambda');
      const result = await new LambdaClient({ maxAttempts: 1 }).send(new InvokeCommand({
        FunctionName: sender, Payload: Buffer.from(messageBody('job', key)), InvocationType: 'RequestResponse',
      }));
      if (result.FunctionError || result.StatusCode !== 200 || Buffer.from(result.Payload ?? []).toString() !== 'true') {
        throw new Error('Production SdI sender failed');
      }
    };
    return new ProviderWorker({
      ...(sender ? { liveDispatch } : {}),
      jobs: new JobStore(kvFromEnv(process.env)), artifacts: s3WorkerArtifacts(WORKSPACE_BUCKET),
      requeue: async (key, delaySeconds) => { await sqs.send(new SendMessageCommand({ QueueUrl: OUTBOX_QUEUE_URL, MessageBody: messageBody('job', key), DelaySeconds: delaySeconds })); },
    });
  })();
  return lambdaWorker.handle(event, () => context?.getRemainingTimeInMillis?.() ?? Number.POSITIVE_INFINITY);
}

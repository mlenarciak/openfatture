import { evidence, evidenceSchema } from './attempt-evidence.js';
import { fenceNumber, historyConflict } from './numbering-history.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { compareDecimals, DOMAIN_ISSUES, domainIssueMessage, isInvoiceRegimeAllowed } from '@openfatture/domain';
import { isSdiErrorCode } from '@openfatture/fatturapa/sdi-codes';
import { canSendAgain, deriveTransmission, newAttempt, type TransmissionAttempt } from '@openfatture/providers/attempts';
import { parseTestScenario, TestScenarioError } from '@openfatture/providers/sandbox/scenario';
import { recordUsage } from '../repo/usage.js';
import { guardBilling } from './delivery-billing-store.js';
import { guardHistorical } from './historical-credit-source.js';
import { when } from '@openfatture/storage';
import {
  documentOf, fenceDirectBinding, INVOICE_STATUSES, invoiceItem, invoiceRecordSchema, jobItem, jobKey, keys, MAX_ATTEMPTS, transitionEvents, transmissionItem, transmissionSummary,
  type InvoiceRecord, type JobRecord,
} from '../repo/index.js';
import { companyAccess, type CompanyAccess } from './auth.js';
import { authorize, requireLiveActivated, requirePermission } from './authz.js';
import { withRetries } from './companies.js';
import { ulid } from './context.js';
import type { Locale } from './errors/catalog.js';
import { itemDetail, MAX_PROBLEM_ITEMS, ProblemError, type ProblemItem } from './errors/problem.js';
import { sdiErrorSchema, documentChecks } from './invoice-schemas.js';
import { checkAdjustment, fenceOriginal, issuerFingerprint, requireOriginal } from './invoice-notes.js';
import { requireReview } from './invoice-review.js';
import { requireExpectedDocument } from './numbering.js';
import { eventObject, idParams, presentSdiError, totalBreakdown } from './invoices.js';
import { absolutePath } from './fatturapa.js';
import { once, retryHeader } from './invoice-idempotency.js';
import type { FinalizeChecks, FinalizeMarker, LifecycleHelpers, LifecycleOptions } from './invoice-lifecycle.js';
import { json, problemResponses } from './schemas.js';

/**
 * Sending (plan §2.2, §3.8, §4.4; PR-35): `POST /v1/invoices/{id}/send` queues a transmission attempt and its job in
 * one transaction with the invoice, now `submitting`; the provider worker (src/handlers/provider-worker.ts) hands the
 * file to the provider and the invoice follows the attempt's outcome. In test mode the provider is the sandbox, which
 * simulates SdI. Verified live companies can use the dedicated production SdICoop worker. Also the attempts of an
 * invoice and, in test mode, the test helper that fires an SdI notification.
 */
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const AMOUNT = /^-?\d{1,11}\.\d{2}$/;
/** Test mode stays on the sandbox. */
export const SEND_ATTEMPT_ADAPTER = 'sandbox';
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const rawBody = { validatorCompiler: (route: { schema: unknown; httpPart?: string }) => (route.httpPart === 'body' ? (data: unknown) => ({ value: data }) : validatorCompiler(route as never)) };

export const sendRequestSchema = z.strictObject({
  ...documentChecks,
  finalize: z.boolean().optional().describe('Finalize a draft first, as `POST …/finalize` does (API-10); a finalized invoice is sent as it is.'),
  test_scenario: z.strictObject({
    outcome: z.enum(['RC', 'MC', 'NS', 'TF']).describe('The SdI outcome to simulate: RC delivered, MC not delivered, NS rejected, TF transmission failure at the provider.'),
    errors: z.array(z.string().regex(/^\d{5}$/)).min(1).max(200).optional().describe('NS only: official SdI error codes.'),
    delay: z.string().max(40).optional().describe('ISO 8601 duration on the sandbox clock from reception to the outcome, at most P30D; not with TF.'),
  }).optional().describe('Test mode only (`422` in live): the outcome the sandbox simulates for this send, whatever the recipient code.'),
  expected_total: z.string().regex(AMOUNT).optional().describe('A check: when ImportoTotaleDocumento differs, nothing is sent (`422`, `total_mismatch`; the breakdown only for callers who read invoices). With `finalize: true` it is checked as finalize derives the draft today, so nothing is numbered either.'),
}).meta({ id: 'InvoiceSendRequest', description: 'Everything is optional: an empty body sends the finalized invoice.', examples: [{}, { test_scenario: { outcome: 'NS', errors: ['00423'] } }] });

const notificationRequestSchema = z.strictObject({
  type: z.enum(['RC', 'MC', 'NS']).describe('RC delivered, MC not delivered (in the customer\'s reserved area, issued), NS rejected.'),
  errors: z.array(z.string().regex(/^\d{5}$/)).min(1).max(200).optional().describe('NS only: official SdI error codes.'),
}).meta({ id: 'SdiNotificationRequest', description: 'The SdI notification the sandbox fires for the invoice\'s attempt awaiting SdI.', examples: [{ type: 'RC' }, { type: 'NS', errors: ['00404'] }] });

const ATTEMPT_STATES = ['queued', 'in_flight', 'reconciling', 'submitted', 'delivered', 'not_delivered', 'rejected', 'failed'] as const;
/**
 * What `send` and the test helper answer: the invoice's ID and status and the attempt concerned, nothing of the
 * invoice's content. `invoices:send` reads nothing (§5.2): a send-only caller learns only what its own request did.
 */
const transmissionRef = z.object({
  number: z.int().min(1).describe('The attempt\'s identifier within the invoice, from 1: `number` in `GET /v1/invoices/{id}/transmissions`.'),
  state: z.enum(ATTEMPT_STATES).describe('The attempt\'s state now (`queued` right after a send).'),
});
const ackFields = { invoice: z.string().describe('The invoice\'s ID.'), livemode: z.boolean() };
const READ_FOR_MORE = 'Read the invoice, with a role or key that reads invoices, for the rest.';
export const sendResultSchema = z.object({
  object: z.literal('invoice_send'), ...ackFields,
  status: z.enum(INVOICE_STATUSES).describe(`The invoice's status now: \`submitting\` (an issued invoice rehearsing a resubmission in test mode keeps its status). ${READ_FOR_MORE}`),
  transmission: transmissionRef.describe('The new transmission attempt.') })
  .meta({ id: 'InvoiceSendResult', description: 'The send, queued: the invoice and its new transmission attempt (no invoice content).', examples: [{ object: 'invoice_send', invoice: 'inv_01JZ8X2Q4M7N3P5R6S7T8V9W0X', livemode: false, status: 'submitting', transmission: { number: 1, state: 'queued' } }] });
const notificationResultSchema = z.object({
  object: z.literal('sdi_notification_request'), ...ackFields,
  status: z.enum(INVOICE_STATUSES).describe(`The invoice's status before the notification is applied: \`submitted\` (or \`submitting\` while in flight). ${READ_FOR_MORE}`),
  transmission: transmissionRef.describe('The attempt the notification answers, before it is applied.') })
  .meta({ id: 'SdiNotificationResult', description: 'The notification, queued for the attempt awaiting the simulated SdI (no invoice content).', examples: [{ object: 'sdi_notification_request', invoice: 'inv_01JZ8X2Q4M7N3P5R6S7T8V9W0X', livemode: false, status: 'submitted', transmission: { number: 1, state: 'submitted' } }] });

const transmissionErrorSchema = sdiErrorSchema.extend({ detail: z.string().optional().describe('What exactly failed, when the validator knows (never a value of the file).') });
export const transmissionSchema = z.object({
  evidence: evidenceSchema.optional().describe('Observed milestones and the exact archive pair. Absent on older API versions. Unknown times are null.'),
  object: z.literal('transmission'), invoice: z.string(), number: z.int().min(1).describe('The attempt\'s number, from 1.'), livemode: z.boolean(), adapter: z.string(),
  state: z.enum(ATTEMPT_STATES),
  file_name: z.string().nullable(), sdi_id: z.string().nullable(), provider_state: z.string().nullable(),
  prepared: z.object({ sha256: z.string(), bytes: z.int() }).nullable().describe('The file as handed to the provider.'),
  test_scenario: z.object({ outcome: z.string(), errors: z.array(z.string()).optional(), delay: z.string().optional() }).nullable().describe('The `test_scenario` the attempt was sent with.'), retry_at: z.string().nullable(), defer_reason: z.string().nullable(),
  delivered_at: z.string().nullable(), available_at: z.string().nullable(),
  errors: z.array(transmissionErrorSchema).describe('NS: every error of the rejection receipt.'),
  issues: z.array(z.object({ code: z.string(), message: z.string() })).describe('`failed`: why the file never reached SdI.'),
  notifications: z.array(z.object({ type: z.string(), file_name: z.string() })).describe('The SdI receipts of this attempt, in order.'),
  operator_alarm: z.boolean(), hash_mismatch: z.boolean(), created: z.string(), updated: z.string(),
}).meta({ id: 'Transmission', description: 'One transmission attempt of an invoice (§3.8): its file, the provider\'s handle and SdI\'s answer.' });
const EXAMPLE_ATTEMPT = {
  object: 'transmission', invoice: 'inv_01JZ8X2Q4M7N3P5R6S7T8V9W0X', number: 1, livemode: false, adapter: 'sandbox', state: 'delivered',
  file_name: 'IT01234567890_a1B2c.xml', sdi_id: '123456789', provider_state: 'received', prepared: { sha256: 'a'.repeat(64), bytes: 2048 },
  test_scenario: null, retry_at: null, defer_reason: null, delivered_at: '2026-12-07T10:00:05.000Z', available_at: null, errors: [], issues: [],
  notifications: [{ type: 'RC', file_name: 'IT01234567890_a1B2c_RC_001.xml' }], operator_alarm: false, hash_mismatch: false,
  created: '2026-12-07T10:00:00.000Z', updated: '2026-12-07T10:00:05.000Z',
} as const;
const transmissionListSchema = z.object({ object: z.literal('list'), data: z.array(transmissionSchema), has_more: z.literal(false), next_cursor: z.null() })
  .meta({ id: 'TransmissionList', description: 'The attempts of an invoice, in order.', examples: [{ object: 'list', data: [EXAMPLE_ATTEMPT], has_more: false, next_cursor: null }] });

function presentAttempt(attempt: TransmissionAttempt, livemode: boolean, locale: Locale) {
  return {
    evidence: evidence(attempt, livemode),
    object: 'transmission' as const, invoice: attempt.invoice_id, number: attempt.number, livemode, adapter: attempt.adapter, state: attempt.state,
    file_name: attempt.file_name ?? null, sdi_id: attempt.sdi_id ?? null, provider_state: attempt.provider_state ?? null,
    prepared: attempt.prepared ? { sha256: attempt.prepared.sha256, bytes: attempt.prepared.bytes } : null,
    test_scenario: attempt.test_scenario ? { outcome: attempt.test_scenario.outcome, ...(attempt.test_scenario.errors ? { errors: [...attempt.test_scenario.errors] } : {}), ...(attempt.test_scenario.delay ? { delay: attempt.test_scenario.delay } : {}) } : null,
    retry_at: attempt.retry_at ?? null, defer_reason: attempt.defer_reason ?? null, delivered_at: attempt.delivered_at ?? null, available_at: attempt.available_at ?? null,
    errors: (attempt.errors ?? []).map(error => ({ ...presentSdiError(error, locale), summary: error.summary[locale], hint: error.hint[locale], ...(error.detail ? { detail: error.detail[locale] } : {}) })),
    issues: (attempt.issues ?? []).map(issue => ({ code: issue.code, message: issue.message[locale] })),
    notifications: attempt.notifications.map(({ type, file_name }) => ({ type, file_name })),
    operator_alarm: attempt.operator_alarm, hash_mismatch: attempt.hash_mismatch === true, created: attempt.created_at, updated: attempt.updated_at,
  };
}

/** A `test_scenario` refusal (packages/providers) as `422 validation_failed` items. */
const scenarioProblem = (error: TestScenarioError, locale: Locale) => new ProblemError('validation_failed', { errors: error.issues.slice(0, MAX_PROBLEM_ITEMS).map(issue => ({ pointer: issue.pointer, code: issue.code, detail: issue.message[locale] })) });
/** RFC 6901: `~` and `/` in a member name. */
const pointerTo = (name: string) => `/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`;
/** The body's own checks: an object, and only the members of `sendRequestSchema`. */
function sendBody(body: unknown, locale: Locale): FinalizeChecks & { finalize?: boolean; test_scenario?: unknown } {
  const value = body === undefined || body === null ? {} : body;
  if (!isObject(value)) throw new ProblemError('validation_failed', { errors: [{ pointer: '', code: 'invalid_type', detail: itemDetail('invalid_type', locale) }] });
  const errors: ProblemItem[] = Object.keys(value).filter(name => !Object.hasOwn(sendRequestSchema.shape, name)).slice(0, MAX_PROBLEM_ITEMS).map(name => ({ pointer: pointerTo(name), code: 'unrecognized_keys', detail: itemDetail('unrecognized_keys', locale) }));
  for (const key of ['expected_number', 'expected_date', 'expected_review_hash'] as const) {
    if (!documentChecks[key].safeParse(value[key]).success) {
      const code = typeof value[key] === 'string' ? 'invalid_format' : 'invalid_type';
      errors.push({ pointer: '/' + key, code, detail: itemDetail(code, locale) });
    }
  }
  if (value.finalize !== undefined && typeof value.finalize !== 'boolean') errors.push({ pointer: '/finalize', code: 'invalid_type', detail: itemDetail('invalid_type', locale) });
  // The codes of `POST …/finalize`'s body (zod): a string that is no amount is `invalid_format`, anything else `invalid_type`.
  if (value.expected_total !== undefined && !(typeof value.expected_total === 'string' && AMOUNT.test(value.expected_total))) {
    const code = typeof value.expected_total === 'string' ? 'invalid_format' : 'invalid_type';
    errors.push({ pointer: '/expected_total', code, detail: itemDetail(code, locale) });
  }
  if (errors.length) throw new ProblemError('validation_failed', { errors: errors.slice(0, MAX_PROBLEM_ITEMS) });
  return value as FinalizeChecks & { finalize?: boolean; test_scenario?: unknown };
}

/**
 * A finalized invoice's `expected_total` against its stored ImportoTotaleDocumento: `422 total_mismatch`, the item
 * finalize's derivation gives (a draft's is checked there, before a number is taken). The computed total and its parts
 * only for a caller who may read the invoice: `invoices:send` reads nothing (§5.2), and a send-only key learns no amount.
 */
function totalMatches(expected: string, totals: ReturnType<typeof documentOf>['totals'], locale: Locale, reads: boolean) {
  if (compareDecimals(expected, totals.document_total, 'amount') === 0) return;
  const message = domainIssueMessage('total_mismatch', locale) ?? '';
  const detail = reads ? `${message} ${totalBreakdown(totals.document_total, totals, locale)}` : message;
  throw new ProblemError('validation_failed', { errors: [{ pointer: '/expected_total', code: 'total_mismatch', detail, fatturapa_path: absolutePath(DOMAIN_ISSUES.total_mismatch.fatturapa_path ?? '') }] });
}

export function sendRoutes(app: FastifyInstance, options: LifecycleOptions, helpers: Pick<LifecycleHelpers, 'read' | 'matches' | 'scopeOf'> & { finalize: (access: CompanyAccess, request: FastifyRequest, locale: Locale, checks?: FinalizeChecks, marker?: FinalizeMarker) => Promise<{ record: InvoiceRecord }> }) {
  const { storage, now } = options;
  const repository = storage.repository;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { read, matches } = helpers;
  /**
   * §5.2 send: owners and admins; members and approvers while no approval is required (approvals arrive with PR-33,
   * so none is yet); keys with `invoices:send`, where an agent key needs a person's approval, which no route grants yet.
   */
  const sender = async (request: FastifyRequest) => {
    const access = await companyAccess(request, repository);
    const decision = requirePermission(access.subject, 'invoices.send', { approval_required: false });
    if (decision.approval) throw new ProblemError('approval_required');
    return access;
  };

  api.post('/invoices/:id/send', {
    ...rawBody,
    schema: {
      operationId: 'sendInvoice', summary: 'Send an invoice to SdI', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Invia una fattura allo SdI' } },
      description: 'Queues a finalized invoice for SdI: a new transmission attempt and its job are saved with the invoice, now `submitting` (`sdi.phase: queued`), and the provider worker takes it from there. The answer names the invoice, its status and the new attempt, and nothing of the invoice\'s content (`invoices:send` reads nothing); read the invoice, or wait for `invoice.delivered`, `invoice.rejected`, …, for the outcome. In test mode the provider is the sandbox, which simulates SdI with real codes and receipts and never reaches it: choose the outcome with a magic recipient code or `test_scenario`. A rejected invoice, or one whose transmission failed, is sent again as a new attempt; anything still in transmission is `409 transmission_in_progress`, an issued one `409 invoice_already_issued` (in test mode it may be sent again with a `test_scenario`, to rehearse a resubmission). `finalize: true` finalizes a draft first (it also needs `invoices:issue`). `If-Match` is for callers who read the invoice (a send-only key has no ETag to send); `expected_total` refuses the send when the total differs (with `finalize: true`, in finalize\'s derivation as of today, before a number is taken), with the breakdown only for callers who read invoices. Live mode needs an activated company (`403 live_mode_not_activated`), a verified VAT number and an active direct SdICoop connection (`409 live_transmission_unavailable`). A live XML already downloaded for manual delivery cannot be queued (`409 invoice_exported`). A timeout after handoff requires reconciliation before another send. Owners and admins, members and approvers, or keys with `invoices:send` (an agent key needs an approval: `403 approval_required`).',
      security, 'x-openfatture-scopes': ['invoices:send'],
      'x-openfatture-response-headers': { 200: ['Idempotent-Replayed'] },
      headers: headers.extend({ 'if-match': z.string().optional(), ...retryHeader }), params: idParams, body: sendRequestSchema.nullish(), 'x-openfatture-optional-body': true,
      response: { 200: json('The send, queued.', sendResultSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await sender(request);
    requireLiveActivated(access.company, access.mode);
    const locale = request.locale!;
    const body = sendBody(request.body, locale);
    const reads = authorize(access.subject, 'invoices.read').allowed;
    let test_scenario: TransmissionAttempt['test_scenario'];
    if (body.test_scenario !== undefined) {
      try { test_scenario = parseTestScenario(access.mode, body.test_scenario); } catch (error) { if (error instanceof TestScenarioError) throw scenarioProblem(error, locale); throw error; }
    }
    const binding = async () => {
      if (access.mode !== 'live') return;
      const bound = options.directSdi && await repository.directBinding(access.scope);
      if (!bound) throw new ProblemError('live_transmission_unavailable');
      return bound;
    };
    await binding();
    return once(repository, now, request, access, `/v1/invoices/${request.params.id}/send`, async lease => {
      let finalizedVersion = lease?.checkpoint?.version;
      if (finalizedVersion !== undefined) requirePermission(access.subject, 'invoices.finalize');
      const draft = body.finalize === true ? await read(access.scope, request.params.id) : undefined;
      if (finalizedVersion === undefined && draft?.status === 'draft') {
        // Finalizing is its own permission (§5.2), which also reads invoices. `expected_total` joins finalize's derivation
        // as of today, so a draft whose total moved since its last write (a profile change) is refused before any
        // number is read or taken, exactly as `POST …/finalize` with `expected_total` (FinalizeChecks).
        requirePermission(access.subject, 'invoices.finalize');
        const completed = await helpers.finalize(access, request, locale, body,
          item => lease?.numbered(item.id, item.version, now().getTime()));
        finalizedVersion = completed.record.version;
      }
      const { record, job, attempt } = await withRetries(async () => {
        const current = await read(access.scope, request.params.id);
        // `If-Match` names the version the client read: the draft's when this request finalized it.
        // A concurrent reopen and refinalize can keep the number and amount. Queue only this exact version.
        if (finalizedVersion === undefined) matches(request, current);
        else if (current.version !== finalizedVersion) throw new ProblemError('precondition_failed');
        if (current.status === 'draft' || current.status === 'voided' || !current.numbering || !current.artifacts?.canonical) throw new ProblemError('invoice_not_finalized');
        // A finalized invoice's totals are fixed: they are checked as stored (this request's finalize checked them already).
        requireExpectedDocument(body, current.numbering.number, documentOf(current).date, locale);
        requireReview(body.expected_review_hash, documentOf(current), current.livemode, locale);
        if (body.expected_total !== undefined) totalMatches(body.expected_total, documentOf(current).totals, locale, reads);
        const bound = await binding();
        if (bound && current.artifacts.canonical.downloaded_at) throw new ProblemError('invoice_exported');
        const attempts = (await repository.transmissions(access.scope, current.id)).map(entry => entry.attempt);
        const allowed = canSendAgain(attempts, { mode: access.mode, ...(test_scenario ? { test_scenario } : {}) });
        if (!allowed.ok) throw new ProblemError(allowed.reason === 'already_issued' ? 'invoice_already_issued' : allowed.reason === 'awaiting_operator' ? 'transmission_awaiting_operator' : 'transmission_in_progress');
        // SEC-03: an attempt failed closed with an operator alarm (the last-line invariant): no send until an operator decides.
        if (attempts.some(attempt => attempt.operator_alarm)) throw new ProblemError('transmission_awaiting_operator');
        const number = Math.max(0, ...attempts.map(attempt => attempt.number)) + 1;
        if (number > MAX_ATTEMPTS) throw new ProblemError('transmission_attempts_exhausted');
        const stamp = now();
        const attempt = newAttempt({ invoice_id: current.id, number, adapter: bound ? 'sdi-direct' : SEND_ATTEMPT_ADAPTER, now: stamp, ...(test_scenario ? { test_scenario } : {}) });
        const before = deriveTransmission(attempts);
        const after = deriveTransmission([...attempts, attempt])!;
        const updated = invoiceRecordSchema.parse({ ...current, ...transmissionSummary(after, [...attempts, attempt], current, stamp), version: current.version + 1, updated: stamp.toISOString() });
        const queued: JobRecord = { object: 'job', id: `job_${ulid(stamp.getTime())}`, kind: 'send', invoice: current.id, attempt: number, state: 'queued', fence: 0, next_attempt_at: stamp.toISOString(), created: stamp.toISOString(), updated: stamp.toISOString() };
        const unit = repository.unitOfWork(access.scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
        // Direct binding fences its own profile. Use the same version condition in the sandbox.
        const snapshot = bound ? { profile: bound.profile.profile, profileVersion: bound.profile.version } : await helpers.scopeOf(access);
        const { profile } = snapshot;
        fenceNumber(unit, access.scope, profile.identity.vat_number, current.numbering.year, current.numbering.number);
        if (!bound) unit.check(keys.profile(access.scope), when.eq('version', snapshot.profileVersion), 'version');
        if (!isInvoiceRegimeAllowed(profile, documentOf(current)) ||
          (current.issuer_fingerprint !== undefined && current.issuer_fingerprint !== issuerFingerprint(profile))) {
          throw new ProblemError('validation_failed', { errors: [{ pointer: '/tax_regime', code: 'invoice.issuer_changed',
            detail: locale === 'it' ? 'Verifica l’identità e il regime fiscale dell’emittente prima dell’invio.'
              : 'Check the issuer identity and enabled tax regimes before sending.' }] });
        }
        if (current.origin_invoice) {
          const original = requireOriginal(await helpers.read(access.scope, current.origin_invoice), profile);
          checkAdjustment(original, documentOf(current), documentOf(current).type === 'credit_note' ? 'credit_note' : 'debit_note', locale);
          fenceOriginal(unit, access.scope, original);
        }
        await guardBilling(storage, unit, access, current, { profile });
        const historicalReview = await guardHistorical(repository, options.artifacts, access.scope, unit, current, current, snapshot.profileVersion, 'send');
        if (bound) fenceDirectBinding(unit, access.scope, bound);
        unit.put(invoiceItem(access.scope, updated), { when: when.eq('version', current.version), label: 'version' });
        // A concurrent send numbers its attempt the same: one of the two commits, the other reads again (and is refused).
        unit.put(transmissionItem(access.scope, attempt, 1), { when: when.itemAbsent, label: 'version' });
        if (number === 1) recordUsage(unit, access.scope, access.actor, 'outbound_queued', current.id, stamp.toISOString());
        unit.put(jobItem(access.scope, queued), { when: when.itemAbsent, label: 'job' });
        const states = [before && { status: before.status, phase: before.phase }, { status: after.status, phase: after.phase }];
        // A rehearsal on an issued invoice (test mode) changes no status: `invoice.updated` reports the new attempt.
        const types = transitionEvents(states);
        await unit.commit({
          idempotency: lease?.finish({
            status: 200, resource_id: updated.id, version: updated.version, attempt: attempt.number,
            invoice_status: updated.status, issued: finalizedVersion !== undefined,
          }, now().getTime(), finalizedVersion),
          event: (types.length ? types : ['invoice.updated' as const]).map(type => ({ type, object: eventObject(updated) })),
          audit: { action: 'invoice.send', target: current.id, details: { attempt: number, adapter: attempt.adapter, ...(historicalReview ? { review_sha256: historicalReview } : {}), ...(test_scenario ? { test_scenario: { ...test_scenario } } : {}) } },
        }).catch(historyConflict);
        return { record: updated, job: queued, attempt };
      });
      options.dispatchJob?.(jobKey(access.scope, job));
      return { object: 'invoice_send' as const, invoice: record.id, livemode: record.livemode, status: record.status, transmission: { number: attempt.number, state: attempt.state } };
    }, async entry => {
      // Return the original acknowledgement. A send-only key cannot poll the invoice or
      // discover later outcomes by replaying a successful request.
      if (entry.status !== 200 || entry.resource_id !== request.params.id || !entry.attempt) throw new ProblemError('service_unavailable');
      if (entry.issued) requirePermission(access.subject, 'invoices.finalize');
      const acknowledgement = sendResultSchema.parse({
        object: 'invoice_send', invoice: entry.resource_id, livemode: access.mode === 'live',
        status: entry.invoice_status, transmission: { number: entry.attempt, state: 'queued' },
      });
      reply.header('Idempotent-Replayed', 'true');
      return acknowledgement;
    });
  });

  api.get('/invoices/:id/transmissions', {
    schema: {
      operationId: 'listInvoiceTransmissions', summary: 'List the transmission attempts of an invoice', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Elenca i tentativi di trasmissione di una fattura' } },
      description: 'Every attempt to send the invoice, in order (\"attempt 2 of 2\", SEC-06): the file, the provider\'s handle, SdI\'s IdentificativoSdI, the outcome with every error of a rejection, and the receipts. Any role that reads invoices, or keys with `invoices:read`, `invoices:write` or `invoices:issue`.',
      security, 'x-openfatture-scopes': ['invoices:read'], 'x-openfatture-localised': true, headers, params: idParams,
      response: { 200: json('The attempts, oldest first.', transmissionListSchema), ...problemResponses },
    },
  }, async request => {
    const access = await companyAccess(request, repository);
    requirePermission(access.subject, 'invoices.read');
    const current = await read(access.scope, request.params.id);
    const attempts = await repository.transmissions(access.scope, current.id);
    return { object: 'list' as const, data: attempts.map(entry => presentAttempt(entry.attempt, access.mode === 'live', request.locale!)), has_more: false as const, next_cursor: null };
  });

  api.post('/test_helpers/invoices/:id/sdi_notifications', {
    schema: {
      operationId: 'fireSdiNotification', summary: 'Fire an SdI notification (test mode)', tags: ['Test helpers'], 'x-i18n': { it: { summary: 'Simula una notifica dello SdI (modalità test)' } },
      description: 'Test mode only (`404` in live): the sandbox answers the invoice\'s attempt that reached the simulated SdI and has no outcome yet (status `submitted`, for example after a `test_scenario` with a `delay`, or the recipient code `SL00000`) with a receipt of `type` now, instead of what was scheduled: RC delivered, MC not delivered (issued: in the customer\'s reserved area), NS rejected with `errors` (the sandbox then forgets the file, as SdI keeps no rejected file). An RC or MC over a file the sandbox itself rejects is ignored. The receipt is applied in a moment; the answer names the invoice and the attempt, nothing of the invoice\'s content: read the invoice, or wait for its event. Anything else is `409 transmission_not_open`. Who may send invoices, or keys with `invoices:send`.',
      security, 'x-openfatture-scopes': ['invoices:send'], headers, params: idParams, body: notificationRequestSchema,
      response: { 202: json('The notification, queued.', notificationResultSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    // Live first: test helpers do not exist there (§2.2), whoever asks. A simulation needs no person's approval.
    const access = await companyAccess(request, repository);
    if (access.mode !== 'test') throw new ProblemError('route_not_found');
    requirePermission(access.subject, 'invoices.send', { approval_required: false });
    const locale = request.locale!;
    const { type, errors } = request.body;
    const refused: ProblemItem[] = [];
    if (type === 'NS' && !errors) refused.push({ pointer: '/errors', code: 'test_scenario.errors_required', detail: locale === 'it' ? 'Con type NS, errors deve contenere almeno un codice di errore SdI.' : 'With type NS, errors must hold at least one SdI error code.' });
    if (type !== 'NS' && errors) refused.push({ pointer: '/errors', code: 'test_scenario.errors_only_with_ns', detail: locale === 'it' ? 'errors è ammesso solo con type NS.' : 'errors is allowed with type NS only.' });
    (errors ?? []).forEach((code, index) => { if (!isSdiErrorCode(code)) refused.push({ pointer: `/errors/${index}`, code: 'test_scenario.unknown_sdi_code', detail: locale === 'it' ? 'Il codice non è tra quelli usati dallo SdI.' : 'The code is not one SdI uses.' }); });
    if (refused.length) throw new ProblemError('validation_failed', { errors: refused.slice(0, MAX_PROBLEM_ITEMS) });
    const current = await read(access.scope, request.params.id);
    const attempts = (await repository.transmissions(access.scope, current.id)).map(entry => entry.attempt);
    const open = attempts.filter(attempt => attempt.state === 'submitted' || attempt.state === 'in_flight').sort((a, b) => b.number - a.number)[0];
    // Never over an issued invoice (a rehearsal attempt): SdI's verdict on the copy is the sandbox's own (00404).
    if (!open || open.adapter !== 'sandbox' || current.fiscal_issuance === 'issued') throw new ProblemError('transmission_not_open');
    const stamp = now();
    const requested: JobRecord = {
      object: 'job', id: `job_${ulid(stamp.getTime())}`, kind: 'sandbox_notification', invoice: current.id, attempt: open.number, state: 'queued', fence: 0,
      next_attempt_at: stamp.toISOString(), notification: { type, ...(errors ? { errors } : {}) }, created: stamp.toISOString(), updated: stamp.toISOString(),
    };
    // A job request: the worker applies the receipt and commits the invoice's change with its events.
    await repository.unitOfWork(access.scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {})
      .put(jobItem(access.scope, requested), { when: when.itemAbsent })
      .commit({ audit: { action: 'test_helper.sdi_notification', target: current.id, details: { attempt: open.number, type, ...(errors ? { errors: errors.slice(0, 20) } : {}) } } });
    options.dispatchJob?.(jobKey(access.scope, requested));
    return reply.code(202).send({ object: 'sdi_notification_request' as const, invoice: current.id, livemode: current.livemode, status: current.status, transmission: { number: open.number, state: open.state } });
  });
}

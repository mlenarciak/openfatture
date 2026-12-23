import { fenceNumber, historyConflict } from './numbering-history.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { guardBilling } from './delivery-billing-store.js';
import { requireReview, reviewHash } from './invoice-review.js';
import type { WriteOp } from '@openfatture/storage';
import { once, retryHeader } from './invoice-idempotency.js';
import { guardHistorical } from './historical-credit-source.js';
import { transition } from './historical-credit-pool.js';
import { lineOrigins, checkAdjustment, creditReservation, fenceOriginal, issuerFingerprint, requireOriginal } from './invoice-notes.js';
import { MAX_REGISTER_SEQUENCE, requireExpectedDocument } from './numbering.js';
import { decimalToUnits, invoiceToInput, todayInRome, type DeriveResult, type Invoice, type SeriesContext } from '@openfatture/domain';
import { TransactionConflictError, when, type Key } from '@openfatture/storage';
import { retainedUntil, type ArtifactStore } from '../artifacts.js';
import {
  counterDateOps, counterKey, counterSchema, documentOf, entityOf, formatNumber, INVOICE_STATUSES, TRANSMISSION_STATUSES, invoiceIndexOps, invoiceItem, invoiceListQuery, invoiceRecordSchema, releaseNumberOps, takeNumberOps,
  keys, UnitOfWorkConflict, type CustomerRecord, type InvoiceRecord, type InvoiceStatus, type Numbering, type Series, type TenantScope,
} from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { requireLiveActivated, requirePermission, type Action } from './authz.js';
import type { Locale } from './errors/catalog.js';
import { MAX_PROBLEM_ITEMS, ProblemError, type ProblemItem } from './errors/problem.js';
import { artifactLinkSchema, finalizeRequestSchema, invoiceSchema, invoiceSummarySchema, reopenRequestSchema } from './invoice-schemas.js';
import { deriveInput, eventObject, idParams, invalid, keptWarnings, notice, present, problemItem, renderCheck, storedWarnings, type DeriveScope, type InvoiceOptions } from './invoices.js';
import { json, problemResponses } from './schemas.js';
import { sendRoutes } from './send.js';

/**
 * The invoice lifecycle (plan §3.7, §3.8; PR-31b): `finalize` (ARCH-05, FISC-01), `reopen` and `void` (FISC-09), the
 * canonical XML artifact (FISC-05) and the yearly summary (API-03). The helpers are `invoiceRoutes`' own (invoices.ts),
 * so a lifecycle step reads, derives and refuses exactly as a draft write does.
 */
export interface LifecycleHelpers {
  authorized(request: FastifyRequest, action: Action): Promise<CompanyAccess>;
  read(scope: TenantScope, id: string): Promise<InvoiceRecord>;
  scopeOf(access: CompanyAccess): Promise<DeriveScope>;
  customerRecordOf(scope: TenantScope, input: unknown): Promise<CustomerRecord | undefined>;
  seriesOf(scope: TenantScope, code?: string): Promise<Series | undefined>;
  refusals(scope: TenantScope, raw: unknown, invoice: Invoice, locale: Locale, allowAdjustment?: boolean): Promise<Array<ProblemItem & { pointer: string }>>;
  derivedParts(result: DeriveResult & { invoice: Invoice }, raw: unknown): Pick<InvoiceRecord, 'document' | 'defaults' | 'warnings'>;
  fits(record: InvoiceRecord, scope: TenantScope, locale: Locale): void;
  matches(request: FastifyRequest, record: InvoiceRecord): void;
  staleness(access: CompanyAccess, record: InvoiceRecord): Promise<boolean>;
  tagged(reply: FastifyReply, record: InvoiceRecord, locale: Locale): FastifyReply;
}
export interface LifecycleOptions extends InvoiceOptions {
  readonly directSdi?: boolean;
  readonly artifacts: ArtifactStore;
  /** Runs a job the API just committed (local and self-hosted runs: the provider worker in process); hosted, the stream router queues it. */
  readonly dispatchJob?: (key: Key) => void;
}

/** ARCH-05 step 5: a finalize whose number another one took first tries again, at most this many times in all. */
export const FINALIZE_ATTEMPTS = 5;
/** These optimistic checks apply only to the current request and never set the allocated number. */
export type FinalizeMarker = (record: InvoiceRecord) => WriteOp | undefined;
export type FinalizeChecks = z.output<typeof finalizeRequestSchema>;
/** No new attempt starts after this long, so a finalize ends well within the API Lambda's 29-second timeout. */
const FINALIZE_BUDGET_MS = 12_000;
/** A presigned download lives this long (SEC-04: short-lived). */
const DOWNLOAD_SECONDS = 300;
/** The summary reads at most this many pages of up to 100 invoices, for at most this long; `complete` says whether it read them all. */
const SUMMARY_PAGES = 100;
const SUMMARY_BUDGET_MS = 10_000;
/**
 * The statuses whose invoices hold an issued number and count in the summary's totals: finalized, and every
 * transmission status (PR-35), a rejected or failed one included: it keeps its number and is sent again under it.
 */
const NUMBERED: ReadonlySet<InvoiceStatus> = new Set(['finalized', ...TRANSMISSION_STATUSES]);
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const ifMatchHeaders = headers.extend({ 'if-match': z.string().optional() });
const YEAR_NOT_OPEN = { en: 'The numbers of {year} were given before this company was created here ({created}), so its next number of {year} is unknown. Date the invoice in {created} or later, or number it in the software used in {year}.', it: 'I numeri del {year} sono stati assegnati prima che l’azienda fosse creata qui ({created}), quindi il suo prossimo numero del {year} non è noto. Data la fattura nel {created} o dopo, oppure numerala con il software usato nel {year}.' };
const SERIES_HELD = { en: 'This invoice keeps the number it was given in series {series}: its series cannot change. Leave `series` out, or set it back.', it: 'Questa fattura mantiene il numero ricevuto nella serie {series}: la serie non può cambiare. Ometti `series` oppure ripristinala.' };
/** A reopened draft already has a legal number, including the code of its original register. */
export function requireHeldSeries(requested: unknown, held: string, locale: Locale): void {
  if (requested !== undefined && requested !== held) {
    throw new ProblemError('validation_failed', { errors: [{ pointer: '/series', code: 'numbering.series_held', detail: SERIES_HELD[locale].replace('{series}', held) }] });
  }
}
const jitter = (attempt: number) => new Promise(resolve => setTimeout(resolve, Math.random() * 40 * 2 ** attempt));
/**
 * One write of an invoice (reopen, void, the live download mark), read and tried again when another request won the
 * item (`version`, or the label `also`) or DynamoDB cancelled the transaction for a transient reason (throttling, a
 * concurrent transaction): five attempts, then a retryable `409 concurrent_modification` or `503`, never a 500.
 */
async function retried<T>(attempt: () => Promise<T>, also?: string): Promise<T> {
  for (let tries = 1; ; tries++) {
    try { return await attempt(); } catch (error) {
      const transient = error instanceof TransactionConflictError;
      if (!transient && !(error instanceof UnitOfWorkConflict && (error.labels.includes('version') || (also !== undefined && error.labels.includes(also))))) throw error;
      if (tries === FINALIZE_ATTEMPTS) throw transient ? new ProblemError('service_unavailable', { headers: { 'Retry-After': '1' } }) : new ProblemError('concurrent_modification');
      await jitter(tries);
    }
  }
}
/** Cents as a decimal string, with no digit limit: a year's sum may exceed one invoice's 11 digits. */
const cents = (units: bigint) => { const digits = (units < 0n ? -units : units).toString().padStart(3, '0'); return `${units < 0n ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`; };
/** The file name of a download: the series, the year and the number, in characters every file system takes. */
const fileName = (numbering: Numbering) => `${numbering.series_code}-${numbering.year}-${numbering.number}.xml`.replace(/[^A-Za-z0-9._-]/g, '_');

export function invoiceLifecycleRoutes(app: FastifyInstance, options: LifecycleOptions, helpers: LifecycleHelpers) {
  const { storage, now, worker, artifacts } = options;
  const repository = storage.repository;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { authorized, read, scopeOf, customerRecordOf, seriesOf, refusals, derivedParts, fits, matches, tagged } = helpers;
  const unitOf = (access: CompanyAccess) => repository.unitOfWork(access.scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
  /**
   * The canonical file is still kept: past its retention (the bucket's lifecycle) it is `410 artifact_unavailable`.
   * Missing or unreadable within its retention is a server error, which alarms, never a 410; a store that is
   * unavailable (S3 throttling, 5xx) is a retryable 503.
   */
  const ensureKept = async (artifact: { key: string; created: string }) => {
    let kept: boolean;
    try { kept = await artifacts.exists(artifact.key); } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      // S3 5xx and throttling, SDK time-outs and dropped connections: the store is unavailable for a moment.
      const { $retryable, name, code } = error as { $retryable?: unknown; name?: string; code?: string };
      const transient = (status !== undefined && status >= 500) || !!$retryable || name === 'TimeoutError' || name === 'RequestTimeout'
        || ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'ENOTFOUND'].includes(code ?? '');
      if (transient) throw new ProblemError('service_unavailable', { headers: { 'Retry-After': '1' } });
      throw error;
    }
    if (kept) return;
    if (now().getTime() >= retainedUntil(artifact.key, artifact.created).getTime()) throw new ProblemError('artifact_unavailable');
    throw new Error('The canonical file of a finalized invoice is missing or unreadable within its retention');
  };

  /**
   * One attempt of ARCH-05: derive the draft again as of today (a floating date becomes today), with the counter of its
   * series and year read consistently; render and validate it with that number in the fatturapa worker; store the
   * canonical render; commit the invoice, the counter and the number guard in one transaction.
   */
  async function finalizeOnce(access: CompanyAccess, request: FastifyRequest, locale: Locale, checks: FinalizeChecks = {}, marker?: FinalizeMarker) {
    const scope = access.scope;
    const current = await read(scope, (request.params as { id: string }).id);
    matches(request, current);
    if (current.status !== 'draft') throw new ProblemError('invoice_not_draft');
    const source = invoiceToInput(documentOf(current));
    // A PATCH may clear the draft's selection. Revalidate the retained register's date boundary regardless.
    const input = current.numbering && !source.series ? { ...source, series: current.numbering.series_code } : source;
    // `expected_total` joins the derivation (its step 8), so a total other than the caller's refuses the finalize with
    // the derivation's errors, before any number is read or taken. It is never stored (a request-only check).
    const checked = checks.expected_total === undefined ? input : { ...input, expected_total: checks.expected_total };
    const [derive, buyer] = await Promise.all([scopeOf(access), customerRecordOf(scope, input)]);
    const customer = buyer?.party;
    const fail = (result: DeriveResult) => { if (!result.invoice || result.errors.length > 0) throw invalid(result.errors, locale, checked, result.invoice); return result as DeriveResult & { invoice: Invoice }; };
    const dated = fail(deriveInput(checked, derive, customer));
    const original = current.origin_invoice ? requireOriginal(await read(scope, current.origin_invoice), derive.profile) : undefined;
    if (original && current.origin_lines) lineOrigins(original, dated.invoice, locale, current.origin_lines);
    if (original) checkAdjustment(original, dated.invoice, documentOf(current).type === 'credit_note' ? 'credit_note' : 'debit_note', locale);
    const refused = await refusals(scope, input, dated.invoice, locale, !!original || !!current.origin_import);
    if (refused.length > 0) throw new ProblemError('validation_failed', { errors: refused });
    // A reopened invoice keeps its series, year and number (FISC-09); a new one takes the series it names, or the default.
    const held = current.numbering;
    if (held) requireHeldSeries(dated.invoice.series, held.series_code, locale);
    const series = held ? { id: held.series, code: held.series_code } as Series : await seriesOf(scope, dated.invoice.series);
    if (!series) throw new Error('The company has no default numbering series');
    const year = held?.year ?? Number(dated.invoice.date.slice(0, 4));
    // A strongly consistent read: the number the transaction below takes only if nobody took it meanwhile.
    const counterItem = await repository.read(scope, counterKey(scope, series.id, year));
    const counter = counterItem ? counterSchema.parse(counterItem) : undefined;
    if (counter?.opening_pending) throw new ProblemError('numbering_review_pending');
    if (counter?.opening_not_before && dated.invoice.date < counter.opening_not_before) {
      throw new ProblemError('validation_failed', { errors: [{ pointer: '/date', code: 'numbering.before_opening',
        detail: locale === 'it' ? 'La data precede il passaggio approvato.' : 'The invoice predates the approved handover.' }] });
    }
    // FISC-01: a year without a counter starts at the series' first number only from the year the company was created
    // here, whose counter sign-up seeds with the next number it was given. An earlier year's numbers were given
    // elsewhere: starting it at 1 would issue numbers already used.
    const created = Number(todayInRome(new Date(access.company.created)).slice(0, 4));
    if (!held && !counter && year < created) {
      throw new ProblemError('validation_failed', { errors: [{ pointer: '/date', code: 'numbering.year_not_open', detail: YEAR_NOT_OPEN[locale].replaceAll('{year}', String(year)).replaceAll('{created}', String(created)) }] });
    }
    // FISC-01: another year is an error, an earlier date than the series' last a warning. A reopened invoice keeps a
    // lower number, so only its year is checked.
    const context: SeriesContext = held || counter?.last_date === undefined ? { year } : { year, last_finalized_date: counter.last_date as SeriesContext['last_finalized_date'] };
    const result = fail(deriveInput(checked, derive, customer, context));
    const sequence = held?.sequence ?? counter?.next ?? series.start ?? 1;
    if (!held && (series.not_before || counter?.opening_id) && sequence > MAX_REGISTER_SEQUENCE) {
      throw new ProblemError('validation_failed', { errors: [{ pointer: '/series', code: 'numbering.exhausted',
        detail: locale === 'it' ? 'Progressivi esauriti per questo sezionale e anno.' : 'This series has no numbers left for the year.' }] });
    }
    const number = held?.number ?? formatNumber(series, sequence, year);
    requireExpectedDocument(checks, number, result.invoice.date, locale);
    if (current.origin_deliveries) requireReview(reviewHash(documentOf(current), current.livemode), result.invoice, current.livemode, locale);
    requireReview(checks.expected_review_hash, result.invoice, access.mode === 'live', locale);
    const check = await renderCheck(worker, { invoice: result.invoice, profile: derive.profile, number, mode: access.mode, adapter: derive.adapter, locale, now });
    if (!check.valid || check.xml === undefined) throw new ProblemError('validation_failed', { errors: [...check.errors, ...check.issues].slice(0, MAX_PROBLEM_ITEMS).map(issue => problemItem(issue, locale, input, result.invoice)) });
    const stored = await artifacts.putRender({ company: scope.company, livemode: access.mode === 'live', xml: check.xml });
    const stamp = now().toISOString();
    const numbering: Numbering = held ?? { series: series.id, series_code: series.code, year, sequence, number, previous_last_date: counter?.last_date ?? null };
    const { finalized_at: _finalized, ...rest } = current;
    const parts = derivedParts(result, input);
    const record = invoiceRecordSchema.parse({
      // The date is fixed now (a floating draft took today's): reopening the invoice later keeps it.
      ...rest, ...parts, issuer_fingerprint: issuerFingerprint(derive.profile), document: { ...parts.document, date_source: 'input' }, warnings: storedWarnings(keptWarnings([...result.warnings, ...check.warnings]), input, result.invoice),
      status: 'finalized', numbering, artifacts: { canonical: { ...stored, created: stamp } }, finalized_at: stamp, updated: stamp, version: current.version + 1,
    });
    fits(record, scope, locale);
    const unit = unitOf(access);
    // A render can take seconds. If the profile or a saved buyer changed in that window,
    // rederive and recheck the review before consuming either the number or the credit.
    unit.check(keys.profile(scope), when.eq('version', derive.profileVersion), 'version');
    if (buyer) unit.check(keys.entity(scope, 'CUS', buyer.id), when.eq('version', buyer.version), 'version');
    if (original) {
      fenceOriginal(unit, scope, original);
      await creditReservation(repository, unit, scope, record, locale, original);
    }
    await guardBilling(storage, unit, access, record, { profile: derive.profile });
    const historicalReview = await guardHistorical(repository, artifacts, scope, unit, current, record, derive.profileVersion, 'finalize');
    unit.put(invoiceItem(scope, record), { when: when.eq('version', current.version), label: 'version' });
    const numberOps = held ? counterDateOps(scope, held, counter, result.invoice.date) : takeNumberOps(scope, { series: series.id, year, sequence, id: current.id, read: counter, date: result.invoice.date });
    if (numberOps.length) unit.include(numberOps, 'number');
    fenceNumber(unit, scope, derive.profile.identity.vat_number, year, number);
    // A floating date fixed today moves the customer index entry; the reference guard stays.
    const { others } = invoiceIndexOps(scope, current, record);
    if (others.length) unit.include(others, 'index');
    await unit.commit({ idempotency: marker?.(record), event: { type: 'invoice.finalized', object: eventObject(record) }, audit: { action: 'invoice.finalize', target: record.id, details: { number, series: numbering.series_code, year, revision: record.revision, sha256: stored.sha256, ...(historicalReview ? { review_sha256: historicalReview } : {}) } } }).catch(historyConflict);
    return { record, warnings: [...result.warnings, ...check.warnings].map(issue => notice(issue, locale, input, result.invoice)) };
  }

  api.post('/invoices/:id/finalize', {
    schema: {
      operationId: 'finalizeInvoice', summary: 'Finalize an invoice', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Finalizza una fattura' } },
      description: 'Numbers a draft and fixes it (ARCH-05): it is derived again as of today (a draft without a fixed date takes today\'s), given the next number of its series and year, rendered as FatturaPA and validated in the fatturapa worker, and its canonical XML is stored. The number, the series counter and the invoice commit together: two finalizes never take one number and leave no gap. It is derived with the company\'s profile as it is now: when the draft says `derivation_stale`, the finalized totals differ from the draft\'s. The date is fixed from then on (`date_source: input`). A date earlier than the last finalized one of the series is allowed with a `numbering.date_order` warning; a date in another year than the number\'s (`numbering.date_other_year`), in the future (`date.in_future`), or in a year before the company was created here (`numbering.year_not_open`: its numbers were given elsewhere) is `422`, like every derivation or file error; the problem lists the first 20 errors (`validate` says whether there are more). A reopened draft keeps its number. An optional `expected_total` is checked in that derivation: a different total is `422` (`total_mismatch`, with the computed total and its parts) and nothing is numbered. In live mode the company must have activated live mode (`403 live_mode_not_activated`). When other finalizes keep taking the number, the answer after five attempts is `503 service_unavailable`: retry. Owners, admins, members and approvers, or keys with `invoices:issue`.',
      security, 'x-openfatture-scopes': ['invoices:issue'], 'x-openfatture-localised': true, 'x-openfatture-response-headers': { 200: ['ETag', 'Idempotent-Replayed'] }, headers: ifMatchHeaders.extend(retryHeader), params: idParams,
      // No body at all is fine (Fastify passes `null` for an empty POST): the check is optional.
      body: finalizeRequestSchema.nullish(), 'x-openfatture-optional-body': true,
      response: { 200: json('The finalized invoice, with its warnings.', invoiceSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'invoices.finalize');
    requireLiveActivated(access.company, access.mode);
    const locale = request.locale!;
    return once(repository, now, request, access, `/v1/invoices/${request.params.id}/finalize`, async lease => {
      const { record, warnings } = await finalizeWithRetries(access, request, locale, request.body ?? {},
        item => lease?.finish({ status: 200, resource_id: item.id, version: item.version }, now().getTime()));
      tagged(reply, record, locale);
      return present(record, locale, { warnings });
    }, async entry => {
      if (entry.status !== 200 || entry.resource_id !== request.params.id) throw new ProblemError('service_unavailable');
      const record = await read(access.scope, entry.resource_id);
      const stale = await helpers.staleness(access, record);
      tagged(reply, record, locale).header('Idempotent-Replayed', 'true');
      return present(record, locale, { stale });
    });
  });

  /** ARCH-05 step 5: attempts until one takes a number, at most five, never one that could outlast the API's 29 seconds. */
  async function finalizeWithRetries(access: CompanyAccess, request: FastifyRequest, locale: Locale, checks: FinalizeChecks = {}, marker?: FinalizeMarker) {
    const started = performance.now();
    for (let attempt = 1; ; attempt++) {
      try {
        return await finalizeOnce(access, request, locale, checks, marker);
      } catch (error) {
        // Another finalize took the number, or another write changed the draft: read everything again.
        const retry = (error instanceof UnitOfWorkConflict && (error.labels.includes('number') || error.labels.includes('version'))) || error instanceof TransactionConflictError;
        if (!retry) throw error;
        // Each attempt may wait on the worker.
        if (attempt === FINALIZE_ATTEMPTS || performance.now() - started > FINALIZE_BUDGET_MS) throw new ProblemError('service_unavailable', { headers: { 'Retry-After': '1' } });
        await jitter(attempt);
      }
    }
  }
  // Send (PR-35): `finalize: true` finalizes a draft first, exactly as the route above does.
  sendRoutes(app, options, { ...helpers, finalize: finalizeWithRetries });

  api.post('/invoices/:id/reopen', {
    schema: {
      operationId: 'reopenInvoice', summary: 'Reopen a finalized invoice', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Riapri una fattura finalizzata' } },
      description: 'Returns a finalized invoice that was not sent to `draft`, as a new revision (`revision` + 1), keeping its number, series and date (FISC-09). Its canonical XML is dropped; finalizing it again renders it again. A reopened draft cannot be deleted: finalize it again, or void it while it holds the highest number. A live invoice whose current XML was downloaded may have been sent to SdI by hand: it reopens only with `reason: sdi_rejected`, when SdI rejected that file (a rejected file counts as never issued, and is sent again corrected, preferably under the same number and date within five days of the rejection notice; Circ. AdE 13/E/2018 §1.6), otherwise `409 invoice_exported`. Once a file was downloaded (`exported_at`), the invoice keeps its date (`PATCH` of the date is `422 numbering.date_held`) and can never be voided; a file rendered again is a new hand-out, and the invoice reopens without a reason until that file is downloaded. An invoice SdI rejected (`rejected`) or whose transmission failed (`transmission_failed`) reopens the same way, to be corrected and sent again under its number and date; not while it waits for an operator (`sdi.operator_alarm`). Anything else is `409 invoice_not_finalized`. Owners, admins, members and approvers, or keys with `invoices:issue`.',
      security, 'x-openfatture-scopes': ['invoices:issue'], 'x-openfatture-localised': true, 'x-openfatture-response-headers': { 200: ['ETag'] }, headers: ifMatchHeaders, params: idParams,
      // No body at all is fine (Fastify passes `null` for an empty POST): the reason is optional.
      body: reopenRequestSchema.nullish(), 'x-openfatture-optional-body': true,
      response: { 200: json('The draft, with its number.', invoiceSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'invoices.finalize');
    const locale = request.locale!;
    const reason = request.body?.reason;
    return retried(async () => {
      const current = await read(access.scope, request.params.id);
      matches(request, current);
      // After SdI's rejection (NS), or a transmission that never reached SdI, the invoice was never issued: it is
      // corrected and sent again under its number and date (Circ. AdE 13/E/2018 §1.6; PR-35). Never while an operator
      // must decide on a stopped send (SEC-03). Its attempts stay, and the next send is a new one.
      const resendable = (current.status === 'rejected' || current.status === 'transmission_failed') && current.sdi?.operator_alarm !== true && !current.sdi?.uncertain;
      if (current.status !== 'finalized' && !resendable) throw new ProblemError('invoice_not_finalized');
      // The file handed out may have reached SdI: only its rejection (never issued) lets it change, and the mark stays.
      // A file rendered again and not handed out yet reopens freely (the number still never voids, the date is held).
      if (current.artifacts?.canonical?.downloaded_at !== undefined && reason !== 'sdi_rejected') throw new ProblemError('invoice_exported');
      const { artifacts: _artifacts, finalized_at: _finalized, ...rest } = current;
      const record = invoiceRecordSchema.parse({ ...rest, status: 'draft', revision: current.revision + 1, version: current.version + 1, updated: now().toISOString() });
      const unit = unitOf(access);
      unit.put(invoiceItem(access.scope, record), { when: when.eq('version', current.version), label: 'version' });
      await guardBilling(storage, unit, access, current, {});
      await creditReservation(repository, unit, access.scope, current, locale);
      if (current.origin_import) await transition(repository, unit, access.scope, current, record);
      await unit.commit({ event: { type: 'invoice.reopened', object: eventObject(record) }, audit: { action: 'invoice.reopen', target: record.id, details: { number: current.numbering!.number, revision: record.revision, ...(reason ? { reason } : {}), ...(current.exported_at ? { exported_at: current.exported_at } : {}) } } });
      tagged(reply, record, locale);
      return present(record, locale);
    });
  });

  api.post('/invoices/:id/void', {
    schema: {
      operationId: 'voidInvoice', summary: 'Void an invoice and release its number', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Annulla una fattura e libera il numero' } },
      description: 'For a DDT consolidation this also needs delivery_notes:write and releases the reserved quantities. Voids a finalized invoice that was not sent, or a reopened draft, and releases its number for the next finalize (FISC-09): only while it holds the highest number of its series and year, otherwise `409 void_not_highest` (a gap would remain: reopen it to correct it instead). The series counter goes back by one in the same transaction, so the next finalize takes the number again. A live invoice whose XML was downloaded may have been sent to SdI by hand, so its number counts as issued and it cannot be voided, even after a reopen: `409 invoice_exported`; one that was sent to SdI, even if rejected and reopened, is never voided either (`409 invoice_sent`). A voided invoice keeps its content, has no number and cannot change again. Anything else is `409 invoice_not_finalized`. Owners, admins, members and approvers, or keys with `invoices:issue`.',
      security, 'x-openfatture-scopes': ['invoices:issue'], 'x-openfatture-localised': true, 'x-openfatture-response-headers': { 200: ['ETag'] }, headers: ifMatchHeaders, params: idParams,
      response: { 200: json('The voided invoice.', invoiceSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'invoices.finalize');
    const locale = request.locale!;
    // A conflict on the counter (`highest`) means it moved since it was read: the next attempt reads it again.
    return retried(async () => {
      const current = await read(access.scope, request.params.id);
      matches(request, current);
      const numbering = current.numbering;
      if (!numbering || (current.status !== 'finalized' && current.status !== 'draft')) throw new ProblemError('invoice_not_finalized');
      if (current.exported_at !== undefined) throw new ProblemError('invoice_exported');
      // Sent to SdI (PR-35): its number counts as given even after a rejection and a reopen, and is sent again.
      if (current.sdi !== undefined) throw new ProblemError('invoice_sent');
      // The highest number of its series and year: the counter, read consistently, gives this sequence + 1 next.
      const counterItem = await repository.read(access.scope, counterKey(access.scope, numbering.series, numbering.year));
      const counter = counterItem ? counterSchema.parse(counterItem) : undefined;
      if (counter?.next !== numbering.sequence + 1) throw new ProblemError('void_not_highest');
      const { numbering: _numbering, artifacts: _artifacts, ...rest } = current;
      const stamp = now().toISOString();
      const record = invoiceRecordSchema.parse({ ...rest, status: 'voided', voided_at: stamp, updated: stamp, version: current.version + 1 });
      const release = releaseNumberOps(access.scope, numbering, current.id, counter, documentOf(current).date);
      const unit = unitOf(access);
      unit.put(invoiceItem(access.scope, record), { when: when.eq('version', current.version), label: 'version' });
      if (current.status !== 'draft') await creditReservation(repository, unit, access.scope, current, locale);
      if (current.origin_import) await transition(repository, unit, access.scope, current, record);
      await guardBilling(storage, unit, access, current, { release: 'invoice_voided', at: stamp });
      unit.include(release.counter, 'highest');
      unit.include(release.guard, 'number_guard');
      await unit.commit({ event: { type: 'invoice.voided', object: eventObject(record) }, audit: { action: 'invoice.void', target: record.id, details: { number: numbering.number, series: numbering.series_code, year: numbering.year, sequence: numbering.sequence } } });
      tagged(reply, record, locale);
      return present(record, locale);
    }, 'highest');
  });

  api.get('/invoices/:id/xml', {
    // No automatic HEAD: a HEAD would hand out the link (or mark a live file) without the body it describes.
    exposeHeadRoute: false,
    schema: {
      operationId: 'retrieveInvoiceXml', summary: 'Download the XML of an invoice', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Scarica l’XML di una fattura' } },
      description: 'The FatturaPA file of a finalized invoice (FISC-05). Hosted, a `302` to a download link valid for 5 minutes (an attachment, kept out of caches); with `redirect=false`, that link as JSON (`200`, `ArtifactLink`). A browser app cannot follow the redirect with `fetch` (the storage host is another origin): read the link with `redirect=false`, then navigate to it. Local runs without object storage answer the file itself, with `redirect=false` too: branch on `Content-Type`. `OpenFatture-Artifact` names the file returned: `canonical`, the render made at finalize (later releases add `prepared`, the bytes of a transmission attempt, and `fiscal_original`, the file SdI accepted). A test-mode file carries the test marker as its first Causale: never send it. A live file may be sent to SdI by hand, so its first download fixes the number as issued (`artifacts.canonical.downloaded_at`): from then on the invoice can be reopened only after SdI rejected that file, keeps its date, and never voids. A file rendered again after such a reopen is handed out the same way. That first download is for those who may finalize (owners, admins, members and approvers, or keys with `invoices:issue`; others get `403 permission_denied` until then); afterwards any role that reads invoices, or keys with `invoices:read`, may download it. A draft or a voided invoice has no file: `409 invoice_not_finalized`; a file past its retention (test mode 90 days, live working copies 400 days) is `410 artifact_unavailable`. `HEAD` is not served (`404`).',
      security, 'x-openfatture-scopes': ['invoices:read'], 'x-openfatture-response-headers': { 200: ['OpenFatture-Artifact', 'Content-Disposition'], 302: ['Location', 'OpenFatture-Artifact'] }, headers, params: idParams,
      querystring: z.object({ redirect: z.enum(['true', 'false']).optional().describe('`false`: answer the download link as JSON instead of redirecting to it (default `true`).') }),
      response: {
        200: { description: 'The download link as JSON (`redirect=false`), or, without object storage, the FatturaPA file as an attachment.', content: { 'application/json': { schema: artifactLinkSchema }, 'application/xml': { schema: z.string() } } },
        302: z.null().describe('The download link of the file, in `Location`.'), ...problemResponses,
      },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'invoices.read');
    const { url, xml, name } = await retried(async () => {
      const current = await read(access.scope, request.params.id);
      const artifact = current.artifacts?.canonical;
      if (!artifact || !current.numbering || current.status === 'voided' || current.status === 'draft') throw new ProblemError('invoice_not_finalized');
      // The first hand-out of a live file fixes its number as issued (FISC-09): only who may finalize does it. A file
      // rendered again after SdI rejected the previous one is a new hand-out, gated and audited the same way.
      const mark = access.mode === 'live' && artifact.downloaded_at === undefined;
      if (mark && (current.status === 'submitting' || current.status === 'submitted')) throw new ProblemError('transmission_in_progress');
      if (mark) requirePermission(access.subject, 'invoices.finalize');
      await ensureKept(artifact);
      const name = fileName(current.numbering);
      // Signed (or read) before the mark: a failure here hands out nothing and marks nothing.
      const url = await artifacts.downloadUrl(artifact.key, name, DOWNLOAD_SECONDS);
      const xml = url === undefined ? await artifacts.read(artifact.key) : undefined;
      if (url === undefined && xml === undefined) throw new Error('The canonical file of a finalized invoice is missing within its retention');
      if (mark) {
        // Its holder may send it to SdI by hand: from now on the number counts as issued, and the audit record keeps
        // which bytes left.
        const stamp = now().toISOString();
        const marked = invoiceRecordSchema.parse({ ...current, exported_at: current.exported_at ?? stamp, artifacts: { canonical: { ...artifact, downloaded_at: stamp } }, updated: stamp, version: current.version + 1 });
        const unit = unitOf(access);
        await guardBilling(storage, unit, access, current, {});
        const historicalReview = current.origin_import && (current.status === 'finalized' || current.status === 'transmission_failed')
          ? await guardHistorical(repository, artifacts, access.scope, unit, current, current, (await scopeOf(access)).profileVersion, 'export') : undefined;
        unit.put(invoiceItem(access.scope, marked), { when: when.eq('version', current.version), label: 'version' });
        await unit.commit({ event: { type: 'invoice.updated', object: eventObject(marked) }, audit: { action: 'invoice.export', target: marked.id, details: { artifact: 'canonical', number: current.numbering.number, sha256: artifact.sha256, ...(historicalReview ? { review_sha256: historicalReview } : {}) } } }).catch(historyConflict);
      }
      return { url, xml, name };
    });
    reply.header('OpenFatture-Artifact', 'canonical');
    if (url !== undefined) {
      if (request.query.redirect === 'false') {
        const link = { object: 'artifact_link' as const, artifact: 'canonical' as const, url, file_name: name, expires_at: new Date(now().getTime() + DOWNLOAD_SECONDS * 1000).toISOString() };
        return (reply as FastifyReply).type('application/json; charset=utf-8').send(link);
      }
      // A redirect has no body (the 302 schema documents the header only).
      return (reply as FastifyReply).code(302).header('Location', url).send();
    }
    return reply.type('application/xml; charset=utf-8').header('Content-Disposition', `attachment; filename="${name}"`).send(xml!);
  });

  api.get('/invoices/summary', {
    schema: {
      operationId: 'summarizeInvoices', summary: 'Summarize the invoices of a year', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Riepiloga le fatture di un anno' } },
      description: 'The invoices of the mode dated in `year` (default: this year, Europe/Rome), counted by status, and totals for numbered documents. These include `finalized` and every transmission status, even `rejected` and `transmission_failed`. A reopened draft is excluded until finalized again. The totals do not track payments received. The two measures are `document_total` (ImportoTotaleDocumento, as printed: a credit note adds its own positive total) and `revenue_effect`, signed (API-03: a credit note counts negative). Read from the list index, so an invoice written a moment ago may be missing for a second. The summary reads at most 100 pages of the index (up to 100 invoices each, fewer when they are large) for at most 10 seconds; `complete` is false when it stopped before the end of the year, and the totals then cover the latest invoices by date.',
      security, 'x-openfatture-scopes': ['invoices:read'], headers,
      querystring: z.object({ year: z.coerce.number().int().min(2000).max(2999).optional().describe('The calendar year of the document dates, such as `2026`.') }),
      response: { 200: json('The summary.', invoiceSummarySchema), ...problemResponses },
    },
  }, async request => {
    const access = await authorized(request, 'invoices.read');
    const started = performance.now();
    const year = request.query.year ?? Number(todayInRome(now()).slice(0, 4));
    const totals = new Map(INVOICE_STATUSES.map(status => [status, { count: 0, document_total: 0n, revenue_effect: 0n }]));
    const codec = await storage.cursors();
    const binding = { list: 'invoice_summary', scope: access.scope, filters: { year } };
    let cursor: string | undefined;
    let complete = false;
    for (let page = 0; page < SUMMARY_PAGES; page++) {
      const found = await repository.list(codec, { binding, query: invoiceListQuery(access.scope, { from: `${year}-01-01`, to: `${year}-12-31` }), limit: 100, ...(cursor !== undefined ? { cursor } : {}) });
      for (const item of found.items) {
        const record = entityOf(invoiceRecordSchema, item);
        const entry = totals.get(record.status)!;
        entry.count += 1;
        entry.document_total += decimalToUnits(documentOf(record).totals.document_total, 'amount');
        entry.revenue_effect += decimalToUnits(documentOf(record).totals.revenue_effect, 'amount');
      }
      if (!found.next_cursor) { complete = true; break; }
      cursor = found.next_cursor;
      if (performance.now() - started > SUMMARY_BUDGET_MS) break;
    }
    const numbered = [...totals].filter(([status]) => NUMBERED.has(status)).map(([, entry]) => entry);
    const sum = (key: 'document_total' | 'revenue_effect') => cents(numbered.reduce((total, entry) => total + entry[key], 0n));
    return {
      object: 'invoice_summary' as const, livemode: access.mode === 'live', year, currency: 'EUR' as const,
      count: numbered.reduce((total, entry) => total + entry.count, 0), document_total: sum('document_total'), revenue_effect: sum('revenue_effect'),
      by_status: [...totals].map(([status, entry]) => ({ status, count: entry.count, document_total: cents(entry.document_total), revenue_effect: cents(entry.revenue_effect) })),
      complete,
    };
  });
}

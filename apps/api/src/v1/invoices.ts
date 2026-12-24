import { matches } from './preconditions.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  civilDateSchema, defaultApplied, DERIVATION_RULES, derive, INVOICE_LIMITS, invoiceToInput, invoiceTypes, isDerivationStale, IT_RULE_PACKS, solveTargetTotal, todayInRome, UNCERTAINTY_REGISTER,
  type AdapterId, type CivilDate, type CompanyFiscalProfile, type DeriveResult, type DerivationRuleId, type Invoice, type Party, type SeriesContext,
} from '@openfatture/domain';
import { isSdiErrorCode, sdiErrorCode } from '@openfatture/fatturapa/sdi-codes';
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import { when } from '@openfatture/storage';
import {
  CUSTOMER_ID, customerInvoicesQuery, groupOccurrences, ungroup, type Occurrence, customerRecordSchema, documentOf, entityOf, INVOICE_STATUSES, invoiceIndexOps, invoiceItem, invoiceListQuery, invoiceRecordSchema, invoiceReferenceKey,
  keys, listQuerySchema, UnitOfWorkConflict, type CustomerRecord, type EventInput, type UnitOfWork, type InvoiceRecord, type Storage, type TenantScope,
} from '../repo/index.js';
import { companyAccess, type CompanyAccess } from './auth.js';
import { requirePermission, type Action } from './authz.js';
import { canonical, mergePatch, withRetries } from './companies.js';
import { ulid } from './context.js';
import { defined, deletedSchema } from './customers.js';
import type { Locale } from './errors/catalog.js';
import { itemDetail, MAX_PROBLEM_ITEMS, ProblemError, type ProblemItem } from './errors/problem.js';
import { absolutePath, credentialKey, FATTURAPA_RATE_LIMIT, locate, schemaSelection, type RenderContext, type Where } from './fatturapa.js';
import {
  invoiceListSchema, invoicePatchSchema, invoicePreviewSchema, invoiceRequestSchema, invoiceSchema, invoiceValidationSchema, invoiceWarningSchema, previewRequestSchema,
} from './invoice-schemas.js';
import { json, problemResponses } from './schemas.js';
import { invoiceLifecycleRoutes, requireHeldSeries, type LifecycleOptions } from './invoice-lifecycle.js';
import { callWorker } from './worker.js';
import { findSeries } from './numbering.js';
import type { RequestLease, StoredResult } from '../repo/index.js';
import { once, retryHeader } from './invoice-idempotency.js';
import { guardBilling } from './delivery-billing-store.js';
import { reviewHash } from './invoice-review.js';
import { importId } from './history-schema.js';
import { guardHistorical, historicalInput, historicalRequest } from './historical-credit-source.js';
import { transition } from './historical-credit-pool.js';
import { changed as historyChanged } from './historical-credit-evidence.js';
import { adjustmentInput, adjustmentRequest, lineOrigins, checkAdjustment, fenceOriginal, requireOriginal, type AdjustmentType } from './invoice-notes.js';

/**
 * Invoices (plan §2.1.4, §2.2, §3.3, §3.8; PR-31): drafts (create, list, retrieve, JSON Merge Patch with `If-Match`,
 * delete), and `validate` and `preview`, which store nothing. A write hands the raw body to `derive()` (PR-09) with the
 * company's profile of the mode and the saved customer; the stored draft is the derived invoice, its derived lines
 * included, and a body sent back is derived again from scratch, never merged with the output (API-02). Finalize, reopen,
 * void, the XML artifact and the summary are in invoice-lifecycle.ts (PR-31b), with the helpers defined here.
 */
export interface InvoiceOptions { storage: Storage; now: () => Date; worker?: FatturapaWorker }

/** A body may be an `Invoice` sent back, larger than its document (`max_request_bytes`), plus the JSON envelope. */
export const INVOICE_BODY_LIMIT = INVOICE_LIMITS.max_request_bytes + 64 * 1024;
/** A stored record must fit a DynamoDB item (400 KB) with its keys, stamp and index attributes. */
const MAX_RECORD_BYTES = 380 * 1024;
/** The representation's members a client may send back: ignored on a write. */
const READ_ONLY = ['object', 'id', 'livemode', 'status', 'number', 'version', 'revision', 'created', 'updated', 'finalized_at', 'exported_at', 'defaults_applied', 'warnings', 'derivation_stale', 'artifacts', 'fiscal_issuance', 'sdi', 'origin_recurrence', 'origin_quote', 'origin_deliveries', 'origin_invoice', 'origin_import', 'origin_lines', 'review_hash'];
/** Warnings about the request itself, returned with the write but not kept on the invoice. */
const REQUEST_ONLY = new Set(['line.derived_stripped', 'line.output_field_ignored', 'date.pinned']);
/** The warnings an invoice keeps: those of the request itself are answered with the write only. */
export const keptWarnings = <T extends { readonly code: string }>(issues: readonly T[]) => issues.filter(issue => !REQUEST_ONLY.has(issue.code));
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const ifMatchHeaders = headers.extend({ 'if-match': z.string().optional() });
export const idParams = z.object({ id: z.string().describe('The invoice ID (`inv_…`).') });
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/**
 * A body without the representation's read-only members, which a client sending an `Invoice` back includes. A body
 * that is not a JSON object is refused as every `/v1` body is (`422`, `invalid_type` at the root).
 */
function writable(body: unknown, locale: Locale): Record<string, unknown> {
  if (!isObject(body)) throw new ProblemError('validation_failed', { errors: [{ pointer: '', code: 'invalid_type', detail: itemDetail('invalid_type', locale) }] });
  return Object.fromEntries(Object.entries(body).filter(([name]) => !READ_ONLY.includes(name)));
}

/** An issue of the engine or the renderer: what a problem item or a warning is made of. */
export interface Issue {
  readonly code: string; readonly pointer?: string; readonly target?: string; readonly message: { readonly en: string; readonly it: string };
  readonly sdi_code?: string; readonly fatturapa_path?: string; readonly source_url?: string; readonly uncertainty?: string; readonly params?: Readonly<Record<string, unknown>>;
}
/**
 * Where an issue is in the request, as `/v1/fatturapa/render` locates it (its `locate`, with the invoice at the root):
 * an input issue points there; a derived-invoice or renderer issue at the request member that gives the element (the
 * customer, a client line, a member of the same name), keeping `invoice_pointer`; a profile issue has none. `input`
 * is the raw body, or the draft's canonical input for a stored draft; its client lines are those it did not send back
 * as derived.
 */
export function where(issue: Pick<Issue, 'pointer' | 'target'>, input: unknown, derived?: Invoice): Where {
  const body = isObject(input) ? input : {};
  const lines = Array.isArray(body.lines) ? body.lines.filter(line => !(isObject(line) && line.derived === true)) : [];
  const context = { preset: false, prefix: '', input: { ...body, lines }, ...(derived ? { derived } : {}) } as RenderContext;
  // An issue of the whole file (an L0/L1 check) has no pointer, and no element of the invoice either.
  if (issue.pointer === undefined) return { pointer: '' };
  return locate({ ...(issue.target !== undefined ? { target: issue.target } : {}), pointer: issue.pointer }, context) ?? { pointer: '' };
}
const absolute = (path: string | undefined) => (path === undefined ? undefined : absolutePath(path));
const optional = <T>(key: string, value: T | undefined) => (value === undefined ? {} : { [key]: value });
/** The parts of ImportoTotaleDocumento, in the words of the `total_mismatch` message (the withholding is not one). */
const TOTAL_PARTS = {
  it: { label: 'Calcolato', lines: 'righe', social_security: 'rivalsa', stamp_duty_recharge: 'bollo', vat: 'IVA' },
  en: { label: 'Computed', lines: 'lines', social_security: 'recharge', stamp_duty_recharge: 'stamp duty', vat: 'VAT' },
} as const;
/** `total_mismatch` names the computed total and its parts (plan §3.8: "with the computed breakdown"). */
function withBreakdown(issue: Issue, locale: Locale): string {
  const params = (issue as { params?: { computed?: unknown; breakdown?: unknown } }).params;
  const breakdown = params?.breakdown as Record<string, unknown> | undefined;
  if (issue.code !== 'total_mismatch' || typeof params?.computed !== 'string' || !breakdown || typeof breakdown !== 'object') return issue.message[locale];
  return `${issue.message[locale]} ${totalBreakdown(params.computed, breakdown, locale)}`;
}
/** "Computed: 1042.00 = lines 1000.00 + recharge 40.00 + stamp duty 2.00 + VAT 0.00." (also `send`'s check on a finalized invoice). */
export function totalBreakdown(computed: string, breakdown: object, locale: Locale): string {
  const values = breakdown as Readonly<Record<string, unknown>>;
  const words = TOTAL_PARTS[locale];
  const parts = (['lines', 'social_security', 'stamp_duty_recharge', 'vat'] as const).filter(name => typeof values[name] === 'string').map(name => `${words[name]} ${values[name] as string}`);
  return `${words.label}: ${computed} = ${parts.join(' + ')}.`;
}
/** A blocking issue as a problem item. */
export function problemItem(issue: Issue, locale: Locale, input: unknown, derived?: Invoice): ProblemItem & { pointer: string } {
  const at = where(issue, input, derived);
  return {
    pointer: at.pointer, ...optional('invoice_pointer', at.invoice_pointer), code: issue.code, detail: withBreakdown(issue, locale),
    ...optional('sdi_code', issue.sdi_code), ...optional('fatturapa_path', absolute(issue.fatturapa_path)), ...optional('source_url', issue.source_url),
  };
}
/** A validation result's errors: the first `MAX_PROBLEM_ITEMS`, and whether there were more (or the worker cut its report). */
const capped = <T>(errors: readonly T[], truncated = false) => ({ errors: errors.slice(0, MAX_PROBLEM_ITEMS), ...(truncated || errors.length > MAX_PROBLEM_ITEMS ? { errors_truncated: true as const } : {}) });
/** The blocking issues as `422 validation_failed`: the first `MAX_PROBLEM_ITEMS`, in the engine's order. */
export const invalid = (errors: readonly Issue[], locale: Locale, input: unknown, derived?: Invoice) => new ProblemError('validation_failed', { errors: errors.slice(0, MAX_PROBLEM_ITEMS).map(issue => problemItem(issue, locale, input, derived)) });
/** The same human-readable question on preview, validation, write and read, including older stored invoices.
 * A line-specific warning already explains the choice (e.g. U-05), so keep that more precise wording. */
function warningMessage(issue: Issue, locale: Locale) {
  const item = issue.code === 'fiscal.uncertain_default' && !issue.params?.reason
    ? UNCERTAINTY_REGISTER.find(entry => entry.id === issue.uncertainty) : undefined;
  if (!item) return issue.message[locale];
  const ask = locale === 'it' ? 'Da verificare con il commercialista' : 'Check with your accountant';
  return `${item.title[locale]} · ${ask} (${item.id})`;
}

/** An advisory as the API shows it. */
export function notice(issue: Issue, locale: Locale, input: unknown, derived?: Invoice): z.output<typeof invoiceWarningSchema> {
  const at = where(issue, input, derived);
  return {
    code: issue.code, pointer: at.pointer, ...optional('invoice_pointer', at.invoice_pointer), ...optional('uncertainty', issue.uncertainty), message: warningMessage(issue, locale),
    ...optional('sdi_code', issue.sdi_code), ...optional('fatturapa_path', absolute(issue.fatturapa_path)), ...optional('source_url', issue.source_url),
  };
}
/**
 * The advisories as they are kept on the invoice: their texts in both languages, their pointers resolved against the
 * request, grouped by code and message (an advisory of each of 500 lines is stored once).
 */
export const storedWarnings = (issues: readonly Issue[], input: unknown, derived?: Invoice): InvoiceRecord['warnings'] => groupOccurrences(
  issues,
  issue => { const at = where(issue, input, derived); return defined({ pointer: at.pointer, invoice_pointer: at.invoice_pointer, fatturapa_path: issue.fatturapa_path }) as Omit<Occurrence, 'at'>; },
  issue => defined({ code: issue.code, message: { en: issue.message.en, it: issue.message.it }, params: issue.params as Record<string, unknown> | undefined, source_url: issue.source_url, sdi_code: issue.sdi_code, uncertainty: issue.uncertainty }),
  canonical,
) as InvoiceRecord['warnings'];
const presentWarnings = (warnings: InvoiceRecord['warnings'], locale: Locale) => ungroup(warnings).map(({ group, occurrence }) => defined({
  code: group.code, pointer: occurrence.pointer, invoice_pointer: occurrence.invoice_pointer,
  uncertainty: group.uncertainty, message: warningMessage(group, locale), sdi_code: group.sdi_code, fatturapa_path: absolute(occurrence.fatturapa_path), source_url: group.source_url,
}) as z.output<typeof invoiceWarningSchema>);
function presentDefault(entry: Omit<InvoiceRecord['defaults'][number], 'occurrences'> & { pointer: string }, locale: Locale) {
  // Rebuilt from the rule's definition, so a stored invoice carries no copy of the texts.
  if (!Object.hasOwn(DERIVATION_RULES, entry.rule)) return undefined;
  const full = defaultApplied(entry.rule as DerivationRuleId, entry.pointer, defined({ value: entry.value, setting: entry.setting as never, uncertainty: entry.uncertainty as never, source_url: entry.source_url }));
  return { ...full, explanation: full.explanation[locale] };
}

/** The invoice as the API shows it. */
export function present(record: InvoiceRecord, locale: Locale, options: { stale?: boolean; warnings?: z.output<typeof invoiceWarningSchema>[] } = {}): InvoiceResponse {
  const { fatturapa_overrides: _overrides, ...document } = documentOf(record);
  const canonicalArtifact = record.artifacts?.canonical;
  return {
    object: 'invoice' as const, id: record.id, livemode: record.livemode, status: record.status, number: record.numbering?.number ?? null,
    version: record.version, revision: record.revision, created: record.created, updated: record.updated, finalized_at: record.finalized_at ?? null,
    exported_at: record.exported_at ?? null, ...(record.origin_recurrence ? { origin_recurrence: record.origin_recurrence } : {}), ...(record.origin_deliveries ? { origin_deliveries: record.origin_deliveries } : {}), ...(record.origin_quote ? { origin_quote: record.origin_quote } : {}), ...(record.origin_import ? { origin_import: record.origin_import } : {}), ...(record.origin_invoice ? { origin_invoice: record.origin_invoice, ...(record.origin_lines ? { origin_lines: record.origin_lines } : {}) } : {}),
    fiscal_issuance: record.fiscal_issuance ?? 'not_issued', sdi: presentSdi(record.sdi, locale),
    ...document, review_hash: reviewHash(documentOf(record), record.livemode), ...(record.numbering ? { series: record.numbering.series_code } : {}),
    defaults_applied: ungroup(record.defaults).flatMap(({ group: { occurrences: _at, ...entry }, occurrence }) => presentDefault({ ...entry, pointer: occurrence.pointer }, locale) ?? []),
    warnings: options.warnings ?? presentWarnings(record.warnings, locale),
    derivation_stale: options.stale ?? false,
    artifacts: { canonical: canonicalArtifact ? { sha256: canonicalArtifact.sha256, bytes: canonicalArtifact.bytes, created: canonicalArtifact.created, downloaded_at: canonicalArtifact.downloaded_at ?? null } : null },
  } as unknown as InvoiceResponse;
}
type InvoiceResponse = z.output<typeof invoiceSchema>;
/** An SdI error by its code, with SdI's description and the IT/EN texts of the code list (§3.8, PR-35). */
export function presentSdiError<O extends string>(error: { code: string; fatturapa_path?: string; origin: O }, locale: Locale) {
  const known = isSdiErrorCode(error.code) ? sdiErrorCode(error.code) : undefined;
  return {
    code: error.code, description: known?.description ?? error.code, summary: known?.summary[locale] ?? error.code, hint: known?.hint[locale] ?? '',
    ...optional('fatturapa_path', error.fatturapa_path), source_url: known?.source_url ?? 'https://www.fatturapa.gov.it/', origin: error.origin,
  };
}
/** The transmission of a sent invoice (`sdi`), or null before the first send. */
function presentSdi(sdi: InvoiceRecord['sdi'], locale: Locale) {
  if (!sdi) return null;
  return {
    phase: sdi.phase ?? null, scheduled_for: sdi.scheduled_for ?? null, best_attempt: sdi.best_attempt, attempts: sdi.attempts, adapter: sdi.adapter,
    file_name: sdi.file_name ?? null, sdi_id: sdi.sdi_id ?? null, delivered_at: sdi.delivered_at ?? null, available_at: sdi.available_at ?? null,
    errors: (sdi.errors ?? []).map(error => presentSdiError(error, locale)), ...(sdi.errors_truncated ? { errors_truncated: true } : {}),
    issues: (sdi.issues ?? []).map(issue => ({ code: issue.code, message: issue.message[locale] })), operator_alarm: sdi.operator_alarm, sent_at: sdi.sent_at,
  };
}
/** A list row: what a table shows, without lines. */
function listItem(record: InvoiceRecord) {
  const document = documentOf(record);
  const party = document.customer_details;
  return {
    object: 'invoice' as const, id: record.id, livemode: record.livemode, status: record.status, number: record.numbering?.number ?? null,
    version: record.version, revision: record.revision, created: record.created, updated: record.updated, finalized_at: record.finalized_at ?? null,
    exported_at: record.exported_at ?? null, ...(record.origin_recurrence ? { origin_recurrence: record.origin_recurrence } : {}), ...(record.origin_deliveries ? { origin_deliveries: record.origin_deliveries } : {}), ...(record.origin_quote ? { origin_quote: record.origin_quote } : {}), ...(record.origin_import ? { origin_import: record.origin_import } : {}), ...(record.origin_invoice ? { origin_invoice: record.origin_invoice, ...(record.origin_lines ? { origin_lines: record.origin_lines } : {}) } : {}),
    fiscal_issuance: record.fiscal_issuance ?? 'not_issued',
    sdi: record.sdi ? { phase: record.sdi.phase ?? null, best_attempt: record.sdi.best_attempt, sdi_id: record.sdi.sdi_id ?? null, delivered_at: record.sdi.delivered_at ?? null, available_at: record.sdi.available_at ?? null, operator_alarm: record.sdi.operator_alarm } : null,
    type: document.type, document_type: document.document_type, date: document.date, series: record.numbering?.series_code ?? document.series ?? null,
    customer: typeof document.customer === 'string' ? document.customer : null, customer_name: 'name' in party ? party.name : `${party.first_name} ${party.last_name}`,
    totals: { document_total: document.totals.document_total, amount_payable: document.totals.amount_payable, revenue_effect: document.totals.revenue_effect },
    client_reference_id: document.client_reference_id ?? null,
  };
}
/** The snapshot-lite of an event (§4.4): never the lines. */
export const eventObject = (record: InvoiceRecord) => listItem(record) as unknown as EventInput['object'];

/** What a derivation of the scope needs besides the input: the profile of the mode, today, the transport. */
export interface DeriveScope { readonly profile: CompanyFiscalProfile; readonly profileVersion: number; readonly today: CivilDate; readonly adapter: AdapterId }
/**
 * Derives a write. Only a linked action may persist an adjustment.
 */
export function deriveInput(raw: unknown, scope: DeriveScope, customer: Party | undefined, series?: SeriesContext): DeriveResult {
  return derive(raw, { profile: scope.profile, ...(customer ? { customer } : {}), rules: IT_RULE_PACKS, today: scope.today, adapter: scope.adapter, ...(series ? { series } : {}) });
}
const NOTE_ACTIONS = { en: 'Credit and debit notes are issued from the invoice they correct (the `credit_note` and `debit_note` actions).', it: 'Le note di credito e di debito si emettono dalla fattura che correggono (le azioni `credit_note` e `debit_note`).' };
const DATE_HELD = { en: 'The file of this live invoice was downloaded, so its number counts as issued with the date {date}: a corrected file is sent again under the same number and date. Set the date back to {date}.', it: 'Il file di questa fattura live è stato scaricato, quindi il suo numero conta come emesso con la data {date}: un file corretto si invia di nuovo con lo stesso numero e la stessa data. Riporta la data a {date}.' };
const SERIES_UNKNOWN = { en: 'This company has no numbering series with this code. Leave `series` out to use the default series.', it: 'L’azienda non ha una serie di numerazione con questo codice. Ometti `series` per usare la serie predefinita.' };

/** Ledger-only draft operations. A hosted schedule has a system actor and a checked company
 * owner grant, no browser session, credential, XML renderer or storage for fiscal artifacts. */
export type DraftAccess = Pick<CompanyAccess, 'actor' | 'company' | 'scope' | 'subject' | 'mode'>;
function invoiceOperations(options: Pick<LifecycleOptions, 'storage' | 'now'> & Partial<Pick<LifecycleOptions, 'artifacts'>>) {
  const { storage, now } = options;
  const repository = storage.repository;

  const authorized = async (request: FastifyRequest, action: Action) => {
    const access = await companyAccess(request, repository);
    requirePermission(access.subject, action);
    return access;
  };
  const read = async (scope: TenantScope, id: string) => {
    const item = await repository.entity(scope, 'INV', id);
    if (!item) throw new ProblemError('resource_not_found');
    return entityOf(invoiceRecordSchema, item);
  };
  /** The profile of the mode, today in Europe/Rome and the transport (test: the sandbox; live: the company's adapter). */
  const scopeOf = async (access: DraftAccess): Promise<DeriveScope> => {
    const profile = await repository.profile(access.scope);
    if (!profile) throw new Error('The company has no fiscal profile in this mode');
    return { profile: profile.profile, profileVersion: profile.version, today: todayInRome(now()), adapter: access.mode === 'test' ? 'sandbox' : access.company.live_adapter ?? 'manual' };
  };
  /** Inline recipients are part of the invoice. Resolving a supplied address-book ID also reads a
   * separate customer record. Reading or issuing an existing invoice remains an invoice operation.
   */
  const checkCustomerReference = (access: DraftAccess, input: unknown) => {
    if (isObject(input) && typeof input.customer === 'string') requirePermission(access.subject, 'customers.read');
  };
  /** The saved customer an input names (`cus_…`): undefined when it names none, or none of this scope (`customer.unresolved`). */
  const customerRecordOf = async (scope: TenantScope, input: unknown): Promise<CustomerRecord | undefined> => {
    const reference = isObject(input) ? input.customer : undefined;
    if (typeof reference !== 'string') return undefined;
    const item = await repository.entity(scope, 'CUS', reference);
    return item ? entityOf(customerRecordSchema, item) : undefined;
  };
  const customerOf = async (scope: TenantScope, input: unknown) => (await customerRecordOf(scope, input))?.party;
  const seriesOf = (scope: TenantScope, code?: string) => findSeries(storage, scope, code);
  /**
   * What the API refuses in an invoice the domain derives without errors: another type than `invoice` (credit and
   * debit notes come from the invoice they correct), and a series the company does not have. Preview and validate never persist a note.
   */
  const refusals = async (scope: TenantScope, raw: unknown, invoice: Invoice, locale: Locale, allowAdjustment = false): Promise<Array<ProblemItem & { pointer: string }>> => {
    const items: Array<ProblemItem & { pointer: string }> = [];
    if (!allowAdjustment && invoice.type !== 'invoice') items.push({ pointer: isObject(raw) && raw.type !== undefined ? '/type' : '/document_type', code: 'document_type.not_available', detail: NOTE_ACTIONS[locale] });
    const code = invoice.series;
    if (code !== undefined) {
      const row = await seriesOf(scope, code);
      if (!row) items.push({ pointer: '/series', code: 'series_not_found', detail: SERIES_UNKNOWN[locale] });
      if (row?.numbering_authority === 'erp') items.push({ pointer: '/series', code: 'numbering.external_writer',
        detail: locale === 'it' ? 'Il gestionale assegna i numeri di questo sezionale. Scegli un sezionale OpenFatture.'
          : 'Your ERP assigns numbers in this register. Choose an OpenFatture register.' });
      if (row?.not_before && invoice.date < row.not_before) items.push({
        pointer: '/date', code: 'numbering.before_opening',
        detail: locale === 'it' ? `Questo sezionale è aperto dal ${row.not_before}.` : `This series is open from ${row.not_before}.`,
      });
    }
    return items;
  };
  /** Derives a write, refusing what blocks it; the result is a document the scope can finalize later. */
  const deriveWrite = async (access: DraftAccess, raw: unknown, locale: Locale, adjustment?: { original: InvoiceRecord; type: AdjustmentType }, historical = false, delivery = false) => {
    const [scope, buyer] = await Promise.all([scopeOf(access), customerRecordOf(access.scope, raw)]);
    const result = deriveInput(raw, scope, buyer?.party);
    if (!result.invoice || result.errors.length > 0) throw invalid(result.errors, locale, raw, result.invoice);
    if (!delivery && result.invoice.references?.delivery_notes) {
      throw new ProblemError('validation_failed', { errors: [{ code: 'delivery_notes.requires_consolidation', pointer: '/references/delivery_notes',
        detail: locale === 'it' ? 'Riserva le quantità con il riepilogo dei DDT prima di creare la bozza.' : 'Reserve quantities through delivery note consolidation before creating the draft.' }] });
    }
    if (adjustment) checkAdjustment(requireOriginal(adjustment.original, scope.profile), result.invoice, adjustment.type, locale);
    const refused = await refusals(access.scope, raw, result.invoice, locale, !!adjustment || historical);
    if (refused.length > 0) throw new ProblemError('validation_failed', { errors: refused });
    return { result: result as DeriveResult & { invoice: Invoice }, scope, buyer };
  };
  /**
   * The derived parts of a record: the document; the defaults without their texts, one entry per rule and value with
   * every pointer it set (a regime default repeats on each of 500 lines); the warnings worth keeping.
   */
  const derivedParts = (result: DeriveResult & { invoice: Invoice }, raw: unknown) => ({
    document: JSON.parse(JSON.stringify(result.invoice)) as Record<string, unknown>,
    defaults: groupOccurrences(
      result.defaults_applied, ({ pointer }) => ({ pointer }),
      ({ rule, value, setting, uncertainty, source_url }) => defined({ rule, value, setting, uncertainty, source_url }), canonical,
    ) as InvoiceRecord['defaults'],
    warnings: storedWarnings(keptWarnings(result.warnings), raw, result.invoice),
  });
  /** A record that cannot be stored (a derived invoice far larger than its input) is the client's `invoice_too_large`. */
  const fits = (record: InvoiceRecord, scope: TenantScope, locale: Locale) => {
    const bytes = Buffer.byteLength(JSON.stringify(invoiceItem(scope, record)));
    const detail = { en: `The derived invoice is too large to store (${bytes} bytes): split it into several invoices.`, it: `La fattura derivata è troppo grande per essere salvata (${bytes} byte): dividila in più fatture.` };
    if (bytes > MAX_RECORD_BYTES) throw new ProblemError('validation_failed', { errors: [{ pointer: '', code: 'invoice_too_large', detail: detail[locale] }] });
  };

  /** Commits a create, an update or a delete of a draft, with its guard, index moves and event (§4.4). */
  async function commit(access: DraftAccess, locale: Locale, before: InvoiceRecord | undefined, after: InvoiceRecord | undefined, original?: InvoiceRecord, lease?: RequestLease, profileVersion?: number, attach?: (unit: UnitOfWork) => void) {
    const scope = access.scope;
    const record = (after ?? before)!;
    const unit = repository.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
    const version = { when: before ? when.eq('version', before.version) : when.itemAbsent, label: 'version' };
    attach?.(unit);
    if (before) await guardBilling(storage, unit, access, after ?? before, after ? {} : { release: 'draft_deleted', at: now().toISOString() });
    if (original) fenceOriginal(unit, scope, original);
    if (record.origin_import) {
      if (!after) await transition(repository, unit, scope, before, undefined);
      else {
        if (!profileVersion || !options.artifacts) throw historyChanged();
        await guardHistorical(repository, options.artifacts, scope, unit, before, after, profileVersion, before ? 'patch' : 'create');
      }
    }
    if (after) unit.put(invoiceItem(scope, after), version);
    else unit.delete(keys.entity(scope, 'INV', record.id), version);
    const { claim, others } = invoiceIndexOps(scope, before, after);
    if (claim) unit.include(claim, 'client_reference_id');
    if (others.length) unit.include(others, 'index');
    const [type, action] = !before ? ['invoice.created', 'invoice.create'] as const : after ? ['invoice.updated', 'invoice.update'] as const : ['invoice.deleted', 'invoice.delete'] as const;
    try {
      // A delete is a version too, so a consumer that drops stale deliveries by `version` keeps it (§2.2).
      const object = after ?? { ...record, version: record.version + 1, updated: now().toISOString() };
      await unit.commit({
        idempotency: lease?.finish({ status: 201, resource_id: record.id, version: record.version }, now().getTime()),
        event: { type, object: eventObject(object) }, audit: { action, target: record.id, details: { status: record.status, revision: record.revision, ...(record.origin_invoice ? { origin_invoice: record.origin_invoice } : {}),
          ...(record.origin_deliveries ? { origin_deliveries: record.origin_deliveries.id } : {}),
          ...(record.origin_recurrence ? { origin_recurrence: record.origin_recurrence.occurrence_key } : {}),
          ...(record.origin_quote ? { origin_quote: record.origin_quote.id } : {}),
          ...(record.origin_import ? { origin_import: record.origin_import.id, review_sha256: record.origin_import.review_sha256 } : {}) } } });
    } catch (error) {
      if (attach && error instanceof UnitOfWorkConflict) throw error;
      if (error instanceof UnitOfWorkConflict && error.labels.includes('history')) throw historyChanged();
      if (error instanceof UnitOfWorkConflict && !error.labels.includes('version') && !error.labels.includes('idempotency')) {
        if (!error.labels.includes('client_reference_id')) throw new ProblemError('concurrent_modification');
        throw new ProblemError('duplicate_client_reference', { errors: [{ pointer: '/client_reference_id', code: 'duplicate_client_reference', detail: locale === 'it' ? 'Un’altra fattura di questa azienda e modalità ha questo `client_reference_id`.' : 'Another invoice of this company and mode has this `client_reference_id`.' }] });
      }
      throw error;
    }
  }
  const tagged = (reply: FastifyReply, record: InvoiceRecord, locale: Locale) => reply.header('ETag', `"${record.version}"`).header('Content-Language', locale);
  /** A draft would derive differently now (API-10a): another profile, customer, rule pack or day. */
  const staleness = async (access: CompanyAccess, record: InvoiceRecord, current?: DeriveScope) => {
    if (record.status !== 'draft') return false;
    const document = documentOf(record);
    const [scope, customer] = await Promise.all([current ?? scopeOf(access), customerOf(access.scope, document)]);
    // A saved customer deleted since: the next write cannot derive it as it is.
    if (typeof document.customer === 'string' && !customer) return true;
    return isDerivationStale(document, { profile: scope.profile, ...(customer ? { customer } : {}), rules: IT_RULE_PACKS, today: scope.today, adapter: scope.adapter });
  };
  // Invoice writes take the raw body (derive() validates it); the request schema documents the canonical input.
  // `writable()` refuses a body that is not an object.
  const rawBody = { validatorCompiler: (route: { schema: unknown; httpPart?: string }) => (route.httpPart === 'body' ? (data: unknown) => ({ value: data }) : validatorCompiler(route as never)) };

  async function replayDraft(access: CompanyAccess, reply: FastifyReply, locale: Locale, entry: StoredResult) {
    if (entry.status !== 201) throw new ProblemError('service_unavailable');
    const record = await read(access.scope, entry.resource_id);
    const stale = await staleness(access, record);
    tagged(reply, record, locale).code(201).header('Location', `/v1/invoices/${record.id}`).header('Idempotent-Replayed', 'true');
    return present(record, locale, { stale });
  }

  function draftRecord(access: DraftAccess, result: DeriveResult & { invoice: Invoice }, raw: unknown, locale: Locale,
    origin: Pick<InvoiceRecord, 'origin_invoice' | 'origin_lines' | 'origin_import' | 'origin_quote' | 'origin_deliveries' | 'origin_recurrence'>) {
    const stamp = now();
    const record = invoiceRecordSchema.parse({
      object: 'invoice', id: `inv_${ulid(stamp.getTime())}`, livemode: access.mode === 'live', status: 'draft', ...derivedParts(result, raw), ...origin,
      version: 1, revision: 1, created_by: access.actor, created: stamp.toISOString(), updated: stamp.toISOString(),
    });
    fits(record, access.scope, locale);
    return record;
  }

  /** Commercial documents can create ordinary unnumbered drafts only. Bind their source in the very
   * same transaction as the invoice, customer and reference indexes, normal audit and outbox event. */
  async function prepareSale(access: DraftAccess, raw: unknown, locale: Locale, delivery = false) {
    checkCustomerReference(access, raw);
    const { result, scope, buyer } = await deriveWrite(access, raw, locale, undefined, false, delivery);
    const invoice = result.invoice;
    const fence = (unit: UnitOfWork) => {
      unit.check(keys.profile(access.scope), when.eq('version', scope.profileVersion), 'profile');
      if (buyer) unit.check(keys.entity(access.scope, 'CUS', buyer.id), when.eq('version', buyer.version), 'buyer');
    };
    const create = async (origin: Pick<InvoiceRecord, 'origin_quote' | 'origin_deliveries' | 'origin_recurrence'>, attach: (unit: UnitOfWork, row: InvoiceRecord) => void) => {
      requirePermission(access.subject, 'drafts.write');
      if (!!origin.origin_deliveries !== !!invoice.references?.delivery_notes) throw new ProblemError('delivery_note_conflict');
      const record = draftRecord(access, result, raw, locale, origin);
      await commit(access, locale, undefined, record, undefined, undefined, scope.profileVersion, unit => {
        fence(unit);
        attach(unit, record);
      });
      return record;
    };
    return { scope, invoice, buyerVersion: buyer?.version ?? null, fence, create };
  }

  async function createDraft(access: CompanyAccess, reply: FastifyReply, locale: Locale, raw: Record<string, unknown>, lease?: RequestLease, adjustment?: { original: InvoiceRecord; type: AdjustmentType; origins?: number[]; copy: boolean }, origin?: InvoiceRecord['origin_import']) {
    const { result, scope } = await deriveWrite(access, raw, locale, adjustment, !!origin);
    const links = adjustment && lineOrigins(adjustment.original, result.invoice, locale, adjustment.origins, adjustment.copy);
    const record = draftRecord(access, result, raw, locale, {
      ...(origin ? { origin_import: origin } : {}),
      ...(adjustment ? { origin_invoice: adjustment.original.id, ...(links ? { origin_lines: links } : {}) } : {}),
    });
    await withRetries(() => commit(access, locale, undefined, record, adjustment?.original, lease, scope.profileVersion));
    tagged(reply, record, locale).header('Location', `/v1/invoices/${record.id}`);
    reply.code(201);
    return present(record, locale, { warnings: result.warnings.map(issue => notice(issue, locale, raw, result.invoice)) });
  }

  function allowNotes(access: CompanyAccess) {
    const decision = requirePermission(access.subject, 'invoices.notes', { approval_required: false });
    if (decision.approval) throw new ProblemError('approval_required');
  }

  return { authorized, read, scopeOf, checkCustomerReference, customerRecordOf, customerOf, seriesOf, refusals, deriveWrite,
    derivedParts, fits, commit, tagged, staleness, rawBody, replayDraft, prepareSale, createDraft, allowNotes };
}

export function recurringReaders(storage: Storage, now: () => Date) {
  const { read, prepareSale } = invoiceOperations({ storage, now });
  return { read, prepareSale };
}

export function invoiceRoutes(app: FastifyInstance, options: LifecycleOptions) {
  const { storage, now, worker } = options;
  const repository = storage.repository;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { authorized, read, scopeOf, checkCustomerReference, customerRecordOf, customerOf, seriesOf, refusals, deriveWrite,
    derivedParts, fits, commit, tagged, staleness, rawBody, replayDraft, prepareSale, createDraft, allowNotes } = invoiceOperations(options);

  api.post('/invoice_imports/:id/credit_note', {
    bodyLimit: INVOICE_BODY_LIMIT,
    schema: {
      operationId: 'createHistoricalCreditNote', tags: ['History'], summary: 'Draft a credit against a reconciled import',
      'x-i18n': { it: { summary: 'Prepara una nota di credito su una vendita importata e verificata' } },
      description: 'Requires exports access, invoice read, write and send permissions, and a current owner approval of this exact original. Supply the verified inline buyer and positive lines with explicit VAT. Drafts reserve no money. Numbering reserves remaining taxable amount and VAT per rate. Finalize and send separately. No action on the imported document.',
      security, 'x-openfatture-scopes': ['exports:read', 'invoices:read', 'invoices:write', 'invoices:send'],
      'x-openfatture-localised': true, 'x-openfatture-response-headers': { 201: ['Location', 'ETag', 'Idempotent-Replayed'] },
      headers: headers.extend(retryHeader), params: z.object({ id: importId }), body: historicalRequest,
      response: { 201: json('The linked TD04 draft.', invoiceSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'drafts.write');
    allowNotes(access);
    requirePermission(access.subject, 'exports.read');
    requirePermission(access.subject, 'invoices.read');
    const locale = request.locale!;
    return once(repository, now, request, access, `/v1/invoice_imports/${request.params.id}/credit_note`, async lease => {
      const { raw, origin } = await historicalInput(repository, access.scope, request.params.id, request.body);
      return createDraft(access, reply, locale, raw, lease, undefined, origin);
    }, entry => replayDraft(access, reply, locale, entry));
  });

  for (const [type, operationId, summary, it] of [
    ['credit_note', 'createCreditNote', 'Create a linked credit note draft', 'Crea la bozza di una nota di credito collegata'],
    ['debit_note', 'createDebitNote', 'Create a linked debit note draft', 'Crea la bozza di una nota di debito collegata'],
  ] as const) {
    api.post('/invoices/:id/' + type, {
      bodyLimit: INVOICE_BODY_LIMIT,
      schema: {
        operationId, summary, tags: ['Invoices'], 'x-i18n': { it: { summary: it } },
        description: 'Create a draft from an issued invoice with a confirmed RC or MC in this company and mode. The ID in the path and If-Match refer to the original. The returned draft freezes its buyer, operation, number and date link. It has a new ID and requires separate finalization and sending. Credits reserve the remaining original balance at finalization. Requires invoice write and send permissions.',
        security, 'x-openfatture-scopes': ['invoices:write', 'invoices:send'], 'x-openfatture-localised': true, 'x-openfatture-response-headers': { 201: ['Location', 'ETag', 'Idempotent-Replayed'] },
        headers: ifMatchHeaders.extend(retryHeader), params: idParams, body: adjustmentRequest.nullish(), 'x-openfatture-optional-body': true,
        response: { 201: json('The linked draft. No number has been allocated.', invoiceSchema), ...problemResponses },
      },
    }, async (request, reply) => {
      const access = await authorized(request, 'drafts.write');
      allowNotes(access);
      const locale = request.locale!;
      return once(repository, now, request, access, `/v1/invoices/${request.params.id}/${type}`, async lease => {
        const original = await read(access.scope, request.params.id);
        matches(request, original);
        const scope = await scopeOf(access);
        requireOriginal(original, scope.profile);
        const raw = adjustmentInput(original, type, request.body ?? {}, scope.today);
        return createDraft(access, reply, locale, raw, lease, { original, type, copy: !request.body?.lines, ...(request.body?.origin_lines ? { origins: request.body.origin_lines } : {}) });
      }, entry => replayDraft(access, reply, locale, entry));
    });
  }

  api.post('/invoices', {
    ...rawBody, bodyLimit: INVOICE_BODY_LIMIT,
    schema: {
      operationId: 'createInvoice', summary: 'Create a draft invoice', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Crea una bozza di fattura' } },
      description: 'Supplying a saved customer ID also requires customer read access. Creates a draft in the mode of the credential, derived with the company\'s fiscal profile of that mode (regime defaults, stamp duty, social security, wording: `defaults_applied` says which). Nothing is numbered until `finalize`. The body is the canonical input or an `Invoice` sent back. A derivation error is `422 validation_failed`, each item at the request member; a `client_reference_id` another invoice of the mode holds is `409 duplicate_client_reference`. Use the credit_note or debit_note action on the issued original for corrections. Owners, admins, members and approvers, or keys with `invoices:write`.',
      security, 'x-openfatture-scopes': ['invoices:write'], 'x-openfatture-localised': true, 'x-openfatture-response-headers': { 201: ['Location', 'ETag', 'Idempotent-Replayed'] }, headers: headers.extend(retryHeader), body: invoiceRequestSchema,
      response: { 201: json('The draft, with its warnings.', invoiceSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'drafts.write');
    const locale = request.locale!;
    const raw = writable(request.body, locale);
    checkCustomerReference(access, raw);
    return once(repository, now, request, access, '/v1/invoices',
      lease => createDraft(access, reply, locale, raw, lease),
      entry => replayDraft(access, reply, locale, entry));
  });

  api.get('/invoices', {
    schema: {
      operationId: 'listInvoices', summary: 'List invoices', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Elenca le fatture' } },
      description: 'The invoices of the mode, by date and number, newest first, without their lines. `customer` lists a saved customer\'s; `client_reference_id` finds the one invoice that has it. Lists are eventually consistent: an invoice written a moment ago may show its previous state for a second. A filtered page may hold fewer than `limit` invoices.',
      security, 'x-openfatture-scopes': ['invoices:read'], 'x-openfatture-default-sort': 'date desc, number desc', 'x-openfatture-response-headers': { 200: ['Link'] }, headers,
      querystring: listQuerySchema.extend({
        status: z.enum(INVOICE_STATUSES).optional(), type: z.enum(invoiceTypes).optional(),
        series: z.string().max(10).optional().describe('A numbering series code, such as `FV`.'),
        date_from: civilDateSchema.optional().describe('The earliest document date, included.'), date_to: civilDateSchema.optional().describe('The latest document date, included.'),
        customer: z.string().regex(CUSTOMER_ID).optional().describe('A saved customer\'s ID (`cus_…`).'),
        client_reference_id: z.string().max(200).optional().describe('Your own ID: the list holds the invoice that has it, or nothing. Not with `cursor` or `customer`.'),
      }),
      response: { 200: json('A page of invoices.', invoiceListSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'invoices.read');
    const { limit, cursor, status, type, series, date_from, date_to, customer, client_reference_id } = request.query;
    const scope = access.scope;
    if (date_from !== undefined && date_to !== undefined && date_from > date_to) throw new ProblemError('invalid_request', { errors: [{ parameter: 'date_from', code: 'after_date_to', detail: request.locale === 'it' ? '`date_from` è successiva a `date_to`.' : '`date_from` is after `date_to`.' }] });
    const defaultCode = series === undefined ? undefined : (await seriesOf(scope))?.code;
    const wanted = (record: InvoiceRecord) => {
      const document = documentOf(record);
      return (status === undefined || record.status === status) && (type === undefined || document.type === type)
        && (series === undefined || (record.numbering?.series_code ?? document.series ?? defaultCode) === series)
        && (date_from === undefined || document.date >= date_from) && (date_to === undefined || document.date <= date_to);
    };
    const filters = { status, type, series, date_from, date_to, customer };
    if (client_reference_id !== undefined) {
      if (cursor !== undefined || customer !== undefined) throw new ProblemError('invalid_request', { errors: [{ parameter: 'client_reference_id', code: 'exclusive', detail: request.locale === 'it' ? 'Non insieme a `cursor` o `customer`.' : 'Not with `cursor` or `customer`.' }] });
      const guard = await repository.read(scope, invoiceReferenceKey(scope, client_reference_id));
      const item = typeof guard?.owner === 'string' ? await repository.entity(scope, 'INV', guard.owner) : undefined;
      const record = item && entityOf(invoiceRecordSchema, item);
      return { object: 'list' as const, data: record && wanted(record) ? [listItem(record)] : [], has_more: false, next_cursor: null };
    }
    let records: InvoiceRecord[];
    let page: { has_more: boolean; next_cursor: string | null };
    if (customer !== undefined) {
      // AP3: the customer's index entries, then each invoice (strongly consistent); the other filters after the read.
      const entries = await repository.list(await storage.cursors(), { binding: { list: 'customer_invoices', scope, filters }, query: customerInvoicesQuery(scope, customer), limit, ...(cursor !== undefined ? { cursor } : {}) });
      const items = await Promise.all(entries.items.map(entry => repository.entity(scope, 'INV', String(entry.invoice))));
      records = items.flatMap(item => (item ? [entityOf(invoiceRecordSchema, item)] : [])).filter(wanted);
      page = entries;
    } else {
      const found = await repository.list(await storage.cursors(), {
        binding: { list: 'invoices', scope, filters }, query: invoiceListQuery(scope, { ...defined({ from: date_from, to: date_to }) }), limit, ...(cursor !== undefined ? { cursor } : {}),
        keep: item => wanted(entityOf(invoiceRecordSchema, item)),
      });
      records = found.items.map(item => entityOf(invoiceRecordSchema, item));
      page = found;
    }
    if (page.next_cursor) {
      const query = defined({ limit: String(limit), cursor: page.next_cursor, status, type, series, date_from, date_to, customer }) as Record<string, string>;
      reply.header('Link', `</v1/invoices?${new URLSearchParams(query)}>; rel="next"`);
    }
    return { object: 'list' as const, data: records.map(listItem), has_more: page.has_more, next_cursor: page.next_cursor };
  });

  api.get('/invoices/:id', {
    schema: {
      operationId: 'retrieveInvoice', summary: 'Retrieve an invoice', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Recupera una fattura' } },
      description: 'An invoice of the mode of the credential; another mode\'s or company\'s is not found. A draft says whether it would derive differently now (`derivation_stale`); the `ETag` is its version, for `If-Match`.',
      security, 'x-openfatture-scopes': ['invoices:read'], 'x-openfatture-localised': true, 'x-openfatture-response-headers': { 200: ['ETag'] }, headers, params: idParams,
      response: { 200: json('The invoice.', invoiceSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'invoices.read');
    const record = await read(access.scope, request.params.id);
    tagged(reply, record, request.locale!);
    return present(record, request.locale!, { stale: await staleness(access, record) });
  });

  api.patch('/invoices/:id', {
    ...rawBody, bodyLimit: INVOICE_BODY_LIMIT,
    schema: {
      operationId: 'updateInvoice', summary: 'Update a draft invoice', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Modifica una bozza di fattura' } },
      description: 'A supplied customer ID needs customer read access. Changes a draft with a JSON Merge Patch (`application/json` or `application/merge-patch+json`) of its canonical input, and derives it again with the profile of today. Send `If-Match` with the `ETag` you read: another version is `412 precondition_failed`. A finalized or voided invoice is `409 invoice_not_draft` (reopen it first). A reopened live invoice whose file was downloaded keeps its date (`422 numbering.date_held`). A draft from delivery notes retains the buyer, date, sales lines, amounts and DDT assignment. A patch that changes nothing derived answers the draft as it is.',
      security, 'x-openfatture-scopes': ['invoices:write'], 'x-openfatture-merge-patch': true, 'x-openfatture-localised': true, 'x-openfatture-response-headers': { 200: ['ETag'] }, headers: ifMatchHeaders, params: idParams, body: invoicePatchSchema,
      response: { 200: json('The draft, with its warnings.', invoiceSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'drafts.write');
    const locale = request.locale!;
    const patch = writable(request.body, locale);
    checkCustomerReference(access, patch);
    return withRetries(async () => {
      const current = await read(access.scope, request.params.id);
      matches(request, current);
      if (current.status !== 'draft') throw new ProblemError('invoice_not_draft');
      const merged = mergePatch(invoiceToInput(documentOf(current)), patch);
      // A merge-patch null removes a selection, never an already-held legal series. Use the same
      // value to derive the reviewed draft and to rederive it at finalization.
      if (current.numbering && isObject(merged)) merged.series ??= current.numbering.series_code;
      if (current.origin_invoice || current.origin_import) allowNotes(access);
      if (current.origin_import) {
        requirePermission(access.subject, 'exports.read');
        requirePermission(access.subject, 'invoices.read');
      }
      const original = current.origin_invoice ? await read(access.scope, current.origin_invoice) : undefined;
      const { result, scope } = await deriveWrite(access, merged, locale, original ? {
        original, type: documentOf(current).type === 'credit_note' ? 'credit_note' : 'debit_note',
      } : undefined, !!current.origin_import, !!current.origin_deliveries);
      if (original && current.origin_lines) lineOrigins(original, result.invoice, locale, current.origin_lines);
      if (current.numbering) requireHeldSeries(result.invoice.series, current.numbering.series_code, locale);
      // A live invoice whose file was handed out keeps its date: after SdI's rejection it is sent again corrected under
      // the same number and date (Circ. AdE 13/E/2018 §1.6), never under its number with another date.
      // A date made to float again (`date: null`) would move on a later day, so it is refused too.
      // Handed out, or sent to SdI (PR-35: a rejected invoice is sent again under its number and date): the date stays.
      if ((current.exported_at !== undefined || current.sdi !== undefined) && (result.invoice.date !== documentOf(current).date || result.invoice.date_source !== 'input')) {
        throw new ProblemError('validation_failed', { errors: [{ pointer: '/date', code: 'numbering.date_held', detail: DATE_HELD[locale].replaceAll('{date}', documentOf(current).date) }] });
      }
      const warnings = result.warnings.map(issue => notice(issue, locale, merged, result.invoice));
      const parts = derivedParts(result, merged);
      tagged(reply, current, locale);
      if (canonical(parts.document) === canonical(current.document)) return present(current, locale, { warnings });
      const record = invoiceRecordSchema.parse({ ...current, ...parts, updated: now().toISOString(), version: current.version + 1 });
      fits(record, access.scope, locale);
      await commit(access, locale, current, record, original, undefined, scope.profileVersion);
      tagged(reply, record, locale);
      return present(record, locale, { warnings });
    });
  });

  api.delete('/invoices/:id', {
    schema: {
      operationId: 'deleteInvoice', summary: 'Delete a draft invoice', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Elimina una bozza di fattura' } },
      description: 'Deletes a draft and releases its `client_reference_id`. For a managed DDT draft this also requires delivery_notes:write and restores just its reserved quantities. A finalized or voided invoice is `409 invoice_not_draft`; a reopened draft keeps its number, so it is `409 invoice_number_held` (finalize it again, or void it while it holds the highest number). Members delete their own drafts only.',
      security, 'x-openfatture-scopes': ['invoices:write'], headers: ifMatchHeaders, params: idParams,
      response: { 200: json('The deleted draft.', deletedSchema), ...problemResponses },
    },
  }, async request => {
    const access = await companyAccess(request, repository);
    // Refused whatever the draft (a viewer, a key without the scope) before it is read: no answer tells whether it exists.
    requirePermission(access.subject, 'drafts.delete', { own: true });
    return withRetries(async () => {
      const current = await read(access.scope, request.params.id);
      const by = current.created_by;
      const own = access.principal.type === 'session' && by.type === 'user' && by.subject === access.principal.subject;
      requirePermission(access.subject, 'drafts.delete', { own });
      matches(request, current);
      if (current.status !== 'draft') throw new ProblemError('invoice_not_draft');
      if (current.numbering) throw new ProblemError('invoice_number_held');
      await commit(access, request.locale!, current, undefined);
      return { object: 'invoice', id: current.id, livemode: current.livemode, deleted: true as const };
    });
  });

  api.post('/invoices/preview', {
    ...rawBody, bodyLimit: INVOICE_BODY_LIMIT,
    schema: {
      operationId: 'previewInvoice', summary: 'Preview an invoice', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Anteprima di una fattura' } },
      description: 'A supplied customer ID needs customer read access. Derives an invoice with the company\'s profile of the mode, as a draft would be stored, and stores nothing. With `target_total`, solves the unit price of a single-line invoice for that ImportoTotaleDocumento (`422`, `target_total_unreachable`, with the nearest totals in the detail). The general request rate limit still applies. Any role that reads invoices, or keys with `invoices:read`, `invoices:write` or `invoices:issue`.',
      security, 'x-openfatture-scopes': ['invoices:read'], 'x-openfatture-localised': true, headers, body: previewRequestSchema,
      response: { 200: json('The derived invoice.', invoicePreviewSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'invoices.read');
    const locale = request.locale!;
    const { target_total: target, ...raw } = writable(request.body, locale);
    checkCustomerReference(access, raw);
    const [scope, customer] = await Promise.all([scopeOf(access), customerOf(access.scope, raw)]);
    let result: DeriveResult;
    let solved: { target: string; unit_price: string } | undefined;
    if (target !== undefined) {
      const context = { profile: scope.profile, ...(customer ? { customer } : {}), rules: IT_RULE_PACKS, today: scope.today, adapter: scope.adapter };
      const outcome = solveTargetTotal(raw, context, target);
      if (!outcome.ok) {
        const nearest = (outcome.error.params?.nearest as Array<{ unit_price: string; document_total?: string }> | undefined)?.map(entry => `${entry.unit_price} → ${entry.document_total ?? '-'}`).join('; ');
        const item = problemItem(outcome.error, locale, raw);
        throw new ProblemError('validation_failed', { errors: [{ ...item, ...(nearest ? { detail: `${item.detail} (${nearest})` } : {}) }, ...(outcome.result?.errors.slice(outcome.result.errors[0] === outcome.error ? 1 : 0).map(issue => problemItem(issue, locale, raw)) ?? [])].slice(0, MAX_PROBLEM_ITEMS) });
      }
      result = outcome.result;
      solved = { target: String(target), unit_price: outcome.unit_price };
    } else result = deriveInput(raw, scope, customer);
    if (!result.invoice || result.errors.length > 0) throw invalid(result.errors, locale, raw, result.invoice);
    const refused = await refusals(access.scope, raw, result.invoice, locale, true);
    if (refused.length > 0) throw new ProblemError('validation_failed', { errors: refused });
    reply.header('Content-Language', locale);
    const { fatturapa_overrides: _overrides, ...document } = result.invoice;
    return {
      object: 'invoice_preview' as const, livemode: access.mode === 'live', ...document, review_hash: reviewHash(result.invoice, access.mode === 'live'),
      defaults_applied: result.defaults_applied.map(entry => ({ ...entry, explanation: entry.explanation[locale] })),
      warnings: result.warnings.map(issue => notice(issue, locale, raw, result.invoice)), ...(solved ? { target_total: solved } : {}),
    } as unknown as z.output<typeof invoicePreviewSchema>;
  });

  api.post('/invoices/validate', {
    ...rawBody, bodyLimit: INVOICE_BODY_LIMIT, config: { rateLimit: { ...FATTURAPA_RATE_LIMIT, keyGenerator: (request: FastifyRequest) => credentialKey(request) } },
    schema: {
      operationId: 'validateInvoice', summary: 'Validate an invoice', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Valida una fattura' } },
      description: 'A supplied customer ID needs customer read access. Derives an invoice with the company\'s profile of the mode, renders it as FatturaPA with a placeholder number and runs the checks SdI runs that need no registry, as `finalize` does. An invalid invoice is a `200` with `valid: false` and every error. In test mode the answer carries the test file. Stores nothing; at most 30 requests a minute per credential. Any role that reads invoices, or keys with `invoices:read`, `invoices:write` or `invoices:issue`.',
      security, 'x-openfatture-scopes': ['invoices:read'], 'x-openfatture-localised': true, headers, body: invoiceRequestSchema,
      response: { 200: json('The validation result.', invoiceValidationSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'invoices.read');
    const locale = request.locale!;
    const raw = writable(request.body, locale);
    checkCustomerReference(access, raw);
    const [scope, customer] = await Promise.all([scopeOf(access), customerOf(access.scope, raw)]);
    const result = deriveInput(raw, scope, customer);
    reply.header('Content-Language', locale);
    const livemode = access.mode === 'live';
    const warnings = result.warnings.map(issue => notice(issue, locale, raw, result.invoice));
    if (!result.invoice || result.errors.length > 0) return { object: 'invoice_validation' as const, livemode, valid: false, ...capped(result.errors.map(issue => problemItem(issue, locale, raw, result.invoice))), warnings };
    const refused = await refusals(access.scope, raw, result.invoice, locale, true);
    if (refused.length > 0) return { object: 'invoice_validation' as const, livemode, valid: false, errors: refused, warnings };
    const check = await renderCheck(worker, { invoice: result.invoice, profile: scope.profile, number: '1', mode: access.mode, adapter: scope.adapter, locale, now });
    const { errors, errors_truncated } = capped([...check.errors, ...check.issues].map(issue => problemItem(issue, locale, raw, result.invoice)), check.truncated);
    return {
      object: 'invoice_validation' as const, livemode, valid: check.valid, errors, warnings: [...warnings, ...check.warnings.map(issue => notice(issue, locale, raw, result.invoice))],
      ...(errors_truncated ? { errors_truncated } : {}),
      ...(check.xml !== undefined && access.mode === 'test' ? { xml: check.xml } : {}), xsd_version: check.selection.latest.xsd_version, rule_set: check.selection.latest.rule_set.id,
    };
  });

  // Finalize, reopen, void, the XML artifact and the summary (PR-31b), with the same reads, derivation and refusals.
  invoiceLifecycleRoutes(app, options, { authorized, read, scopeOf, customerRecordOf, seriesOf, refusals, derivedParts, fits, matches, tagged, staleness });
  return { authorized, read, scopeOf, matches, staleness, prepareSale };
}


/**
 * Renders a derived invoice with `number` in the fatturapa worker (no data access, SEC-12) and validates the file
 * against every schema in force from today to the end of the transport's allowance (ARCH-10). `errors` are the
 * renderer's (nothing was rendered), `issues` the file's failed checks.
 */
export async function renderCheck(worker: FatturapaWorker | undefined, input: { invoice: Invoice; profile: CompanyFiscalProfile; number: string; mode: 'test' | 'live'; adapter: AdapterId; locale: Locale; now: () => Date }) {
  // Sent today: the file must pass every schema in force from today to the end of the transport's allowance.
  const selection = schemaSelection(undefined, input.adapter, 'FPR12', input.now, input.locale);
  const response = await callWorker(worker, { op: 'render_check', invoice: input.invoice, issuer: input.profile, number: input.number, mode: input.mode, schemas: [...selection.schemas], reception_date: selection.reception_date });
  if (response.op !== 'render_check' || (!response.ok && response.error !== 'render_failed')) throw new Error(`fatturapa worker answered ${response.op}`);
  if (!response.ok) return { valid: false, selection, errors: response.errors as readonly Issue[], issues: [] as Issue[], warnings: response.warnings as readonly Issue[], xml: undefined, truncated: false };
  const issues: Issue[] = response.report.issues.map(issue => ({ ...issue, message: { en: [issue.message.en, issue.detail?.en].filter(Boolean).join(' '), it: [issue.message.it, issue.detail?.it].filter(Boolean).join(' ') } }));
  return { valid: response.report.valid, selection, errors: [] as Issue[], issues, warnings: response.warnings as readonly Issue[], xml: response.xml, truncated: response.report.truncated };
}

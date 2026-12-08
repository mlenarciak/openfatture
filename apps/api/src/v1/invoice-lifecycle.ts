import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { decimalToUnits, invoiceToInput, todayInRome, type DeriveResult, type Invoice, type Party, type SeriesContext } from '@openfatture/domain';
import { TransactionConflictError, when } from '@openfatture/storage';
import type { ArtifactStore } from '../artifacts.js';
import {
  counterDateOps, counterKey, counterSchema, documentOf, entityOf, formatNumber, INVOICE_STATUSES, invoiceIndexOps, invoiceItem, invoiceListQuery, invoiceRecordSchema, releaseNumberOps, takeNumberOps,
  UnitOfWorkConflict, type InvoiceRecord, type Numbering, type Series, type TenantScope,
} from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { requireLiveActivated, type Action } from './authz.js';
import { withRetries } from './companies.js';
import type { Locale } from './errors/catalog.js';
import { MAX_PROBLEM_ITEMS, ProblemError, type ProblemItem } from './errors/problem.js';
import { invoiceSchema, invoiceSummarySchema } from './invoice-schemas.js';
import { deriveInput, eventObject, idParams, invalid, keptWarnings, notice, present, problemItem, renderCheck, storedWarnings, type DeriveScope, type InvoiceOptions } from './invoices.js';
import { json, problemResponses } from './schemas.js';

/**
 * The invoice lifecycle (plan §3.7, §3.8; PR-31b): `finalize` (ARCH-05, FISC-01), `reopen` and `void` (FISC-09), the
 * canonical XML artifact (FISC-05) and the yearly summary (API-03). The helpers are `invoiceRoutes`' own (invoices.ts),
 * so a lifecycle step reads, derives and refuses exactly as a draft write does.
 */
export interface LifecycleHelpers {
  authorized(request: FastifyRequest, action: Action): Promise<CompanyAccess>;
  read(scope: TenantScope, id: string): Promise<InvoiceRecord>;
  scopeOf(access: CompanyAccess): Promise<DeriveScope>;
  customerOf(scope: TenantScope, input: unknown): Promise<Party | undefined>;
  seriesOf(scope: TenantScope): Promise<Series[]>;
  refusals(scope: TenantScope, raw: unknown, invoice: Invoice, locale: Locale): Promise<Array<ProblemItem & { pointer: string }>>;
  derivedParts(result: DeriveResult & { invoice: Invoice }, raw: unknown): Pick<InvoiceRecord, 'document' | 'defaults' | 'warnings'>;
  fits(record: InvoiceRecord, scope: TenantScope, locale: Locale): void;
  matches(request: FastifyRequest, record: InvoiceRecord): void;
  tagged(reply: FastifyReply, record: InvoiceRecord, locale: Locale): FastifyReply;
}
export interface LifecycleOptions extends InvoiceOptions { readonly artifacts: ArtifactStore }

/** ARCH-05 step 5: a finalize whose number another one took first tries again, at most this many times in all. */
export const FINALIZE_ATTEMPTS = 5;
/** No new attempt starts after this long, so a finalize ends well within the API Lambda's 29-second timeout. */
const FINALIZE_BUDGET_MS = 12_000;
/** A presigned download lives this long (SEC-04: short-lived). */
const DOWNLOAD_SECONDS = 300;
/** The summary reads at most this many pages of 100 invoices (10,000 invoices a year); `complete` says whether it read them all. */
const SUMMARY_PAGES = 100;
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const ifMatchHeaders = headers.extend({ 'if-match': z.string().optional() });
const SERIES_HELD = { en: 'This invoice keeps the number it was given in series {series}: its series cannot change. Leave `series` out, or set it back.', it: 'Questa fattura mantiene il numero ricevuto nella serie {series}: la serie non può cambiare. Ometti `series` oppure ripristinala.' };
const jitter = (attempt: number) => new Promise(resolve => setTimeout(resolve, Math.random() * 40 * 2 ** attempt));
/** Cents as a decimal string, with no digit limit: a year's sum may exceed one invoice's 11 digits. */
const cents = (units: bigint) => { const digits = (units < 0n ? -units : units).toString().padStart(3, '0'); return `${units < 0n ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`; };
/** The file name of a download: the series, the year and the number, in characters every file system takes. */
const fileName = (numbering: Numbering) => `${numbering.series_code}-${numbering.year}-${numbering.number}.xml`.replace(/[^A-Za-z0-9._-]/g, '_');

export function invoiceLifecycleRoutes(app: FastifyInstance, options: LifecycleOptions, helpers: LifecycleHelpers) {
  const { storage, now, worker, artifacts } = options;
  const repository = storage.repository;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { authorized, read, scopeOf, customerOf, seriesOf, refusals, derivedParts, fits, matches, tagged } = helpers;
  const unitOf = (access: CompanyAccess) => repository.unitOfWork(access.scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});

  /**
   * One attempt of ARCH-05: derive the draft again as of today (a floating date becomes today), with the counter of its
   * series and year read consistently; render and validate it with that number in the fatturapa worker; store the
   * canonical render; commit the invoice, the counter and the number guard in one transaction.
   */
  async function finalizeOnce(access: CompanyAccess, request: FastifyRequest, locale: Locale) {
    const scope = access.scope;
    const current = await read(scope, (request.params as { id: string }).id);
    matches(request, current);
    if (current.status !== 'draft') throw new ProblemError('invoice_not_draft');
    const input = invoiceToInput(documentOf(current));
    const [derive, customer] = await Promise.all([scopeOf(access), customerOf(scope, input)]);
    const fail = (result: DeriveResult) => { if (!result.invoice || result.errors.length > 0) throw invalid(result.errors, locale, input, result.invoice); return result as DeriveResult & { invoice: Invoice }; };
    const dated = fail(deriveInput(input, derive, customer));
    const refused = await refusals(scope, input, dated.invoice, locale);
    if (refused.length > 0) throw new ProblemError('validation_failed', { errors: refused });
    // A reopened invoice keeps its series, year and number (FISC-09); a new one takes the series it names, or the default.
    const held = current.numbering;
    if (held && dated.invoice.series !== undefined && dated.invoice.series !== held.series_code) {
      throw new ProblemError('validation_failed', { errors: [{ pointer: '/series', code: 'numbering.series_held', detail: SERIES_HELD[locale].replace('{series}', held.series_code) }] });
    }
    const series = held ? { id: held.series, code: held.series_code } as Series : (await seriesOf(scope)).find(entry => (dated.invoice.series === undefined ? entry.default === true : entry.code === dated.invoice.series));
    if (!series) throw new Error('The company has no default numbering series');
    const year = held?.year ?? Number(dated.invoice.date.slice(0, 4));
    // A strongly consistent read: the number the transaction below takes only if nobody took it meanwhile.
    const counterItem = await repository.read(scope, counterKey(scope, series.id, year));
    const counter = counterItem ? counterSchema.parse(counterItem) : undefined;
    // FISC-01: another year is an error, an earlier date than the series' last a warning. A reopened invoice keeps a
    // lower number, so only its year is checked.
    const context: SeriesContext = held || counter?.last_date === undefined ? { year } : { year, last_finalized_date: counter.last_date as SeriesContext['last_finalized_date'] };
    const result = fail(deriveInput(input, derive, customer, context));
    const sequence = held?.sequence ?? counter?.next ?? series.start ?? 1;
    const number = held?.number ?? formatNumber(series, sequence, year);
    const check = await renderCheck(worker, { invoice: result.invoice, profile: derive.profile, number, mode: access.mode, adapter: derive.adapter, locale, now });
    if (!check.valid || check.xml === undefined) throw new ProblemError('validation_failed', { errors: [...check.errors, ...check.issues].slice(0, MAX_PROBLEM_ITEMS).map(issue => problemItem(issue, locale, input, result.invoice)) });
    const stored = await artifacts.putRender({ company: scope.company, livemode: access.mode === 'live', xml: check.xml });
    const stamp = now().toISOString();
    const numbering: Numbering = held ?? { series: series.id, series_code: series.code, year, sequence, number, previous_last_date: counter?.last_date ?? null };
    const { finalized_at: _finalized, ...rest } = current;
    const record = invoiceRecordSchema.parse({
      ...rest, ...derivedParts(result, input), warnings: storedWarnings(keptWarnings([...result.warnings, ...check.warnings]), input, result.invoice),
      status: 'finalized', numbering, artifacts: { canonical: { ...stored, created: stamp } }, finalized_at: stamp, updated: stamp, version: current.version + 1,
    });
    fits(record, scope, locale);
    const unit = unitOf(access);
    unit.put(invoiceItem(scope, record), { when: when.eq('version', current.version), label: 'version' });
    const numberOps = held ? counterDateOps(scope, held, counter, result.invoice.date) : takeNumberOps(scope, { series: series.id, year, sequence, id: current.id, read: counter, date: result.invoice.date });
    if (numberOps.length) unit.include(numberOps, 'number');
    // A floating date fixed today moves the customer index entry; the reference guard stays.
    const { others } = invoiceIndexOps(scope, current, record);
    if (others.length) unit.include(others, 'index');
    await unit.commit({ event: { type: 'invoice.finalized', object: eventObject(record) }, audit: { action: 'invoice.finalize', target: record.id, details: { number, series: numbering.series_code, year, revision: record.revision } } });
    return { record, warnings: [...result.warnings, ...check.warnings].map(issue => notice(issue, locale, input, result.invoice)) };
  }

  api.post('/invoices/:id/finalize', {
    schema: {
      operationId: 'finalizeInvoice', summary: 'Finalize an invoice', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Finalizza una fattura' } },
      description: 'Numbers a draft and fixes it (ARCH-05): it is derived again as of today (a draft without a fixed date takes today\'s), given the next number of its series and year, rendered as FatturaPA and validated in the fatturapa worker, and its canonical XML is stored. The number, the series counter and the invoice commit together: two finalizes never take one number and leave no gap. A date earlier than the last finalized one of the series is allowed with a `numbering.date_order` warning; a date in another year than the number\'s (`numbering.date_other_year`) or in the future (`date.in_future`) is `422`, like every derivation or file error. A reopened draft keeps its number. In live mode the company must have activated live mode (`403 live_mode_not_activated`). When other finalizes keep taking the number, the answer after five attempts is `503 service_unavailable`: retry. Owners, admins, members and approvers, or keys with `invoices:write`.',
      security, 'x-openfatture-scopes': ['invoices:write'], 'x-openfatture-localised': true, 'x-openfatture-response-headers': { 200: ['ETag'] }, headers: ifMatchHeaders, params: idParams,
      response: { 200: json('The finalized invoice, with its warnings.', invoiceSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'invoices.finalize');
    requireLiveActivated(access.company, access.mode);
    const locale = request.locale!;
    const started = performance.now();
    for (let attempt = 1; ; attempt++) {
      try {
        const { record, warnings } = await finalizeOnce(access, request, locale);
        tagged(reply, record, locale);
        return present(record, locale, { warnings });
      } catch (error) {
        // Another finalize took the number, or another write changed the draft: read everything again.
        const retry = (error instanceof UnitOfWorkConflict && (error.labels.includes('number') || error.labels.includes('version'))) || error instanceof TransactionConflictError;
        if (!retry) throw error;
        // Five attempts, and never one that could outlast the API's 29 seconds (each may wait on the worker).
        if (attempt === FINALIZE_ATTEMPTS || performance.now() - started > FINALIZE_BUDGET_MS) throw new ProblemError('service_unavailable', { headers: { 'Retry-After': '1' } });
        await jitter(attempt);
      }
    }
  });

  api.post('/invoices/:id/reopen', {
    schema: {
      operationId: 'reopenInvoice', summary: 'Reopen a finalized invoice', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Riapri una fattura finalizzata' } },
      description: 'Returns a finalized invoice that was not sent to `draft`, as a new revision (`revision` + 1), keeping its number and series (FISC-09). Its canonical XML is dropped; finalizing it again renders it again. A reopened draft cannot be deleted: finalize it again, then send it or void it. Anything but a finalized invoice is `409 invoice_not_finalized`. Owners, admins, members and approvers, or keys with `invoices:write`.',
      security, 'x-openfatture-scopes': ['invoices:write'], 'x-openfatture-localised': true, 'x-openfatture-response-headers': { 200: ['ETag'] }, headers: ifMatchHeaders, params: idParams,
      response: { 200: json('The draft, with its number.', invoiceSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'invoices.finalize');
    const locale = request.locale!;
    return withRetries(async () => {
      const current = await read(access.scope, request.params.id);
      matches(request, current);
      if (current.status !== 'finalized') throw new ProblemError('invoice_not_finalized');
      const { artifacts: _artifacts, finalized_at: _finalized, ...rest } = current;
      const record = invoiceRecordSchema.parse({ ...rest, status: 'draft', revision: current.revision + 1, version: current.version + 1, updated: now().toISOString() });
      const unit = unitOf(access);
      unit.put(invoiceItem(access.scope, record), { when: when.eq('version', current.version), label: 'version' });
      await unit.commit({ event: { type: 'invoice.reopened', object: eventObject(record) }, audit: { action: 'invoice.reopen', target: record.id, details: { number: current.numbering!.number, revision: record.revision } } });
      tagged(reply, record, locale);
      return present(record, locale);
    });
  });

  api.post('/invoices/:id/void', {
    schema: {
      operationId: 'voidInvoice', summary: 'Void an invoice and release its number', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Annulla una fattura e libera il numero' } },
      description: 'Voids a finalized invoice that was not sent, or a reopened draft, and releases its number for the next finalize (FISC-09): only while it holds the highest number of its series and year, otherwise `409 void_not_highest` (send it instead). The series counter goes back by one in the same transaction. A voided invoice keeps its content, has no number and cannot change again. Anything else is `409 invoice_not_finalized`. Owners, admins, members and approvers, or keys with `invoices:write`.',
      security, 'x-openfatture-scopes': ['invoices:write'], 'x-openfatture-localised': true, 'x-openfatture-response-headers': { 200: ['ETag'] }, headers: ifMatchHeaders, params: idParams,
      response: { 200: json('The voided invoice.', invoiceSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'invoices.finalize');
    const locale = request.locale!;
    return withRetries(async () => {
      const current = await read(access.scope, request.params.id);
      matches(request, current);
      const numbering = current.numbering;
      if (!numbering || (current.status !== 'finalized' && current.status !== 'draft')) throw new ProblemError('invoice_not_finalized');
      const { numbering: _numbering, artifacts: _artifacts, ...rest } = current;
      const stamp = now().toISOString();
      const record = invoiceRecordSchema.parse({ ...rest, status: 'voided', voided_at: stamp, updated: stamp, version: current.version + 1 });
      const { counter, guard } = releaseNumberOps(access.scope, numbering, current.id);
      const unit = unitOf(access);
      unit.put(invoiceItem(access.scope, record), { when: when.eq('version', current.version), label: 'version' });
      unit.include(counter, 'highest');
      unit.include(guard, 'number_guard');
      try {
        await unit.commit({ event: { type: 'invoice.voided', object: eventObject(record) }, audit: { action: 'invoice.void', target: record.id, details: { number: numbering.number, series: numbering.series_code, year: numbering.year, sequence: numbering.sequence } } });
      } catch (error) {
        if (error instanceof UnitOfWorkConflict && !error.labels.includes('version') && error.labels.includes('highest')) throw new ProblemError('void_not_highest');
        throw error;
      }
      tagged(reply, record, locale);
      return present(record, locale);
    });
  });

  api.get('/invoices/:id/xml', {
    schema: {
      operationId: 'retrieveInvoiceXml', summary: 'Download the XML of an invoice', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Scarica l’XML di una fattura' } },
      description: 'The FatturaPA file of a finalized invoice (FISC-05). Hosted, a `302` to a download link valid for 5 minutes (an attachment); self-hosted without object storage, the file itself. `OpenFatture-Artifact` names the file returned: `canonical`, the render made at finalize (later releases add `prepared`, the bytes of a transmission attempt, and `fiscal_original`, the file SdI accepted). A test-mode file carries the test marker as its first Causale: never send it. A draft or a voided invoice has none: `409 invoice_not_finalized`. Any role that reads invoices, or keys with `invoices:read` or `invoices:write`.',
      security, 'x-openfatture-scopes': ['invoices:read'], 'x-openfatture-response-headers': { 200: ['OpenFatture-Artifact', 'Content-Disposition'], 302: ['Location', 'OpenFatture-Artifact'] }, headers, params: idParams,
      response: {
        200: { description: 'The FatturaPA file, as an attachment.', content: { 'application/xml': { schema: z.string() } } },
        302: z.null().describe('The download link of the file, in `Location`.'), ...problemResponses,
      },
    },
  }, async (request, reply) => {
    const access = await authorized(request, 'invoices.read');
    const record = await read(access.scope, request.params.id);
    const artifact = record.artifacts?.canonical;
    if (!artifact || !record.numbering || record.status === 'voided' || record.status === 'draft') throw new ProblemError('invoice_not_finalized');
    reply.header('OpenFatture-Artifact', 'canonical');
    const name = fileName(record.numbering);
    const url = await artifacts.downloadUrl(artifact.key, name, DOWNLOAD_SECONDS);
    // A redirect has no body (the 302 schema documents the header only).
    if (url !== undefined) return (reply as FastifyReply).code(302).header('Location', url).send();
    const xml = await artifacts.read(artifact.key);
    if (xml === undefined) throw new Error('The canonical artifact of a finalized invoice is missing');
    return reply.type('application/xml; charset=utf-8').header('Content-Disposition', `attachment; filename="${name}"`).send(xml);
  });

  api.get('/invoices/summary', {
    schema: {
      operationId: 'summarizeInvoices', summary: 'Summarize the invoices of a year', tags: ['Invoices'], 'x-i18n': { it: { summary: 'Riepiloga le fatture di un anno' } },
      description: 'The invoices of the mode dated in `year` (default: this year, Europe/Rome), counted by status, and the totals of the numbered ones (every status but `draft` and `voided`): `document_total` and `revenue_effect`, signed (API-03: a credit note counts negative). Read from the list index, so an invoice written a moment ago may be missing for a second. `complete` is false when the year has more than 10,000 invoices: the totals then cover the latest 10,000 by date.',
      security, 'x-openfatture-scopes': ['invoices:read'], headers,
      querystring: z.object({ year: z.coerce.number().int().min(2000).max(2999).optional().describe('The calendar year of the document dates, such as `2026`.') }),
      response: { 200: json('The summary.', invoiceSummarySchema), ...problemResponses },
    },
  }, async request => {
    const access = await authorized(request, 'invoices.read');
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
    }
    const numbered = [...totals].filter(([status]) => status !== 'draft' && status !== 'voided').map(([, entry]) => entry);
    const sum = (key: 'document_total' | 'revenue_effect') => cents(numbered.reduce((total, entry) => total + entry[key], 0n));
    return {
      object: 'invoice_summary' as const, livemode: access.mode === 'live', year, currency: 'EUR' as const,
      count: numbered.reduce((total, entry) => total + entry.count, 0), document_total: sum('document_total'), revenue_effect: sum('revenue_effect'),
      by_status: [...totals].map(([status, entry]) => ({ status, count: entry.count, document_total: cents(entry.document_total), revenue_effect: cents(entry.revenue_effect) })),
      complete,
    };
  });
}

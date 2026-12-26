import { addDays, daysBetween, decimalToUnits, invoiceToInput, todayInRome, type CivilDate, type Invoice } from '@openfatture/domain';
import { documentOf, type InvoiceRecord, type TenantScope } from '../repo/index.js';
import type { DraftAccess } from './invoices.js';
import { digestOf, type PrepareSale } from './commercial.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { requireOriginal } from './invoice-notes.js';
import { reviewHash } from './invoice-review.js';
import { dates, paymentDate, template, type Plan, type Preview, type Stored } from './recurring-schema.js';

export const changed = () => new ProblemError('recurrence_conflict');
export type Readers = { read: (scope: TenantScope, id: string) => Promise<InvoiceRecord>; prepareSale: PrepareSale };

function unsupported(locale: Locale) {
  return new ProblemError('validation_failed', { errors: [{ code: 'recurrence.unsupported', pointer: '/source',
    detail: locale === 'it' ? 'Usa una TD01 emessa in RF01 o RF19 per un cliente italiano salvato. Escludi PA, periodi, riferimenti e rettifiche.'
      : 'Use an issued RF01 or RF19 TD01 for a saved domestic customer. Exclude public bodies, service periods, references and adjustments.' }] });
}

function eligible(record: InvoiceRecord, invoice: Invoice) {
  return !record.origin_recurrence && !record.origin_import && !record.origin_invoice && !record.origin_deliveries &&
    invoice.type === 'invoice' && invoice.document_type === 'TD01' && !invoice.operation_regime &&
    (invoice.tax_regime === 'RF01' || invoice.tax_regime === 'RF19') && typeof invoice.customer === 'string' &&
    (invoice.customer_details.type === 'it_business' || invoice.customer_details.type === 'it_individual' || invoice.customer_details.type === 'it_entity') &&
    !invoice.sdi_blocked && invoice.document_channel === 'sdi' && invoice.delivery.channel !== 'pa_office' &&
    !invoice.references && !invoice.related_document && !invoice.altri_dati_gestionali?.length && !invoice.fatturapa_overrides &&
    invoice.lines.every(line => !line.period) && decimalToUnits(invoice.totals.document_total, 'amount') > 0n;
}

/** Start again from the frozen source, with an explicit copy allowlist. Do not copy the fiscal number,
 * external correlation IDs, notes, metadata, absolute due date or inferred VAT from a changed profile. */
function repeat(original: Invoice, date: CivilDate, days: number | null) {
  const { customer, lines, series, payment, overrides } = invoiceToInput(original);
  const items = original.lines.filter(line => !line.derived);
  return {
    customer, date, ...(series ? { series } : {}), ...(overrides ? { overrides } : {}),
    lines: (lines as Record<string, unknown>[]).map((line, i) =>
      original.tax_regime === 'RF01' ? { ...line, vat: items[i]!.vat } : line),
    ...(payment ? { payment: { ...payment, ...(days !== null ? { due_date: addDays(date, days) } : {}) } } : {}),
  };
}

async function derive(readers: Readers, access: DraftAccess, input: Plan, date: CivilDate, locale: Locale) {
  const record = await readers.read(access.scope, input.source.id);
  const original = documentOf(record);
  const livemode = access.mode === 'live';
  if (record.livemode !== livemode || record.version !== input.source.version || input.source.review_hash !== reviewHash(original, livemode)) throw changed();
  const days = original.payment?.due_date ? daysBetween(original.date, original.payment.due_date) : null;
  if (!eligible(record, original) || (days !== null && (days < 0 || days > 366))) throw unsupported(locale);
  const sale = await readers.prepareSale(access, repeat(original, date, days), locale);
  const invoice = sale.invoice;
  if (requireOriginal(record, sale.scope.profile).id !== record.id ||
      !eligible(record, invoice) || !sale.buyerVersion || invoice.customer !== original.customer ||
      invoice.tax_regime !== original.tax_regime || digestOf(invoice.customer_tax_ids) !== digestOf(original.customer_tax_ids) ||
      invoice.totals.document_total !== original.totals.document_total || invoice.date !== date) throw changed();
  return { record, original, days, sale, invoice, livemode };
}

export async function plan(readers: Readers, access: DraftAccess, input: Plan, now: Date, locale: Locale) {
  const today = todayInRome(now);
  const { record, original, days, sale, invoice, livemode } = await derive(readers, access, input, today, locale);
  const calendar = dates(input.cadence, days);
  const first = calendar[0]!.draft_on!;
  if (input.cadence.start_date < today || first < today || first <= original.date) throw changed();
  const view = template.parse({ ...invoice, review_hash: reviewHash(invoice, livemode) });
  const terms = { ...input, company: access.scope.company, livemode, source_number: record.numbering!.number, source_date: original.date,
    customer: String(invoice.customer), profile_version: sale.scope.profileVersion, customer_version: sale.buyerVersion!,
    payment_days: days, document_total: invoice.totals.document_total, template: view, calendar };
  const proposal: Preview = { object: 'recurring_invoice_preview', ...terms, review_sha256: digestOf(terms) };
  return { record, sale, proposal };
}

/** A date may roll. Terms, rule version, profile, buyer, amount and source cannot. */
export async function prepareCycle(readers: Readers, access: DraftAccess, row: Stored, today: CivilDate, locale: Locale) {
  const { record, days, sale, invoice, livemode } = await derive(readers, access, row, today, locale);
  const due = paymentDate(row.template.date as CivilDate, days);
  const normalized = { ...invoice, date: row.template.date as CivilDate,
    ...(invoice.payment && due ? { payment: { ...invoice.payment, due_date: due } } : {}) };
  if (sale.scope.profileVersion !== row.profile_version || sale.buyerVersion !== row.customer_version ||
      invoice.customer !== row.customer || days !== row.payment_days || invoice.totals.document_total !== row.document_total ||
      reviewHash(normalized, livemode) !== row.template.review_hash ||
      (invoice.payment?.due_date ?? null) !== paymentDate(today, days) || sale.scope.today !== today) throw changed();
  return { sale, record, draft_review_hash: reviewHash(invoice, livemode) };
}

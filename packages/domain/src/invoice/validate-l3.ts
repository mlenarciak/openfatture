/**
 * L3 fiscal advisories (plan §3.5): errors for date and regime violations, warnings otherwise, each
 * with a fix. `derive()` runs them; finalize (PR-31) runs them again with the numbering series.
 *
 * - `numbering.date_order` is a **warning** (FISC-01, U-24); a date in the future (00403) or in
 *   another year than the series is an error.
 * - Deadline hints (12 days for TD01, TD02 and TD05, TD24 by the 15th) use today **plus the adapter's
 *   latency allowance** (FISC-10).
 * - Stamp duty: an absorbed duty (U-03), a duty due only because of the social security (U-04),
 *   N1 lines, paper documents.
 * - Forfettario: the revenue-cap and immediate-exit thresholds, from `cockpit.prior_collections_this_year`
 *   (the cassa integrativo counted per U-07); services to an EU business: VIES and Intrastat
 *   (`advisories-eu.ts`, FISC-04).
 * - Advisory sums (the stamp-duty line base, this invoice's revenue, the year's collections) are not
 *   FatturaPA fields: they are exact BigInt sums with no 11-digit limit, so `validateL3` never throws on
 *   a derived invoice, and their `params` may exceed the range of an amount.
 * - Every [U] default or choice the derivation used warns with its register ID until the
 *   commercialista verifies it: through its own advisory when that fired, else the generic
 *   `fiscal.uncertain_default`. Only U-04's default, whose guard is the explanation, stays quiet
 *   unless it decides the outcome.
 *
 * Pointers into the invoice have `target: 'invoice'`; `derive()` maps a client line's back to the request.
 */
import { addDays, formatCivilDate, parseCivilDate, type CivilDate } from '../civil-date.js';
import { compareDecimals, decimalToUnits, type Decimal } from '../money.js';
import type { RulePack } from '../rule-pack.js';
import { euB2bAdvisories, euServicesLineNatures, euServicesSettings } from './advisories-eu.js';
import { isReverseCharge } from './derive-rf01.js';
import type { DeriveContext } from './derive.js';
import type { DefaultApplied } from './explain.js';
import { invoiceIssue, type InvoiceIssue, type InvoiceIssueExtra } from './issues.js';
import type { Invoice } from './model.js';
import { summaryReferenceKey } from './totals.js';
import { isVerifiedByAccountant, resolveRegisterSetting, uncertaintyItem, type UncertaintyId } from './uncertainty.js';

export type L3Context = Pick<DeriveContext, 'profile' | 'today' | 'settings' | 'adapter' | 'series'> & { readonly rules: RulePack };

/** An advisory sum: exact, in cents, with no 11-digit limit (it is not a FatturaPA field). */
const sumUnits = (values: readonly Decimal[]): bigint => values.reduce((total, value) => total + decimalToUnits(value, 'amount'), 0n);
/** An advisory sum as a canonical decimal string (`"100000000001.00"`); unlike `unitsToDecimal`, it never throws. */
function advisoryAmount(units: bigint): Decimal {
  const digits = (units < 0n ? -units : units).toString().padStart(3, '0');
  return `${units < 0n ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/**
 * The last day to transmit a document to SdI (plan §3.10 deadlines): the 15th of the following month for a
 * deferred invoice (TD24), 12 days after `Data` for an immediate invoice, advance or debit note (TD01, TD02, TD05), and none
 * for the other types. The send queue drains by it (`@openfatture/providers` `budget.ts`, API-06).
 */
export function transmissionDeadline(documentType: string, date: CivilDate, rules: RulePack): CivilDate | undefined {
  if (documentType === 'TD24') {
    const { year, month } = parseCivilDate(date);
    return formatCivilDate(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, rules.deadlines.deferred_invoice_day.value);
  }
  if (documentType === 'TD01' || documentType === 'TD02' || documentType === 'TD05') return addDays(date, rules.deadlines.immediate_invoice_days.value);
  return undefined;
}

/** Register items whose guard is the explanation alone: their default does not warn (plan §3.9). A non-default choice still does. */
const EXPLANATION_ONLY_DEFAULTS: readonly UncertaintyId[] = ['U-04'];

export function validateL3(invoice: Invoice, defaults: readonly DefaultApplied[], context: L3Context): InvoiceIssue[] {
  const issues: InvoiceIssue[] = [];
  const advised = new Set<UncertaintyId>();
  const { rules, today, settings } = context;
  const verified = (id: UncertaintyId) => isVerifiedByAccountant(id, settings);
  const error = (code: InvoiceIssue['code'], pointer: string, params?: Record<string, unknown>) => issues.push(invoiceIssue(code, 'error', pointer, params ? { params } : {}));
  /** A warning; `target` defaults to the invoice, since most advisories are about derived output. */
  const warn = (code: InvoiceIssue['code'], pointer: string, extra: InvoiceIssueExtra = {}) => {
    if (extra.uncertainty) advised.add(extra.uncertainty);
    issues.push(invoiceIssue(code, 'warning', pointer, { target: 'invoice', ...extra }));
  };

  // Dates and numbering (FISC-01)
  if (invoice.date > today) error('date.in_future', '/date', { date: invoice.date, today });
  const series = context.series;
  if (series?.year !== undefined && parseCivilDate(invoice.date).year !== series.year) error('numbering.date_other_year', '/date', { date: invoice.date, series_year: series.year });
  if (series?.last_finalized_date !== undefined && invoice.date < series.last_finalized_date && resolveRegisterSetting('U-24', settings).value !== 'off') {
    warn('numbering.date_order', '/date', { target: 'input', params: { date: invoice.date, last_finalized_date: series.last_finalized_date }, ...(verified('U-24') ? {} : { uncertainty: 'U-24' }) });
  }

  // Deadlines, with the adapter's latency allowance (FISC-10)
  if (invoice.date <= today && !invoice.sdi_blocked) {
    const adapter = context.adapter ?? 'sandbox';
    const allowance_days = rules.adapter_allowance_days.value[adapter];
    const expected = addDays(today, allowance_days);
    const deadline = transmissionDeadline(invoice.document_type, invoice.date, rules);
    if (deadline !== undefined && expected > deadline) {
      if (invoice.document_type === 'TD24') warn('deadline.deferred_late', '/date', { target: 'input', params: { deadline, adapter, allowance_days } });
      else warn('deadline.transmission_late', '/date', { target: 'input', params: { deadline, days: rules.deadlines.immediate_invoice_days.value, adapter, allowance_days } });
    }
  }

  // Credit and debit notes
  if (invoice.type !== 'invoice') {
    if (!invoice.related_document) error('related_document.required', '/related_document');
    else if (invoice.related_document.date > invoice.date) error('related_document.date_order', '/related_document/date', { related_date: invoice.related_document.date, date: invoice.date });
  }
  if (invoice.type === 'credit_note' && invoice.totals.document_total.startsWith('-')) warn('credit_note.negative_total', '/totals/document_total');

  // Stamp duty
  const { stamp_duty } = invoice;
  if (stamp_duty.applies && !stamp_duty.charged_to_customer && !verified('U-03')) warn('stamp_duty.absorbed', '/stamp_duty/charged_to_customer', { params: { amount: stamp_duty.amount }, uncertainty: 'U-03' });
  if (stamp_duty.applies && invoice.tax_regime !== 'RF11' && !verified('U-04')) {
    // What AdE's automation sums: the lines' PrezzoTotale with a non-VAT Natura, a recharge line (U-06) included.
    const natures = rules.stamp_duty.natures.value as readonly string[];
    const lineBase = sumUnits(invoice.lines.filter(line => (!line.derived || line.derived_by === 'social_security') && line.vat.nature !== undefined && natures.includes(line.vat.nature)).map(line => line.amount));
    if (lineBase <= decimalToUnits(stamp_duty.threshold, 'amount')) warn('stamp_duty.social_security_decisive', '/stamp_duty/trigger_base', { params: { line_base: advisoryAmount(lineBase), trigger_base: stamp_duty.trigger_base, threshold: stamp_duty.threshold }, uncertainty: 'U-04' });
  }
  const n1 = invoice.lines.findIndex(line => !line.derived && line.vat.nature === 'N1');
  if (n1 >= 0) warn('stamp_duty.verify_n1', `/lines/${n1}/vat/nature`);
  if (stamp_duty.applies && invoice.sdi_blocked) warn('stamp_duty.paper_document', '/stamp_duty/virtual');

  // Delivery
  if (invoice.sdi_blocked) warn('delivery.sdi_blocked_health', '/sdi_blocked', verified('U-18') ? {} : { uncertainty: 'U-18' });
  if (invoice.customer_details.type === 'public_administration') warn('delivery.public_administration_disabled', '/customer', { target: 'input' });
  for (const entry of defaults) if (entry.rule === 'customer.foreign_consumer_placeholder') warn('customer.foreign_consumer_placeholder', entry.pointer, { params: { placeholder: entry.value }, uncertainty: 'U-22' });
  // A forfettario's services to an EU business (FISC-04)
  issues.push(...euB2bAdvisories(invoice, context));

  // The 2027 wording: one dismissible banner per company, never a badge on each invoice (FISC-06)
  if (defaults.some(entry => entry.uncertainty === 'U-01' && entry.setting?.is_default) && !verified('U-01')) warn('regime.rf19.wording_2027', '/notes/0', { uncertainty: 'U-01', display: 'company_banner' });

  // VAT: point at the first line of the group without a reference, where one is given (for N6.x a missing reference is an error of derive())
  if (invoice.tax_regime === 'RF01') {
    for (const [index, group] of invoice.vat_summary.entries()) {
      if (group.nature === undefined || group.legal_reference !== undefined || isReverseCharge(group.nature)) continue;
      const line = invoice.lines.findIndex(entry => !entry.derived && entry.vat.nature === group.nature && entry.vat.legal_reference === undefined && compareDecimals(entry.vat.rate, group.rate, 'percentage') === 0);
      warn('vat.nature_reference_missing', line >= 0 ? `/lines/${line}/vat/legal_reference` : `/vat_summary/${index}/legal_reference`, { params: { nature: group.nature } });
    }
    // A taxable rate has one summary, with the first reference given: another one on a line is not in the file.
    for (const [index, line] of invoice.lines.entries()) {
      if (line.derived || line.vat.nature !== undefined || line.vat.legal_reference === undefined) continue;
      const group = invoice.vat_summary.find(entry => entry.nature === undefined && compareDecimals(entry.rate, line.vat.rate, 'percentage') === 0);
      if (group && summaryReferenceKey(group.legal_reference) !== summaryReferenceKey(line.vat.legal_reference)) warn('vat.legal_reference_not_in_summary', `/lines/${index}/vat/legal_reference`, { params: { rate: line.vat.rate, ...(group.legal_reference !== undefined ? { summary_reference: group.legal_reference } : {}) } });
    }
  }

  // Expense reimbursements (Risposta 213/2026)
  const analytic = invoice.lines.map((line, index) => ({ line, index })).filter(({ line }) => line.kind === 'expense_reimbursement_analytic');
  if (invoice.tax_regime === 'RF19' && analytic.length > 0) warn('line.expense_reimbursement_nature', `/lines/${analytic[0]!.index}/vat/nature`);
  for (const { line, index } of analytic) if (line.traceable_payment !== true) warn('line.expense_reimbursement_not_attested', `/lines/${index}/traceable_payment`);

  // Forfettario thresholds: hard warnings plus the commercialista's advice
  const prior = context.profile.cockpit?.prior_collections_this_year;
  if (invoice.tax_regime === 'RF19' && prior !== undefined && invoice.type !== 'credit_note') {
    // Revenue: lines that count as revenue and the INPS recharge; the cassa integrativo per U-07 (default: left out).
    const u07 = resolveRegisterSetting('U-07', settings);
    const cassa = invoice.social_security.filter(entry => entry.type !== 'TC22');
    // Exact and unbounded: past the 11 digits of an amount the year's collections are still above every threshold.
    const revenue = sumUnits([
      ...invoice.lines.filter(line => line.counts_as_revenue && line.derived_by !== 'social_security').map(line => line.amount),
      ...invoice.social_security.filter(entry => entry.type === 'TC22').map(entry => entry.amount),
      ...(u07.value === 'include' ? cassa.map(entry => entry.amount) : []),
    ]);
    const after = decimalToUnits(prior, 'amount') + revenue;
    const exit = rules.forfettario.immediate_exit.value;
    const cap = rules.forfettario.revenue_cap.value;
    const params = { prior_collections: prior, invoice_revenue: advisoryAmount(revenue), after: advisoryAmount(after), ...(cassa.length > 0 ? { cassa_integrativo: u07.value } : {}) };
    const u07Extra = cassa.length > 0 && !u07.verified_by_accountant ? { uncertainty: 'U-07' as const } : {};
    if (after > decimalToUnits(exit, 'amount')) warn('forfettario.threshold_immediate_exit', '/totals/document_total', { params: { ...params, threshold: exit }, ...u07Extra });
    else if (after > decimalToUnits(cap, 'amount')) warn('forfettario.threshold_revenue_cap', '/totals/document_total', { params: { ...params, threshold: cap }, ...u07Extra });
  }

  // Every other [U] default or choice, once per item, until the commercialista verifies it
  const seen = new Set<UncertaintyId>();
  for (const entry of defaults) {
    const id = entry.uncertainty;
    if (!id || seen.has(id) || advised.has(id) || entry.setting?.verified_by_accountant || verified(id)) continue;
    if (EXPLANATION_ONLY_DEFAULTS.includes(id) && entry.setting?.is_default !== false) continue;
    seen.add(id);
    const item = uncertaintyItem(id);
    warn('fiscal.uncertain_default', entry.pointer, { params: { title: item.title, default: item.default, value: entry.setting?.value ?? entry.value, is_default: entry.setting?.is_default ?? true }, uncertainty: id });
  }
  // U-05 chosen on a line (an explicit N2.2 or N2.1 for an EU business) is the same open question as its
  // default: it warns too, at the line's Natura, unless a default above already raised U-05. Once U-05 is
  // verified, the commercialista confirmed the profile's Natura: only a line that departs from it warns.
  const chosen = euServicesLineNatures(invoice, context);
  if (chosen.length > 0 && !seen.has('U-05') && !advised.has('U-05')) {
    const item = uncertaintyItem('U-05');
    const confirmed = verified('U-05') ? euServicesSettings(context.profile.forfettario).nature : undefined;
    const line = confirmed === undefined ? chosen[0] : chosen.find(entry => entry.nature !== confirmed);
    if (line) {
      const params = { title: item.title, default: item.default, value: line.nature, is_default: false, reason: confirmed === undefined ? 'line_choice' : 'line_differs', ...(confirmed !== undefined ? { verified_value: confirmed } : {}) };
      warn('fiscal.uncertain_default', `/lines/${line.index}/vat/nature`, { params, uncertainty: 'U-05' });
    }
  }
  return issues;
}

/**
 * L3 fiscal advisories (plan §3.5): errors for date and regime violations, warnings otherwise, each
 * with a fix. `derive()` runs them; finalize (PR-31) runs them again with the numbering series.
 *
 * - `numbering.date_order` is a **warning** (FISC-01, U-24); a date in the future (00403) or in
 *   another year than the series is an error.
 * - Deadline hints (immediate invoices and debit notes in 12 days, TD24 by the 15th) use today **plus
 *   the adapter's latency allowance** (FISC-10).
 * - Stamp duty: an absorbed duty (U-03), a duty due only because of the social security (U-04),
 *   N1 lines, paper documents.
 * - Forfettario: the revenue-cap and immediate-exit thresholds, from `cockpit.prior_collections_this_year`.
 * - Every [U] default the derivation used warns with its register ID, until the commercialista verifies it.
 */
import { addDays, formatCivilDate, parseCivilDate } from '../civil-date.js';
import { compareDecimals, sumAmounts } from '../money.js';
import type { DeriveContext } from './derive.js';
import type { DefaultApplied } from './explain.js';
import { invoiceIssue, type InvoiceIssue } from './issues.js';
import type { Invoice } from './model.js';
import { isVerifiedByAccountant, resolveRegisterSetting, uncertaintyItem, type UncertaintyId } from './uncertainty.js';

export type L3Context = Pick<DeriveContext, 'profile' | 'rules' | 'today' | 'settings' | 'adapter' | 'series'>;

/** The register items with their own advisory; the others get the generic `fiscal.uncertain_default`. */
const SPECIFIC_ADVISORIES: readonly UncertaintyId[] = ['U-01', 'U-03', 'U-04', 'U-18', 'U-22'];

export function validateL3(invoice: Invoice, defaults: readonly DefaultApplied[], context: L3Context): InvoiceIssue[] {
  const issues: InvoiceIssue[] = [];
  const { rules, today, settings } = context;
  const verified = (id: UncertaintyId) => isVerifiedByAccountant(id, settings);
  const error = (code: InvoiceIssue['code'], pointer: string, params?: Record<string, unknown>) => issues.push(invoiceIssue(code, 'error', pointer, params ? { params } : {}));
  const warn = (code: InvoiceIssue['code'], pointer: string, params?: Record<string, unknown>, uncertainty?: UncertaintyId, display?: 'company_banner') =>
    issues.push(invoiceIssue(code, 'warning', pointer, { ...(params ? { params } : {}), ...(uncertainty ? { uncertainty } : {}), ...(display ? { display } : {}) }));

  // Dates and numbering (FISC-01)
  if (invoice.date > today) error('date.in_future', '/date', { date: invoice.date, today });
  const series = context.series;
  if (series?.year !== undefined && parseCivilDate(invoice.date).year !== series.year) error('numbering.date_other_year', '/date', { date: invoice.date, series_year: series.year });
  if (series?.last_finalized_date !== undefined && invoice.date < series.last_finalized_date && resolveRegisterSetting('U-24', settings).value !== 'off') {
    warn('numbering.date_order', '/date', { date: invoice.date, last_finalized_date: series.last_finalized_date }, 'U-24');
  }

  // Deadlines, with the adapter's latency allowance (FISC-10)
  if (invoice.date <= today && !invoice.sdi_blocked) {
    const adapter = context.adapter ?? 'sandbox';
    const allowance_days = rules.adapter_allowance_days.value[adapter];
    const expected = addDays(today, allowance_days);
    if (invoice.document_type === 'TD24') {
      const { year, month } = parseCivilDate(invoice.date);
      const deadline = formatCivilDate(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, rules.deadlines.deferred_invoice_day.value);
      if (expected > deadline) warn('deadline.deferred_late', '/date', { deadline, adapter, allowance_days });
    } else if (invoice.document_type === 'TD01' || invoice.document_type === 'TD05') {
      const days = rules.deadlines.immediate_invoice_days.value;
      const deadline = addDays(invoice.date, days);
      if (expected > deadline) warn('deadline.transmission_late', '/date', { deadline, days, adapter, allowance_days });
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
  if (stamp_duty.applies && !stamp_duty.charged_to_customer && !verified('U-03')) warn('stamp_duty.absorbed', '/stamp_duty/charged_to_customer', { amount: stamp_duty.amount }, 'U-03');
  if (stamp_duty.applies && !verified('U-04')) {
    const natures = rules.stamp_duty.natures.value as readonly string[];
    const lineBase = sumAmounts(invoice.lines.filter(line => !line.derived && line.vat.nature !== undefined && natures.includes(line.vat.nature)).map(line => line.amount));
    if (compareDecimals(lineBase, stamp_duty.threshold, 'amount') <= 0) warn('stamp_duty.social_security_decisive', '/stamp_duty/trigger_base', { line_base: lineBase, trigger_base: stamp_duty.trigger_base, threshold: stamp_duty.threshold }, 'U-04');
  }
  const n1 = invoice.lines.findIndex(line => !line.derived && line.vat.nature === 'N1');
  if (n1 >= 0) warn('stamp_duty.verify_n1', `/lines/${n1}/vat/nature`);
  if (stamp_duty.applies && invoice.sdi_blocked) warn('stamp_duty.paper_document', '/stamp_duty/virtual');

  // Delivery
  if (invoice.sdi_blocked) warn('delivery.sdi_blocked_health', '/sdi_blocked', undefined, 'U-18');
  if (invoice.customer_details.type === 'public_administration') warn('delivery.public_administration_disabled', '/delivery');
  for (const entry of defaults) if (entry.rule === 'customer.foreign_consumer_placeholder') warn('customer.foreign_consumer_placeholder', entry.pointer, { placeholder: entry.value }, 'U-22');

  // The 2027 wording: one dismissible banner per company, never a badge on each invoice (FISC-06)
  if (defaults.some(entry => entry.uncertainty === 'U-01' && entry.setting?.is_default) && !verified('U-01')) warn('regime.rf19.wording_2027', '/notes/0', undefined, 'U-01', 'company_banner');

  // VAT
  if (invoice.tax_regime === 'RF01') {
    for (const [index, group] of invoice.vat_summary.entries()) if (group.nature !== undefined && group.legal_reference === undefined) warn('vat.nature_reference_missing', `/vat_summary/${index}/legal_reference`, { nature: group.nature });
  }

  // Expense reimbursements (Risposta 213/2026)
  const analytic = invoice.lines.map((line, index) => ({ line, index })).filter(({ line }) => line.kind === 'expense_reimbursement_analytic');
  if (invoice.tax_regime === 'RF19' && analytic.length > 0) warn('line.expense_reimbursement_nature', `/lines/${analytic[0]!.index}/vat/nature`);
  for (const { line, index } of analytic) if (line.traceable_payment !== true) warn('line.expense_reimbursement_not_attested', `/lines/${index}/traceable_payment`);

  // Forfettario thresholds: hard warnings plus the commercialista's advice
  const prior = context.profile.cockpit?.prior_collections_this_year;
  if (invoice.tax_regime === 'RF19' && prior !== undefined && invoice.type !== 'credit_note') {
    // Revenue: lines that count as revenue and the INPS recharge; the cassa integrativo is left out (U-07 default).
    const revenue = sumAmounts([...invoice.lines.filter(line => line.counts_as_revenue && line.derived_by !== 'social_security').map(line => line.amount), ...invoice.social_security.filter(entry => entry.type === 'TC22').map(entry => entry.amount)]);
    const after = sumAmounts([prior, revenue]);
    const exit = rules.forfettario.immediate_exit.value;
    const cap = rules.forfettario.revenue_cap.value;
    if (compareDecimals(after, exit, 'amount') > 0) warn('forfettario.threshold_immediate_exit', '/totals/document_total', { prior_collections: prior, invoice_revenue: revenue, after, threshold: exit });
    else if (compareDecimals(after, cap, 'amount') > 0) warn('forfettario.threshold_revenue_cap', '/totals/document_total', { prior_collections: prior, invoice_revenue: revenue, after, threshold: cap });
  }

  // Every other [U] default, once per item, until the commercialista verifies it
  const seen = new Set<UncertaintyId>();
  for (const entry of defaults) {
    const id = entry.uncertainty;
    if (!id || seen.has(id) || SPECIFIC_ADVISORIES.includes(id) || entry.setting?.verified_by_accountant || verified(id)) continue;
    seen.add(id);
    const item = uncertaintyItem(id);
    warn('fiscal.uncertain_default', entry.pointer, { title: item.title, default: item.default, value: entry.setting?.value ?? entry.value }, id);
  }
  return issues;
}

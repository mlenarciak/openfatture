/**
 * The derivation engine (plan §3.4): regime-aware defaults, pure and deterministic. It runs in the
 * API, the SDK preview, the CLI and the browser demo.
 *
 * `derive(input, context)` strips derived lines and notes from its input first, so
 * `derive(invoiceToInput(derive(x).invoice))` gives the same invoice and the same `defaults_applied`.
 *
 * **Evaluation order** (FISC-02), fixed and tested:
 * 1. normalise lines and compute each `PrezzoTotale`;
 * 2. social security on the lines: rivalsa or cassa on Σ non-derived lines (analytic reimbursements excluded);
 * 3. the stamp-duty trigger: Σ non-VAT line amounts (derived lines excluded), plus the social
 *    security of step 2 if U-04; the duty applies when the sum exceeds the threshold;
 * 4. if it applies and is charged to the customer, the derived recharge line;
 * 5. the final social security = rate × (Σ lines, plus the recharge line if U-19);
 * 6. riepilogo, Imposta and totals (§3.6);
 * 7. withholding (RF01 only; it arrives with PR-17, so an RF01 invoice that needs it is refused);
 * 8. the `expected_total` check.
 *
 * Covered here: RF19 in full (diciture by date with U-01, c. 67 per U-23, rivalsa with U-19 and U-06,
 * bollo with U-02/U-03/U-04/U-14, reimbursements, the foreign consumer of U-22, the health block,
 * delivery codes) and the RF01 VAT basics (rates, Natura, esigibilità). Every derived field appends a
 * `defaults_applied` entry; `validateL3` adds the advisories.
 */
import type { CivilDate } from '../civil-date.js';
import type { Natura } from '../codes/natura.js';
import { DecimalError, compareDecimals, decimalToUnits, sumAmounts, unitsToDecimal, applyPercentage, type Decimal } from '../money.js';
import { courtesyCopyEnabled, foreignConsumerCodiceFiscale, isWithholdingAgent, partySchema, type Party } from '../parties.js';
import type { CockpitProfile, InvoiceCriticalProfile } from '../profile.js';
import { FORFETTARIO_DEFAULTS } from '../profile.js';
import { findSdiRuleSet, type AdapterId, type RulePack, type WordingOption } from '../rule-pack.js';
import { sanitizeText } from '../sanitize.js';
import { addDays } from '../civil-date.js';
import { defaultApplied, type DefaultApplied, type DerivationRuleId } from './explain.js';
import { invoiceIssue, schemaIssue, type InvoiceIssue } from './issues.js';
import {
  DOCUMENT_TYPES_BY_TYPE, INVOICE_LIMITS, invoiceInputSchema, noteText,
  type CustomerTaxIds, type DeliveryOutcome, type Invoice, type InvoiceDocumentLine, type InvoiceInput, type InvoiceNote, type LineVat, type SocialSecurityEntry, type StampDutyOutcome, type VatSource,
} from './model.js';
import { invoiceTotals, lineTotal, summarizeVat, type VatSummaryItem } from './totals.js';
import { isVerifiedByAccountant, resolveRegisterSetting, type UncertaintyChoices, type UncertaintyId, type UncertaintyValue } from './uncertainty.js';
import { validateL3 } from './validate-l3.js';

/** What the numbering series knows, for the L3 date checks (PR-31 passes it at finalize). */
export interface SeriesContext {
  readonly year?: number;
  /** The latest `Data` already finalized in the series and year. */
  readonly last_finalized_date?: CivilDate;
}

export interface DeriveContext {
  /** The company's (validated) fiscal profile for the mode. The cockpit tier is optional. */
  readonly profile: InvoiceCriticalProfile & { readonly cockpit?: CockpitProfile };
  /** The saved customer that `input.customer` (`cus_…`) refers to. Not needed for an inline party. */
  readonly customer?: Party;
  /** The rule pack covering the invoice date (`rulePackFor(date)`). */
  readonly rules: RulePack;
  /** Today in Europe/Rome (`todayInRome()`). */
  readonly today: CivilDate;
  /** The company's choices for the uncertainty register. */
  readonly settings?: UncertaintyChoices;
  /** The live or sandbox transport, for the latency allowance and the SdI rule set (default `sandbox`). */
  readonly adapter?: AdapterId;
  readonly series?: SeriesContext;
}

export interface DeriveResult {
  /** Absent only when the input fails the schema or cannot be derived at all. */
  readonly invoice?: Invoice;
  readonly defaults_applied: readonly DefaultApplied[];
  readonly warnings: readonly InvoiceIssue[];
  readonly errors: readonly InvoiceIssue[];
}

const ZERO: Decimal = '0.00';
const RF19_NATURES: readonly Natura[] = ['N2.2', 'N2.1', 'N1'];
const isZeroRate = (rate: Decimal) => compareDecimals(rate, ZERO, 'percentage') === 0;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Collects `defaults_applied`, warnings and errors in the order the steps run. */
class Derivation {
  readonly defaults: DefaultApplied[] = [];
  readonly warnings: InvoiceIssue[] = [];
  readonly errors: InvoiceIssue[] = [];
  constructor(readonly context: DeriveContext) {}

  apply(rule: DerivationRuleId, pointer: string, extra: Parameters<typeof defaultApplied>[2] = {}) { this.defaults.push(defaultApplied(rule, pointer, extra)); }
  error(code: InvoiceIssue['code'], pointer: string, params?: Record<string, unknown>) { this.errors.push(invoiceIssue(code, 'error', pointer, params ? { params } : {})); }
  warn(code: InvoiceIssue['code'], pointer: string, params?: Record<string, unknown>) { this.warnings.push(invoiceIssue(code, 'warning', pointer, params ? { params } : {})); }

  /** A register setting with its provenance, for `defaults_applied`. */
  register(id: UncertaintyId, regime: 'RF01' | 'RF19') {
    const resolved = resolveRegisterSetting(id, this.context.settings, regime);
    return { value: resolved.value, setting: { value: resolved.value, is_default: resolved.is_default, verified_by_accountant: resolved.verified_by_accountant } };
  }
  /** A profile setting with its provenance. */
  profile(id: UncertaintyId, value: UncertaintyValue | null, defaultValue: UncertaintyValue | null) {
    return { value, is_default: value === defaultValue, verified_by_accountant: isVerifiedByAccountant(id, this.context.settings) };
  }
}

/** Fails with `invoice_too_large` above the 256 KB JSON cap (ARCH-05). */
export function checkInvoiceSize(raw: unknown): InvoiceIssue | undefined {
  let json: string | undefined;
  try { json = JSON.stringify(raw); } catch { return invoiceIssue('invalid_type', 'error', ''); }
  const bytes = new TextEncoder().encode(json ?? '').length;
  return bytes > INVOICE_LIMITS.max_json_bytes ? invoiceIssue('invoice_too_large', 'error', '', { params: { max_bytes: INVOICE_LIMITS.max_json_bytes, bytes } }) : undefined;
}

/** Removes derived lines and notes (`derived: true`) from a raw input, remembering where the kept lines came from. */
function stripDerived(raw: unknown) {
  const stripped: string[] = [];
  const lineOrigin: number[] = [];
  const noteOrigin: number[] = [];
  if (!isObject(raw)) return { payload: raw, stripped, lineOrigin, noteOrigin };
  const payload: Record<string, unknown> = { ...raw };
  if (Array.isArray(raw.lines)) {
    payload.lines = raw.lines.filter((line, index) => {
      if (isObject(line) && line.derived === true) { stripped.push(`/lines/${index}`); return false; }
      lineOrigin.push(index);
      return true;
    });
  }
  if (Array.isArray(raw.notes)) {
    payload.notes = raw.notes.filter((note, index) => {
      if (isObject(note) && note.derived === true) { stripped.push(`/notes/${index}`); return false; }
      noteOrigin.push(index);
      return true;
    });
  }
  return { payload, stripped, lineOrigin, noteOrigin };
}

/** Splits a note into Causale elements of at most 200 characters, at spaces where possible. */
export function splitCausale(text: string, max = INVOICE_LIMITS.causale_length): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const word of text.split(' ')) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= max) { current = candidate; continue; }
    if (current) chunks.push(current);
    let rest = word;
    while (rest.length > max) { chunks.push(rest.slice(0, max)); rest = rest.slice(max); }
    current = rest;
  }
  if (current) chunks.push(current);
  return chunks;
}

function deliveryFor(customer: Party): DeliveryOutcome {
  const courtesy_copy = courtesyCopyEnabled(customer);
  switch (customer.type) {
    case 'it_business':
    case 'it_entity':
      if ('recipient_code' in customer.delivery) return { recipient_code: customer.delivery.recipient_code, channel: 'recipient_code', courtesy_copy };
      if ('pec' in customer.delivery) return { recipient_code: '0000000', pec: customer.delivery.pec, channel: 'pec', courtesy_copy };
      return { recipient_code: '0000000', channel: 'none', courtesy_copy };
    case 'it_individual':
      return { recipient_code: '0000000', channel: 'none', courtesy_copy };
    case 'foreign_business':
    case 'foreign_individual':
      return { recipient_code: 'XXXXXXX', channel: 'foreign', courtesy_copy };
    case 'public_administration':
      return { recipient_code: customer.office_code, channel: 'pa_office', courtesy_copy };
  }
}

/** IdFiscaleIVA and CodiceFiscale of the customer; for a foreign consumer without a tax ID, the U-22 placeholder. */
function customerTaxIds(customer: Party, run: Derivation): CustomerTaxIds | undefined {
  switch (customer.type) {
    case 'it_business': return { vat: { country: 'IT', id: customer.vat_number }, ...(customer.tax_code ? { tax_code: customer.tax_code } : {}) };
    case 'it_entity': case 'it_individual': case 'public_administration': return { tax_code: customer.tax_code };
    case 'foreign_business': return { vat: { country: customer.country, id: customer.tax_id } };
    case 'foreign_individual': {
      let id = customer.tax_id;
      if (id === undefined) {
        const placeholder = run.context.profile.foreign_consumer_placeholder;
        if (placeholder === undefined) { run.error('customer.foreign_consumer_placeholder_missing', '/customer_tax_ids', { uncertainty: 'U-22' }); return undefined; }
        id = placeholder;
        run.apply('customer.foreign_consumer_placeholder', '/customer_tax_ids/vat/id', { value: placeholder, setting: run.profile('U-22', placeholder, null) });
      }
      const taxCode = foreignConsumerCodiceFiscale(id);
      return { vat: { country: customer.country, id }, ...(taxCode ? { tax_code: taxCode } : {}) };
    }
  }
}

interface SocialSecurityPlan { readonly type: SocialSecurityEntry['type']; readonly rate: Decimal; readonly vat: LineVat; readonly encoding: 'cassa_block' | 'line' }

/** Step 2: which social-security contribution this invoice carries, if any. */
function socialSecurityPlan(input: InvoiceInput, run: Derivation, regime: 'RF01' | 'RF19'): SocialSecurityPlan | undefined {
  const { profile, rules } = run.context;
  const override = input.social_security?.recharge;
  if (regime === 'RF01') {
    if (profile.ordinario?.cassa || override === true) run.error('derivation.feature_pending', '/social_security', { feature: 'rf01_cassa', planned_in: 'PR-17' });
    return undefined;
  }
  const settings = profile.forfettario ?? FORFETTARIO_DEFAULTS;
  const inpsEligible = profile.activity_kind === 'professional' && profile.social_security?.scheme === 'gestione_separata';
  const configured = settings.cassa ? 'cassa' : settings.inps_recharge.enabled ? 'inps' : undefined;
  if (override !== undefined) run.apply('social_security.override', '/social_security', { value: override });
  const kind = override === false ? undefined : configured ?? (override === true ? (inpsEligible ? 'inps' : undefined) : undefined);
  if (override === true && kind === undefined) { run.error('social_security.recharge_not_available', '/social_security/recharge'); return undefined; }
  if (kind === 'cassa') {
    run.apply('social_security.cassa', '/social_security/0', { value: settings.cassa });
    return { type: settings.cassa!.type, rate: settings.cassa!.rate, vat: { rate: ZERO, nature: 'N2.2' }, encoding: 'cassa_block' };
  }
  if (kind === 'inps') {
    const encoding = run.register('U-06', regime);
    run.apply('social_security.inps_recharge', '/social_security/0', { value: rules.social_security.inps_recharge_rate.value });
    run.apply('social_security.encoding', '/social_security/0/encoding', { value: encoding.value, setting: encoding.setting });
    return { type: 'TC22', rate: rules.social_security.inps_recharge_rate.value, vat: { rate: ZERO, nature: 'N2.2' }, encoding: encoding.value === 'line' ? 'line' : 'cassa_block' };
  }
  return undefined;
}

/** The wording variant in effect for the invoice date: from 2027 the commercialista's U-01 choice. */
function wordingOption(run: Derivation, hasDualCitation: boolean): { option: WordingOption; setting?: ReturnType<Derivation['register']>['setting'] } {
  if (!hasDualCitation) return { option: 'keep_2026_wording' };
  const choice = run.register('U-01', 'RF19');
  return { option: choice.value === 'dual_citation' ? 'dual_citation' : 'keep_2026_wording', setting: choice.setting };
}

export function derive(raw: unknown, context: DeriveContext): DeriveResult {
  const run = new Derivation(context);
  const tooLarge = checkInvoiceSize(raw);
  if (tooLarge) return { defaults_applied: [], warnings: [], errors: [tooLarge] };
  const { payload, stripped, lineOrigin, noteOrigin } = stripDerived(raw);
  const parsed = invoiceInputSchema.safeParse(payload);
  if (!parsed.success) {
    // An inline customer that fails reports its own fields, not one generic union error.
    const customer = isObject(payload) ? payload.customer : undefined;
    const issues = parsed.error.issues.flatMap(issue => (issue.code === 'invalid_union' && issue.path.length === 1 && issue.path[0] === 'customer' && isObject(customer)
      ? (partySchema.safeParse(customer).error?.issues ?? [issue]).map(inner => (inner === issue ? issue : { ...inner, path: ['customer', ...inner.path] }))
      : [issue]));
    const errors = issues.map(issue => {
      const path = [...issue.path];
      if (path[0] === 'lines' && typeof path[1] === 'number') path[1] = lineOrigin[path[1]] ?? path[1];
      if (path[0] === 'notes' && typeof path[1] === 'number') path[1] = noteOrigin[path[1]] ?? path[1];
      return schemaIssue({ ...issue, path });
    });
    return { defaults_applied: [], warnings: [], errors };
  }
  for (const pointer of stripped) run.warn('line.derived_stripped', pointer);
  const invoice = deriveParsed(parsed.data, run, noteOrigin);
  if (invoice) run.warnings.push(...validateL3(invoice, run.defaults, context));
  return { ...(invoice ? { invoice } : {}), defaults_applied: run.defaults, warnings: run.warnings.filter(issue => issue.severity === 'warning'), errors: [...run.errors, ...run.warnings.filter(issue => issue.severity === 'error')] };
}

function deriveParsed(input: InvoiceInput, run: Derivation, noteOrigin: readonly number[]): Invoice | undefined {
  const { profile, rules, today } = run.context;
  const regime = profile.tax_regime;
  if (regime !== 'RF19' && regime !== 'RF01') { run.error('regime.not_supported', '/tax_regime', { regime }); return undefined; }
  const forfettario = regime === 'RF19';

  // Type, document type and date
  const type = input.type ?? (input.document_type === 'TD04' ? 'credit_note' : input.document_type === 'TD05' ? 'debit_note' : 'invoice');
  const document_type = input.document_type ?? DOCUMENT_TYPES_BY_TYPE[type][0]!;
  const dateFromToday = input.date === undefined || input.date_source === 'today';
  const date = dateFromToday ? today : input.date!;
  if (dateFromToday) run.apply('invoice.date_today', '/date', { value: date });
  if (date < rules.covers.from || date > rules.covers.to) { run.error('rules.pack_not_applicable', '/date', { date, rules_version: rules.version }); return undefined; }

  // Customer: a saved customer is validated again, so a stale record cannot slip through
  const given = typeof input.customer === 'string' ? run.context.customer : input.customer;
  if (!given) { run.error('customer.unresolved', '/customer', { customer: input.customer }); return undefined; }
  const customerCheck = partySchema.safeParse(given);
  if (!customerCheck.success) { for (const issue of customerCheck.error.issues) run.errors.push(schemaIssue({ ...issue, path: ['customer_details', ...issue.path] })); return undefined; }
  const customer = customerCheck.data;
  const delivery = deliveryFor(customer);
  run.apply('delivery.recipient_code', '/delivery/recipient_code', { value: delivery.recipient_code });
  const healthBlocked = profile.health_professional === true && customer.type === 'it_individual';
  if (healthBlocked) run.apply('delivery.sdi_blocked_health', '/sdi_blocked', { value: true, setting: run.profile('U-18', true, null) });
  const tax_ids = customerTaxIds(customer, run);

  // Step 1: lines
  const lines: Array<Omit<InvoiceDocumentLine, 'number'>> = [];
  for (const [index, line] of input.lines.entries()) {
    const pointer = `/lines/${index}`;
    const kind = line.kind ?? 'standard';
    const explicit = line.vat_source === undefined || line.vat_source === 'input' ? line.vat : undefined;
    let vat: LineVat;
    let vat_source: VatSource;
    if (forfettario) {
      if (explicit && !isZeroRate(explicit.rate)) run.error('regime.rf19.vat_forbidden', `${pointer}/vat/rate`, { rate: explicit.rate });
      else if (explicit?.nature && !RF19_NATURES.includes(explicit.nature)) run.error('regime.rf19.nature_not_allowed', `${pointer}/vat/nature`, { nature: explicit.nature, allowed: [...RF19_NATURES] });
      const keep = explicit && isZeroRate(explicit.rate) && explicit.nature && RF19_NATURES.includes(explicit.nature);
      vat = keep ? { rate: ZERO, nature: explicit.nature! } : { rate: ZERO, nature: 'N2.2' };
      vat_source = keep ? 'input' : 'regime';
      if (!keep) run.apply('regime.rf19.vat_not_applicable', `${pointer}/vat`, { value: vat });
    } else if (explicit) {
      vat = explicit;
      vat_source = 'input';
      if (!isZeroRate(vat.rate) && !rules.vat.rates.value.includes(vat.rate)) run.warn('vat.rate_unusual', `${pointer}/vat/rate`, { rate: vat.rate, rates: [...rules.vat.rates.value] });
    } else {
      vat = { rate: profile.ordinario?.vat_default_rate ?? rules.vat.rates.value[0]! };
      vat_source = 'default';
      run.apply('regime.rf01.vat_default_rate', `${pointer}/vat`, { value: vat });
    }
    let amount: Decimal;
    try { amount = lineTotal(line); } catch (error) {
      if (!(error instanceof DecimalError)) throw error;
      run.error('line.amount_out_of_range', `${pointer}/amount`);
      amount = ZERO;
    }
    const counts_as_revenue = !(kind === 'expense_reimbursement_analytic' && line.traceable_payment === true);
    if (kind === 'expense_reimbursement_analytic') run.apply('line.expense_reimbursement_analytic', `${pointer}/counts_as_revenue`, { value: counts_as_revenue });
    lines.push(dropUndefined({
      description: line.description, quantity: line.quantity, unit: line.unit, unit_price: line.unit_price, discounts: line.discounts,
      vat, vat_source, kind, traceable_payment: line.traceable_payment, period: line.period, activity_ateco: line.activity_ateco, item_code: line.item_code,
      amount, derived: false, counts_as_revenue,
    }));
  }

  // Step 2: social security on the lines
  const plan = socialSecurityPlan(input, run, regime);
  const baseLines = lines.filter(line => line.kind !== 'expense_reimbursement_analytic');
  if (plan && baseLines.length < lines.length) run.apply('social_security.base_excludes_reimbursements', '/social_security/0/base');
  const feeBase = sumAmounts(baseLines.map(line => line.amount));
  const preliminary = plan ? applyPercentage(feeBase, plan.rate) : ZERO;

  // Step 3: the stamp-duty trigger
  const stampRules = rules.stamp_duty;
  const natures = stampRules.natures.value as readonly Natura[];
  const nonVat = (vat: LineVat) => isZeroRate(vat.rate) && vat.nature !== undefined && natures.includes(vat.nature);
  const lineBase = sumAmounts(lines.filter(line => nonVat(line.vat)).map(line => line.amount));
  const socialSecurityNonVat = plan && nonVat(plan.vat) ? preliminary : ZERO;
  let triggerBase = lineBase;
  if (plan && nonVat(plan.vat)) {
    const u04 = run.register('U-04', regime);
    run.apply('stamp_duty.trigger_includes_social_security', '/stamp_duty/trigger_base', { value: u04.value, setting: u04.setting });
    if (u04.value === 'include') triggerBase = sumAmounts([lineBase, socialSecurityNonVat]);
  }
  let applies = !stampRules.excluded_document_types.value.includes(document_type) && compareDecimals(triggerBase, stampRules.threshold.value, 'amount') > 0;
  if (type === 'credit_note' && applies) {
    const u14 = run.register('U-14', regime);
    run.apply('stamp_duty.credit_note', '/stamp_duty/applies', { value: u14.value, setting: u14.setting });
    if (u14.value === 'skip') applies = false;
  }
  run.apply('stamp_duty.trigger', '/stamp_duty', { value: { applies, trigger_base: triggerBase, threshold: stampRules.threshold.value } });

  // Step 4: the recharge line
  const override = input.stamp_duty?.charge_customer;
  const policyCharge = forfettario ? (profile.forfettario?.stamp_duty_policy ?? FORFETTARIO_DEFAULTS.stamp_duty_policy) === 'charge_customer' : false;
  const charge = applies && (override ?? policyCharge);
  if (applies && override !== undefined) run.apply('stamp_duty.override', '/stamp_duty/charged_to_customer', { value: override });
  else if (applies && policyCharge) run.apply('stamp_duty.policy', '/stamp_duty/charged_to_customer', { value: true });
  if (applies && !charge) {
    // RF01 has no stamp-duty policy in the profile: absorbing is its default.
    const policy = forfettario ? (profile.forfettario?.stamp_duty_policy ?? 'charge_customer') : 'absorb';
    run.apply('stamp_duty.absorbed', '/stamp_duty/charged_to_customer', { value: false, setting: run.profile('U-03', override === false ? 'absorb' : policy, forfettario ? 'charge_customer' : 'absorb') });
  }
  let recharge: Omit<InvoiceDocumentLine, 'number'> | undefined;
  if (charge) {
    const nature = run.register('U-02', regime);
    recharge = {
      description: stampRules.recharge_description.value, unit_price: stampRules.amount.value, vat: { rate: ZERO, nature: nature.value as Natura }, vat_source: 'regime',
      kind: 'stamp_duty_recharge', amount: stampRules.amount.value, derived: true, derived_by: 'stamp_duty', counts_as_revenue: true,
    };
  }

  // Step 5: the final social security
  const social_security: SocialSecurityEntry[] = [];
  let socialSecurityLine: Omit<InvoiceDocumentLine, 'number'> | undefined;
  if (plan) {
    let base = feeBase;
    if (recharge && forfettario) {
      const included = profile.forfettario?.recharge_in_social_security_base ?? FORFETTARIO_DEFAULTS.recharge_in_social_security_base;
      run.apply('social_security.base', '/social_security/0/base', { value: included, setting: run.profile('U-19', included, FORFETTARIO_DEFAULTS.recharge_in_social_security_base) });
      if (included) base = sumAmounts([feeBase, recharge.amount]);
    }
    const amount = applyPercentage(base, plan.rate);
    social_security.push({ type: plan.type, rate: plan.rate, base, amount, vat: plan.vat, withholding: false, encoding: plan.encoding });
    if (plan.encoding === 'line') {
      socialSecurityLine = {
        description: rules.social_security.inps_recharge_description.value, unit_price: amount, vat: plan.vat, vat_source: 'regime',
        kind: 'social_security_recharge', amount, derived: true, derived_by: 'social_security', counts_as_revenue: true,
      };
    }
  }

  const allLines: InvoiceDocumentLine[] = [...lines, ...(socialSecurityLine ? [socialSecurityLine] : []), ...(recharge ? [recharge] : [])].map((line, index) => ({ number: index + 1, ...line }));
  if (recharge) {
    const at = `/lines/${allLines.length - 1}`;
    run.apply('stamp_duty.recharge_line', at, { value: recharge.amount });
    const nature = run.register('U-02', regime);
    run.apply('stamp_duty.recharge_nature', `${at}/vat/nature`, { value: nature.value, setting: nature.setting });
  }

  // Step 6: riepilogo and totals
  const option = forfettario ? wordingOption(run, rules.forfettario.wording.regime.value.dual_citation !== undefined) : undefined;
  const wordingRule: DerivationRuleId = option?.setting ? 'regime.rf19.wording_2027' : 'regime.rf19.wording';
  const esigibilita = forfettario ? undefined : profile.ordinario?.esigibilita_default ?? 'I';
  // N1 is by definition an amount excluded under art. 15; a forfettario's other groups cite the regime.
  const legalReference = (vat: LineVat): string | undefined => {
    if (vat.nature === 'N1') return vat.legal_reference ?? stampRules.excluded_legal_reference.value;
    if (forfettario) return rules.forfettario.wording.riferimento_normativo.value[option!.option];
    return vat.legal_reference;
  };
  const items: VatSummaryItem[] = [
    ...allLines.map(line => ({ rate: line.vat.rate, ...(line.vat.nature ? { nature: line.vat.nature } : {}), ...(!line.vat.nature && esigibilita ? { esigibilita } : {}), amount: line.amount, ...withReference(legalReference(line.vat)) })),
    ...social_security.filter(entry => entry.encoding === 'cassa_block').map(entry => ({ rate: entry.vat.rate, ...(entry.vat.nature ? { nature: entry.vat.nature } : {}), ...(!entry.vat.nature && esigibilita ? { esigibilita } : {}), amount: entry.amount, ...withReference(legalReference(entry.vat)) })),
  ];
  const vat_summary = summarizeVat(items);
  for (const [index, group] of vat_summary.entries()) {
    if (group.nature === 'N1' && group.legal_reference === stampRules.excluded_legal_reference.value) run.apply('vat.excluded_legal_reference', `/vat_summary/${index}/legal_reference`, { value: group.legal_reference });
    if (forfettario && group.nature !== 'N1' && group.legal_reference) run.apply(wordingRule === 'regime.rf19.wording_2027' ? 'regime.rf19.wording_2027' : 'regime.rf19.riferimento_normativo', `/vat_summary/${index}/legal_reference`, { value: group.legal_reference, ...(option?.setting ? { setting: option.setting } : {}) });
    if (group.esigibilita) run.apply('regime.rf01.esigibilita_default', `/vat_summary/${index}/esigibilita`, { value: group.esigibilita });
  }

  // Step 7: withholding
  if (input.withholding?.length) {
    if (forfettario) run.error('regime.rf19.withholding_forbidden', '/withholding');
    else run.error('derivation.feature_pending', '/withholding', { feature: 'rf01_withholding', planned_in: 'PR-17' });
  } else if (!forfettario && profile.ordinario?.withholding && profile.activity_kind === 'professional' && isWithholdingAgent(customer)) {
    run.error('derivation.feature_pending', '/withholding_taxes', { feature: 'rf01_withholding', planned_in: 'PR-17' });
  }
  const totals = invoiceTotals({ type, lines: allLines, social_security, vat_summary, withholding: [] });
  if ((document_type === 'TD01' || document_type === 'TD24') && compareDecimals(totals.document_total, ZERO, 'amount') <= 0) run.error('total_not_positive', '/totals/document_total', { document_total: totals.document_total });

  // Step 8: expected_total
  if (input.expected_total !== undefined && compareDecimals(input.expected_total, totals.document_total, 'amount') !== 0) {
    run.error('total_mismatch', '/expected_total', {
      expected: input.expected_total, computed: totals.document_total,
      breakdown: { lines: totals.lines, social_security: totals.social_security, stamp_duty_recharge: totals.stamp_duty_recharge, vat: totals.vat, withholding: totals.withholding, document_total: totals.document_total },
    });
  }

  // Notes: the diciture, then the client's notes split into Causale elements
  const notes: InvoiceNote[] = [];
  if (forfettario) {
    notes.push({ text: rules.forfettario.wording.regime.value[option!.option]!, derived: true, derived_by: 'regime_wording' });
    run.apply(wordingRule, '/notes/0', { value: notes[0]!.text, ...(option?.setting ? { setting: option.setting } : {}) });
    const professional = profile.activity_kind === 'professional';
    const onBusiness = profile.forfettario?.c67_on_business_invoices ?? FORFETTARIO_DEFAULTS.c67_on_business_invoices;
    if (professional || onBusiness) {
      notes.push({ text: rules.forfettario.wording.no_withholding_c67.value[option!.option]!, derived: true, derived_by: 'no_withholding_wording' });
      if (professional) run.apply(option?.setting ? 'regime.rf19.wording_2027' : 'regime.rf19.no_withholding_wording', '/notes/1', { value: notes[1]!.text, ...(option?.setting ? { setting: option.setting } : {}) });
      else run.apply('regime.rf19.no_withholding_wording_business', '/notes/1', { value: notes[1]!.text, setting: run.profile('U-23', onBusiness, FORFETTARIO_DEFAULTS.c67_on_business_invoices) });
    }
  }
  for (const [index, note] of (input.notes ?? []).entries()) {
    const sanitized = sanitizeText(noteText(note), 'latin1', { pointer: `/notes/${noteOrigin[index] ?? index}` });
    for (const issue of sanitized.issues) if (issue.code !== 'text_empty') run.error(issue.code, issue.pointer, issue.code_points ? { code_points: issue.code_points } : undefined);
    for (const text of splitCausale(sanitized.value)) notes.push({ text, derived: false });
  }

  // Stamp duty outcome
  const stamp_duty: StampDutyOutcome = {
    applies, virtual: applies && !healthBlocked, amount: applies ? stampRules.amount.value : ZERO, threshold: stampRules.threshold.value,
    trigger_base: triggerBase, charged_to_customer: charge, included_in_total: recharge !== undefined,
  };
  if (applies) run.apply(healthBlocked ? 'stamp_duty.paper_document' : 'stamp_duty.virtual', '/stamp_duty/virtual', { value: stamp_duty.virtual });

  // Rules version: the pack plus the SdI rule set of the expected reception date (ARCH-10); a reception
  // date before the first listed rule set (only possible with a clock in the past) gives the pack alone.
  const adapter = run.context.adapter ?? 'sandbox';
  const reception = addDays(date > today ? date : today, rules.adapter_allowance_days.value[adapter]);
  const sdiRules = findSdiRuleSet(rules, reception);
  const rules_version = sdiRules ? `${rules.version}+${sdiRules.id}` : rules.version;

  if (!tax_ids) return undefined;
  return dropUndefined({
    type, document_type, date, date_source: dateFromToday ? 'today' as const : 'input' as const, series: input.series,
    customer: typeof input.customer === 'string' ? input.customer : undefined, customer_details: customer, customer_tax_ids: tax_ids,
    tax_regime: regime, lines: allLines, social_security, withholding_taxes: [], stamp_duty, notes, vat_summary, totals,
    payment: input.payment ? { ...dropUndefined({ terms: input.payment.terms, method: input.payment.method, due_date: input.payment.due_date, iban: input.payment.iban }), amount: totals.amount_payable } : undefined,
    delivery, sdi_blocked: healthBlocked, document_channel: healthBlocked ? 'paper_health' as const : 'sdi' as const,
    overrides: dropUndefined({ stamp_duty: input.stamp_duty, social_security: input.social_security, withholding: input.withholding }),
    expected_total: input.expected_total, related_document: input.related_document, references: input.references, altri_dati_gestionali: input.altri_dati_gestionali,
    fatturapa_overrides: input.fatturapa_overrides, client_reference_id: input.client_reference_id, metadata: input.metadata,
    rules_version, derivation_fingerprint: derivationFingerprint({ ...run.context, customer }),
  }) as Invoice;
}

const withReference = (reference: string | undefined) => (reference !== undefined ? { legal_reference: reference } : {});

function dropUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}

// ---------------------------------------------------------------------------------------------
// derivation_stale (API-10a)
// ---------------------------------------------------------------------------------------------

/** JSON with sorted keys, so equal values always serialise the same way. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/** FNV-1a, 64 bits: a fast non-cryptographic fingerprint (staleness detection, not security). */
function fnv1a64(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0');
}

/**
 * Fingerprint of what a derivation depends on besides its input: the invoice-critical profile, the
 * customer, the rule pack version and the register choices. The cockpit tier is left out.
 */
export function derivationFingerprint(context: Pick<DeriveContext, 'profile' | 'customer' | 'rules' | 'settings'>): string {
  const { cockpit: _cockpit, ...profile } = context.profile;
  // The customer as derive() sees it, with the schema defaults applied.
  const parsed = context.customer === undefined ? undefined : partySchema.safeParse(context.customer);
  const customer = parsed?.success ? parsed.data : context.customer ?? null;
  return `fnv1a64:${fnv1a64(canonicalJson({ profile, customer, rules: context.rules.version, settings: context.settings ?? {} }))}`;
}

/**
 * True when a stored draft was derived with another profile, customer, rule pack or register choice
 * than `context` holds: a read returns `derivation_stale: true`, and the next write re-derives it.
 */
export function isDerivationStale(invoice: Pick<Invoice, 'derivation_fingerprint' | 'customer_details'>, context: Pick<DeriveContext, 'profile' | 'customer' | 'rules' | 'settings'>): boolean {
  return invoice.derivation_fingerprint !== derivationFingerprint({ ...context, customer: context.customer ?? invoice.customer_details });
}

// ---------------------------------------------------------------------------------------------
// target_total (the reverse calculator)
// ---------------------------------------------------------------------------------------------

export type TargetTotalResult =
  | { readonly ok: true; readonly unit_price: Decimal; readonly result: DeriveResult }
  | { readonly ok: false; readonly error: InvoiceIssue; readonly result?: DeriveResult };

/**
 * Solves for the unit price of a single-line draft so that the document total equals `target`
 * (`/v1/invoices/preview` with `target_total`). The total is non-decreasing in the unit price, so a
 * binary search finds the smallest price that reaches the target, in cents first, then in 1e-8 units
 * for fractional quantities. Otherwise `target_total_unreachable` lists the nearest totals.
 */
export function solveTargetTotal(raw: unknown, context: DeriveContext, target: Decimal): TargetTotalResult {
  const { payload } = stripDerived(raw);
  const lines = isObject(payload) && Array.isArray(payload.lines) ? payload.lines : [];
  if (lines.length !== 1 || !isObject(lines[0])) return { ok: false, error: invoiceIssue('target_total_single_line', 'error', '/lines', { params: { lines: lines.length } }) };
  const goal = decimalToUnits(target, 'amount');
  const attempt = (unit_price: Decimal) => derive({ ...(payload as object), expected_total: undefined, lines: [{ ...(lines[0] as object), unit_price }] }, context);
  const totalAt = (unit_price: Decimal) => { const total = attempt(unit_price).invoice?.totals.document_total; return total === undefined ? undefined : decimalToUnits(total, 'amount'); };
  const first = attempt('0.00');
  if (!first.invoice) return { ok: false, error: first.errors[0] ?? invoiceIssue('invalid_value', 'error', '/lines/0'), result: first };

  const search = (scale: 'amount' | 'unit_price', lowUnits: bigint, highUnits: bigint) => {
    let low = lowUnits;
    let high = highUnits;
    while (low < high) {
      const middle = (low + high) / 2n;
      const total = totalAt(unitsToDecimal(middle, scale));
      if (total !== undefined && total >= goal) high = middle; else low = middle + 1n;
    }
    return low;
  };
  const MAX_CENTS = 10n ** 13n - 1n;
  let high = goal > 0n ? goal : 1n;
  while (high < MAX_CENTS && (totalAt(unitsToDecimal(high, 'amount')) ?? -1n) < goal) high = high * 2n > MAX_CENTS ? MAX_CENTS : high * 2n;
  const cents = search('amount', 0n, high);
  const price = unitsToDecimal(cents, 'amount');
  if (totalAt(price) === goal) return { ok: true, unit_price: price, result: attempt(price) };
  if (cents > 0n) {
    const fine = search('unit_price', (cents - 1n) * 1_000_000n, cents * 1_000_000n);
    const finePrice = unitsToDecimal(fine, 'unit_price');
    if (totalAt(finePrice) === goal) return { ok: true, unit_price: finePrice, result: attempt(finePrice) };
  }
  const nearest = [cents - 1n, cents].filter(value => value >= 0n).map(value => {
    const unit_price = unitsToDecimal(value, 'amount');
    return { unit_price, document_total: attempt(unit_price).invoice?.totals.document_total };
  });
  return { ok: false, error: invoiceIssue('target_total_unreachable', 'error', '/target_total', { params: { target, nearest } }) };
}

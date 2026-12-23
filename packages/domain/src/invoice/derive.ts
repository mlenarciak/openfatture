/**
 * The derivation engine (plan §3.4): regime-aware defaults, pure and deterministic. It runs in the
 * API, the SDK preview, the CLI and the browser demo.
 *
 * `derive(input, context)` accepts the canonical input (`invoiceToInput`) and a derived invoice sent
 * back (a GET representation, or a JSON Merge Patch applied to it). It strips derived lines and notes
 * (with a warning) and the output-only fields first, so `derive(derive(x)) = derive(x)`. A value the
 * client sends always wins over a default: the round-trip markers `vat_source` and `date_source` only
 * keep a value the engine could have defaulted floating (for RF19 a regime VAT of the customer the
 * representation was derived for, or of today's, so a draft follows a customer or U-05 change).
 *
 * **Evaluation order** (FISC-02), fixed and tested:
 * 1. normalise lines and compute each `PrezzoTotale`;
 * 2. social security on the lines: rivalsa or cassa on Σ non-derived lines that are revenue
 *    (an analytic reimbursement paid by traceable means is not);
 * 3. the stamp-duty trigger: Σ non-VAT line amounts (the stamp-duty recharge excluded), plus the
 *    social security of step 2: always when it is a line (U-06), per U-04 when it is a cassa block;
 *    the duty applies when the sum exceeds the threshold;
 * 4. if it applies and is charged to the customer, the derived recharge line (never by default on a
 *    credit note, U-14);
 * 5. the final social security = rate × (Σ lines, plus the recharge line if U-19);
 * 6. riepilogo, Imposta and totals (§3.6);
 * 7. withholding (RF01 only: a professional invoicing a withholding agent, or the invoice's override);
 * 8. the `expected_total` check.
 *
 * Covered here: RF19 in full (diciture by date with U-01, c. 67 per U-23, rivalsa with U-19 and U-06,
 * bollo with U-02/U-03/U-04/U-14, reimbursements, the foreign consumer of U-22, the health block,
 * delivery codes, a professional's services to EU businesses with U-05 and U-20) and RF01 (rates,
 * Natura, esigibilità, the professional's cassa and withholding, REA, N6.x reverse charge; see
 * `derive-rf01.ts` and `advisories-eu.ts`). What is not derived yet fails closed with
 * `derivation.feature_pending`: a business forfettario's invoices to EU businesses (goods or
 * services, roadmap §8.3 BL-01), an RF01 line defaulted toward a business abroad (BL-02), and
 * verbatim `fatturapa_overrides` (PR-13). Every derived field appends a
 * `defaults_applied` entry; `validateL3` adds the advisories.
 *
 * Issue pointers point into the request (`target: 'input'`, with the client's own line and note
 * indices) unless the issue says otherwise (`invoice`, `profile`); `defaults_applied` pointers point
 * into the derived invoice.
 */
import { addDays, type CivilDate } from '../civil-date.js';
import type { Natura } from '../codes/natura.js';
import { DecimalError, amountSchema, applyPercentage, compareDecimals, decimalToUnits, sumAmounts, unitsToDecimal, type Decimal } from '../money.js';
import { courtesyCopyEnabled, foreignConsumerCodiceFiscale, isForeignParty, isWithholdingAgent, partySchema, type Party } from '../parties.js';
import { legalFormEntry } from '../legal-forms.js';
import { FORFETTARIO_DEFAULTS, healthQuestionPending, operationRegimes, WITHHOLDING_CAUSALE_DEFAULT, type CockpitProfile, type InvoiceCriticalProfile } from '../profile.js';
import { findSdiRuleSet, type AdapterId, type RulePack, type WordingOption } from '../rule-pack.js';
import { sanitizeText } from '../sanitize.js';
import { euServicesSettings, isEuBusiness, isForfettarioEuServices } from './advisories-eu.js';
import { cassaGroups, decideWithholding, duplicateWithholdingTypes, hasFees, isFeeLine, isReverseCharge, reaRequired, reverseChargeSplitPayment, withholdingTaxes, withholdingTypeCheck, type CassaGroup } from './derive-rf01.js';
import { defaultApplied, type DefaultApplied, type DefaultAppliedSetting, type DerivationRuleId } from './explain.js';
import { invoiceIssue, schemaIssue, type InvoiceIssue, type InvoiceIssueExtra } from './issues.js';
import { deliveryReferenceProblem } from './delivery-references.js';
import { checkOperationRegime } from './operation-regime.js';
import {
  derivedLineKinds, DOCUMENT_TYPES_BY_TYPE, INVOICE_LIMITS, INVOICE_OUTPUT_FIELDS, invoiceInputSchema, invoiceToInput, noteText,
  type CustomerTaxIds, type DeliveryOutcome, type Invoice, type InvoiceDocumentLine, type InvoiceInput, type InvoiceNote, type LineVat, type SocialSecurityEntry, type StampDutyOutcome, type VatSource, type WithholdingEntry,
} from './model.js';
import { invoiceTotals, lineTotal, prorate, summarizeVat, summaryReferenceKey, type VatSummaryItem } from './totals.js';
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
  /** The rule packs (`IT_RULE_PACKS`), or a single pack: `derive()` uses the one covering the invoice date it derives. */
  readonly rules: RulePack | readonly RulePack[];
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
/** The VATs an RF19 line can be defaulted to: N2.2, or N2.1 for an EU business per U-05. */
const RF19_REGIME_VATS: readonly LineVat[] = Object.freeze([{ rate: '0.00', nature: 'N2.2' }, { rate: '0.00', nature: 'N2.1' }]);
const isZeroRate = (rate: Decimal) => compareDecimals(rate, ZERO, 'percentage') === 0;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const sameVat = (a: LineVat, b: LineVat) => compareDecimals(a.rate, b.rate, 'percentage') === 0 && a.nature === b.nature && a.legal_reference === b.legal_reference;

/** The pack among `rules` that covers `date`. */
export function resolveRulePack(rules: RulePack | readonly RulePack[], date: CivilDate): RulePack | undefined {
  return (Array.isArray(rules) ? rules as readonly RulePack[] : [rules as RulePack]).find(pack => pack.covers.from <= date && date <= pack.covers.to);
}

/** `rules_version` of an invoice: the pack plus the SdI rule set of the expected reception date (today, or the invoice date if later, plus the adapter's allowance; ARCH-10). */
export function rulesVersionFor(rules: RulePack, date: CivilDate, today: CivilDate, adapter: AdapterId = 'sandbox'): string {
  const reception = addDays(date > today ? date : today, rules.adapter_allowance_days.value[adapter]);
  const sdiRules = findSdiRuleSet(rules, reception);
  // A reception date before the first listed rule set (only possible with a clock in the past) gives the pack alone.
  return sdiRules ? `${rules.version}+${sdiRules.id}` : rules.version;
}

/** Where the parsed lines and notes came from in the request, and the output-only line values the client sent. */
interface Origins {
  readonly lines: readonly number[];
  readonly notes: readonly number[];
  readonly provided: readonly { readonly amount?: unknown; readonly counts_as_revenue?: unknown; readonly withholding?: unknown }[];
  /** A representation's `customer_details` (output only): the customer it was derived for, which says what its regime VAT could have been. */
  readonly previous_customer?: unknown;
}
const NO_ORIGINS: Origins = { lines: [], notes: [], provided: [] };

/** Collects `defaults_applied`, warnings and errors in the order the steps run. */
class Derivation {
  readonly defaults: DefaultApplied[] = [];
  readonly warnings: InvoiceIssue[] = [];
  readonly errors: InvoiceIssue[] = [];
  /** The pack covering the invoice date, once the date is known. */
  rules!: RulePack;
  constructor(readonly context: DeriveContext, readonly origins: Origins = NO_ORIGINS) {}

  apply(rule: DerivationRuleId, pointer: string, extra: Parameters<typeof defaultApplied>[2] = {}) { this.defaults.push(defaultApplied(rule, pointer, extra)); }
  /** The U-05 setting (a forfettario's Natura for services to an EU business), for `defaults_applied`. */
  u05(nature: UncertaintyValue) { return this.profile('U-05', nature, FORFETTARIO_DEFAULTS.eu_services_nature); }
  error(code: InvoiceIssue['code'], pointer: string, params?: Record<string, unknown>, extra: Omit<InvoiceIssueExtra, 'params'> = {}) { this.errors.push(invoiceIssue(code, 'error', pointer, { ...extra, ...(params ? { params } : {}) })); }
  warn(code: InvoiceIssue['code'], pointer: string, params?: Record<string, unknown>, extra: Omit<InvoiceIssueExtra, 'params'> = {}) { this.warnings.push(invoiceIssue(code, 'warning', pointer, { ...extra, ...(params ? { params } : {}) })); }
  /** The request pointer of the parsed line at `index` (derived lines in the request count). */
  linePointer(index: number) { return `/lines/${this.origins.lines[index] ?? index}`; }
  notePointer(index: number) { return `/notes/${this.origins.notes[index] ?? index}`; }

  /** A register setting with its provenance, for `defaults_applied`. */
  register(id: UncertaintyId, regime: 'RF01' | 'RF19') {
    const resolved = resolveRegisterSetting(id, this.context.settings, regime);
    return { value: resolved.value, setting: { value: resolved.value, is_default: resolved.is_default, verified_by_accountant: resolved.verified_by_accountant } };
  }
  /** A profile setting with its provenance. */
  profile(id: UncertaintyId, value: UncertaintyValue | null, defaultValue: UncertaintyValue | null): DefaultAppliedSetting {
    return { value, is_default: value === defaultValue, verified_by_accountant: isVerifiedByAccountant(id, this.context.settings) };
  }
}

/**
 * Fails with `invoice_too_large` above `max_bytes` of JSON (ARCH-05): by default the 256 KB cap of a
 * document, which `derive()` applies to the canonical input of the derived invoice, so a derived
 * invoice always fits again when it is sent back.
 */
export function checkInvoiceSize(raw: unknown, max_bytes: number = INVOICE_LIMITS.max_json_bytes): InvoiceIssue | undefined {
  let json: string | undefined;
  try { json = JSON.stringify(raw); } catch { return invoiceIssue('invalid_type', 'error', ''); }
  const bytes = new TextEncoder().encode(json ?? '').length;
  return bytes > max_bytes ? invoiceIssue('invoice_too_large', 'error', '', { params: { max_bytes, bytes } }) : undefined;
}

/**
 * Removes from a raw input what only `derive()` writes: derived lines and notes (`derived: true`),
 * the output-only fields of the invoice and its lines and notes, and `payment.amount`. It remembers
 * where the kept lines and notes came from, and refuses a derived-only line kind on a client line.
 */
function stripOutput(raw: unknown) {
  const stripped: string[] = [];
  const errors: InvoiceIssue[] = [];
  const lines: number[] = [];
  const notes: number[] = [];
  const provided: Array<{ amount?: unknown; counts_as_revenue?: unknown; withholding?: unknown }> = [];
  if (!isObject(raw)) return { payload: raw, stripped, errors, origins: { lines, notes, provided } as Origins };
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) if (!(INVOICE_OUTPUT_FIELDS as readonly string[]).includes(key)) payload[key] = value;
  // An older integration sending only the output RegimeFiscale must never silently issue an
  // ordinary invoice. A complete representation includes the explicit operation_regime.
  if (raw.operation_regime === undefined && operationRegimes.some(regime => regime === raw.tax_regime)) {
    errors.push(invoiceIssue('operation_regime.required', 'error', '/operation_regime', { params: { reason: 'output_only' } }));
  }
  // The per-invoice overrides moved under `overrides`: an old-style field is refused, never ignored.
  if (isObject(raw.stamp_duty) && 'charge_customer' in raw.stamp_duty) errors.push(invoiceIssue('unknown_field', 'error', '/stamp_duty/charge_customer', { params: { replaced_by: '/overrides/stamp_duty/charge_customer' } }));
  if (isObject(raw.social_security) && 'recharge' in raw.social_security) errors.push(invoiceIssue('unknown_field', 'error', '/social_security/recharge', { params: { replaced_by: '/overrides/social_security/recharge' } }));
  if (Array.isArray(raw.lines)) {
    payload.lines = raw.lines.flatMap((line, index) => {
      if (isObject(line) && line.derived === true) { stripped.push(`/lines/${index}`); return []; }
      lines.push(index);
      if (!isObject(line)) { provided.push({}); return [line]; }
      const { number: _number, amount, counts_as_revenue, withholding, derived, derived_by: _derivedBy, ...rest } = line;
      if (derived !== undefined && derived !== false) rest.derived = derived;
      if (typeof rest.kind === 'string' && (derivedLineKinds as readonly string[]).includes(rest.kind)) {
        errors.push(invoiceIssue('line.kind_derived_only', 'error', `/lines/${index}/kind`, { params: { kind: rest.kind } }));
        delete rest.kind;
      }
      provided.push({ amount, counts_as_revenue, withholding });
      return [rest];
    });
  }
  if (Array.isArray(raw.notes)) {
    payload.notes = raw.notes.flatMap((note, index) => {
      if (isObject(note) && note.derived === true) { stripped.push(`/notes/${index}`); return []; }
      notes.push(index);
      if (!isObject(note)) return [note];
      const { causale: _causale, derived, derived_by: _derivedBy, ...rest } = note;
      return [derived !== undefined && derived !== false ? { ...rest, derived } : rest];
    });
  }
  if (isObject(raw.payment) && 'amount' in raw.payment) payload.payment = (({ amount: _amount, ...terms }) => terms)(raw.payment);
  return { payload, stripped, errors, origins: { lines, notes, provided, ...(raw.customer_details !== undefined ? { previous_customer: raw.customer_details } : {}) } as Origins };
}

/** Strips, checks the size and parses an input once: what `derive()` and `solveTargetTotal()` share. */
function parseInput(raw: unknown): { ok: true; input: InvoiceInput; payload: Record<string, unknown>; stripped: readonly string[]; origins: Origins } | { ok: false; errors: InvoiceIssue[] } {
  const { payload, stripped, errors: prepared, origins } = stripOutput(raw);
  // Before parsing, a request cap bounds the work; the 256 KB document cap is checked on the canonical input after derivation.
  const tooLarge = checkInvoiceSize(payload, INVOICE_LIMITS.max_request_bytes);
  if (tooLarge) return { ok: false, errors: [tooLarge] };
  const parsed = invoiceInputSchema.safeParse(payload);
  if (!parsed.success) {
    // An inline customer that fails reports its own fields, not one generic union error.
    const customer = isObject(payload) ? payload.customer : undefined;
    const issues = parsed.error.issues.flatMap(issue => (issue.code === 'invalid_union' && issue.path.length === 1 && issue.path[0] === 'customer' && isObject(customer)
      ? (partySchema.safeParse(customer).error?.issues ?? [issue]).map(inner => (inner === issue ? issue : { ...inner, path: ['customer', ...inner.path] }))
      : [issue]));
    const errors = issues.flatMap(issue => {
      const path = [...issue.path];
      if (path[0] === 'lines' && typeof path[1] === 'number') path[1] = origins.lines[path[1]] ?? path[1];
      if (path[0] === 'notes' && typeof path[1] === 'number') path[1] = origins.notes[path[1]] ?? path[1];
      // A block outside the allowlist (SEC-03): one issue per key, with the allowed ones.
      if (issue.code === 'unrecognized_keys' && path.length === 1 && path[0] === 'fatturapa_overrides') {
        return issue.keys.map(key => invoiceIssue('override_path_not_allowed', 'error', `/fatturapa_overrides/${key}`, { params: { allowed: ['DatiOrdineAcquisto', 'DatiContratto', 'DatiConvenzione', 'DatiRicezione', 'DatiDDT', 'DatiTrasporto', 'AltriDatiGestionali', 'Allegati', 'DatiVeicoli'] } }));
      }
      return [schemaIssue({ ...issue, path })];
    });
    return { ok: false, errors: [...prepared, ...errors] };
  }
  if (prepared.length > 0) return { ok: false, errors: prepared };
  return { ok: true, input: parsed.data, payload: payload as Record<string, unknown>, stripped, origins };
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
        if (placeholder === undefined) { run.error('customer.foreign_consumer_placeholder_missing', '/customer', { profile_pointer: '/foreign_consumer_placeholder' }, { uncertainty: 'U-22' }); return undefined; }
        id = placeholder;
        run.apply('customer.foreign_consumer_placeholder', '/customer_tax_ids/vat/id', { value: placeholder, setting: run.profile('U-22', placeholder, null) });
      }
      const taxCode = foreignConsumerCodiceFiscale(id);
      return { vat: { country: customer.country, id }, ...(taxCode ? { tax_code: taxCode } : {}) };
    }
  }
}

interface SocialSecurityPlan {
  readonly type: SocialSecurityEntry['type'];
  readonly rate: Decimal;
  readonly encoding: 'cassa_block' | 'line';
  /** Ritenuta = SI on the block. */
  readonly withholding: boolean;
  /** Records the plan's `defaults_applied` entries: only when the invoice has a block, that is a fee to charge it on. */
  readonly record: () => void;
}

/**
 * Step 2: which social-security contribution this invoice carries, if any. `withheld`: the invoice has
 * a withholding (RF01). The blocks come from the fees, one per VAT rate and Natura (`cassaGroups` for
 * RF01, `forfettarioGroups` for RF19), so a block follows the VAT of the services it is charged on.
 */
function socialSecurityPlan(input: InvoiceInput, run: Derivation, regime: 'RF01' | 'RF19', withheld: boolean): SocialSecurityPlan | undefined {
  const { profile } = run.context;
  const { rules } = run;
  const override = input.overrides?.social_security?.recharge;
  if (override !== undefined) run.apply('social_security.override', '/social_security', { value: override });
  if (regime === 'RF01') {
    // The professional's cassa (or the 4% INPS recharge, TC22): only professional activity has one.
    const professional = profile.activity_kind === 'professional';
    const cassa = professional ? profile.ordinario?.cassa : undefined;
    if (override === false) return undefined;
    if (!cassa) {
      // A professional adds the cassa or the 4% INPS recharge in the profile first; a business activity has none.
      if (override === true) run.error('social_security.recharge_not_available', '/overrides/social_security/recharge', professional ? { reason: 'rf01_profile', regime, profile_pointer: '/ordinario/cassa' } : undefined);
      return undefined;
    }
    // The 4% INPS recharge is part of the fee, so its block is always in the withholding base [S: L. 662/1996
    // art. 1 c. 212; R:forfettario §4.7]; an order cassa's contributo integrativo only when the profile says so.
    const inpsRecharge = cassa.type === 'TC22';
    return {
      type: cassa.type, rate: cassa.rate, encoding: 'cassa_block', withholding: withheld && (inpsRecharge || cassa.withholding_on_cassa),
      record: () => {
        run.apply('social_security.cassa_professional', '/social_security', { value: cassa });
        if (withheld && inpsRecharge && !cassa.withholding_on_cassa) run.apply('social_security.inps_recharge_withholding', '/social_security', { value: true });
      },
    };
  }
  const settings = profile.forfettario ?? FORFETTARIO_DEFAULTS;
  const inpsEligible = profile.activity_kind === 'professional' && profile.social_security?.scheme === 'gestione_separata';
  const configured = settings.cassa ? 'cassa' : settings.inps_recharge.enabled ? 'inps' : undefined;
  const kind = override === false ? undefined : configured ?? (override === true ? (inpsEligible ? 'inps' : undefined) : undefined);
  if (override === true && kind === undefined) { run.error('social_security.recharge_not_available', '/overrides/social_security/recharge'); return undefined; }
  if (kind === 'cassa') {
    const cassa = settings.cassa!;
    return { type: cassa.type, rate: cassa.rate, encoding: 'cassa_block', withholding: false, record: () => run.apply('social_security.cassa', '/social_security/0', { value: cassa }) };
  }
  if (kind === 'inps') {
    const encoding = run.register('U-06', regime);
    const rate = rules.social_security.inps_recharge_rate.value;
    return {
      type: 'TC22', rate, encoding: encoding.value === 'line' ? 'line' : 'cassa_block', withholding: false,
      record: () => {
        run.apply('social_security.inps_recharge', '/social_security/0', { value: rate });
        run.apply('social_security.encoding', '/social_security/0/encoding', { value: encoding.value, setting: encoding.setting });
      },
    };
  }
  return undefined;
}

type ClientLine = Omit<InvoiceDocumentLine, 'number' | 'withholding'>;

/**
 * RF19: the recharge or cassa base per Natura of the services it is charged on (N2.2, or N2.1), in
 * order of first appearance, so a block never takes a Natura its services do not have. Another revenue
 * line (an explicit N1) counts in the regime's group, as before. `from_regime`: the group's Natura is
 * the regime's (a defaulted line), which for an EU business is the U-05 choice.
 */
function forfettarioGroups(lines: readonly ClientLine[], regimeVat: LineVat): Array<CassaGroup & { readonly from_regime: boolean }> {
  const groups = new Map<string, { vat: LineVat; amounts: Decimal[]; from_regime: boolean }>();
  for (const line of lines) {
    if (!line.counts_as_revenue) continue;
    const own = line.vat.nature === 'N2.1' || line.vat.nature === 'N2.2' ? line.vat.nature : undefined;
    const nature = own ?? regimeVat.nature!;
    const group = groups.get(nature) ?? { vat: { rate: ZERO, nature }, amounts: [], from_regime: false };
    group.amounts.push(line.amount);
    if (own === undefined || line.vat_source === 'regime') group.from_regime = true;
    groups.set(nature, group);
  }
  return [...groups.values()].map(({ vat, amounts, from_regime }) => ({ vat, base: sumAmounts(amounts), from_regime }));
}

/** The wording variant in effect for the invoice date: from 2027 the commercialista's U-01 choice. */
function wordingOption(run: Derivation, hasDualCitation: boolean): { option: WordingOption; setting?: DefaultAppliedSetting } {
  if (!hasDualCitation) return { option: 'keep_2026_wording' };
  const choice = run.register('U-01', 'RF19');
  return { option: choice.value === 'dual_citation' ? 'dual_citation' : 'keep_2026_wording', setting: choice.setting };
}

/**
 * The VAT the client gave explicitly: any `vat`, unless its round-trip marker says it was defaulted and
 * it is one the engine could have defaulted (`floating`: for RF19 a regime VAT of the previous or the
 * current customer, for RF01 the profile default), so a draft sent back follows a change of customer,
 * profile or U-05 while an edited VAT stays explicit.
 */
function explicitVat(line: InvoiceInput['lines'][number], floating: readonly LineVat[]): LineVat | undefined {
  if (!line.vat) return undefined;
  const vat = line.vat;
  if ((line.vat_source === 'default' || line.vat_source === 'regime') && floating.some(candidate => sameVat(vat, candidate))) return undefined;
  return vat;
}

/** Runs a step that sums amounts: a value beyond the 11 integer digits of an amount is `totals.amount_out_of_range`, never a thrown error. */
function withinAmountRange<T>(run: Derivation, step: () => T): T | undefined {
  try {
    return step();
  } catch (error) {
    if (!(error instanceof DecimalError)) throw error;
    run.error('totals.amount_out_of_range', '/lines', { reason: error.reason });
    return undefined;
  }
}

export function derive(raw: unknown, context: DeriveContext): DeriveResult {
  const parsed = parseInput(raw);
  if (!parsed.ok) return { defaults_applied: [], warnings: [], errors: parsed.errors };
  const run = new Derivation(context, parsed.origins);
  for (const pointer of parsed.stripped) run.warn('line.derived_stripped', pointer);
  let invoice = withinAmountRange(run, () => deriveParsed(parsed.input, run));
  const tooLarge = invoice ? checkInvoiceSize(invoiceToInput(invoice)) : undefined;
  if (tooLarge) return { defaults_applied: [], warnings: [], errors: [tooLarge] };
  if (invoice) {
    // L3 points into the invoice; a client line's issue points back at the request line.
    const clientLines = invoice.lines.filter(line => !line.derived).length;
    const toInput = (issue: InvoiceIssue): InvoiceIssue => {
      const match = issue.target === 'invoice' ? /^\/lines\/(\d+)(\/.*)?$/.exec(issue.pointer) : null;
      if (!match || Number(match[1]) >= clientLines) return issue;
      return { ...issue, pointer: `${run.linePointer(Number(match[1]))}${match[2] ?? ''}`, target: 'input' };
    };
    // L3 sums without a limit; the guard keeps the contract if a future advisory forgets to.
    const derived = invoice;
    const advisories = withinAmountRange(run, () => validateL3(derived, run.defaults, { ...context, rules: run.rules }));
    if (advisories) run.warnings.push(...advisories.map(toInput));
    else invoice = undefined;
  }
  return { ...(invoice ? { invoice } : {}), defaults_applied: run.defaults, warnings: run.warnings.filter(issue => issue.severity === 'warning'), errors: [...run.errors, ...run.warnings.filter(issue => issue.severity === 'error')] };
}

/** Steps 1 to 8 on a parsed input. `probe` (the target-total solver) skips what cannot change the totals: notes and the fingerprint. */
function deriveParsed(input: InvoiceInput, run: Derivation, options: { probe?: boolean } = {}): Invoice | undefined {
  const { profile, today } = run.context;
  const regime = profile.tax_regime;
  if (regime !== 'RF19' && regime !== 'RF01') { run.error('regime.not_supported', '/tax_regime', { regime }, { target: 'profile' }); return undefined; }
  const forfettario = regime === 'RF19';

  // Type, document type and date. A date the client gives is explicit; only a missing date, or the
  // round-trip marker on a date that is still today, follows today.
  const type = input.type ?? (input.document_type === 'TD04' ? 'credit_note' : input.document_type === 'TD05' ? 'debit_note' : 'invoice');
  const document_type = input.document_type ?? DOCUMENT_TYPES_BY_TYPE[type][0]!;
  const operation = checkOperationRegime(profile, input, document_type, index => run.linePointer(index));
  if (operation.errors.length) {
    run.errors.push(...operation.errors);
    return undefined;
  }
  if (input.operation_regime) run.apply('operation_regime.selected', '/tax_regime', { value: input.operation_regime });
  const dateFromToday = input.date === undefined || (input.date_source === 'today' && input.date === today);
  const date = dateFromToday ? today : input.date!;
  if (dateFromToday) run.apply('invoice.date_today', '/date', { value: date });
  // A floating draft sent back on a later day keeps the date it was sent with (it may be an edit), never silently.
  else if (input.date_source === 'today') run.warn('date.pinned', '/date', { date, today });
  const rules = resolveRulePack(run.context.rules, date);
  if (!rules) {
    const packs = Array.isArray(run.context.rules) ? run.context.rules as readonly RulePack[] : [run.context.rules as RulePack];
    run.error('rules.pack_not_applicable', '/date', { date, covers: packs.map(pack => ({ rules_version: pack.version, ...pack.covers })) });
    return undefined;
  }
  run.rules = rules;

  // Customer: a saved customer is validated again, so a stale record cannot slip through
  const given = typeof input.customer === 'string' ? run.context.customer : input.customer;
  if (!given) { run.error('customer.unresolved', '/customer', { customer: input.customer }); return undefined; }
  const customerCheck = partySchema.safeParse(given);
  if (!customerCheck.success) { for (const issue of customerCheck.error.issues) run.errors.push(schemaIssue({ ...issue, path: ['customer_details', ...issue.path] }, 'invoice')); return undefined; }
  const customer = customerCheck.data;
  const delivery = deliveryFor(customer);
  run.apply('delivery.recipient_code', '/delivery/recipient_code', { value: delivery.recipient_code });
  // The health ban (D.Lgs. 81/2025 art. 2, U-18): blocked when the profile says so; refused while a
  // health cassa's question is unanswered, so a patient's invoice never reaches SdI by omission.
  const privateCustomer = customer.type === 'it_individual';
  const healthBlocked = profile.health_professional === true && privateCustomer;
  if (healthBlocked) run.apply('delivery.sdi_blocked_health', '/sdi_blocked', { value: true, setting: run.profile('U-18', true, null) });
  else if (privateCustomer && healthQuestionPending(profile)) run.error('delivery.health_question_pending', '/customer', { profile_pointer: '/health_professional', cassa: profile.social_security?.cassa }, { uncertainty: 'U-18' });
  // A forfettario's services to an EU business (FISC-04): the U-05 Natura, the U-20 Causale and the
  // VIES/Intrastat advisories, for a professional only. A business activity may sell goods instead,
  // which the engine cannot tell apart yet: refused, with none of the services' defaults (BL-01).
  const euCustomer = forfettario && isEuBusiness(customer) ? customer : undefined;
  if (euCustomer && profile.activity_kind !== 'professional') run.error('derivation.feature_pending', '/customer', { feature: 'rf19_eu_b2b_business', planned_in: 'BL-01', country: euCustomer.country });
  const eu = isForfettarioEuServices(profile, customer) ? euServicesSettings(profile.forfettario) : undefined;
  // RF01 toward a business abroad: services are usually N2.1 and goods to the EU N3.2, never the profile rate (BL-02).
  const foreignBusiness = !forfettario && customer.type === 'foreign_business' ? customer : undefined;
  const tax_ids = customerTaxIds(customer, run);
  // The withholding depends on the profile, the customer and the override only: decided here, computed at step 7.
  const withholding = forfettario ? undefined : decideWithholding(profile, customer, input.overrides?.withholding);

  // Step 1: lines
  const regimeVat: LineVat = { rate: ZERO, nature: eu?.nature ?? 'N2.2' };
  const defaultVat: LineVat = forfettario ? regimeVat : { rate: profile.ordinario?.vat_default_rate ?? rules.vat.rates.value[0]! };
  // A `vat_source: 'regime'` line sent back floats when its VAT is a regime VAT of the customer it was
  // derived for (any U-05 choice, so N2.1 too for an EU business) or of today's: the draft follows a change
  // of customer or U-05. Any other VAT is an edit and stays explicit, so it is checked.
  const previous = forfettario && run.origins.previous_customer !== undefined ? partySchema.safeParse(run.origins.previous_customer) : undefined;
  const previousEu = previous?.success === true && isEuBusiness(previous.data);
  const floating: readonly LineVat[] = !forfettario ? [defaultVat] : previous?.success ? [regimeVat, ...RF19_REGIME_VATS.filter(vat => previousEu || vat.nature === 'N2.2')] : [regimeVat];
  const lines: ClientLine[] = [];
  for (const [index, line] of input.lines.entries()) {
    const pointer = run.linePointer(index);
    const kind = line.kind ?? 'standard';
    const explicit = explicitVat(line, floating);
    let vat: LineVat;
    let vat_source: VatSource;
    if (explicit) {
      // An explicit VAT is kept as given, even when refused, so a round trip raises the same error.
      vat = explicit;
      vat_source = 'input';
      if (forfettario) {
        if (!isZeroRate(explicit.rate)) run.error('regime.rf19.vat_forbidden', `${pointer}/vat/rate`, { rate: explicit.rate });
        else if (explicit.nature && !RF19_NATURES.includes(explicit.nature)) run.error('regime.rf19.nature_not_allowed', `${pointer}/vat/nature`, { nature: explicit.nature, allowed: [...RF19_NATURES] });
        else if (explicit.nature === 'N2.1' && !isForeignParty(customer)) run.error('regime.rf19.nature_requires_foreign_customer', `${pointer}/vat/nature`, { nature: 'N2.1', customer_type: customer.type });
      } else {
        // Reverse charge: an Italian business self-assesses the VAT under the norm the invoice cites (art. 17 c. 5 DPR 633/1972).
        if (isReverseCharge(explicit.nature)) {
          const example = rules.vat.reverse_charge_reference_example.value;
          if (explicit.legal_reference === undefined) run.error('vat.reverse_charge_reference_required', `${pointer}/vat/legal_reference`, { nature: explicit.nature, ...(example !== null ? { example } : { reason: 'tu_iva' }) });
          if (customer.type !== 'it_business') run.error('vat.reverse_charge_customer_not_taxable', `${pointer}/vat/nature`, { nature: explicit.nature, customer_type: customer.type });
        }
        if (!isZeroRate(vat.rate) && !rules.vat.rates.value.includes(vat.rate)) run.warn('vat.rate_unusual', `${pointer}/vat/rate`, { rate: vat.rate, rates: [...rules.vat.rates.value] });
      }
    } else if (forfettario) {
      vat = regimeVat;
      vat_source = 'regime';
      if (eu) run.apply('regime.rf19.eu_services_nature', `/lines/${index}/vat`, { value: vat, setting: run.u05(eu.nature) });
      else run.apply('regime.rf19.vat_not_applicable', `/lines/${index}/vat`, { value: vat });
    } else {
      vat = defaultVat;
      vat_source = 'default';
      run.apply('regime.rf01.vat_default_rate', `/lines/${index}/vat`, { value: vat });
      if (foreignBusiness) run.error('derivation.feature_pending', `${pointer}/vat`, { feature: 'rf01_foreign_business_vat', planned_in: 'BL-02', country: foreignBusiness.country });
    }
    let amount: Decimal;
    try { amount = lineTotal(line); } catch (error) {
      if (!(error instanceof DecimalError)) throw error;
      run.error('line.amount_out_of_range', pointer);
      amount = ZERO;
    }
    const counts_as_revenue = !(kind === 'expense_reimbursement_analytic' && line.traceable_payment === true);
    if (kind === 'expense_reimbursement_analytic') run.apply('line.expense_reimbursement_analytic', `/lines/${index}/counts_as_revenue`, { value: counts_as_revenue });
    // Output-only values sent back are ignored; a different one is reported, never silently dropped.
    const sent = run.origins.provided[index];
    if (sent?.amount !== undefined && sent.amount !== amount) run.warn('line.output_field_ignored', `${pointer}/amount`, { field: 'amount', sent: sent.amount, computed: amount });
    if (sent?.counts_as_revenue !== undefined && sent.counts_as_revenue !== counts_as_revenue) run.warn('line.output_field_ignored', `${pointer}/counts_as_revenue`, { field: 'counts_as_revenue', sent: sent.counts_as_revenue, computed: counts_as_revenue });
    lines.push(dropUndefined({
      description: line.description, quantity: line.quantity, unit: line.unit, unit_price: line.unit_price, discounts: line.discounts,
      vat, vat_source, kind, traceable_payment: line.traceable_payment, period: line.period, activity_ateco: line.activity_ateco, item_code: line.item_code,
      amount, derived: false, counts_as_revenue,
    }));
  }

  // An RF01 withholding needs a fee to withhold on: with none, no DatiRitenuta and no Ritenuta = SI.
  const withheld = (withholding?.terms.length ?? 0) > 0 && hasFees(lines);

  // Step 2: social security on the lines (an expense that is not revenue is not a fee either; for
  // RF01 neither is an excluded amount, N1), one block per VAT rate and Natura of what it is charged on.
  const plan = socialSecurityPlan(input, run, regime, withheld);
  const revenueLines = lines.filter(line => line.counts_as_revenue);
  const groups: Array<CassaGroup & { readonly from_regime?: boolean }> = !plan ? [] : forfettario ? forfettarioGroups(lines, regimeVat) : cassaGroups(lines);
  if (plan && groups.length === 0) {
    // No fee to charge it on (only excluded amounts or traceable reimbursements): no block, and a required one is refused.
    if (input.overrides?.social_security?.recharge === true) run.error('social_security.recharge_not_available', '/overrides/social_security/recharge', { reason: 'no_fees' });
  } else if (plan) {
    plan.record();
    // A block in the U-05 Natura records the choice too, so a [U] Natura is never silent (FISC-04).
    if (eu) for (const [index, group] of groups.entries()) if (group.from_regime) run.apply('regime.rf19.eu_services_nature', `/social_security/${index}/vat`, { value: group.vat, setting: run.u05(eu.nature) });
  }
  if (groups.length > 0 && revenueLines.length < lines.length) run.apply('social_security.base_excludes_reimbursements', '/social_security/0/base');

  // Step 3: the stamp-duty trigger
  const stampRules = rules.stamp_duty;
  const natures = stampRules.natures.value as readonly Natura[];
  const nonVat = (vat: LineVat) => isZeroRate(vat.rate) && vat.nature !== undefined && natures.includes(vat.nature);
  const lineBase = sumAmounts(lines.filter(line => nonVat(line.vat)).map(line => line.amount));
  let triggerBase = lineBase;
  const nonVatGroups = groups.filter(group => nonVat(group.vat));
  if (plan && nonVatGroups.length > 0) {
    const preliminary = sumAmounts(nonVatGroups.map(group => applyPercentage(group.base, plan.rate)));
    if (plan.encoding === 'line') {
      // A recharge line is a DettaglioLinee line: AdE's elenco B sums it, whatever U-04 says.
      triggerBase = sumAmounts([lineBase, preliminary]);
      run.apply('stamp_duty.trigger_includes_social_security_line', '/stamp_duty/trigger_base', { value: preliminary });
    } else {
      const u04 = run.register('U-04', regime);
      run.apply('stamp_duty.trigger_includes_social_security', '/stamp_duty/trigger_base', { value: u04.value, setting: u04.setting });
      if (u04.value === 'include') triggerBase = sumAmounts([lineBase, preliminary]);
    }
  }
  let applies = operation.duty ?? (!stampRules.excluded_document_types.value.includes(document_type) && compareDecimals(triggerBase, stampRules.threshold.value, 'amount') > 0);
  if (type === 'credit_note' && applies && operation.duty === undefined) {
    const u14 = run.register('U-14', regime);
    run.apply('stamp_duty.credit_note', '/stamp_duty/applies', { value: u14.value, setting: u14.setting });
    if (u14.value === 'skip') applies = false;
  }
  if (operation.duty !== undefined) run.apply(input.operation_regime === 'RF11' ? 'stamp_duty.travel' : 'stamp_duty.insurance', '/stamp_duty/applies', { value: applies });
  else run.apply('stamp_duty.trigger', '/stamp_duty', { value: { applies, trigger_base: triggerBase, threshold: stampRules.threshold.value } });

  // Step 4: the recharge line. On a credit note every amount is a credit to the customer, so the
  // note's own duty is never recharged by default; `overrides.stamp_duty.charge_customer: true`
  // credits it back explicitly (U-14).
  const override = input.overrides?.stamp_duty?.charge_customer;
  if (input.operation_regime && !applies && override) run.error('operation_regime.stamp_conflict', '/overrides/stamp_duty/charge_customer');
  const creditNote = type === 'credit_note';
  const policy = forfettario ? (profile.forfettario?.stamp_duty_policy ?? FORFETTARIO_DEFAULTS.stamp_duty_policy) : (profile.ordinario?.stamp_duty_policy ?? 'absorb');
  const policyCharge = !creditNote && policy === 'charge_customer';
  const charge = applies && (override ?? policyCharge);
  if (applies && creditNote) run.apply('stamp_duty.credit_note_recharge', '/stamp_duty/charged_to_customer', { value: charge, setting: { value: charge, is_default: override !== true, verified_by_accountant: isVerifiedByAccountant('U-14', run.context.settings) } });
  else if (applies && override !== undefined) run.apply('stamp_duty.override', '/stamp_duty/charged_to_customer', { value: override });
  else if (applies && policyCharge) run.apply('stamp_duty.policy', '/stamp_duty/charged_to_customer', { value: true });
  if (applies && !charge) {
    const u03 = run.register('U-03', regime);
    run.apply('stamp_duty.absorbed', '/stamp_duty/charged_to_customer', { value: false, setting: u03.setting });
  }
  let recharge: ClientLine | undefined;
  if (charge) {
    const nature = run.register('U-02', regime);
    if (input.operation_regime && nature.value !== 'N1') {
      run.error('operation_regime.stamp_nature', '/overrides/stamp_duty/charge_customer', { nature: nature.value }, { uncertainty: 'U-02' });
      return undefined;
    }
    recharge = {
      description: stampRules.recharge_description.value, unit_price: stampRules.amount.value, vat: { rate: ZERO, nature: nature.value as Natura }, vat_source: 'regime',
      kind: 'stamp_duty_recharge', amount: stampRules.amount.value, derived: true, derived_by: 'stamp_duty', counts_as_revenue: true,
    };
  }

  // Step 5: the final social security
  const social_security: SocialSecurityEntry[] = [];
  const socialSecurityLines: ClientLine[] = [];
  // U-19: a forfettario's recharged stamp duty joins the base of the block in its Natura (else the first block).
  const rechargeNature = forfettario ? recharge?.vat.nature : undefined;
  const rechargeGroup = rechargeNature === undefined ? -1 : Math.max(0, groups.findIndex(group => group.vat.nature === rechargeNature));
  // `groups` is empty without a plan.
  for (const [index, group] of groups.entries()) {
    let base = group.base;
    if (recharge && index === rechargeGroup) {
      const included = profile.forfettario?.recharge_in_social_security_base ?? FORFETTARIO_DEFAULTS.recharge_in_social_security_base;
      run.apply('social_security.base', `/social_security/${index}/base`, { value: included, setting: run.profile('U-19', included, FORFETTARIO_DEFAULTS.recharge_in_social_security_base) });
      if (included) base = sumAmounts([group.base, recharge.amount]);
    }
    const amount = applyPercentage(base, plan!.rate);
    social_security.push({ type: plan!.type, rate: plan!.rate, base, amount, vat: group.vat, withholding: plan!.withholding, encoding: plan!.encoding });
    if (plan!.encoding === 'line') {
      socialSecurityLines.push({
        description: rules.social_security.inps_recharge_description.value, unit_price: amount, vat: group.vat, vat_source: 'regime',
        kind: 'social_security_recharge', amount, derived: true, derived_by: 'social_security', counts_as_revenue: true,
      });
    }
  }

  // DettaglioLinee/Ritenuta = SI on the fees when the invoice has a withholding (00411); false on every other line.
  const allLines: InvoiceDocumentLine[] = [...lines, ...socialSecurityLines, ...(recharge ? [recharge] : [])]
    .map((line, index) => ({ number: index + 1, ...line, withholding: withheld && isFeeLine(line) }));
  // A `withholding` sent back that differs from the computed one is reported: the base is not editable per line (`overrides.withholding`).
  for (const [index, line] of allLines.slice(0, lines.length).entries()) {
    const sent = run.origins.provided[index]?.withholding;
    if (sent !== undefined && sent !== line.withholding) run.warn('line.output_field_ignored', `${run.linePointer(index)}/withholding`, { field: 'withholding', sent, computed: line.withholding });
  }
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
  // N1 is by definition an amount excluded under art. 15; a forfettario's N2.1 toward a business abroad is
  // not territorial (art. 7-ter DPR 633/1972, U-05); a forfettario's other groups cite the regime.
  const servicesAbroad = forfettario && customer.type === 'foreign_business';
  const legalReference = (vat: LineVat): string | undefined => {
    if (vat.nature === 'N1') return vat.legal_reference ?? stampRules.excluded_legal_reference.value;
    if (servicesAbroad && vat.nature === 'N2.1') return rules.forfettario.eu_services_riferimento_normativo.value;
    if (forfettario) return rules.forfettario.wording.riferimento_normativo.value[option!.option];
    return vat.legal_reference;
  };
  const item = (vat: LineVat, amount: Decimal, reference: string | undefined): VatSummaryItem => ({ rate: vat.rate, ...(vat.nature ? { nature: vat.nature } : {}), ...(!vat.nature && esigibilita ? { esigibilita } : {}), amount, ...withReference(reference) });
  // The norms the fees of a rate and Natura cite, in order, each with its fees' amounts.
  const feeNorms = (vat: LineVat) => {
    const norms = new Map<string, { reference: string | undefined; amounts: Decimal[] }>();
    for (const line of lines) {
      if (!isFeeLine(line) || compareDecimals(line.vat.rate, vat.rate, 'percentage') !== 0 || line.vat.nature !== vat.nature) continue;
      const reference = legalReference(line.vat);
      const key = JSON.stringify(summaryReferenceKey(reference));
      const norm = norms.get(key) ?? { reference, amounts: [] };
      norm.amounts.push(line.amount);
      norms.set(key, norm);
    }
    return [...norms.values()];
  };
  // A cassa block is part of the base of the fees it is charged on and follows their treatment (art. 13 c.1 DPR 633/1972).
  // When they cite different norms of a Natura, it is shared among their summaries in proportion to the fees,
  // to the cent, so 00422 still holds exactly. (An INPS recharge as a line is RF19 only, where the regime is the norm.)
  const cassaItems = ({ vat, amount }: SocialSecurityEntry): VatSummaryItem[] => {
    const norms = vat.nature === undefined ? [] : feeNorms(vat);
    if (norms.length < 2) return [item(vat, amount, norms[0] ? norms[0].reference : legalReference(vat))];
    const parts = prorate(amount, norms.map(norm => sumAmounts(norm.amounts)));
    return norms.map((norm, index) => item(vat, parts[index]!, norm.reference));
  };
  // A derived line with no norm of its own is an RF01 stamp-duty recharge in N2.2 (U-02): it takes the first norm a
  // client line of its rate and Natura cites, as before, rather than a summary with no RiferimentoNormativo the
  // user cannot fill.
  const lineItem = (line: InvoiceDocumentLine): VatSummaryItem => {
    const reference = legalReference(line.vat);
    if (!line.derived || reference !== undefined || line.vat.nature === undefined) return item(line.vat, line.amount, reference);
    const cited = lines.find(other => compareDecimals(other.vat.rate, line.vat.rate, 'percentage') === 0 && other.vat.nature === line.vat.nature && legalReference(other.vat) !== undefined);
    return item(line.vat, line.amount, cited && legalReference(cited.vat));
  };
  const items: VatSummaryItem[] = [
    ...allLines.map(lineItem),
    ...social_security.filter(entry => entry.encoding === 'cassa_block').flatMap(cassaItems),
  ];
  const vat_summary = summarizeVat(items);
  // U-05 is recorded on the art. 7-ter reference only when the N2.1 is the profile's (a defaulted line); a Natura
  // the client gave is advised by `validateL3` at the line.
  const n21FromRegime = eu?.nature === 'N2.1' && lines.some(line => line.vat_source === 'regime' && line.vat.nature === 'N2.1');
  for (const [index, group] of vat_summary.entries()) {
    if (group.nature === 'N1' && group.legal_reference === stampRules.excluded_legal_reference.value) run.apply('vat.excluded_legal_reference', `/vat_summary/${index}/legal_reference`, { value: group.legal_reference });
    const servicesReference = rules.forfettario.eu_services_riferimento_normativo;
    if (servicesAbroad && group.nature === 'N2.1') run.apply('regime.rf19.eu_services_riferimento_normativo', `/vat_summary/${index}/legal_reference`, { value: group.legal_reference, source_url: servicesReference.source_url, ...(eu && n21FromRegime ? { uncertainty: 'U-05' as const, setting: run.u05(eu.nature) } : {}) });
    else if (forfettario && group.nature !== 'N1' && group.legal_reference) run.apply(wordingRule === 'regime.rf19.wording_2027' ? 'regime.rf19.wording_2027' : 'regime.rf19.riferimento_normativo', `/vat_summary/${index}/legal_reference`, { value: group.legal_reference, ...(option?.setting ? { setting: option.setting } : {}) });
    if (group.esigibilita) run.apply('regime.rf01.esigibilita_default', `/vat_summary/${index}/esigibilita`, { value: group.esigibilita });
  }
  // 00420: a reverse-charge group never has split-payment chargeability.
  for (const index of reverseChargeSplitPayment(vat_summary)) run.error('vat.reverse_charge_split_payment', `/vat_summary/${index}/esigibilita`, { nature: vat_summary[index]!.nature }, { target: 'invoice' });

  // Step 7: withholding (RF01): the invoice's override, or a professional's default toward a withholding agent
  let withholding_taxes: WithholdingEntry[] = [];
  if (forfettario) {
    if (input.overrides?.withholding?.length) run.error('regime.rf19.withholding_forbidden', '/overrides/withholding');
  } else if (withholding) {
    withholding_taxes = withholdingTaxes(withholding.terms, allLines, social_security);
    // Terms but no fee (only N1 amounts or traceable reimbursements): no DatiRitenuta with a zero base.
    const noFees = withholding.terms.length > 0 && !withheld;
    switch (withholding.source) {
      case 'override': {
        run.apply('withholding.override', '/withholding_taxes', { value: withholding.terms });
        for (const index of duplicateWithholdingTypes(withholding.terms)) run.error('withholding.duplicate_type', `/overrides/withholding/${index}/type`, { type: withholding.terms[index]!.type });
        // RT01 persone fisiche, RT02 persone giuridiche: the type fits the issuer (as in the profile, PR-08).
        for (const [index, entry] of withholding.terms.entries()) {
          const check = withholdingTypeCheck(profile.legal_form, entry.type);
          const params = { type: entry.type, expected: check?.expected, legal_form: profile.legal_form };
          if (check?.severity === 'error') run.error('withholding.type_mismatch', `/overrides/withholding/${index}/type`, { ...params, reason: check.reason });
          else if (check) run.warn('withholding.type_unusual', `/overrides/withholding/${index}/type`, params);
        }
        // A private person or a party abroad is not a withholding agent: nobody remits it, and the issuer is underpaid.
        if (withholding.terms.length > 0 && !isWithholdingAgent(customer)) run.warn('withholding.override_customer_not_agent', '/overrides/withholding', { customer_type: customer.type });
        if (noFees) run.warn('withholding.no_fees', '/overrides/withholding');
        break;
      }
      case 'profile': {
        if (noFees) break;
        const [terms] = withholding.terms;
        run.apply('withholding.professional', '/withholding_taxes/0', { value: { type: terms!.type, rate: terms!.rate } });
        run.apply('withholding.causale', '/withholding_taxes/0/causale', { value: terms!.causale, setting: run.profile('U-13', terms!.causale, WITHHOLDING_CAUSALE_DEFAULT) });
        break;
      }
      case 'customer_not_agent':
        run.apply('withholding.customer_not_agent', '/withholding_taxes', { value: false });
        break;
      case 'not_configured':
        run.warn('withholding.not_configured', '/ordinario/withholding', { customer_type: customer.type }, { target: 'profile' });
        break;
      case 'none':
        break;
    }
    if (noFees) run.apply('withholding.no_fees', '/withholding_taxes', { value: { base: ZERO } });
    if (withholding_taxes.length > 0) run.apply('withholding.base', '/withholding_taxes/0/base', { value: withholding_taxes[0]!.base });
  }
  const totals = invoiceTotals({ type, lines: allLines, social_security, vat_summary, withholding: withholding_taxes });
  if (type === 'invoice' && compareDecimals(totals.document_total, ZERO, 'amount') <= 0) run.error('total_not_positive', '/lines', { document_total: totals.document_total });
  // ImportoPagamento = total − Σ ritenute is never negative.
  if (withholding_taxes.length > 0 && compareDecimals(totals.withholding, totals.document_total, 'amount') > 0) {
    const fromOverride = withholding?.source === 'override';
    run.error('withholding.exceeds_total', fromOverride ? '/overrides/withholding' : '/withholding_taxes', { withholding: totals.withholding, document_total: totals.document_total }, fromOverride ? {} : { target: 'invoice' });
  }

  // Step 8: expected_total (a request-only check)
  if (input.expected_total !== undefined && compareDecimals(input.expected_total, totals.document_total, 'amount') !== 0) {
    run.error('total_mismatch', '/expected_total', {
      expected: input.expected_total, computed: totals.document_total,
      breakdown: { lines: totals.lines, social_security: totals.social_security, stamp_duty_recharge: totals.stamp_duty_recharge, vat: totals.vat, withholding: totals.withholding, document_total: totals.document_total },
    });
  }

  // Notes: the diciture, then the client's notes as written, each with its Causale elements
  const notes: InvoiceNote[] = [];
  const derivedNote = (text: string, derived_by: InvoiceNote['derived_by']): InvoiceNote => ({ text, derived: true, derived_by, causale: [text] });
  if (operation.annotation && !options.probe) {
    const annotation = rules.vat.operation_annotations;
    const text = annotation.value[operation.annotation];
    notes.push(derivedNote(text, 'regime_wording'));
    run.apply('operation_regime.annotation', '/notes/0', { value: text, source_url: annotation.source_url });
  }
  if (forfettario && !options.probe) {
    notes.push(derivedNote(rules.forfettario.wording.regime.value[option!.option]!, 'regime_wording'));
    run.apply(wordingRule, '/notes/0', { value: notes[0]!.text, ...(option?.setting ? { setting: option.setting } : {}) });
    const professional = profile.activity_kind === 'professional';
    const onBusiness = profile.forfettario?.c67_on_business_invoices ?? FORFETTARIO_DEFAULTS.c67_on_business_invoices;
    if (professional || onBusiness) {
      notes.push(derivedNote(rules.forfettario.wording.no_withholding_c67.value[option!.option]!, 'no_withholding_wording'));
      if (professional) run.apply(option?.setting ? 'regime.rf19.wording_2027' : 'regime.rf19.no_withholding_wording', '/notes/1', { value: notes[1]!.text, ...(option?.setting ? { setting: option.setting } : {}) });
      else run.apply('regime.rf19.no_withholding_wording_business', '/notes/1', { value: notes[1]!.text, setting: run.profile('U-23', onBusiness, FORFETTARIO_DEFAULTS.c67_on_business_invoices) });
    } else {
      // U-23 switched off: no note, and the choice is still recorded (a [U] choice is never silent).
      run.apply('regime.rf19.no_withholding_wording_business', '/notes', { value: false, setting: run.profile('U-23', false, FORFETTARIO_DEFAULTS.c67_on_business_invoices) });
    }
    // Services to an EU business: the "Inversione contabile" Causale per U-20 (recorded either way).
    if (eu) {
      const setting = run.profile('U-20', eu.reverse_charge_note, FORFETTARIO_DEFAULTS.eu_services_reverse_charge_note);
      if (eu.reverse_charge_note) {
        notes.push(derivedNote(rules.vat.reverse_charge_annotation.value, 'reverse_charge_wording'));
        run.apply('regime.rf19.eu_reverse_charge_wording', `/notes/${notes.length - 1}`, { value: notes[notes.length - 1]!.text, setting });
      } else run.apply('regime.rf19.eu_reverse_charge_wording', '/notes', { value: false, setting });
    }
  }
  // An RF01 reverse-charge sale (N6.x): the "Inversione contabile" annotation; the norm is in the riepilogo.
  if (!forfettario && !options.probe && lines.some(line => isReverseCharge(line.vat.nature))) {
    notes.push(derivedNote(rules.vat.reverse_charge_annotation.value, 'reverse_charge_wording'));
    run.apply('vat.reverse_charge_annotation', `/notes/${notes.length - 1}`, { value: notes[notes.length - 1]!.text, source_url: rules.vat.reverse_charge_annotation.source_url });
  }
  if (!options.probe) {
    for (const [index, note] of (input.notes ?? []).entries()) {
      const text = noteText(note);
      const sanitized = sanitizeText(text, 'latin1', { pointer: run.notePointer(index) });
      for (const issue of sanitized.issues) if (issue.code !== 'text_empty') run.error(issue.code, issue.pointer, issue.code_points ? { code_points: issue.code_points } : undefined);
      notes.push({ text, derived: false, causale: splitCausale(sanitized.value) });
    }
  }

  const invalidDelivery = deliveryReferenceProblem(input.references?.delivery_notes, document_type, date, allLines);
  if (invalidDelivery) run.error('invalid_delivery_notes', invalidDelivery);

  // Verbatim FatturaPA blocks are typed with the renderer (PR-13): until then they are refused.
  for (const [key, value] of Object.entries(input.fatturapa_overrides ?? {})) if (value !== undefined) run.error('derivation.feature_pending', `/fatturapa_overrides/${key}`, { feature: 'fatturapa_overrides', planned_in: 'PR-13' });

  // Stamp duty outcome
  const stamp_duty: StampDutyOutcome = {
    applies, virtual: applies && !healthBlocked, amount: applies ? stampRules.amount.value : ZERO, threshold: stampRules.threshold.value,
    trigger_base: triggerBase, charged_to_customer: charge, included_in_total: recharge !== undefined,
  };
  if (applies) run.apply(healthBlocked ? 'stamp_duty.paper_document' : 'stamp_duty.virtual', '/stamp_duty/virtual', { value: stamp_duty.virtual });

  // IscrizioneREA: required for the legal forms in the Registro delle Imprese (art. 2250 c.c.); another REA in the
  // profile is carried, except a studio associato's: it is not in the REA (UX-03; the profile refuses one too).
  const issuer_rea = legalFormEntry(profile.legal_form).professional_only ? undefined : profile.rea;
  if (issuer_rea) run.apply('issuer.rea', '/issuer_rea', { value: issuer_rea });
  else if (reaRequired(profile)) run.error('profile.rea.required', '/rea', { legal_form: profile.legal_form }, { target: 'profile' });

  if (!tax_ids) return undefined;
  return dropUndefined({
    type, document_type, date, date_source: dateFromToday ? 'today' as const : 'input' as const, series: input.series,
    customer: typeof input.customer === 'string' ? input.customer : customer, customer_details: customer, customer_tax_ids: tax_ids,
    operation_regime: input.operation_regime, tax_regime: input.operation_regime ?? regime,
    lines: allLines, social_security, withholding_taxes, stamp_duty, notes, vat_summary, totals,
    payment: input.payment ? { ...dropUndefined({ terms: input.payment.terms, method: input.payment.method, due_date: input.payment.due_date, iban: input.payment.iban }), amount: totals.amount_payable } : undefined,
    delivery, sdi_blocked: healthBlocked, document_channel: healthBlocked ? 'paper_health' as const : 'sdi' as const, issuer_rea,
    overrides: input.overrides ?? {},
    related_document: input.related_document, references: input.references, altri_dati_gestionali: input.altri_dati_gestionali,
    fatturapa_overrides: input.fatturapa_overrides, client_reference_id: input.client_reference_id, metadata: input.metadata,
    rules_version: rulesVersionFor(rules, date, today, run.context.adapter),
    derivation_fingerprint: options.probe ? '' : derivationFingerprint({ ...run.context, rules, customer }),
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
 * Fingerprint of what a derivation depends on besides its input and the dates: the invoice-critical
 * profile, the customer, the rule pack version and the register choices. The cockpit tier is left out.
 */
export function derivationFingerprint(context: Pick<DeriveContext, 'profile' | 'customer' | 'settings'> & { readonly rules: RulePack }): string {
  const { cockpit: _cockpit, ...profile } = context.profile;
  // The customer as derive() sees it, with the schema defaults applied.
  const parsed = context.customer === undefined ? undefined : partySchema.safeParse(context.customer);
  const customer = parsed?.success ? parsed.data : context.customer ?? null;
  return `fnv1a64:${fnv1a64(canonicalJson({ profile, customer, rules: context.rules.version, settings: context.settings ?? {} }))}`;
}

/**
 * True when a stored draft would derive differently today: another profile, customer, rule pack or
 * register choice; another `rules_version` (the SdI rule set of the expected reception date, which
 * moves with today and the adapter); or a draft dated today (`date_source: 'today'`) on a later day.
 * A read returns `derivation_stale: true`, and the next write re-derives it.
 */
export function isDerivationStale(
  invoice: Pick<Invoice, 'derivation_fingerprint' | 'customer_details' | 'rules_version' | 'date' | 'date_source'>,
  context: Pick<DeriveContext, 'profile' | 'customer' | 'rules' | 'settings' | 'today' | 'adapter'>,
): boolean {
  const date = invoice.date_source === 'today' ? context.today : invoice.date;
  if (date !== invoice.date) return true;
  const rules = resolveRulePack(context.rules, date);
  if (!rules || rulesVersionFor(rules, date, context.today, context.adapter) !== invoice.rules_version) return true;
  return invoice.derivation_fingerprint !== derivationFingerprint({ profile: context.profile, settings: context.settings, rules, customer: context.customer ?? invoice.customer_details });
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
 *
 * The input is stripped, size-checked and parsed once; each probe runs only the totals steps (no
 * schema parse, notes or fingerprint), so a large payload does not multiply the work. The solved
 * price is derived in full once: `ok` is true only when that derivation has no errors.
 */
export function solveTargetTotal(raw: unknown, context: DeriveContext, target: unknown): TargetTotalResult {
  const goalCheck = amountSchema.safeParse(target);
  if (!goalCheck.success) return { ok: false, error: schemaIssue({ ...goalCheck.error.issues[0]!, path: ['target_total'] }) };
  const goal = decimalToUnits(goalCheck.data, 'amount');
  const parsed = parseInput(isObject(raw) ? { ...raw, expected_total: undefined } : raw);
  if (!parsed.ok) return { ok: false, error: parsed.errors[0]!, result: { defaults_applied: [], warnings: [], errors: parsed.errors } };
  const { input, payload } = parsed;
  if (input.lines.length !== 1) return { ok: false, error: invoiceIssue('target_total_single_line', 'error', '/lines', { params: { lines: input.lines.length } }) };
  const rawLine = (payload.lines as unknown[])[0] as Record<string, unknown>;
  const full = (unit_price: Decimal) => derive({ ...payload, lines: [{ ...rawLine, unit_price }] }, context);

  // A total beyond the amount range counts as above any target.
  const OVERFLOW = 10n ** 15n;
  // AltriDatiGestionali can change the total (the NB1 insurance stamp-duty declaration).
  const probe = { ...input, notes: undefined, metadata: undefined, references: undefined, fatturapa_overrides: undefined };
  const totalAt = (unit_price: Decimal): bigint => {
    try {
      const invoice = deriveParsed({ ...probe, lines: [{ ...input.lines[0]!, unit_price }] }, new Derivation(context), { probe: true });
      return invoice ? decimalToUnits(invoice.totals.document_total, 'amount') : OVERFLOW;
    } catch (error) {
      if (error instanceof DecimalError) return OVERFLOW;
      throw error;
    }
  };
  const first = full('0.00');
  if (!first.invoice) return { ok: false, error: first.errors[0] ?? invoiceIssue('invalid_value', 'error', '/lines/0'), result: first };

  const search = (scale: 'amount' | 'unit_price', lowUnits: bigint, highUnits: bigint) => {
    let low = lowUnits;
    let high = highUnits;
    while (low < high) {
      const middle = (low + high) / 2n;
      if (totalAt(unitsToDecimal(middle, scale)) >= goal) high = middle; else low = middle + 1n;
    }
    return low;
  };
  const MAX_CENTS = 10n ** 13n - 1n;
  let high = goal > 0n ? goal : 1n;
  while (high < MAX_CENTS && totalAt(unitsToDecimal(high, 'amount')) < goal) high = high * 2n > MAX_CENTS ? MAX_CENTS : high * 2n;
  const cents = search('amount', 0n, high);
  const solved = (unit_price: Decimal): TargetTotalResult => {
    const result = full(unit_price);
    return result.errors.length > 0 || !result.invoice ? { ok: false, error: result.errors[0] ?? invoiceIssue('invalid_value', 'error', '/lines/0'), result } : { ok: true, unit_price, result };
  };
  const price = unitsToDecimal(cents, 'amount');
  if (totalAt(price) === goal) return solved(price);
  if (cents > 0n) {
    const finePrice = unitsToDecimal(search('unit_price', (cents - 1n) * 1_000_000n, cents * 1_000_000n), 'unit_price');
    if (totalAt(finePrice) === goal) return solved(finePrice);
  }
  const nearest = [cents - 1n, cents].filter(value => value >= 0n).map(value => {
    const unit_price = unitsToDecimal(value, 'amount');
    const total = totalAt(unit_price);
    return { unit_price, ...(total !== OVERFLOW ? { document_total: unitsToDecimal(total, 'amount') } : {}) };
  });
  return { ok: false, error: invoiceIssue('target_total_unreachable', 'error', '/target_total', { params: { target: goalCheck.data, nearest } }) };
}

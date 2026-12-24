/**
 * One foreign supplier invoice, one independently classified EUR transaction.
 * This module does not infer territoriality, establishment or an intra-EU acquisition
 * from the supplier's name, description, amount or location. See docs/foreign-purchases.md.
 */
import { z } from 'zod';
import type { RulePack } from './rule-pack.js';
import { addMonths, civilDateSchema, formatCivilDate, parseCivilDate, type CivilDate } from './civil-date.js';
import { applyPercentage, compareDecimals, sumAmounts } from './money.js';
import { EU_VAT_PREFIXES, fatturapaTextSchema, foreignAddressSchema, hasEuCountryPrefix } from './parties.js';
import { FATTURAPA_TEXT_FIELDS, sanitizeText } from './sanitize.js';

/** Standard VAT territories only. Special territories, customs entries, non-EUR
 * originals and self-billing mandates use a separate accountant review. */
const nonEu = ['AE', 'AU', 'BR', 'CA', 'CH', 'CN', 'GB', 'HK', 'IL', 'IN', 'IS', 'JP', 'KR', 'MX', 'NO', 'NZ', 'SG', 'TR', 'US'] as const;
export const supportedSupplierCountries = Object.freeze([...Object.keys(EU_VAT_PREFIXES), ...nonEu].sort());
export const foreignPurchaseCases = [
  'services', 'intra_eu_goods', 'goods_in_italy', 'services_outside_italy', 'goods_outside_italy',
] as const;
export type ForeignPurchaseCase = (typeof foreignPurchaseCases)[number];
export const foreignDateBases = ['received_on', 'operation_on'] as const;
export const integrationTypes = ['TD17', 'TD18', 'TD19'] as const;
export type IntegrationType = (typeof integrationTypes)[number];
const outside = (kind: ForeignPurchaseCase) => kind === 'services_outside_italy' || kind === 'goods_outside_italy';

const fields = FATTURAPA_TEXT_FIELDS;
const latin = (key: 'denominazione' | 'descrizione') => fatturapaTextSchema(fields[key])
  .refine(value => !sanitizeText(value, fields[key]).changed, { error: 'invalid_text' });
const supplier = z.strictObject({
  name: latin('denominazione'),
  tax_regime: z.enum(['RF01', 'RF18']).meta({ description: 'Supplier code explicitly selected for the XML. Confirm with the accountant (U-10).' }),
  tax_id: z.string().trim().regex(/^[A-Z0-9][A-Z0-9.-]{0,27}$/, { error: 'invalid_tax_id' })
    .meta({ description: 'Foreign supplier identifier, uppercase and without the EU country prefix.' }),
  address: foreignAddressSchema,
});
const line = z.strictObject({
  description: latin('descrizione').max(500),
  // 100 × 99,999,999.99 plus VAT fits Amount2DecimalType. No binary floats or negative corrections.
  amount: z.string().regex(/^(?:0|[1-9]\d{0,7})\.\d{2}$/, { error: 'invalid_decimal' })
    .refine(value => value !== '0.00', { error: 'invalid_decimal' }),
  vat_rate: z.string().regex(/^(?:0|[1-9]\d?)\.\d{2}$/, { error: 'invalid_decimal' })
    .meta({ description: 'Italian rate selected per line. Use 0.00 only for purchases classified outside Italian VAT territorial scope.' }),
});

export const foreignPurchaseInput = z.strictObject({
  origin: z.literal('foreign_supplier_invoice'),
  currency: z.literal('EUR'),
  kind: z.enum(foreignPurchaseCases),
  supplier,
  original: z.strictObject({
    number: z.string().trim().regex(/^[\x21-\x7e][\x20-\x7e]{0,19}$/),
    date: civilDateSchema, received_on: civilDateSchema,
    sha256: z.string().regex(/^[0-9a-f]{64}$/).meta({ description: 'SHA-256 of the original evidence retained by the buyer.' }),
  }),
  operation_on: civilDateSchema,
  lines: z.array(line).min(1).max(100),
});

export type ForeignPurchase = z.output<typeof foreignPurchaseInput>;
export type ForeignPurchaseProblem = 'unsupported_supplier' | 'supplier_tax_id' | 'supplier_address' | 'not_intra_eu' |
  'future_date' | 'receipt_before_original' | 'date_not_covered' | 'outside_rate' | 'italian_rate';

export class ForeignPurchaseError extends Error {
  constructor(readonly code: ForeignPurchaseProblem, readonly field: string) { super(code); }
}

export function foreignDates(purchase: ForeignPurchase) {
  const { supplier, kind, original, operation_on } = purchase;
  const { country } = supplier.address;
  const eu = Object.hasOwn(EU_VAT_PREFIXES, country);
  if (!supportedSupplierCountries.includes(country)) throw new ForeignPurchaseError('unsupported_supplier', 'supplier.address.country');
  if (kind === 'intra_eu_goods' && !eu) throw new ForeignPurchaseError('not_intra_eu', 'kind');
  if (hasEuCountryPrefix(country, supplier.tax_id) || (eu && !/^[A-Z0-9]{2,14}$/.test(supplier.tax_id)) ||
      (country === 'GB' && supplier.tax_id.startsWith('XI'))) throw new ForeignPurchaseError('supplier_tax_id', 'supplier.tax_id');
  for (const [field, spec] of [['street', fields.indirizzo], ['street_number', fields.numero_civico], ['city', fields.comune]] as const) {
    const value = supplier.address[field];
    if (value !== undefined && sanitizeText(value, spec).changed) throw new ForeignPurchaseError('supplier_address', 'supplier.address.' + field);
  }
  if (original.received_on < original.date) throw new ForeignPurchaseError('receipt_before_original', 'original.received_on');
  const date_basis = eu ? 'received_on' as const : 'operation_on' as const;
  const date = eu ? original.received_on : operation_on;
  const type: IntegrationType = kind === 'services' || kind === 'services_outside_italy' ? 'TD17'
    : kind === 'intra_eu_goods' ? 'TD18' : 'TD19';
  return { eu, date_basis, date, type };
}

/** Project only these inputs for the browser. The service and the form use the
 * same calculation, the same references and the same effective dates. */
export function foreignRules(packs: readonly RulePack[]) {
  return packs.map(({ version, covers, vat, deadlines }) => ({
    version, covers,
    threshold: { value: vat.foreign_outside_limit.value, source_url: vat.foreign_outside_limit.source_url },
    day: deadlines.foreign_purchase_day.value, rates: vat.rates.value,
  }));
}
export type ForeignRules = Readonly<ReturnType<typeof foreignRules>>;

export function assessForeignPurchase(input: unknown, asOf: CivilDate, rules: ForeignRules) {
  const purchase = foreignPurchaseInput.parse(input);
  const { original, operation_on, kind, lines } = purchase;
  const { eu, date_basis, date, type } = foreignDates(purchase);
  civilDateSchema.parse(asOf);
  if (operation_on > asOf) throw new ForeignPurchaseError('future_date', 'operation_on');
  if (original.received_on > asOf) throw new ForeignPurchaseError('future_date', 'original.received_on');
  // Exercise the reporting threshold on the date of the transaction. Derive
  // the document, VAT and reporting calendar under the corresponding date pack.
  const find = (value: CivilDate) => rules.find(({ covers }) => covers.from <= value && value <= covers.to);
  const threshold = find(operation_on)?.threshold;
  if (!threshold) throw new ForeignPurchaseError('date_not_covered', 'operation_on');
  const pack = find(date);
  if (!pack) throw new ForeignPurchaseError('date_not_covered', date_basis === 'received_on' ? 'original.received_on' : date_basis);
  const out = outside(kind);
  const groups = new Map<string, string[]>();
  for (const [index, item] of lines.entries()) {
    if (out ? item.vat_rate !== '0.00' : !pack.rates.includes(item.vat_rate)) {
      throw new ForeignPurchaseError(out ? 'outside_rate' : 'italian_rate', 'lines.' + index + '.vat_rate');
    }
    const group = groups.get(item.vat_rate) ?? [];
    group.push(item.amount);
    groups.set(item.vat_rate, group);
  }
  // Round once per VAT summary, including when several tiny lines share a rate.
  const summaries = [...groups.entries()].map(([vat_rate, values]) => {
    const amount = sumAmounts(values);
    return { vat_rate, amount, tax: applyPercentage(amount, vat_rate), nature: out ? 'N2.2' as const : null };
  });
  const supplier_amount = sumAmounts(summaries.map(item => item.amount));
  const tax = sumAmounts(summaries.map(item => item.tax));
  const excluded = out && compareDecimals(supplier_amount, threshold.value, 'amount') <= 0;
  const month = parseCivilDate(addMonths(date, 1));
  const reporting_target = excluded ? null : formatCivilDate(month.year, month.month, pack.day);
  return {
    purchase,
    assessment: {
      supplier_area: eu ? 'eu' as const : 'non_eu' as const,
      result: excluded ? 'outside_reporting' as const : 'review_document' as const,
      document_type: excluded ? null : type,
      document_date: excluded ? null : date,
      date_basis: excluded ? null : date_basis,
      // Conservative planning date, no inference about holiday extensions or VAT payment.
      reporting_target,
      supplier_amount, tax, summaries,
      document_total: excluded ? null : sumAmounts([supplier_amount, tax]),
      revenue_effect: '0.00' as const,
      outside_limit: out ? threshold.value : null,
      limit_source: out ? threshold.source_url : null,
      rules_version: pack.version,
    },
  };
}

export type ForeignReview = ReturnType<typeof assessForeignPurchase>;

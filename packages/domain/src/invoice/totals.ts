/**
 * Totals and rounding with the SdI algorithms and zero tolerance (plan §3.6; Elenco controlli 2.1,
 * errors 00421, 00422, 00423 [R:fatturapa-sdi-rules §6]).
 *
 * 1. `PrezzoTotale = round((PrezzoUnitario ⊖ discounts) × Quantita, 2)`. Quantita defaults to 1.
 *    Discount blocks apply in order on the running unit price: an amount is subtracted, a percentage
 *    is applied in cascade, and a block with both counts only its amount. The intermediate prices are
 *    exact (BigInt with a growing scale); only the line total is rounded, half away from zero, so a
 *    negative line rounds symmetrically (API-05).
 * 2. Riepilogo groups by (AliquotaIVA, Natura, EsigibilitaIVA, RiferimentoNormativo): ImponibileImporto =
 *    Σ PrezzoTotale + Σ ImportoContributoCassa of the group. A block holds one RiferimentoNormativo (XSD
 *    0..1), which Allegato A requires for every Natura operation, so lines citing different norms under
 *    the same rate and Natura get a block each. SdI allows it: 00419 asks for at least one block per rate,
 *    and 00422 sums ImponibileImporto over every block of a rate.
 * 3. Imposta = round(rate × ImponibileImporto / 100, 2) per group.
 * 4. ImportoTotaleDocumento = Σ Imponibile + Σ Imposta. A recharged stamp duty is already in it,
 *    through its derived line; withholding is not subtracted.
 * 5. ImportoPagamento = total − Σ ritenute.
 */
import type { Natura } from '../codes/natura.js';
import { applyPercentage, compareDecimals, decimalToUnits, DECIMAL_SCALE, rescale, sumAmounts, unitsToDecimal, type Decimal } from '../money.js';
import type { InvoiceTotals, InvoiceType, VatSummaryEntry } from './model.js';

export const TOTALS_SOURCES = Object.freeze({
  line_total: { rule: 'Elenco controlli 2.1, 00423: PrezzoTotale with cascading discounts; amount wins in a block', source_url: 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf' },
  riepilogo: { rule: 'Elenco controlli 2.1, 00419/00422/00443/00444: one DatiRiepilogo per rate, Natura and EsigibilitaIVA at least; 00422 sums every block of a rate', source_url: 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf' },
  riepilogo_reference: { rule: 'Allegato A 1.9.1 and 1.10 §2.1.8: RiferimentoNormativo (0..1 per DatiRiepilogo) is required for the operations of the Natura element, so each distinct norm gets its own block', source_url: 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-9-1' },
  imposta: { rule: 'Elenco controlli 2.1, 00421: Imposta rounded half-up at the cent', source_url: 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf' },
  document_total: { rule: 'Allegato A 1.10 §2.1.7: ImportoTotaleDocumento includes the VAT owed by the customer, not the withholding', source_url: 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_' },
});

export interface LineAmountInput {
  readonly quantity?: Decimal;
  readonly unit_price: Decimal;
  readonly discounts?: readonly { readonly percent?: Decimal; readonly amount?: Decimal }[];
}

/** PrezzoTotale of a line, computed exactly and rounded once. Throws `DecimalError` when it exceeds an amount's 11 integer digits. */
export function lineTotal(line: LineAmountInput): Decimal {
  let price = decimalToUnits(line.unit_price, 'unit_price');
  let scale = DECIMAL_SCALE.unit_price;
  for (const discount of line.discounts ?? []) {
    if (discount.amount !== undefined) {
      price -= decimalToUnits(discount.amount, 'unit_price') * 10n ** BigInt(scale - DECIMAL_SCALE.unit_price);
    } else if (discount.percent !== undefined) {
      // price × (1 − p/100), with p at scale 2: multiply by (10000 − p) and add 4 decimals.
      price *= 10_000n - decimalToUnits(discount.percent, 'percentage');
      scale += 4;
    }
  }
  const quantity = line.quantity === undefined ? 10n ** BigInt(DECIMAL_SCALE.quantity) : decimalToUnits(line.quantity, 'quantity');
  return unitsToDecimal(rescale(price * quantity, scale + DECIMAL_SCALE.quantity, DECIMAL_SCALE.amount), 'amount');
}

export interface VatSummaryItem {
  readonly rate: Decimal;
  readonly nature?: Natura;
  readonly esigibilita?: 'I' | 'D' | 'S';
  readonly amount: Decimal;
  readonly legal_reference?: string;
}

/**
 * The DatiRiepilogo groups, in order of first appearance, each with its Imposta: one per rate, Natura,
 * esigibilità and legal reference, so every norm an item cites reaches the XML (an item without one
 * stays apart from those with one).
 */
export function summarizeVat(items: readonly VatSummaryItem[]): VatSummaryEntry[] {
  const groups = new Map<string, { rate: Decimal; nature?: Natura; esigibilita?: 'I' | 'D' | 'S'; amounts: Decimal[]; legal_reference?: string }>();
  for (const item of items) {
    const key = JSON.stringify([item.rate, item.nature ?? null, item.esigibilita ?? null, item.legal_reference ?? null]);
    let group = groups.get(key);
    if (!group) {
      group = { rate: item.rate, ...(item.nature ? { nature: item.nature } : {}), ...(item.esigibilita ? { esigibilita: item.esigibilita } : {}), amounts: [], ...(item.legal_reference !== undefined ? { legal_reference: item.legal_reference } : {}) };
      groups.set(key, group);
    }
    group.amounts.push(item.amount);
  }
  return [...groups.values()].map(({ amounts, legal_reference, ...group }) => {
    const taxable_amount = sumAmounts(amounts);
    return { ...group, taxable_amount, vat_amount: applyPercentage(taxable_amount, group.rate), ...(legal_reference !== undefined ? { legal_reference } : {}) };
  });
}

/** `+total` for invoices and debit notes, `−total` for credit notes, `0.00` for self-invoices (API-03). */
export function revenueEffect(type: InvoiceType, documentTotal: Decimal): Decimal {
  if (type === 'self_invoice') return '0.00';
  if (type !== 'credit_note') return documentTotal;
  return unitsToDecimal(-decimalToUnits(documentTotal, 'amount'), 'amount');
}

export interface TotalsInput {
  readonly type: InvoiceType;
  readonly lines: readonly { readonly amount: Decimal; readonly derived: boolean; readonly derived_by?: 'stamp_duty' | 'social_security' }[];
  /** Social security computed on the invoice (both encodings). */
  readonly social_security: readonly { readonly amount: Decimal }[];
  readonly vat_summary: readonly VatSummaryEntry[];
  readonly withholding: readonly { readonly amount: Decimal }[];
}

export function invoiceTotals(input: TotalsInput): InvoiceTotals {
  const lines = sumAmounts(input.lines.filter(line => !line.derived).map(line => line.amount));
  const social_security = sumAmounts(input.social_security.map(entry => entry.amount));
  const stamp_duty_recharge = sumAmounts(input.lines.filter(line => line.derived_by === 'stamp_duty').map(line => line.amount));
  const taxable = sumAmounts(input.vat_summary.map(group => group.taxable_amount));
  const vat = sumAmounts(input.vat_summary.map(group => group.vat_amount));
  const document_total = sumAmounts([taxable, vat]);
  const withholding = sumAmounts(input.withholding.map(entry => entry.amount));
  const amount_payable = unitsToDecimal(decimalToUnits(document_total, 'amount') - decimalToUnits(withholding, 'amount'), 'amount');
  return { lines, social_security, stamp_duty_recharge, taxable, vat, document_total, withholding, amount_payable, revenue_effect: revenueEffect(input.type, document_total) };
}

/** True when the identity `taxable = lines + social_security + stamp_duty_recharge` holds (a cassa block or recharge line is counted once). */
export function totalsAreConsistent(totals: InvoiceTotals): boolean {
  return compareDecimals(totals.taxable, sumAmounts([totals.lines, totals.social_security, totals.stamp_duty_recharge]), 'amount') === 0
    && compareDecimals(totals.document_total, sumAmounts([totals.taxable, totals.vat]), 'amount') === 0;
}

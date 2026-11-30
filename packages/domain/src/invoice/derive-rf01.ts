/**
 * RF01 derivation for professionals and companies (plan §3.4 "Ordinario e società"; PR-17; FISC-03,
 * UX-03). Pure helpers: `derive()` calls them and records what they decide in `defaults_applied`.
 *
 * - **Withholding** (DatiRitenuta, step 7) applies by default **only** when the activity is
 *   professional (lavoro autonomo; a studio associato always is, UX-03) **and** the customer is a
 *   withholding agent: its own `is_withholding_agent`, else the default of its type (businesses,
 *   entities such as a condominium, and public administrations yes; private and foreign parties no)
 *   [V: DPR 600/1973 artt. 23 and 25]. A sole trader (`business`) never gets a default withholding.
 *   - Type (RT01 for a natural person, RT01 or RT02 for a studio associato), rate and
 *     CausalePagamento come from the profile; the causale is U-13 (default `A`).
 *   - `overrides.withholding` replaces the default for one invoice (agents' commissions under
 *     art. 25-bis, or `[]` for none), one entry per type.
 *   - ImportoTotaleDocumento is **not** reduced; ImportoPagamento = total − Σ ritenute
 *     [V: Allegato A 1.10 §2.1.7; R:fatturapa-sdi-rules §6.6].
 * - **The withholding base** is the fees: the client's lines that are revenue, other than amounts
 *   excluded from the VAT base (N1, art. 15 DPR 633/1972: sums advanced in the customer's name) and
 *   the derived stamp-duty recharge; plus each cassa block with Ritenuta = SI [S]. The lines in the
 *   base carry DettaglioLinee/Ritenuta = SI (`withholding: true`), so 00411 always holds.
 * - **The professional's cassa** (DatiCassaPrevidenziale): the profile's type and rate on the same
 *   fees, **one block per VAT rate and Natura** of those fees, so the contribution follows the VAT of
 *   the service it is charged on (00422 adds it to that riepilogo group). Ritenuta = SI on the block
 *   only when the profile says so (`withholding_on_cassa`) and the invoice has a withholding (00415).
 * - **REA** (IscrizioneREA) for the legal forms in the Registro delle Imprese (art. 2250 c.c.), from
 *   the profile; any other issuer's REA is carried when the profile has one.
 * - **Reverse charge** (N6.x) on an RF01 sale needs the norm in the line's `legal_reference` (it
 *   becomes the riepilogo RiferimentoNormativo, art. 17 c. 5 DPR 633/1972) and gets the
 *   "Inversione contabile" Causale; N6.x with EsigibilitaIVA S is refused (00420).
 */
import type { CausalePagamento } from '../codes/causale-pagamento.js';
import type { Natura } from '../codes/natura.js';
import type { TipoRitenuta } from '../codes/tipo-ritenuta.js';
import { legalFormEntry } from '../legal-forms.js';
import { applyPercentage, sumAmounts, type Decimal } from '../money.js';
import { isWithholdingAgent, type Party } from '../parties.js';
import type { InvoiceCriticalProfile } from '../profile.js';
import type { InvoiceDocumentLine, LineVat, SocialSecurityEntry, VatSummaryEntry, WithholdingEntry } from './model.js';

export interface WithholdingTerms { readonly type: TipoRitenuta; readonly rate: Decimal; readonly causale: CausalePagamento }

/**
 * Why an RF01 invoice has the withholding it has:
 * - `override`: the invoice's own `overrides.withholding` (possibly empty);
 * - `profile`: a professional invoicing a withholding agent, with the profile's terms;
 * - `customer_not_agent`: a professional with a withholding in the profile, but the customer withholds nothing;
 * - `not_configured`: a professional invoicing a withholding agent with no withholding in the profile (a warning);
 * - `none`: business activity, or nothing to say.
 */
export type WithholdingDecision =
  | { readonly source: 'override' | 'profile'; readonly terms: readonly WithholdingTerms[] }
  | { readonly source: 'customer_not_agent' | 'not_configured' | 'none'; readonly terms: readonly [] };

export function decideWithholding(profile: InvoiceCriticalProfile, customer: Party, override?: readonly WithholdingTerms[]): WithholdingDecision {
  if (override !== undefined) return { source: 'override', terms: override };
  if (profile.activity_kind !== 'professional') return { source: 'none', terms: [] };
  const configured = profile.ordinario?.withholding;
  if (!isWithholdingAgent(customer)) return { source: configured ? 'customer_not_agent' : 'none', terms: [] };
  return configured ? { source: 'profile', terms: [configured] } : { source: 'not_configured', terms: [] };
}

/** Indices of the entries that repeat an earlier entry's type (one DatiRitenuta per TipoRitenuta). */
export function duplicateWithholdingTypes(terms: readonly WithholdingTerms[]): number[] {
  return terms.flatMap((entry, index) => (terms.findIndex(other => other.type === entry.type) < index ? [index] : []));
}

type FeeLineFields = Pick<InvoiceDocumentLine, 'derived' | 'counts_as_revenue' | 'vat'>;
/** A fee: a client line that is revenue, other than an amount excluded from the VAT base (N1). It is in the withholding base and in an RF01 cassa base. */
export const isFeeLine = (line: FeeLineFields): boolean => !line.derived && line.counts_as_revenue && line.vat.nature !== 'N1';

export interface CassaGroup { readonly vat: LineVat; readonly base: Decimal }

/** The RF01 cassa base per VAT rate and Natura of the fees, in order of first appearance. */
export function cassaGroups(lines: readonly (FeeLineFields & { readonly amount: Decimal })[]): CassaGroup[] {
  const groups = new Map<string, { vat: LineVat; amounts: Decimal[] }>();
  for (const line of lines) {
    if (!isFeeLine(line)) continue;
    const vat: LineVat = { rate: line.vat.rate, ...(line.vat.nature ? { nature: line.vat.nature } : {}) };
    const key = `${vat.rate}|${vat.nature ?? ''}`;
    const group = groups.get(key) ?? { vat, amounts: [] };
    group.amounts.push(line.amount);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ vat, amounts }) => ({ vat, base: sumAmounts(amounts) }));
}

/** DatiRitenuta: each entry's rate on the base (the fees plus the cassa blocks with Ritenuta = SI). */
export function withholdingTaxes(terms: readonly WithholdingTerms[], lines: readonly (FeeLineFields & { readonly amount: Decimal })[], socialSecurity: readonly SocialSecurityEntry[]): WithholdingEntry[] {
  if (terms.length === 0) return [];
  const base = sumAmounts([...lines.filter(isFeeLine).map(line => line.amount), ...socialSecurity.filter(entry => entry.withholding).map(entry => entry.amount)]);
  return terms.map(entry => ({ type: entry.type, rate: entry.rate, base, amount: applyPercentage(base, entry.rate), causale: entry.causale }));
}

/** True for the reverse-charge natures N6.1 … N6.9. */
export const isReverseCharge = (nature: Natura | undefined): boolean => nature !== undefined && nature.startsWith('N6');

/** 00420: the riepilogo groups with an N6.x Natura and EsigibilitaIVA S (split payment), by index. */
export function reverseChargeSplitPayment(summary: readonly VatSummaryEntry[]): number[] {
  return summary.flatMap((group, index) => (isReverseCharge(group.nature) && group.esigibilita === 'S' ? [index] : []));
}

/** True when the issuer's legal form is registered in the Registro delle Imprese, so IscrizioneREA is required. */
export const reaRequired = (profile: Pick<InvoiceCriticalProfile, 'legal_form'>): boolean => legalFormEntry(profile.legal_form).registro_imprese;

/**
 * A forfettario's services to EU businesses (plan §3.4 "EU B2B services by a forfettario"; FISC-04).
 *
 * When a forfettario professional invoices a `foreign_business` in another EU member state:
 * - every defaulted line takes `profile.forfettario.eu_services_nature`: **N2.2 by default**, N2.1
 *   selectable (U-05) [U: R:forfettario §7.5; R:fatturapa-sdi-rules §12]. The recharge or cassa
 *   follows the Natura of the services it is charged on (one block per Natura), and a block whose
 *   Natura is the U-05 choice records it too. An N2.1 riepilogo cites art. 7-ter DPR 633/1972, not
 *   the regime. The stamp-duty recharge line keeps its U-02 Natura (N2.2 or N1). The stamp duty
 *   applies as usual: N2.1 and N2.2 are both in its trigger;
 * - a third Causale, "Inversione contabile", on by default (U-20) **[reviewer, unverified:
 *   art. 21 c. 6-bis DPR 633/1972; renumbered in the TU IVA from 2027]**;
 * - two L3 advisories (`euB2bAdvisories`):
 *   - **VIES registration**, normally needed for intra-EU B2B services
 *     [S: art. 35 c. 2 lett. e-bis DPR 633/1972; R:forfettario §7.5]. It is not raised when the cockpit
 *     says the company is registered (`cockpit.vies_registered: true`), and it says "register first"
 *     when the cockpit says it is not (`reason: 'not_registered'`);
 *   - the **Intrastat list of services rendered** [V for 2016: Circ. 10/E 2016 §4.1.2 lett. c;
 *     current periodicity and thresholds U].
 *
 * Only a professional's invoice is derived: lavoro autonomo is a supply of services. A business
 * activity may sell goods, which are not an intra-EU supply for a forfettario and carry another
 * annotation (art. 41 c. 2-bis DL 331/1993) and no VIES or Intrastat [V: R:forfettario §7.5]. The
 * engine cannot tell goods from services yet, so `derive()` refuses that case with
 * `derivation.feature_pending` (`rf19_eu_b2b_business`, roadmap §8.3 BL-01), with none of the
 * services' defaults, annotations or advisories.
 */
import { EU_VAT_PREFIXES, type Party } from '../parties.js';
import { FORFETTARIO_DEFAULTS, type ForfettarioSettings } from '../profile.js';
import { invoiceIssue, type InvoiceIssue } from './issues.js';
import type { Invoice } from './model.js';
import type { L3Context } from './validate-l3.js';

export type EuBusiness = Extract<Party, { type: 'foreign_business' }>;

/** A business established in another EU member state. */
export const isEuBusiness = (party: Party): party is EuBusiness => party.type === 'foreign_business' && Object.hasOwn(EU_VAT_PREFIXES, party.country);

/** The forfettario's settings for EU services: the Natura (U-05) and the "Inversione contabile" Causale (U-20). */
export function euServicesSettings(settings: ForfettarioSettings | undefined): { readonly nature: ForfettarioSettings['eu_services_nature']; readonly reverse_charge_note: boolean } {
  const effective = settings ?? FORFETTARIO_DEFAULTS;
  return { nature: effective.eu_services_nature, reverse_charge_note: effective.eu_services_reverse_charge_note };
}

/** True when `derive()` treats the invoice as a forfettario's services to an EU business: a professional (lavoro autonomo is services) invoicing an EU business. */
export const isForfettarioEuServices = (profile: Pick<L3Context['profile'], 'tax_regime' | 'activity_kind'>, customer: Party): customer is EuBusiness =>
  profile.tax_regime === 'RF19' && profile.activity_kind === 'professional' && isEuBusiness(customer);

/** The VIES and Intrastat advisories of a forfettario professional's invoice to an EU business (none otherwise). */
export function euB2bAdvisories(invoice: Invoice, context: Pick<L3Context, 'profile'>): InvoiceIssue[] {
  const customer = invoice.customer_details;
  if (invoice.tax_regime !== 'RF19' || !isForfettarioEuServices(context.profile, customer)) return [];
  const issues: InvoiceIssue[] = [];
  const registered = context.profile.cockpit?.vies_registered;
  if (registered !== true) {
    issues.push(invoiceIssue('eu_b2b.vies_registration', 'warning', '/customer', { params: { country: customer.country, vies_registered: registered ?? 'unknown', profile_pointer: '/cockpit/vies_registered', ...(registered === false ? { reason: 'not_registered' } : {}) } }));
  }
  issues.push(invoiceIssue('eu_b2b.intrastat_services', 'warning', '/customer', { params: { country: customer.country } }));
  return issues;
}

/**
 * The client lines of a forfettario professional's invoice to an EU business that set their own N2.2 or
 * N2.1: the U-05 question, answered on the line instead of by the profile. `validateL3` warns about the
 * first (when no default has raised U-05 already), or, once the commercialista has verified U-05, about the
 * first that departs from the profile's Natura.
 */
export function euServicesLineNatures(invoice: Invoice, context: Pick<L3Context, 'profile'>): readonly { readonly index: number; readonly nature: 'N2.1' | 'N2.2' }[] {
  if (invoice.tax_regime !== 'RF19' || !isForfettarioEuServices(context.profile, invoice.customer_details)) return [];
  return invoice.lines.flatMap((line, index) => (!line.derived && line.vat_source === 'input' && (line.vat.nature === 'N2.1' || line.vat.nature === 'N2.2') ? [{ index, nature: line.vat.nature }] : []));
}

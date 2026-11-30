/**
 * Developer-sandbox presets (plan §2.1.2 Path D, UX-02): ready fiscal profiles with synthetic,
 * checksum-valid identities, so a developer can test RF19 and RF01 behaviour without a real
 * company. Companies created from a preset are `sandbox_only` and can never go live (PR-25).
 *
 * The identities come from `createSyntheticIdentifiers`: the Partita IVA carries the synthetic
 * office code and the codice fiscale the `XXX` surname code, so none is a registered number.
 * Names say "Sandbox", and email addresses use the reserved `.invalid` domain.
 */
import type { BilingualText } from './codes/code-list.js';
import { createSyntheticIdentifiers, isSyntheticPartitaIva } from './identifiers.js';
import { companyFiscalProfileSchema, forfettarioSettings, WITHHOLDING_CAUSALE_DEFAULT, type CompanyFiscalProfile, type CompanyFiscalProfileInput } from './profile.js';

export const developerPresetIds = ['forfettario_professional', 'forfettario_trader', 'srl', 'rf01_professional'] as const;
export type DeveloperPresetId = (typeof developerPresetIds)[number];

export interface DeveloperPreset {
  readonly id: DeveloperPresetId;
  readonly label: BilingualText;
  readonly description: BilingualText;
}

export const developerPresets: readonly DeveloperPreset[] = Object.freeze([
  { id: 'forfettario_professional', label: { it: 'Forfettario professionista', en: 'Flat-rate professional' }, description: { it: 'RF19, attività professionale, Gestione separata con rivalsa INPS 4%, bollo addebitato al cliente.', en: 'RF19, professional activity, Gestione separata with the 4% INPS recharge, stamp duty charged to the customer.' } },
  { id: 'forfettario_trader', label: { it: 'Forfettario commerciante', en: 'Flat-rate trader' }, description: { it: 'RF19, attività d\'impresa, gestione artigiani e commercianti, nessuna rivalsa.', en: 'RF19, business activity, artigiani e commercianti scheme, no recharge.' } },
  { id: 'srl', label: { it: 'SRL', en: 'Limited company (SRL)' }, description: { it: 'RF01, IVA 22%, dati REA e PEC.', en: 'RF01, 22% VAT, REA details and PEC.' } },
  { id: 'rf01_professional', label: { it: 'Professionista in regime ordinario', en: 'Professional, standard regime' }, description: { it: 'RF01, IVA 22%, cassa TC04 al 4%, ritenuta d\'acconto RT01 al 20%.', en: 'RF01, 22% VAT, TC04 cassa at 4%, RT01 withholding at 20%.' } },
].map(preset => Object.freeze(preset)) as DeveloperPreset[]);

const SEAT = { street: 'Via di Prova', street_number: '1', postal_code: '00100', city: 'Roma', province: 'RM', country: 'IT' } as const;
const email = (id: DeveloperPresetId, seed: number) => `${id.replace(/_/g, '-')}-${seed}@sandbox.invalid`;

function presetInput(id: DeveloperPresetId, seed: number): CompanyFiscalProfileInput {
  const ids = createSyntheticIdentifiers(seed * 16 + developerPresetIds.indexOf(id) + 1);
  const vat_number = ids.partitaIva();
  const bank_accounts = [{ iban: ids.iban(), label: 'Conto sandbox', default: true }];
  switch (id) {
    case 'forfettario_professional':
      return {
        segment: 'forfettario', legal_form: 'individual', tax_regime: 'RF19', activity_kind: 'professional',
        identity: { vat_number, tax_code: ids.codiceFiscale({ sex: 'F', birth_date: '1990-04-12' }), country: 'IT', name: { first_name: 'Sandbox', last_name: 'Professionista Forfettario' } },
        seat: SEAT, contacts: { email: email(id, seed) }, bank_accounts,
        social_security: { scheme: 'gestione_separata' },
        forfettario: forfettarioSettings({ inps_recharge: { enabled: true, rate: '4.00' } }).settings,
      };
    case 'forfettario_trader':
      return {
        segment: 'forfettario', legal_form: 'individual', tax_regime: 'RF19', activity_kind: 'business',
        identity: { vat_number, tax_code: ids.codiceFiscale({ sex: 'M', birth_date: '1985-09-03' }), country: 'IT', name: { first_name: 'Sandbox', last_name: 'Commerciante Forfettario' } },
        seat: SEAT, contacts: { email: email(id, seed) }, bank_accounts,
        social_security: { scheme: 'artigiani_commercianti' },
        forfettario: forfettarioSettings().settings,
      };
    case 'srl':
      return {
        segment: 'societa', legal_form: 'srl', tax_regime: 'RF01', activity_kind: 'business',
        identity: { vat_number, tax_code: vat_number, country: 'IT', name: { denomination: 'Sandbox Esempio SRL' } },
        seat: SEAT,
        rea: { office: 'RM', number: `SBX${vat_number.slice(0, 7)}`, share_capital: '10000.00', sole_shareholder: 'SM', liquidation_status: 'LN' },
        contacts: { email: email(id, seed), pec: `${email(id, seed).split('@')[0]}@pec.sandbox.invalid` }, bank_accounts,
        ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I' },
      };
    case 'rf01_professional':
      return {
        segment: 'ordinario', legal_form: 'individual', tax_regime: 'RF01', activity_kind: 'professional',
        identity: { vat_number, tax_code: ids.codiceFiscale({ sex: 'M', birth_date: '1980-01-20' }), country: 'IT', name: { first_name: 'Sandbox', last_name: 'Professionista Ordinario' } },
        seat: SEAT, contacts: { email: email(id, seed) }, bank_accounts,
        social_security: { scheme: 'cassa', cassa: 'TC04' },
        ordinario: {
          vat_default_rate: '22.00', esigibilita_default: 'I',
          withholding: { type: 'RT01', rate: '20.00', causale: WITHHOLDING_CAUSALE_DEFAULT },
          cassa: { type: 'TC04', rate: '4.00', withholding_on_cassa: false },
        },
      };
  }
}

/**
 * The fiscal profile of a developer preset, validated. The same `seed` always gives the same
 * synthetic identity; different presets never share a Partita IVA for one seed.
 */
export function createPresetProfile(id: DeveloperPresetId, options: { seed?: number } = {}): CompanyFiscalProfile {
  const seed = options.seed ?? 1;
  if (!Number.isSafeInteger(seed) || seed < 1) throw new RangeError('The preset seed must be a positive integer');
  if (!developerPresetIds.includes(id)) throw new RangeError(`Unknown developer preset: ${String(id)}`);
  return companyFiscalProfileSchema.parse(presetInput(id, seed));
}

/** True when the profile's Partita IVA is a synthetic one (a sandbox identity). */
export function isSyntheticProfile(profile: Pick<CompanyFiscalProfile, 'identity'>): boolean {
  return isSyntheticPartitaIva(profile.identity.vat_number);
}

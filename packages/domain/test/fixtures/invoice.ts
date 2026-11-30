/** Synthetic fixtures for the invoice engine tests: sandbox profiles, synthetic customers (no real data). */
import {
  companyFiscalProfileSchema, createPresetProfile, createSyntheticIdentifiers, partySchema, rulePackFor,
  type CompanyFiscalProfile, type DeriveContext, type ForfettarioSettings, type PartyInput,
} from '../../src/index.js';

export const TODAY = '2026-12-01' as const;
const ids = createSyntheticIdentifiers(9001);
export const CUSTOMER_VAT = ids.partitaIva();
export const PATIENT_TAX_CODE = ids.codiceFiscale({ sex: 'F', birth_date: '1991-03-07' });
const ADDRESS = { street: 'Via di Prova', street_number: '2', postal_code: '20121', city: 'Milano', province: 'MI' } as const;

export const business = (extra: Partial<PartyInput> = {}) => partySchema.parse({ type: 'it_business', name: 'Cliente Sandbox SRL', vat_number: CUSTOMER_VAT, address: ADDRESS, delivery: { recipient_code: 'RC00000' }, ...extra });
export const individual = () => partySchema.parse({ type: 'it_individual', first_name: 'Paziente', last_name: 'Sandbox', tax_code: PATIENT_TAX_CODE, address: ADDRESS });
export const foreignBusiness = (country = 'DE') => partySchema.parse({ type: 'foreign_business', name: 'Sandbox GmbH', country, tax_id: '123456789', address: { street: 'Teststrasse', street_number: '1', postal_code: '10115', city: 'Berlin', country } });
export const foreignConsumer = (tax_id?: string) => partySchema.parse({ type: 'foreign_individual', first_name: 'Jane', last_name: 'Sandbox', country: 'DE', ...(tax_id ? { tax_id } : {}), address: { street: 'Teststrasse', street_number: '1', postal_code: '10115', city: 'Berlin', country: 'DE' } });

/** A forfettario professional in Gestione separata with the 4% INPS recharge (the owner's journey, plan §7). */
export function forfettarioProfessional(settings: Partial<ForfettarioSettings> = {}, extra: Partial<CompanyFiscalProfile> = {}): CompanyFiscalProfile {
  const base = createPresetProfile('forfettario_professional');
  return companyFiscalProfileSchema.parse({ ...base, ...extra, forfettario: { ...base.forfettario!, ...settings } });
}
export const forfettarioTrader = () => createPresetProfile('forfettario_trader');
export const srl = () => createPresetProfile('srl');

export function context(profile: CompanyFiscalProfile, extra: Partial<DeriveContext> = {}): DeriveContext {
  return { profile, customer: business(), rules: rulePackFor(extra.today ?? TODAY), today: TODAY, ...extra };
}

export const fee = (unit_price: string, extra: Record<string, unknown> = {}) => ({ description: 'Sviluppo applicazione web', unit_price, ...extra });
export const invoice = (lines: unknown[], extra: Record<string, unknown> = {}) => ({ customer: 'cus_01SANDBOX', date: TODAY, lines, ...extra });

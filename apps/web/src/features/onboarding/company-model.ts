/** Ordinary Italian limited companies. Keep registration choices out of the individual RF19 form. */
import { validateCodiceFiscale, validateIban } from '@openfatture/domain/identifiers';
import { parseLocalizedDecimal } from '@openfatture/domain/money';
import { FATTURAPA_TEXT_FIELDS } from '@openfatture/domain/sanitize';
import type { Locale, MessageKey } from '@/i18n';
import { contactErrors, italianVat, paymentErrors, textError, type CompanyCreateRequest, type ContactAnswers, type PaymentAnswers } from './draft';
import { contactPatch, type FiscalProfile } from './profile-model';

export const VAT_RATES = ['22.00', '10.00', '5.00', '4.00'] as const;
export const SPECIAL_REGIMES = ['RF11', 'RF18'] as const;
export type SpecialRegime = typeof SPECIAL_REGIMES[number];
type Form = 'srl' | 'srls';
type Company = Extract<CompanyCreateRequest, { profile: unknown }>;
type Ordinary = NonNullable<Company['profile']['ordinario']>;
export type CompanyAnswers = ContactAnswers & PaymentAnswers & {
  legal_form: Form; denomination: string; pec: string;
  office: string; number: string; share_capital: string; capitalLocale: Locale;
  sole_shareholder: '' | 'SU' | 'SM'; liquidation_status: '' | 'LS' | 'LN';
  vat_default_rate: Ordinary['vat_default_rate']; esigibilita_default: 'I' | 'D';
  stamp_duty_policy: 'charge_customer' | 'absorb';
  RF11: 'yes' | 'no'; RF18: 'yes' | 'no';
};
export type CompanyField = Exclude<keyof CompanyAnswers, 'capitalLocale'>;
const registration = ['legal_form', 'denomination', 'vat_number', 'tax_code', 'street', 'street_number', 'postal_code', 'city', 'province', 'email', 'pec', 'office', 'number', 'share_capital', 'sole_shareholder', 'liquidation_status'] as const;
const billing = ['vat_default_rate', 'esigibilita_default', 'stamp_duty_policy', 'RF11', 'RF18', 'next_invoice_number', 'iban'] as const;
export const companyFields = [...registration, ...billing];
export const stepFor = (key: CompanyField) => registration.some(field => key === field) ? 'company' : 'billing';
export const isCompany = (profile: FiscalProfile) => profile.segment === 'societa' && ['srl', 'srls'].includes(profile.legal_form)
  && profile.tax_regime === 'RF01' && profile.activity_kind === 'business';

const empty = (email: string): CompanyAnswers => ({
  legal_form: 'srl', denomination: '', vat_number: '', tax_code: '', street: '', street_number: '', postal_code: '', city: '', province: '', email, pec: '',
  office: '', number: '', share_capital: '', capitalLocale: 'it', sole_shareholder: '', liquidation_status: '',
  vat_default_rate: '22.00', esigibilita_default: 'I', stamp_duty_policy: 'absorb', RF11: 'no', RF18: 'no', next_invoice_number: '1', iban: '',
});

/** Keep the locale of the amount as typed. A reload in another language cannot reinterpret a thousands separator. */
export function companyDraft(saved: CompanyAnswers | undefined, email = ''): CompanyAnswers {
  const values = empty(email);
  if (!saved || !Object.keys(values).every(key => typeof saved[key as keyof CompanyAnswers] === 'string') ||
    !['srl', 'srls'].includes(saved.legal_form) || !['it', 'en'].includes(saved.capitalLocale) ||
    !['', 'SU', 'SM'].includes(saved.sole_shareholder) || !['', 'LS', 'LN'].includes(saved.liquidation_status) ||
    !VAT_RATES.includes(saved.vat_default_rate) || !['I', 'D'].includes(saved.esigibilita_default) ||
    !['charge_customer', 'absorb'].includes(saved.stamp_duty_policy) || SPECIAL_REGIMES.some(code => !['no', 'yes'].includes(saved[code]))) return values;
  return saved;
}
export function updateCompany(answers: CompanyAnswers, field: CompanyField, value: string, locale: Locale): CompanyAnswers {
  return { ...answers, [field]: value, ...(field === 'share_capital' ? { capitalLocale: locale } : {}) };
}
export function companyAnswers(profile: FiscalProfile): CompanyAnswers {
  const { identity, seat, contacts, rea, ordinario, bank_accounts } = profile;
  const regimes = ordinario?.additional_tax_regimes ?? [];
  return {
    ...empty(contacts.email), legal_form: profile.legal_form === 'srls' ? 'srls' : 'srl',
    denomination: identity.name.denomination ?? '', vat_number: identity.vat_number, tax_code: identity.tax_code,
    street: seat.street, street_number: seat.street_number ?? '', postal_code: seat.postal_code, city: seat.city, province: seat.province,
    pec: contacts.pec ?? '', office: rea?.office ?? '', number: rea?.number ?? '', share_capital: rea?.share_capital ?? '',
    sole_shareholder: rea?.sole_shareholder ?? '', liquidation_status: rea?.liquidation_status ?? '',
    vat_default_rate: ordinario?.vat_default_rate ?? '22.00', esigibilita_default: ordinario?.esigibilita_default ?? 'I',
    stamp_duty_policy: ordinario?.stamp_duty_policy ?? 'absorb',
    RF11: regimes.includes('RF11') ? 'yes' : 'no', RF18: regimes.includes('RF18') ? 'yes' : 'no',
    iban: (bank_accounts.find(account => account.default) ?? bank_accounts[0])?.iban ?? '',
  };
}

export function capital(answers: CompanyAnswers) {
  const amount = parseLocalizedDecimal(answers.share_capital, 'amount', answers.capitalLocale);
  return amount.ok && !amount.value.startsWith('-') ? amount.value : undefined;
}
// Same ASCII EmailType as the API's pecSchema, without loading the complete party schema in the browser.
const atom = "[!#-'*+/-9=?A-Z^-~-]+";
const PEC = new RegExp(`^${atom}(?:\\.${atom})*@${atom}(?:\\.${atom})+$`);
type Errors = Partial<Record<CompanyField, MessageKey>>;
export function registrationErrors(a: CompanyAnswers, original?: FiscalProfile): Errors {
  const errors: Errors = contactErrors(a, false);
  const name = a.denomination.trim();
  const issue = name ? textError(name, FATTURAPA_TEXT_FIELDS.denominazione) : 'onboarding.f.errors.required';
  if (issue) errors.denomination = issue;
  const pec = a.pec.trim();
  if (pec.length > 256 || !PEC.test(pec) || /^sdi\d\d@pec\.fatturapa\.it$/i.test(pec)) errors.pec = 'srl.errors.pec';
  if (!/^[A-Za-z]{2}$/.test(a.office.trim())) errors.office = 'onboarding.f.errors.province';
  if (!/^[\x20-\x7e]{1,20}$/.test(a.number.trim())) errors.number = 'srl.errors.number';
  if (!(original && !original.rea?.share_capital && !a.share_capital) && !capital(a)) errors.share_capital = 'srl.errors.capital';
  if ((!original || original.rea?.sole_shareholder) && !a.sole_shareholder) errors.sole_shareholder = 'onboarding.f.errors.choose';
  if (!a.liquidation_status) errors.liquidation_status = 'onboarding.f.errors.choose';
  return errors;
}
export const companyResume = (answers: CompanyAnswers) => Object.keys(registrationErrors(answers)).length ? 'company' : Object.keys(paymentErrors(answers)).length ? 'billing' : 'review';
export const enabledRegimes = (a: CompanyAnswers) => SPECIAL_REGIMES.filter(code => a[code] === 'yes');

function registrationOf(a: CompanyAnswers) {
  return {
    office: a.office.trim().toUpperCase(), number: a.number.trim(), share_capital: capital(a),
    sole_shareholder: a.sole_shareholder || undefined, liquidation_status: a.liquidation_status || undefined,
  };
}
export function companyRequest(a: CompanyAnswers, account?: string): Company {
  const rea = registrationOf(a);
  if (!rea.liquidation_status || !rea.sole_shareholder || !rea.share_capital) throw new Error('incomplete_registration');
  const regimes = enabledRegimes(a);
  return {
    ...(account ? { account } : {}), next_invoice_number: Number(a.next_invoice_number),
    profile: {
      segment: 'societa', legal_form: a.legal_form, tax_regime: 'RF01', activity_kind: 'business',
      identity: { vat_number: italianVat(a.vat_number), tax_code: validateCodiceFiscale(a.tax_code).normalized, name: { denomination: a.denomination.trim() } },
      seat: { street: a.street.trim(), ...(a.street_number.trim() ? { street_number: a.street_number.trim() } : {}), postal_code: a.postal_code.trim(), city: a.city.trim(), province: a.province.trim().toUpperCase() },
      contacts: { email: a.email.trim(), pec: a.pec.trim() },
      rea: { ...rea, liquidation_status: rea.liquidation_status },
      ordinario: {
        vat_default_rate: a.vat_default_rate, esigibilita_default: a.esigibilita_default, stamp_duty_policy: a.stamp_duty_policy,
        ...(regimes.length ? { additional_tax_regimes: regimes } : {}),
      },
      bank_accounts: a.iban.trim() ? [{ iban: validateIban(a.iban).normalized, default: true }] : [],
    },
  };
}

/** A merge patch never replaces the profile, bank collection or hidden accountant settings. */
export function companyPatch(profile: FiscalProfile, a: CompanyAnswers) {
  const patch = contactPatch(profile, a);
  const old = companyAnswers(profile);
  if (old.pec !== a.pec.trim()) patch.contacts = { ...patch.contacts as object, pec: a.pec.trim() };
  const rea = registrationOf(a);
  const changed = Object.entries(rea).filter(([field, value]) => value !== (profile.rea?.[field as keyof typeof rea]));
  if (changed.length) patch.rea = Object.fromEntries(changed);
  const settings: Partial<Ordinary> = {};
  if (old.vat_default_rate !== a.vat_default_rate) settings.vat_default_rate = a.vat_default_rate;
  if (old.esigibilita_default !== a.esigibilita_default) settings.esigibilita_default = a.esigibilita_default;
  if (old.stamp_duty_policy !== a.stamp_duty_policy) settings.stamp_duty_policy = a.stamp_duty_policy;
  if (SPECIAL_REGIMES.some(code => old[code] !== a[code])) settings.additional_tax_regimes = enabledRegimes(a);
  if (Object.keys(settings).length) patch.ordinario = settings;
  return patch;
}

const pointers: Record<string, CompanyField> = {
  identity: 'vat_number', name: 'denomination', rea: 'office', bank_accounts: 'iban', additional_tax_regimes: 'RF11',
};
export function companyFieldOf(pointer?: string): CompanyField | undefined {
  const key = pointer?.split('/').reverse().find(field => !!field && !/^\d+$/.test(field));
  if (key && Object.hasOwn(pointers, key)) return pointers[key];
  return companyFields.find(field => field === key);
}

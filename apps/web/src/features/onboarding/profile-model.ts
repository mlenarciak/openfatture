import type { components } from '@/api/v1-schema';
import { validateIban } from '@openfatture/domain/identifiers';
import { cassaRate, cassaRateApplies, emptyAnswers, rechargeApplies, type ContactAnswers, type PathFAnswers, type PaymentAnswers } from './draft';

export type FiscalProfile = components['schemas']['FiscalProfile']['profile'];

export function profileAnswers(profile: FiscalProfile): PathFAnswers {
  const { identity, seat, contacts, social_security, forfettario, health_professional, bank_accounts } = profile;
  return {
    ...emptyAnswers(contacts.email),
    vat_number: identity.vat_number, tax_code: identity.tax_code, first_name: identity.name.first_name ?? '', last_name: identity.name.last_name ?? '',
    street: seat.street, street_number: seat.street_number ?? '', postal_code: seat.postal_code, city: seat.city, province: seat.province,
    activity_kind: profile.activity_kind, scheme: social_security?.scheme ?? 'unknown', cassa: social_security?.cassa ?? '',
    cassa_rate: forfettario?.cassa?.rate ?? '', health_professional: health_professional === undefined ? '' : health_professional ? 'yes' : 'no',
    inps_recharge: forfettario?.inps_recharge.enabled ? 'yes' : 'no', stamp_duty_policy: forfettario?.stamp_duty_policy ?? 'charge_customer',
    iban: (bank_accounts.find(account => account.default) ?? bank_accounts[0])?.iban ?? '',
  };
}

/** A single input cannot safely replace a collection or a named bank account with additional routing data. */
export const bankLocked = ({ bank_accounts: accounts }: FiscalProfile) => accounts.length > 1 || accounts.some(account => account.bic !== undefined || account.label !== undefined);

export function contactPatch(profile: FiscalProfile, a: ContactAnswers & PaymentAnswers) {
  const old = profileAnswers(profile);
  const patch: components['schemas']['FiscalProfilePatchRequest'] = {};
  const seat = {
    street: a.street.trim(), street_number: a.street_number.trim(), postal_code: a.postal_code.trim(), city: a.city.trim(), province: a.province.trim().toUpperCase(),
  };
  const changedSeat = Object.entries(seat).filter(([key, value]) => value !== old[key as keyof typeof seat]);
  if (changedSeat.length) patch.seat = Object.fromEntries(changedSeat.map(([key, value]) => [key, value || null]));
  if (old.email !== a.email.trim()) patch.contacts = { email: a.email.trim() };
  const iban = a.iban.trim() ? validateIban(a.iban).normalized : '';
  if (iban !== old.iban && !bankLocked(profile)) patch.bank_accounts = iban ? [{ iban, default: true }] : [];
  return patch;
}

/** Merge only editable settings. No identity, counter, accountant choices or cockpit values are sent back. */
export function profilePatch(profile: FiscalProfile, a: PathFAnswers) {
  const old = profileAnswers(profile);
  const patch = contactPatch(profile, a);
  if (old.activity_kind !== a.activity_kind) patch.activity_kind = a.activity_kind;
  if (old.scheme !== a.scheme || old.cassa !== a.cassa) patch.social_security = { scheme: a.scheme, cassa: a.scheme === 'cassa' ? a.cassa : null };
  // An existing health declaration survives a change of pension fund until explicitly answered again.
  if (a.health_professional && a.health_professional !== old.health_professional) patch.health_professional = a.health_professional === 'yes';
  const settings: Record<string, unknown> = {};
  const enabled = rechargeApplies(a) && a.inps_recharge === 'yes';
  if ((old.inps_recharge === 'yes') !== enabled) settings.inps_recharge = { enabled };
  if (old.stamp_duty_policy !== a.stamp_duty_policy) settings.stamp_duty_policy = a.stamp_duty_policy;
  const rate = cassaRateApplies(a) && cassaRate(a.cassa_rate);
  if (rate ? rate !== old.cassa_rate || a.cassa !== old.cassa : old.cassa_rate) settings.cassa = rate ? { type: a.cassa, rate } : null;
  if (Object.keys(settings).length) patch.forfettario = settings;
  return patch;
}

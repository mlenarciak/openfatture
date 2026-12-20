/**
 * The onboarding answers and what they become (plan §2.1.2, PR-30).
 *
 * - The answers stay in this tab's sessionStorage until the company exists, so a reload loses none (the plan's
 *   server-side draft is not needed for that: PR-30 "Deviations"). They belong to one user: another user signing in
 *   in the same tab starts empty, and sign-out removes them (auth.ts).
 * - The checks are the server's, run early: the partita IVA and codice fiscale checksums and the IBAN come from
 *   `@openfatture/domain` (the same functions the API's schemas use); lengths and formats follow the FatturaPA fields
 *   the API validates (`POST /v1/companies`), which stays the authority and answers with pointers this module maps
 *   back to the fields.
 */
import { validateCodiceFiscale, validateIban, validatePartitaIva } from '@openfatture/domain/identifiers';
import { FATTURAPA_TEXT_FIELDS, sanitizeText, type TextFieldSpec } from '@openfatture/domain/sanitize';
import type { components } from '@/api/v1-schema';
import { ONBOARDING_DRAFT_KEY } from '@/auth';
import type { MessageKey } from '@/i18n';
import type { CompanyAnswers } from './company-model';

export type CompanyCreateRequest = components['schemas']['CompanyCreateRequest'];
export type Scheme = 'gestione_separata' | 'cassa' | 'artigiani_commercianti' | 'unknown';
export type YesNo = '' | 'yes' | 'no';

/** Path F, Screen 1 "Identità fiscale" and Screen 2 "Come fatturi": every value as typed. */
export interface PathFAnswers {
  vat_number: string; tax_code: string; first_name: string; last_name: string;
  street: string; street_number: string; postal_code: string; city: string; province: string;
  activity_kind: '' | 'professional' | 'business'; email: string;
  scheme: '' | Scheme; cassa: string; cassa_rate: string; health_professional: YesNo; inps_recharge: YesNo;
  stamp_duty_policy: 'charge_customer' | 'absorb'; next_invoice_number: string; iban: string;
}
export type PathFField = keyof PathFAnswers;
export const IDENTITY_FIELDS = ['vat_number', 'tax_code', 'first_name', 'last_name', 'street', 'street_number', 'postal_code', 'city', 'province', 'activity_kind', 'email'] as const satisfies readonly PathFField[];
export const INVOICING_FIELDS = ['scheme', 'cassa', 'cassa_rate', 'health_professional', 'inps_recharge', 'stamp_duty_policy', 'next_invoice_number', 'iban'] as const satisfies readonly PathFField[];

/** Developer presets (`packages/domain/src/presets.ts` `developerPresetIds`). */
export const PRESETS = ['forfettario_professional', 'forfettario_trader', 'srl', 'rf01_professional'] as const;
export type Preset = (typeof PRESETS)[number];

export interface Draft {
  /** The user the answers belong to (`GET /v1/me` `user.subject`). */
  subject: string;
  f: PathFAnswers;
  /** Company details never prefill the individual's form, or vice versa. */
  s?: CompanyAnswers;
  last?: 'F' | 'S';
  /** An explicit choice when the person owns more than one account. */
  account?: string;
  d: { account_name: string; presets: Preset[]; created: Partial<Record<Preset, { id: string; account: string; display_name: string }>> };
  /** The `Idempotency-Key` of the company request and the body it was made for: a retry of the same body replays. */
  idempotency?: { key: string; body: string };
}

export const emptyAnswers = (email = ''): PathFAnswers => ({
  vat_number: '', tax_code: '', first_name: '', last_name: '', street: '', street_number: '', postal_code: '', city: '', province: '',
  activity_kind: '', email, scheme: '', cassa: '', cassa_rate: '', health_professional: '', inps_recharge: 'no',
  // The plan's defaults (§2.1.2 Screen 2): the client bears the stamp duty [U-02]; numbering starts at 1.
  stamp_duty_policy: 'charge_customer', next_invoice_number: '1', iban: '',
});
const emptyDraft = (subject: string, email?: string): Draft => ({ subject, f: emptyAnswers(email), d: { account_name: '', presets: ['forfettario_professional'], created: {} } });

/** The draft of `subject` in this tab, or a new one (pre-filled with the sign-in email). */
export function loadDraft(subject: string, email?: string): Draft {
  try {
    const stored = JSON.parse(sessionStorage.getItem(ONBOARDING_DRAFT_KEY) ?? 'null') as Draft | null;
    if (stored && subject && stored.subject === subject && stored.f && stored.d) {
      const fresh = emptyDraft(subject, email);
      const f = { ...fresh.f, ...stored.f };
      // Ignore damaged drafts (including a stale option no longer available on the form).
      if (!Object.values(f).every(value => typeof value === 'string') ||
        !['', 'professional', 'business'].includes(f.activity_kind) ||
        !['', 'gestione_separata', 'cassa', 'artigiani_commercianti', 'unknown'].includes(f.scheme) ||
        !['charge_customer', 'absorb'].includes(f.stamp_duty_policy) ||
        !['yes', 'no'].includes(f.inps_recharge) || !['', 'yes', 'no'].includes(f.health_professional) ||
        !Array.isArray(stored.d.presets) || !stored.d.presets.every(id => PRESETS.includes(id)) ||
        typeof stored.d.account_name !== 'string' || !stored.d.created) return fresh;
      return { ...stored, f, d: { ...fresh.d, ...stored.d } };
    }
  } catch { /* unreadable or blocked: start again */ }
  return emptyDraft(subject, email);
}
export function saveDraft(draft: Draft) {
  try { sessionStorage.setItem(ONBOARDING_DRAFT_KEY, JSON.stringify(draft)); return true; } catch { return false; }
}
export function clearDraft() {
  try { sessionStorage.removeItem(ONBOARDING_DRAFT_KEY); } catch { /* nothing to remove */ }
}

/** The professional pension funds of health professions (`packages/domain/src/profile.ts` `HEALTH_CASSE`; U-18). */
export const HEALTH_CASSE = ['TC09', 'TC10', 'TC11', 'TC19', 'TC20', 'TC21'] as const;
export const healthCassa = (answers: PathFAnswers) => answers.scheme === 'cassa' && (HEALTH_CASSE as readonly string[]).includes(answers.cassa);
/** The 4% INPS surcharge exists only for professionals in Gestione separata (L. 662/1996 art. 1 c. 212). */
export const rechargeApplies = (answers: PathFAnswers) => answers.scheme === 'gestione_separata' && answers.activity_kind === 'professional';
/** A professional in a cassa charges its contributo integrativo on the invoice (`forfettario.cassa`, rate "da verificare"). */
export const cassaRateApplies = (answers: PathFAnswers) => answers.scheme === 'cassa' && answers.activity_kind === 'professional' && answers.cassa !== '';
/** A different profession or fund must not silently inherit a rate or a health declaration. */
export function withAnswer(current: PathFAnswers, field: PathFField, value: string): PathFAnswers {
  if (current[field] === value) return current;
  const next = { ...current, [field]: value };
  if (field === 'activity_kind' || field === 'scheme' || field === 'cassa') {
    if (field !== 'cassa') next.cassa = '';
    if (field === 'activity_kind') next.scheme = '';
    next.cassa_rate = '';
    next.health_professional = '';
    next.inps_recharge = 'no';
  }
  return next;
}

/** Accept a pasted Italian VAT number with the EU country prefix. */
export const italianVat = (value: string) => value.replace(/\s+/g, '').replace(/^IT(?=\d{11}$)/i, '');
/** "4", "4,5" or "4.00" as the API's percentage ("4.00"); undefined when it is not a rate above zero. */
export function cassaRate(value: string): string | undefined {
  const match = /^(\d{1,2})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  const rate = match ? `${Number(match[1])}.${(match[2] ?? '').padEnd(2, '0')}` : undefined;
  return rate && Number(rate) > 0 ? rate : undefined;
}

const letters = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z]/g, '');
function triplet(text: string, isFirstName: boolean): string {
  const all = letters(text), consonants = all.replace(/[AEIOU]/g, ''), vowels = all.replace(/[^AEIOU]/g, '');
  // DM 23/12/1976: a first name with four or more consonants takes the 1st, 3rd and 4th.
  if (isFirstName && consonants.length >= 4) return consonants[0]! + consonants[2]! + consonants[3]!;
  return `${consonants}${vowels}XXX`.slice(0, 3);
}
/**
 * True when the codice fiscale's first six letters do not follow from the surname and first name (DM 23/12/1976): a
 * warning only, since a second name, a name change or a registry choice can explain it.
 */
export function nameMismatch(answers: PathFAnswers): boolean {
  const check = validateCodiceFiscale(answers.tax_code);
  if (!check.valid || check.kind !== 'person' || !letters(answers.first_name) || !letters(answers.last_name)) return false;
  return check.normalized.slice(0, 6) !== triplet(answers.last_name, false) + triplet(answers.first_name, true);
}

/** The FatturaPA element each text answer fills: the API sanitises it into that element and refuses what does not fit. */
const TEXT_FIELDS: Partial<Record<PathFField, TextFieldSpec>> = {
  first_name: FATTURAPA_TEXT_FIELDS.nome, last_name: FATTURAPA_TEXT_FIELDS.cognome, street: FATTURAPA_TEXT_FIELDS.indirizzo,
  street_number: FATTURAPA_TEXT_FIELDS.numero_civico, city: FATTURAPA_TEXT_FIELDS.comune,
};
type Errors = Partial<Record<PathFField, MessageKey>>;
/** What the domain's sanitiser (the API's) says of a text answer: characters it cannot write, or too long once written. */
export function textError(value: string, spec: TextFieldSpec): MessageKey | undefined {
  const issues = sanitizeText(value, spec).issues.map(issue => issue.code);
  if (issues.includes('text_unmappable') || issues.includes('text_empty')) return 'onboarding.f.errors.characters';
  if (issues.includes('text_too_long')) return spec.max_length === 8 ? 'onboarding.f.errors.tooLong8' : spec.max_length === 80 ? 'srl.errors.longName' : 'onboarding.f.errors.tooLong60';
  return undefined;
}

export type ContactAnswers = Pick<PathFAnswers, 'vat_number' | 'tax_code' | 'street' | 'street_number' | 'postal_code' | 'city' | 'province' | 'email'>;
export function contactErrors(answers: ContactAnswers, person: boolean) {
  const errors: Partial<Record<keyof ContactAnswers, MessageKey>> = {};
  if (!validatePartitaIva(italianVat(answers.vat_number)).valid) errors.vat_number = answers.vat_number.trim() ? 'onboarding.f.errors.vatNumber' : 'onboarding.f.errors.required';
  const taxCode = validateCodiceFiscale(answers.tax_code);
  if (!taxCode.valid) errors.tax_code = answers.tax_code.trim() ? 'onboarding.f.errors.taxCode' : 'onboarding.f.errors.required';
  else if (taxCode.kind !== (person ? 'person' : 'entity')) errors.tax_code = person ? 'onboarding.f.errors.taxCodePerson' : 'srl.errors.taxCode';
  for (const field of ['street', 'street_number', 'city'] as const) {
    if (!answers[field].trim() && field !== 'street_number') errors[field] = 'onboarding.f.errors.required';
    else if (answers[field].trim()) {
      const error = textError(answers[field], TEXT_FIELDS[field]!);
      if (error) errors[field] = error;
    }
  }
  if (!/^\d{5}$/.test(answers.postal_code.trim())) errors.postal_code = 'onboarding.f.errors.postalCode';
  if (!/^[A-Za-z]{2}$/.test(answers.province.trim())) errors.province = 'onboarding.f.errors.province';
  const email = answers.email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length < 7 || email.length > 256) errors.email = 'onboarding.f.errors.email';
  return errors;
}

/** Screen 1's problems, by field: what the API would refuse, so the user fixes it here. */
export function identityErrors(answers: PathFAnswers): Errors {
  const errors: Errors = contactErrors(answers, true);
  for (const field of ['first_name', 'last_name'] as const) {
    const error = answers[field].trim() ? textError(answers[field], TEXT_FIELDS[field]!) : 'onboarding.f.errors.required';
    if (error) errors[field] = error;
  }
  if (!answers.activity_kind) errors.activity_kind = 'onboarding.f.errors.choose';
  return errors;
}

export type PaymentAnswers = Pick<PathFAnswers, 'iban' | 'next_invoice_number'>;
export function paymentErrors(answers: PaymentAnswers) {
  const errors: Partial<Record<keyof PaymentAnswers, MessageKey>> = {};
  if (!/^\d{1,9}$/.test(answers.next_invoice_number.trim()) || Number(answers.next_invoice_number) < 1) errors.next_invoice_number = 'onboarding.f.errors.nextNumber';
  if (answers.iban.trim() && !validateIban(answers.iban).valid) errors.iban = 'onboarding.f.errors.iban';
  return errors;
}

/** Screen 2's problems, by field. */
export function invoicingErrors(answers: PathFAnswers): Errors {
  const errors: Errors = paymentErrors(answers);
  if (!answers.scheme) errors.scheme = 'onboarding.f.errors.choose';
  if (answers.scheme === 'cassa' && !answers.cassa) errors.cassa = 'onboarding.f.errors.choose';
  if (cassaRateApplies(answers) && answers.cassa_rate.trim() && !cassaRate(answers.cassa_rate)) errors.cassa_rate = 'onboarding.f.errors.cassaRate';
  if (healthCassa(answers) && !answers.health_professional) errors.health_professional = 'onboarding.f.errors.choose';
  return errors;
}

/** The register items ([U], plan §3.9) behind this profile's defaults: shown as choices to confirm, never as settled law. */
export function uncertain(answers: PathFAnswers) {
  const recharge = rechargeApplies(answers) && answers.inps_recharge === 'yes';
  const cassa = cassaRateApplies(answers) && cassaRate(answers.cassa_rate) !== undefined;
  const charged = answers.stamp_duty_policy === 'charge_customer';
  return [
    ...(charged ? ['u02'] as const : ['u03'] as const),
    ...(recharge || cassa ? ['u04'] as const : []),
    ...(recharge ? ['u06'] as const : []),
    ...(cassa ? ['u07'] as const : []),
    ...((recharge || cassa) && charged ? ['u19'] as const : []),
    ...(healthCassa(answers) ? ['u18'] as const : []),
    ...(answers.activity_kind === 'professional' ? ['u05', 'u20'] as const : []),
    ...(answers.activity_kind === 'business' ? ['u23'] as const : []),
    'u01' as const,
  ];
}

/** The `POST /v1/companies` body of Path F: a forfettario (RF19), natural person, with the answers as given. */
export function pathFRequest(answers: PathFAnswers, account?: string): CompanyCreateRequest {
  const text = (value: string) => value.trim();
  const professional = answers.activity_kind === 'professional';
  return {
    profile: {
      segment: 'forfettario', legal_form: 'individual', tax_regime: 'RF19', activity_kind: professional ? 'professional' : 'business',
      identity: { vat_number: italianVat(answers.vat_number), tax_code: validateCodiceFiscale(answers.tax_code).normalized, name: { first_name: text(answers.first_name), last_name: text(answers.last_name) } },
      seat: { street: text(answers.street), ...(text(answers.street_number) ? { street_number: text(answers.street_number) } : {}), postal_code: text(answers.postal_code), city: text(answers.city), province: text(answers.province).toUpperCase() },
      contacts: { email: text(answers.email) },
      bank_accounts: text(answers.iban) ? [{ iban: validateIban(answers.iban).normalized, default: true }] : [],
      social_security: answers.scheme === 'cassa' ? { scheme: 'cassa', cassa: answers.cassa as never } : { scheme: answers.scheme || 'unknown' },
      forfettario: {
        inps_recharge: { enabled: rechargeApplies(answers) && answers.inps_recharge === 'yes' }, stamp_duty_policy: answers.stamp_duty_policy,
        ...(cassaRateApplies(answers) && cassaRate(answers.cassa_rate) ? { cassa: { type: answers.cassa as never, rate: cassaRate(answers.cassa_rate)! } } : {}),
      },
      ...(healthCassa(answers) ? { health_professional: answers.health_professional === 'yes' } : {}),
    },
    next_invoice_number: Number(answers.next_invoice_number),
    ...(account ? { account } : {}),
  };
}

/** The key for `body`: the stored one when the body is the same (a retry replays), a new one otherwise. */
export function idempotencyKey(draft: Draft, body: unknown): { draft: Draft; key: string } {
  const text = JSON.stringify(body);
  if (draft.idempotency?.body === text) return { draft, key: draft.idempotency.key };
  const key = crypto.randomUUID();
  return { draft: { ...draft, idempotency: { key, body: text } }, key };
}

export const POINTERS: Readonly<Record<string, PathFField>> = {
  '/profile/identity/vat_number': 'vat_number', '/profile/identity/tax_code': 'tax_code',
  '/profile/identity/name/first_name': 'first_name', '/profile/identity/name/last_name': 'last_name', '/profile/identity/name': 'last_name',
  '/profile/seat/street': 'street', '/profile/seat/street_number': 'street_number', '/profile/seat/postal_code': 'postal_code',
  '/profile/seat/city': 'city', '/profile/seat/province': 'province', '/profile/activity_kind': 'activity_kind', '/profile/contacts/email': 'email',
  '/profile/social_security': 'scheme', '/profile/social_security/scheme': 'scheme', '/profile/social_security/cassa': 'cassa',
  '/profile/health_professional': 'health_professional', '/profile/forfettario/inps_recharge/enabled': 'inps_recharge',
  '/profile/forfettario/stamp_duty_policy': 'stamp_duty_policy', '/profile/forfettario/cassa': 'cassa_rate', '/profile/forfettario/cassa/rate': 'cassa_rate', '/profile/forfettario/cassa/type': 'cassa', '/profile/bank_accounts/0/iban': 'iban', '/profile/bank_accounts': 'iban',
  '/next_invoice_number': 'next_invoice_number',
};
/** The field a problem item's JSON pointer names, if it is one the user typed. */
export const fieldOf = (pointer: string | undefined): PathFField | undefined => (pointer ? POINTERS[pointer] : undefined);
export const screenOf = (field: PathFField): 'identity' | 'invoicing' => (IDENTITY_FIELDS as readonly string[]).includes(field) ? 'identity' : 'invoicing';

/** The next useful screen, independent of the last URL (a bookmark can outlive the draft). */
export function resumeAt(answers: PathFAnswers): 'identity' | 'invoicing' | 'summary' {
  if (Object.keys(identityErrors(answers)).length) return 'identity';
  return Object.keys(invoicingErrors(answers)).length ? 'invoicing' : 'summary';
}

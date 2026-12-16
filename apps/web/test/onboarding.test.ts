import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codiceFiscaleCheckCharacter, companyFiscalProfileRequestSchema, createSyntheticIdentifiers, developerPresetIds, forfettarioSettings, HEALTH_CASSE as DOMAIN_HEALTH_CASSE } from '@openfatture/domain';
import {
  cassaRate, emptyAnswers, fieldOf, HEALTH_CASSE, idempotencyKey, IDENTITY_FIELDS, identityErrors, invoicingErrors, INVOICING_FIELDS, loadDraft, nameMismatch,
  pathFRequest, POINTERS, PRESETS, resumeAt, saveDraft, screenOf, uncertain, withAnswer, type PathFAnswers,
} from '../src/features/onboarding/draft';
import { bankLocked, profileAnswers, profilePatch, type FiscalProfile } from '../src/features/onboarding/profile-model';

class MemoryStorage {
  #items = new Map<string, string>();
  getItem(key: string) { return this.#items.get(key) ?? null; }
  setItem(key: string, value: string) { this.#items.set(key, String(value)); }
  removeItem(key: string) { this.#items.delete(key); }
  get keys() { return [...this.#items.keys()]; }
}
let storage: MemoryStorage;
beforeEach(() => { storage = new MemoryStorage(); vi.stubGlobal('sessionStorage', storage); });
afterEach(() => { vi.unstubAllGlobals(); });

/**
 * A synthetic forfettario: the partita IVA of createSyntheticIdentifiers, and a codice fiscale with the synthetic surname
 * code XXX (no real surname gives it; the made-up surname "Xx" does) whose name letters follow from "Mario".
 */
const syntheticCf = (name: string) => { const first15 = `XXX${name}80A01H501`; return first15 + codiceFiscaleCheckCharacter(first15); };
function answers(change: Partial<PathFAnswers> = {}): PathFAnswers {
  const ids = createSyntheticIdentifiers(30);
  return {
    ...emptyAnswers('persona@example.invalid'),
    vat_number: ids.partitaIva(), tax_code: syntheticCf('MRA'), first_name: 'Mario', last_name: 'Xx',
    street: 'Via di Prova', street_number: '1', postal_code: '00100', city: 'Roma', province: 'rm', activity_kind: 'professional',
    scheme: 'gestione_separata', inps_recharge: 'no', next_invoice_number: '1',
    ...change,
  };
}

describe('Path F answers (plan §2.1.2)', () => {
  it('only patches changed test settings, clearing removed members without overwriting bank metadata', () => {
    const profile = pathFRequest(answers({ inps_recharge: 'yes' })).profile as FiscalProfile;
    const initial = profileAnswers(profile);
    expect(profilePatch(profile, initial)).toEqual({});
    const edited = { ...initial, street_number: '', stamp_duty_policy: 'absorb' as const, iban: 'IT60 X054 2811 1010 0000 0123 456', health_professional: 'yes' as const };
    expect(profilePatch(profile, edited)).toEqual({
      seat: { street_number: null }, forfettario: { stamp_duty_policy: 'absorb' }, health_professional: true,
      bank_accounts: [{ default: true, iban: 'IT60X0542811101000000123456' }],
    });
    const named = { ...profile, bank_accounts: [{ default: true, iban: 'IT60X0542811101000000123456', label: 'Test' }] };
    expect(bankLocked(named)).toBe(true);
    expect(profilePatch(named, initial)).toEqual({});
    const cassa = pathFRequest(answers({ scheme: 'cassa', cassa: 'TC04', cassa_rate: '4' })).profile as FiscalProfile;
    const switchScheme = withAnswer(profileAnswers(cassa), 'scheme', 'gestione_separata');
    expect(profilePatch(cassa, switchScheme)).toEqual({
      social_security: { scheme: 'gestione_separata', cassa: null }, forfettario: { cassa: null },
    });
    expect(profilePatch(profile, withAnswer(initial, 'scheme', 'unknown'))).toMatchObject({ forfettario: { inps_recharge: { enabled: false } } });
  });

  it('resumes at the first incomplete step and normalizes a pasted IT number in the actual request', () => {
    const form = answers();
    const pasted = { ...form, vat_number: `IT ${form.vat_number.slice(0, 5)} ${form.vat_number.slice(5)}` };
    expect(resumeAt(emptyAnswers())).toBe('identity');
    expect(resumeAt({ ...pasted, scheme: '' })).toBe('invoicing');
    expect(resumeAt(pasted)).toBe('summary');
    expect(pathFRequest(pasted)).toEqual(pathFRequest(form));
  });

  it('never applies an old rate or health declaration to a different professional fund', () => {
    const health = answers({ scheme: 'cassa', cassa: 'TC09', cassa_rate: '4', health_professional: 'yes' });
    expect(withAnswer(health, 'cassa', 'TC09')).toEqual(health);
    const change = withAnswer(health, 'cassa', 'TC10');
    expect(change).toMatchObject({ cassa_rate: '', health_professional: '' });
    expect(resumeAt(change)).toBe('invoicing');
    expect(withAnswer(health, 'activity_kind', 'business')).toMatchObject({ scheme: '', cassa: '', inps_recharge: 'no' });
  });

  it('a complete Screen 1 and Screen 2 have no problems; empty ones name every missing answer', () => {
    expect(identityErrors(answers())).toEqual({});
    expect(invoicingErrors(answers())).toEqual({});
    expect(Object.keys(identityErrors(emptyAnswers())).sort()).toEqual(['activity_kind', 'city', 'email', 'first_name', 'last_name', 'postal_code', 'province', 'street', 'tax_code', 'vat_number']);
    expect(Object.keys(invoicingErrors(emptyAnswers()))).toEqual(['scheme']);
  });

  it('checks the identifiers with the domain\'s checksums, and wants a person\'s 16-character codice fiscale', () => {
    const good = answers().vat_number;
    const wrong = good.slice(0, 10) + String((Number(good[10]) + 1) % 10);
    expect(identityErrors(answers({ vat_number: wrong })).vat_number).toBe('onboarding.f.errors.vatNumber');
    const cf = syntheticCf('MRA');
    expect(identityErrors(answers({ tax_code: cf.slice(0, 15) + (cf[15] === 'A' ? 'B' : 'A') })).tax_code, 'a wrong check character').toBe('onboarding.f.errors.taxCode');
    expect(identityErrors(answers({ tax_code: good })).tax_code, 'an entity\'s 11-digit code').toBe('onboarding.f.errors.taxCodePerson');
    expect(identityErrors(answers({ postal_code: '0010', province: 'Roma', street: 'x'.repeat(61), street_number: '123456789' }))).toEqual({
      postal_code: 'onboarding.f.errors.postalCode', province: 'onboarding.f.errors.province', street: 'onboarding.f.errors.tooLong60', street_number: 'onboarding.f.errors.tooLong8',
    });
  });

  it('refuses here what the API\'s sanitiser refuses: characters a FatturaPA field cannot hold, or too long once written', () => {
    expect(identityErrors(answers({ first_name: '李', city: 'Москва', street_number: '12°' }))).toEqual({
      first_name: 'onboarding.f.errors.characters', city: 'onboarding.f.errors.characters', street_number: 'onboarding.f.errors.characters',
    });
    // Œ is written as OE, so 60 characters become 61.
    expect(identityErrors(answers({ last_name: `Œ${'a'.repeat(59)}` })).last_name).toBe('onboarding.f.errors.tooLong60');
    expect(identityErrors(answers({ first_name: 'Mària Luìsa', street: "Via dell'Àrco 3/b" })), 'Latin-1 letters are fine').toEqual({});
    expect(identityErrors(answers({ email: 'a@b.it' })).email, 'the API wants at least 7 characters').toBe('onboarding.f.errors.email');
    expect(identityErrors(answers({ first_name: '😀' })).first_name, 'nothing left once written').toBe('onboarding.f.errors.characters');
  });

  it('warns, without blocking, when the codice fiscale\'s letters do not follow from the names (DM 23/12/1976)', () => {
    expect(nameMismatch(answers())).toBe(false);
    expect(nameMismatch(answers({ first_name: 'Luigi' }))).toBe(true);
    expect(nameMismatch(answers({ last_name: 'Bianchi' }))).toBe(true);
    // Four or more consonants in the first name: the 1st, 3rd and 4th (Gianfranco: G N F R N C → G F R).
    expect(nameMismatch(answers({ first_name: 'Gianfranco', tax_code: syntheticCf('GFR') }))).toBe(false);
    // Accents and apostrophes do not count.
    expect(nameMismatch(answers({ first_name: 'Mària' }))).toBe(false);
    expect(identityErrors(answers({ first_name: 'Luigi' })), 'a warning only').toEqual({});
  });

  it('asks for the cassa, the health question and a valid next number and IBAN only where they apply', () => {
    expect(invoicingErrors(answers({ scheme: 'cassa' })).cassa).toBe('onboarding.f.errors.choose');
    expect(invoicingErrors(answers({ scheme: 'cassa', cassa: 'TC09' })).health_professional, 'ENPAM: a health cassa (U-18)').toBe('onboarding.f.errors.choose');
    expect(invoicingErrors(answers({ scheme: 'cassa', cassa: 'TC04' }))).toEqual({});
    expect(invoicingErrors(answers({ scheme: 'cassa', cassa: 'TC04', cassa_rate: '0' })).cassa_rate).toBe('onboarding.f.errors.cassaRate');
    expect(invoicingErrors(answers({ activity_kind: 'business', scheme: 'cassa', cassa: 'TC04', cassa_rate: 'x' })).cassa_rate, 'not asked of a business').toBeUndefined();
    expect(['4', '4,5', '04.00', '0', '0,00', '100', '4.567', ''].map(cassaRate)).toEqual(['4.00', '4.50', '4.00', undefined, undefined, undefined, undefined, undefined]);
    expect(invoicingErrors(answers({ next_invoice_number: '0', iban: 'IT00X0000000000000000000000' }))).toEqual({ next_invoice_number: 'onboarding.f.errors.nextNumber', iban: 'onboarding.f.errors.iban' });
    expect(HEALTH_CASSE, 'the domain\'s list').toEqual([...DOMAIN_HEALTH_CASSE]);
    expect(PRESETS, 'the domain\'s developer presets').toEqual([...developerPresetIds]);
  });

  it('builds a POST /v1/companies body that the domain\'s own request schema accepts (the API validates with it)', () => {
    const cases: Partial<PathFAnswers>[] = [
      {},
      { inps_recharge: 'yes', iban: 'IT60 X054 2811 1010 0000 0123 456', stamp_duty_policy: 'absorb', next_invoice_number: '17' },
      { activity_kind: 'business', scheme: 'artigiani_commercianti', inps_recharge: 'yes' },
      { scheme: 'cassa', cassa: 'TC21', health_professional: 'yes' },
      { scheme: 'cassa', cassa: 'TC04', cassa_rate: '4' },
      { scheme: 'unknown', street_number: '' },
    ];
    for (const change of cases) {
      const { profile } = pathFRequest(answers(change)) as { profile: { forfettario: { inps_recharge: { enabled: boolean } } } };
      // As apps/api/src/v1/companies.ts does: the [U] settings Path F does not ask get the domain's defaults first.
      const forfettario = forfettarioSettings({ ...profile.forfettario, inps_recharge: { enabled: profile.forfettario.inps_recharge.enabled, rate: '4.00' } }).settings;
      const parsed = companyFiscalProfileRequestSchema.safeParse({ ...profile, forfettario });
      expect(parsed.success, `${JSON.stringify(change)}: ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
    }
    const recharge = pathFRequest(answers({ inps_recharge: 'yes', iban: 'IT60X0542811101000000123456', next_invoice_number: '17' }));
    expect(recharge).toMatchObject({ next_invoice_number: 17, profile: {
      segment: 'forfettario', legal_form: 'individual', tax_regime: 'RF19', activity_kind: 'professional',
      seat: { province: 'RM' }, contacts: { email: 'persona@example.invalid' }, bank_accounts: [{ iban: 'IT60X0542811101000000123456', default: true }],
      social_security: { scheme: 'gestione_separata' }, forfettario: { inps_recharge: { enabled: true }, stamp_duty_policy: 'charge_customer' },
    } });
    // The 4% surcharge needs a professional in Gestione separata; a stale "yes" is never sent otherwise.
    expect(pathFRequest(answers({ activity_kind: 'business', inps_recharge: 'yes' })).profile).toMatchObject({ forfettario: { inps_recharge: { enabled: false } } });
    expect(pathFRequest(answers({ scheme: 'cassa', cassa: 'TC21', health_professional: 'no' })).profile).toMatchObject({ social_security: { scheme: 'cassa', cassa: 'TC21' }, health_professional: false });
    expect(pathFRequest(answers()).profile).not.toHaveProperty('health_professional');
    // A professional in a cassa charges its contributo integrativo; without a rate, none is sent.
    expect(pathFRequest(answers({ scheme: 'cassa', cassa: 'TC04', cassa_rate: '4' })).profile).toMatchObject({ forfettario: { cassa: { type: 'TC04', rate: '4.00' } } });
    expect((pathFRequest(answers({ scheme: 'cassa', cassa: 'TC04' })).profile as { forfettario: object }).forfettario).not.toHaveProperty('cassa');
    expect((pathFRequest(answers({ activity_kind: 'business', scheme: 'cassa', cassa: 'TC04', cassa_rate: '4' })).profile as { forfettario: object }).forfettario).not.toHaveProperty('cassa');
    expect(pathFRequest(answers(), 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCD')).toMatchObject({ account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCD' });
  });

  it('lists the [U] defaults behind each profile, as the domain derives them (plan §3.9)', () => {
    expect(uncertain(answers())).toEqual(['u02', 'u05', 'u20', 'u01']);
    expect(uncertain(answers({ inps_recharge: 'yes' }))).toEqual(['u02', 'u04', 'u06', 'u19', 'u05', 'u20', 'u01']);
    expect(uncertain(answers({ inps_recharge: 'yes', stamp_duty_policy: 'absorb' })), 'no recharged bollo: no U-19').toEqual(['u03', 'u04', 'u06', 'u05', 'u20', 'u01']);
    expect(uncertain(answers({ scheme: 'cassa', cassa: 'TC21', cassa_rate: '2', health_professional: 'no' }))).toEqual(['u02', 'u04', 'u07', 'u19', 'u18', 'u05', 'u20', 'u01']);
    expect(uncertain(answers({ activity_kind: 'business', scheme: 'artigiani_commercianti', inps_recharge: 'yes' }))).toEqual(['u02', 'u23', 'u01']);
  });

  it('maps the API\'s problem pointers back to the field and its screen; every pointer is a place in the body sent', () => {
    const full = pathFRequest(answers({ scheme: 'cassa', cassa: 'TC21', cassa_rate: '2', health_professional: 'yes', iban: 'IT60X0542811101000000123456' }));
    const at = (pointer: string) => pointer.split('/').slice(1).reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], full);
    // The recharge flag is sent for every profile; Gestione separata replaces the cassa in its own body.
    for (const [pointer, field] of Object.entries(POINTERS)) {
      expect(at(pointer) ?? at(pointer.replace('/forfettario/inps_recharge/enabled', '/forfettario/inps_recharge')), pointer).toBeDefined();
      expect([...IDENTITY_FIELDS, ...INVOICING_FIELDS], pointer).toContain(field);
    }
    expect(new Set(Object.values(POINTERS)), 'every answer the API checks has a pointer').toEqual(new Set([...IDENTITY_FIELDS, ...INVOICING_FIELDS]));
    expect(fieldOf('/profile/identity/vat_number')).toBe('vat_number');
    expect(fieldOf('/profile/seat/province')).toBe('province');
    expect(fieldOf('/profile/forfettario/inps_recharge/enabled')).toBe('inps_recharge');
    expect(fieldOf('/next_invoice_number')).toBe('next_invoice_number');
    expect(fieldOf('/profile/cockpit')).toBeUndefined();
    expect(screenOf('tax_code')).toBe('identity');
    expect(screenOf('iban')).toBe('invoicing');
  });
});

describe('the onboarding draft (no answer lost on reload)', () => {
  it('discards malformed saved values before showing the wizard', () => {
    const draft = loadDraft('user');
    for (const change of [{ scheme: 'other' }, { street: null }, { activity_kind: 1 }]) {
      storage.setItem('openfatture.onboarding', JSON.stringify({ ...draft, f: { ...answers(), ...change } }));
      expect(loadDraft('user')).toEqual(draft);
    }
  });

  it('is kept per user in this tab, pre-filled with the sign-in email, and never shown to another user', () => {
    const draft = loadDraft('user-a', 'a@example.invalid');
    expect(draft.f.email).toBe('a@example.invalid');
    expect(draft.f.stamp_duty_policy, 'the plan\'s default: the client bears the stamp duty').toBe('charge_customer');
    saveDraft({ ...draft, f: { ...draft.f, vat_number: '12345678903' } });
    expect(storage.keys).toEqual(['openfatture.onboarding']);
    expect(loadDraft('user-a').f.vat_number).toBe('12345678903');
    expect(loadDraft('user-b', 'b@example.invalid').f).toEqual(emptyAnswers('b@example.invalid'));
    storage.setItem('openfatture.onboarding', '{not json');
    expect(loadDraft('user-a').f.vat_number).toBe('');
  });

  it('keeps one Idempotency-Key per body: a retry after a reload replays, a changed answer gets a new key', () => {
    const draft = loadDraft('user-a');
    const body = pathFRequest(answers());
    const first = idempotencyKey(draft, body);
    expect(idempotencyKey(first.draft, pathFRequest(answers())).key).toBe(first.key);
    expect(idempotencyKey(first.draft, pathFRequest(answers({ next_invoice_number: '2' }))).key).not.toBe(first.key);
  });
});

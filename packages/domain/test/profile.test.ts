import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  attestStartupConditions, COCKPIT_FIELDS, companyFiscalProfileRequestSchema, companyFiscalProfileSchema, partySchema, createSyntheticIdentifiers, DOMAIN_ISSUES, domainIssueMessage,
  FORFETTARIO_DEFAULTS, forfettarioSettings, healthQuestionPending, INVOICE_CRITICAL_FIELDS, invoiceCriticalProfileSchema, isDomainIssueCode, legalFormEntry, legalFormList, legalForms,
  pendingCockpitCards, profileIssues, profileUncertainSettings, sanitizeProfileText, toDomainIssue,
  type CompanyFiscalProfileInput, type LegalForm,
} from '../src/index.js';

const ids = createSyntheticIdentifiers(2026);
const PERSON_CF = ids.codiceFiscale({ sex: 'M', birth_date: '1988-06-15' });
const VAT = ids.partitaIva();
const seat = { street: 'Via di Prova', street_number: '1', postal_code: '00100', city: 'Roma', province: 'RM' };
const rea = { office: 'RM', number: '1234567', liquidation_status: 'LN' } as const;

const forfettario = (): CompanyFiscalProfileInput => ({
  segment: 'forfettario', legal_form: 'individual', tax_regime: 'RF19', activity_kind: 'professional',
  identity: { vat_number: VAT, tax_code: PERSON_CF, name: { first_name: 'Sandbox', last_name: 'Prova' } },
  seat, contacts: { email: 'forfettario@sandbox.invalid' },
  social_security: { scheme: 'gestione_separata' },
  forfettario: { ...FORFETTARIO_DEFAULTS, inps_recharge: { enabled: true, rate: '4.00' } },
});
const ordinario = (): CompanyFiscalProfileInput => ({
  segment: 'ordinario', legal_form: 'individual', tax_regime: 'RF01', activity_kind: 'professional',
  identity: { vat_number: VAT, tax_code: PERSON_CF, name: { first_name: 'Sandbox', last_name: 'Prova' } },
  seat, contacts: { email: 'ordinario@sandbox.invalid' },
  social_security: { scheme: 'cassa', cassa: 'TC04' },
  ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I', withholding: { type: 'RT01', rate: '20.00', causale: 'A' }, cassa: { type: 'TC04', rate: '4.00', withholding_on_cassa: false } },
});
const societa = (legal_form: LegalForm, extra: Partial<CompanyFiscalProfileInput> = {}): CompanyFiscalProfileInput => ({
  segment: 'societa', legal_form, tax_regime: 'RF01', activity_kind: legalFormEntry(legal_form).professional_only ? 'professional' : 'business',
  identity: { vat_number: VAT, tax_code: VAT, name: { denomination: 'Sandbox Esempio' } },
  seat, contacts: { email: 'societa@sandbox.invalid', pec: 'societa@pec.sandbox.invalid' },
  ...(legalFormEntry(legal_form).registro_imprese ? { rea } : {}),
  ...(legalFormEntry(legal_form).professional_only ? { social_security: { scheme: 'unknown' } } : {}),
  ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I' },
  ...extra,
});

/** The profile-rule codes of an input: the Zod issue messages, with their paths. */
const codesOf = (input: unknown, schema: z.ZodType = companyFiscalProfileSchema) => {
  const result = schema.safeParse(input);
  return result.success ? [] : result.error.issues.map(issue => `${issue.message}@${issue.path.join('/')}`);
};

describe('segment invariants', () => {
  it('accepts a profile for every path', () => {
    expect(codesOf(forfettario())).toEqual([]);
    expect(codesOf(ordinario())).toEqual([]);
    for (const form of legalForms.filter(form => form !== 'individual')) expect(codesOf(societa(form)), form).toEqual([]);
  });

  it('accepts a studio associato without REA, and refuses an SRL without REA (UX-03)', () => {
    expect(codesOf(societa('studio_associato'))).toEqual([]);
    expect(codesOf({ ...societa('srl'), rea: undefined })).toEqual(['profile.rea.required@rea']);
  });

  it('requires REA and PEC exactly for the Registro Imprese forms', () => {
    for (const form of legalFormList) {
      if (form.id === 'individual') continue;
      const codes = codesOf({ ...societa(form.id), rea: undefined, contacts: { email: 'societa@sandbox.invalid' } });
      expect(codes, form.id).toEqual(form.registro_imprese ? ['profile.rea.required@rea', 'profile.contacts.pec_required@contacts/pec'] : []);
    }
    expect(legalFormList.filter(form => form.registro_imprese).map(form => form.id)).toEqual(['srl', 'srls', 'spa', 'sapa', 'snc', 'sas', 'cooperative']);
    expect(codesOf({ ...forfettario(), rea })).toEqual([]);
  });

  it('lets a studio associato carry withholding and cassa, and keeps it professional', () => {
    const studio = societa('studio_associato', {
      social_security: { scheme: 'cassa', cassa: 'TC02' },
      ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I', withholding: { type: 'RT01', rate: '20.00', causale: 'A' }, cassa: { type: 'TC02', rate: '4.00', withholding_on_cassa: false } },
    });
    expect(codesOf(studio)).toEqual([]);
    expect(codesOf({ ...studio, activity_kind: 'business' })).toEqual([
      'profile.activity_kind.studio_associato_is_professional@activity_kind', 'profile.withholding.requires_professional@ordinario/withholding', 'profile.cassa.requires_professional@ordinario/cassa',
    ]);
    expect(codesOf({ ...studio, social_security: undefined, ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I' } })).toEqual(['profile.social_security.required@social_security']);
  });

  it.each([
    ['F with RF01', { ...forfettario(), tax_regime: 'RF01' }, ['profile.segment.regime_mismatch@tax_regime']],
    ['O with RF19', { ...ordinario(), tax_regime: 'RF19' }, ['profile.segment.regime_mismatch@tax_regime']],
    ['RF02 anywhere', { ...forfettario(), tax_regime: 'RF02' }, ['regime.rf02.not_supported@tax_regime']],
    ['an unsupported regime', { ...ordinario(), tax_regime: 'RF04' }, ['regime.not_supported@tax_regime']],
    ['F for an SRL', { ...societa('srl'), segment: 'forfettario', tax_regime: 'RF19', ordinario: undefined, forfettario: FORFETTARIO_DEFAULTS }, ['profile.segment.requires_individual@legal_form']],
    ['O for an SRL', { ...societa('srl'), segment: 'ordinario' }, ['profile.segment.requires_individual@legal_form']],
    ['S for an individual', { ...ordinario(), segment: 'societa' }, ['profile.segment.requires_legal_entity@legal_form']],
    ['an individual with a company name', { ...ordinario(), identity: { vat_number: VAT, tax_code: PERSON_CF, name: { denomination: 'Studio Prova' } } }, ['profile.identity.person_name_required@identity/name']],
    ['a company with a person name', societa('srl', { identity: { vat_number: VAT, tax_code: VAT, name: { first_name: 'Sandbox', last_name: 'Prova' } } }), ['profile.identity.denomination_required@identity/name']],
    ['an individual with an 11-digit codice fiscale', { ...ordinario(), identity: { vat_number: VAT, tax_code: VAT, name: { first_name: 'Sandbox', last_name: 'Prova' } } }, ['profile.identity.tax_code_kind@identity/tax_code']],
    ['a company with a personal codice fiscale', societa('srl', { identity: { vat_number: VAT, tax_code: PERSON_CF, name: { denomination: 'Sandbox Esempio' } } }), ['profile.identity.tax_code_kind@identity/tax_code']],
    ['a professional SRL', societa('srl', { activity_kind: 'professional' }), ['profile.activity_kind.professional_not_allowed@activity_kind']],
    ['withholding for a business', { ...ordinario(), activity_kind: 'business', ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I', withholding: { type: 'RT01', rate: '20.00', causale: 'A' } } }, ['profile.withholding.requires_professional@ordinario/withholding']],
    ['a cassa block for a business', { ...ordinario(), activity_kind: 'business', ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I', cassa: { type: 'TC04', rate: '4.00', withholding_on_cassa: false } } }, ['profile.cassa.requires_professional@ordinario/cassa']],
    ['a cassa block for another cassa', { ...ordinario(), social_security: { scheme: 'cassa', cassa: 'TC01' } }, ['profile.cassa.scheme_mismatch@ordinario/cassa/type']],
    ['a cassa block with an unknown scheme', { ...ordinario(), social_security: { scheme: 'unknown' } }, ['profile.cassa.scheme_mismatch@ordinario/cassa/type']],
    ['a missing social-security scheme', { ...ordinario(), social_security: undefined }, ['profile.social_security.required@social_security', 'profile.cassa.scheme_mismatch@ordinario/cassa/type']],
    ['scheme cassa with no cassa', { ...forfettario(), social_security: { scheme: 'cassa' }, forfettario: FORFETTARIO_DEFAULTS }, ['profile.social_security.cassa_required@social_security/cassa']],
    ['a cassa with another scheme', { ...forfettario(), social_security: { scheme: 'gestione_separata', cassa: 'TC21' } }, ['profile.social_security.cassa_not_applicable@social_security/cassa']],
    ['TC22 as a cassa', { ...forfettario(), social_security: { scheme: 'cassa', cassa: 'TC22' }, forfettario: FORFETTARIO_DEFAULTS }, ['profile.social_security.cassa_invalid@social_security/cassa']],
    ['ENASARCO as a cassa', { ...forfettario(), social_security: { scheme: 'cassa', cassa: 'TC07' }, forfettario: FORFETTARIO_DEFAULTS }, ['profile.social_security.cassa_invalid@social_security/cassa']],
    ['the INPS recharge for artigiani e commercianti', { ...forfettario(), social_security: { scheme: 'artigiani_commercianti' } }, ['profile.forfettario.inps_recharge_requires_gestione_separata@forfettario/inps_recharge/enabled']],
    ['the INPS recharge with an unknown scheme', { ...forfettario(), social_security: { scheme: 'unknown' } }, ['profile.forfettario.inps_recharge_requires_gestione_separata@forfettario/inps_recharge/enabled']],
    ['a forfettario cassa that is not the enrolled one', { ...forfettario(), social_security: { scheme: 'cassa', cassa: 'TC21' }, forfettario: { ...FORFETTARIO_DEFAULTS, cassa: { type: 'TC20', rate: '2.00' } } }, ['profile.forfettario.cassa_mismatch@forfettario/cassa/type']],
    ['F with no forfettario settings', { ...forfettario(), forfettario: undefined }, ['profile.forfettario.required@forfettario']],
    ['F with ordinario settings', { ...forfettario(), ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I' } }, ['profile.ordinario.not_applicable@ordinario']],
    ['O with forfettario settings', { ...ordinario(), forfettario: FORFETTARIO_DEFAULTS }, ['profile.forfettario.not_applicable@forfettario']],
    ['S with no VAT settings', societa('srl', { ordinario: undefined }), ['profile.ordinario.required@ordinario']],
    ['an INPS recharge for a forfettario business', { ...forfettario(), activity_kind: 'business' }, ['profile.forfettario.inps_recharge_requires_professional@forfettario/inps_recharge/enabled']],
    ['a cassa integrativo for a forfettario business', { ...forfettario(), activity_kind: 'business', social_security: { scheme: 'cassa', cassa: 'TC04' }, forfettario: { ...FORFETTARIO_DEFAULTS, cassa: { type: 'TC04', rate: '4.00' } } }, ['profile.cassa.requires_professional@forfettario/cassa']],
    ['the ordinario INPS recharge at a rate other than 4%', { ...ordinario(), social_security: { scheme: 'gestione_separata' }, ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I', cassa: { type: 'TC22', rate: '10.00', withholding_on_cassa: false } } }, ['profile.cassa.inps_rate@ordinario/cassa/rate']],
    ['RT02 withholding for an individual', { ...ordinario(), ordinario: { ...ordinario().ordinario!, withholding: { type: 'RT02', rate: '20.00', causale: 'A' } } }, ['profile.withholding.type_mismatch@ordinario/withholding/type']],
    ['an issuer name with both shapes', { ...ordinario(), identity: { vat_number: VAT, tax_code: PERSON_CF, name: { denomination: 'Studio Prova', first_name: 'Sandbox', last_name: 'Prova' } } }, ['invalid_name@identity/name', 'profile.identity.person_name_required@identity/name']],
    ['an issuer name with no shape', { ...ordinario(), identity: { vat_number: VAT, tax_code: PERSON_CF, name: {} } }, ['invalid_name@identity/name']],
    ['an issuer with no last name', { ...ordinario(), identity: { vat_number: VAT, tax_code: PERSON_CF, name: { first_name: 'Sandbox' } } }, ['required@identity/name/last_name']],
    ['an issuer first name that is too long', { ...ordinario(), identity: { vat_number: VAT, tax_code: PERSON_CF, name: { first_name: 'S'.repeat(61), last_name: 'Prova' } } }, ['text_too_long@identity/name/first_name']],
    ['a company name that is too long', societa('srl', { identity: { vat_number: VAT, tax_code: VAT, name: { denomination: 'A'.repeat(90) } } }), ['text_too_long@identity/name/denomination']],
    ['a foreign-consumer placeholder that cannot fill CodiceFiscale', { ...ordinario(), foreign_consumer_placeholder: 'abc123' }, ['invalid_foreign_consumer_placeholder@foreign_consumer_placeholder']],
    ['two default bank accounts', { ...forfettario(), bank_accounts: [{ iban: ids.iban(), default: true }, { iban: ids.iban(), default: true }] }, ['profile.bank_accounts.single_default@bank_accounts']],
    ['no default bank account', { ...forfettario(), bank_accounts: [{ iban: ids.iban(), default: false }] }, ['profile.bank_accounts.single_default@bank_accounts']],
  ] as const)('refuses %s', (_name, input, expected) => {
    expect(codesOf(input)).toEqual(expected);
  });

  it('accepts RT01 or RT02 for a studio associato, whose practice the commercialista confirms', () => {
    for (const type of ['RT01', 'RT02'] as const) {
      expect(codesOf(societa('studio_associato', { ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I', withholding: { type, rate: '20.00', causale: 'A' } } })), type).toEqual([]);
    }
  });

  it('keeps only the chosen name shape in the output', () => {
    expect(companyFiscalProfileSchema.parse({ ...ordinario(), identity: { vat_number: VAT, tax_code: PERSON_CF, name: { first_name: 'Sandbox', last_name: 'Prova', denomination: undefined } } }).identity.name).toStrictEqual({ first_name: 'Sandbox', last_name: 'Prova' });
  });

  it('accepts a 16-character foreign-consumer placeholder, normalised', () => {
    expect(companyFiscalProfileSchema.parse({ ...ordinario(), foreign_consumer_placeholder: ' 9999 9999 999 ' }).foreign_consumer_placeholder).toBe('99999999999');
    expect(companyFiscalProfileSchema.parse({ ...ordinario(), foreign_consumer_placeholder: 'abcd1234efgh5678' }).foreign_consumer_placeholder).toBe('ABCD1234EFGH5678');
  });

  it('accepts the INPS 4% recharge as a TC22 block for an ordinario professional in Gestione separata', () => {
    expect(codesOf({ ...ordinario(), social_security: { scheme: 'gestione_separata' }, ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I', cassa: { type: 'TC22', rate: '4.00', withholding_on_cassa: true } } })).toEqual([]);
  });

  it('accepts a forfettario with a cassa professionale and its integrativo, or with an unknown scheme', () => {
    expect(codesOf({ ...forfettario(), social_security: { scheme: 'cassa', cassa: 'TC21' }, forfettario: { ...FORFETTARIO_DEFAULTS, cassa: { type: 'TC21', rate: '2.00' } } })).toEqual([]);
    expect(codesOf({ ...forfettario(), social_security: { scheme: 'unknown' }, forfettario: FORFETTARIO_DEFAULTS })).toEqual([]);
  });

  it('refuses RF21 at the schema level (never issued in v1) and checks field formats', () => {
    expect(codesOf({ ...societa('association'), tax_regime: 'RF21' })).toEqual(['code_not_issuable@tax_regime']);
    expect(codesOf({ ...forfettario(), contacts: { email: 'forfettario@sandbox.invalid', phone: '+39 333 123 4567' } })).toEqual(['invalid_phone@contacts/phone']);
    expect(codesOf({ ...forfettario(), bank_accounts: [{ iban: 'IT60X0542811101000000123457', default: true }] })).toEqual(['invalid_iban@bank_accounts/0/iban']);
    expect(codesOf({ ...ordinario(), ordinario: { ...ordinario().ordinario!, withholding: { type: 'RT01', rate: '0.00', causale: 'A' } } })).toEqual(['invalid_rate_zero@ordinario/withholding/rate']);
    expect(codesOf(societa('srl', { rea: { ...rea, share_capital: '-1.00' } }))).toEqual(['invalid_amount_negative@rea/share_capital']);
  });

  it('carries the rule code as message, with params, and an IT/EN message in the catalogue', () => {
    const result = companyFiscalProfileSchema.safeParse({ ...forfettario(), tax_regime: 'RF01' });
    expect(result.error?.issues).toEqual([{ code: 'custom', message: 'profile.segment.regime_mismatch', path: ['tax_regime'], params: { segment: 'forfettario', expected: 'RF19' } }]);
    const issues = profileIssues({ ...companyFiscalProfileSchema.parse(societa('srl')), rea: undefined });
    expect(issues).toEqual([{ code: 'profile.rea.required', path: ['rea'], pointer: '/rea', params: { legal_form: 'srl' }, message: DOMAIN_ISSUES['profile.rea.required'].message, source_url: expect.stringContaining('art2250') }]);
  });
});

describe('the two tiers (UX-01)', () => {
  const cockpit = { ateco2025: ['62.10.00'], ateco2007_for_coefficient: [{ code: '62.01.00', coefficient: '67.00', evidence: 'unique' }], start_date: '2026-03-01', startup_rate: '15.00', gs_rate: '26.07', eligibility_flags: { employment_income_over_cap: false }, prior_collections_this_year: '1500.00', foreign_suppliers: true, vies_registered: 'unknown' } as const;
  const answers = { no_activity_in_prior_three_years: true, not_mere_continuation: true, predecessor_revenue_within_limit: true };
  const attestation = { attested_by: 'usr_01', attested_at: '2026-11-30T10:00:00+01:00', rules_version: 'it-2026.1', answers };

  it('validates the invoice-critical tier alone, health flag included, and refuses cockpit data there', () => {
    expect(codesOf(forfettario(), invoiceCriticalProfileSchema)).toEqual([]);
    expect(codesOf({ ...forfettario(), health_professional: true }, invoiceCriticalProfileSchema)).toEqual([]);
    expect(codesOf({ ...forfettario(), cockpit }, invoiceCriticalProfileSchema)).toEqual(['Unrecognized key: "cockpit"@']);
    expect(codesOf({ ...forfettario(), cockpit })).toEqual([]);
    expect(INVOICE_CRITICAL_FIELDS).not.toContain('cockpit');
    expect(INVOICE_CRITICAL_FIELDS).toContain('health_professional');
    expect(COCKPIT_FIELDS).toContain('ateco2025');
  });

  it('lists the cockpit cards still to complete, for forfettari only', () => {
    expect(pendingCockpitCards(companyFiscalProfileSchema.parse(forfettario()))).toEqual(['activity', 'rate', 'contributions', 'requirements', 'year_to_date', 'foreign_suppliers', 'health']);
    expect(pendingCockpitCards(companyFiscalProfileSchema.parse({ ...forfettario(), health_professional: false, cockpit }))).toEqual([]);
    expect(pendingCockpitCards(companyFiscalProfileSchema.parse({ ...forfettario(), health_professional: false, cockpit: { ...cockpit, startup_rate: '5.00' } }))).toEqual(['rate']);
    expect(pendingCockpitCards(companyFiscalProfileSchema.parse({ ...forfettario(), health_professional: false, cockpit: { ...cockpit, startup_rate: '5.00', startup_attestation: attestation } }))).toEqual([]);
    expect(pendingCockpitCards(companyFiscalProfileSchema.parse(ordinario()))).toEqual([]);
  });

  it('asks the contributions card for cassa members and unknown schemes too', () => {
    const cassaMember = { ...forfettario(), health_professional: false, social_security: { scheme: 'cassa', cassa: 'TC21' }, forfettario: FORFETTARIO_DEFAULTS } as const;
    expect(pendingCockpitCards(companyFiscalProfileSchema.parse({ ...cassaMember, cockpit }))).toEqual(['contributions']);
    expect(pendingCockpitCards(companyFiscalProfileSchema.parse({ ...cassaMember, cockpit: { ...cockpit, cassa_contribution: { rate: '10.00', updated_at: '2026-01-01' } } }))).toEqual([]);
    expect(pendingCockpitCards(companyFiscalProfileSchema.parse({ ...cassaMember, social_security: { scheme: 'unknown' }, cockpit }))).toEqual(['contributions']);
  });

  it('asks the health question for a health cassa in any segment (U-18)', () => {
    const doctor = { ...ordinario(), social_security: { scheme: 'cassa', cassa: 'TC09' }, ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I' } } as const;
    expect(healthQuestionPending(companyFiscalProfileSchema.parse(doctor))).toBe(true);
    expect(healthQuestionPending(companyFiscalProfileSchema.parse({ ...doctor, health_professional: true }))).toBe(false);
    expect(healthQuestionPending(companyFiscalProfileSchema.parse(ordinario()))).toBe(false);
  });

  it('stores the 5% start-up attestation with who, when, the answers and the rule pack', () => {
    expect(codesOf({ ...forfettario(), cockpit: { ...cockpit, startup_rate: '5.00', startup_attestation: attestation } })).toEqual([]);
    expect(codesOf({ ...forfettario(), cockpit: { startup_attestation: { ...attestation, answers: { no_activity_in_prior_three_years: true } } } })).toHaveLength(2);
  });

  it('refuses the 5% rate when an attested condition is not met', () => {
    const negative = { ...attestation, answers: { ...answers, not_mere_continuation: false } };
    expect(codesOf({ ...forfettario(), cockpit: { ...cockpit, startup_rate: '5.00', startup_attestation: negative } })).toEqual(['profile.cockpit.startup_conditions_not_met@cockpit/startup_rate']);
    expect(codesOf({ ...forfettario(), cockpit: { ...cockpit, startup_rate: '15.00', startup_attestation: negative } })).toEqual([]);
    expect(codesOf({ ...forfettario(), cockpit: { ...cockpit, startup_rate: '5' } })).toEqual(['Invalid option: expected one of "5.00"|"15.00"|"unknown"@cockpit/startup_rate']);
  });

  it('takes only the answers from a request; the server sets who, when and the rule pack', () => {
    expect(codesOf({ ...forfettario(), cockpit: { startup_rate: '5.00', startup_attestation: { answers } } }, companyFiscalProfileRequestSchema)).toEqual([]);
    expect(codesOf({ ...forfettario(), cockpit: { startup_attestation: { ...attestation, attested_by: 'usr_someone_else', attested_at: '2020-01-01T00:00:00Z' } } }, companyFiscalProfileRequestSchema))
      .toEqual(['Unrecognized keys: "attested_by", "attested_at", "rules_version"@cockpit/startup_attestation']);
    const stored = attestStartupConditions({ answers }, { attested_by: 'usr_01', rules_version: 'it-2026.1', attested_at: '2026-11-30T09:00:00Z' });
    expect(stored).toEqual({ attested_by: 'usr_01', attested_at: '2026-11-30T09:00:00Z', rules_version: 'it-2026.1', answers });
    expect(() => attestStartupConditions({ answers: { no_activity_in_prior_three_years: true } } as never, { attested_by: 'usr_01', attested_at: '2026-11-30T09:00:00Z', rules_version: 'it-2026.1' })).toThrow();
  });
});

describe('[U] settings', () => {
  it('fills forfettario defaults explicitly, with their register IDs', () => {
    const { settings, defaults_applied } = forfettarioSettings({ stamp_duty_policy: 'absorb' });
    expect(settings).toEqual({ ...FORFETTARIO_DEFAULTS, stamp_duty_policy: 'absorb' });
    expect(defaults_applied.map(({ pointer, value, confidence, uncertainty }) => ({ pointer, value, confidence, uncertainty }))).toEqual([
      { pointer: '/forfettario/inps_recharge', value: { enabled: false, rate: '4.00' }, confidence: 'V', uncertainty: undefined },
      { pointer: '/forfettario/eu_services_nature', value: 'N2.2', confidence: 'U', uncertainty: 'U-05' },
      { pointer: '/forfettario/recharge_in_social_security_base', value: false, confidence: 'U', uncertainty: 'U-19' },
      { pointer: '/forfettario/c67_on_business_invoices', value: true, confidence: 'U', uncertainty: 'U-23' },
      { pointer: '/forfettario/eu_services_reverse_charge_note', value: true, confidence: 'U', uncertainty: 'U-20' },
    ]);
    // The package's one defaults_applied shape (plan §3.4): pointer, a stable rule ID, the IT/EN explanation, source_url, confidence.
    for (const entry of defaults_applied) {
      expect(entry.rule, entry.pointer).toBe(`profile${entry.pointer.replace(/\//g, '.')}`);
      expect(entry.explanation.it.length && entry.explanation.en.length, entry.pointer).toBeTruthy();
      expect(entry.source_url, entry.pointer).toMatch(/^https:\/\//);
    }
  });

  it('reports every [U] setting in effect, and U-22 with no default', () => {
    const profile = companyFiscalProfileSchema.parse({ ...forfettario(), forfettario: { ...FORFETTARIO_DEFAULTS, recharge_in_social_security_base: true } });
    expect(profileUncertainSettings(profile)).toEqual([
      { id: 'U-05', pointer: '/forfettario/eu_services_nature', value: 'N2.2', is_default: true },
      { id: 'U-19', pointer: '/forfettario/recharge_in_social_security_base', value: true, is_default: false },
      { id: 'U-20', pointer: '/forfettario/eu_services_reverse_charge_note', value: true, is_default: true },
      { id: 'U-23', pointer: '/forfettario/c67_on_business_invoices', value: true, is_default: true },
      { id: 'U-22', pointer: '/foreign_consumer_placeholder', value: undefined, is_default: false },
    ]);
    expect(profileUncertainSettings(companyFiscalProfileSchema.parse({ ...ordinario(), foreign_consumer_placeholder: '99999999999' }))).toEqual([
      { id: 'U-03', pointer: '/ordinario/stamp_duty_policy', value: 'absorb', is_default: true },
      { id: 'U-13', pointer: '/ordinario/withholding/causale', value: 'A', is_default: true },
      { id: 'U-22', pointer: '/foreign_consumer_placeholder', value: '99999999999', is_default: false },
    ]);
  });

  it('reports U-03 for an absorbed stamp duty and U-18 for the health flag', () => {
    const profile = companyFiscalProfileSchema.parse({ ...forfettario(), health_professional: true, forfettario: { ...FORFETTARIO_DEFAULTS, inps_recharge: { enabled: true, rate: '4.00' }, stamp_duty_policy: 'absorb' } });
    expect(profileUncertainSettings(profile).map(setting => [setting.id, setting.value])).toEqual([['U-05', 'N2.2'], ['U-19', false], ['U-20', true], ['U-23', true], ['U-03', 'absorb'], ['U-18', true], ['U-22', undefined]]);
    const psychologist = companyFiscalProfileSchema.parse({ ...forfettario(), social_security: { scheme: 'cassa', cassa: 'TC21' }, forfettario: FORFETTARIO_DEFAULTS });
    expect(profileUncertainSettings(psychologist).find(setting => setting.id === 'U-18')).toEqual({ id: 'U-18', pointer: '/health_professional', value: undefined, is_default: false });
  });
});

describe('sanitizeProfileText', () => {
  it('projects the issuer name and seat, with pointers into the profile', () => {
    const profile = companyFiscalProfileSchema.parse(societa('srl', { identity: { vat_number: VAT, tax_code: VAT, name: { denomination: 'D\u2019Angelo SRL' } }, seat: { ...seat, street: 'Via dell\u2019Orso \u2013 3' } }));
    const result = sanitizeProfileText(profile);
    expect(result.value.identity.name).toEqual({ denomination: "D'Angelo SRL" });
    expect(result.value.seat.street).toBe("Via dell'Orso - 3");
    expect(result.changes.map(change => change.pointer)).toEqual(['/identity/name/denomination', '/seat/street', '/seat/street']);
    expect(result.value.identity.vat_number).toBe(profile.identity.vat_number);
    expect(sanitizeProfileText(companyFiscalProfileSchema.parse(ordinario()))).toMatchObject({ changed: false, changes: [], issues: [] });
  });
});

describe('OpenAPI', () => {
  it('converts the party and profile schemas to JSON Schema, for input and output', () => {
    for (const io of ['input', 'output'] as const) {
      expect(JSON.stringify(z.toJSONSchema(partySchema, { io }))).toContain('it_entity');
      expect(JSON.stringify(z.toJSONSchema(companyFiscalProfileSchema, { io }))).toContain('cockpit');
      expect(JSON.stringify(z.toJSONSchema(invoiceCriticalProfileSchema, { io }))).not.toContain('cockpit');
      expect(JSON.stringify(z.toJSONSchema(companyFiscalProfileRequestSchema, { io }))).not.toContain('attested_by');
    }
    // The delivery and name choices keep their shape in the schema.
    expect(JSON.stringify(z.toJSONSchema(partySchema))).toContain('"oneOf":[{"required":["recipient_code"]},{"required":["pec"]},{"required":["none"]}]');
    expect(JSON.stringify(z.toJSONSchema(companyFiscalProfileSchema))).toContain('"required":["first_name","last_name"]');
  });
});

describe('the issue catalogue', () => {
  it('has a distinct IT and EN message for every code', () => {
    for (const [code, definition] of Object.entries(DOMAIN_ISSUES)) {
      expect(definition.message.it.length, code).toBeGreaterThan(5);
      expect(definition.message.en.length, code).toBeGreaterThan(5);
      expect(definition.message.it, code).not.toBe(definition.message.en);
    }
    expect(domainIssueMessage('regime.rf02.not_supported', 'it')).toContain('RF02');
    expect(domainIssueMessage('unknown_code', 'en')).toBeUndefined();
  });

  it('maps every issue a profile or party schema can raise onto the catalogue, in IT and EN', () => {
    const f = forfettario();
    const profiles: unknown[] = [
      { ...f, tax_regime: 'RF02' }, { ...f, tax_regime: 'RF21' }, { ...f, tax_regime: 'XX99' }, { ...f, segment: 'nope', legal_form: 'llc', activity_kind: 'trader' },
      { ...societa('srl'), rea: undefined, contacts: { email: 'x' } }, { ...ordinario(), segment: 'societa', activity_kind: 'business' }, { ...f, vatNumber: VAT }, { ...f, seat: undefined },
      { ...f, bank_accounts: [{ iban: ids.iban(), label: '', default: 'yes' }] }, { ...f, bank_accounts: Array.from({ length: 11 }, () => ({ iban: ids.iban(), default: false })) },
      { ...f, social_security: { scheme: 'inps', cassa: 'TC99' } }, { ...f, forfettario: { ...FORFETTARIO_DEFAULTS, inps_recharge: { enabled: 1, rate: '5.00' }, stamp_duty_policy: 'split', c67_on_business_invoices: undefined } },
      societa('srl', { rea: { ...rea, share_capital: 1000, liquidation_status: 'LX' } as never }), { ...f, cockpit: { start_date: '2026-02-30', startup_rate: '5', gs_rate: '25.00', health: true, linked_parties: [{ relation: 'friend', name: '', customer: 'x' }], vies_registered: 'maybe' } },
      { ...f, identity: { ...f.identity, name: 'Sandbox Prova' } }, { ...f, identity: { ...f.identity, country: 'DE' } }, { ...f, approval_required: 'no' },
      { ...ordinario(), ordinario: { vat_default_rate: '21.00', esigibilita_default: 'S', withholding: { type: 'RT05', rate: '20', causale: 'AA' } } },
    ];
    const parties: unknown[] = [
      { type: 'company' }, { type: 'it_business' }, { type: 'it_business', name: '', vat_number: 'IT1', address: { street: 1, postal_code: '1', city: '', province: 'Roma', country: 'DE' }, delivery: { recipient_code: 'XXXXXXX', none: true } },
      { type: 'foreign_business', name: 'X', country: 'it', tax_id: ' ', address: { street: 'S', city: 'C', country: 'DEU', postal_code: '!!' }, email: 'a@b', courtesy_copy: 'yes' },
      { type: 'foreign_individual', first_name: 'A', last_name: 'B', country: 'DE', address: { street: 'S', city: 'C', country: 'DE' }, extra: 1 },
      { type: 'public_administration', name: 'P', tax_code: 'X', office_code: '1', address: {}, cig: '-', cup: '-' },
    ];
    const issues = [
      ...profiles.flatMap(input => companyFiscalProfileSchema.safeParse(input).error?.issues ?? []),
      ...parties.flatMap(input => partySchema.safeParse(input).error?.issues ?? []),
    ];
    expect(issues.length).toBeGreaterThan(60);
    for (const issue of issues) {
      if (issue.code === 'custom') expect(isDomainIssueCode(issue.message), issue.message).toBe(true);
      const mapped = toDomainIssue(issue);
      expect(isDomainIssueCode(mapped.code), JSON.stringify(issue)).toBe(true);
      expect(mapped.message.it.length && mapped.message.en.length).toBeTruthy();
      expect(mapped.pointer).toBe(issue.path.map(key => `/${String(key)}`).join(''));
    }
  });

  it('maps structural issues to generic codes with their details', () => {
    const [unknown] = partySchema.safeParse({ type: 'it_entity', name: 'X', tax_code: '12345678903', address: { street: 'S', postal_code: '00100', city: 'Roma', province: 'RM' }, vat_number: '1' }).error!.issues;
    expect(toDomainIssue(unknown!)).toMatchObject({ code: 'unknown_field', pointer: '', params: { keys: ['vat_number'] } });
    const [discriminator] = partySchema.safeParse({ type: 'company' }).error!.issues;
    expect(toDomainIssue(discriminator!)).toMatchObject({ code: 'invalid_option', pointer: '/type', params: { field: 'type' } });
    const [option] = companyFiscalProfileSchema.safeParse({ ...forfettario(), segment: 'nope' }).error!.issues;
    expect(toDomainIssue(option!)).toMatchObject({ code: 'invalid_option', pointer: '/segment', params: { options: ['forfettario', 'ordinario', 'societa'] } });
    const recipient = partySchema.safeParse({ type: 'it_entity', name: 'X', tax_code: '12345678903', address: { street: 'S', postal_code: '00100', city: 'Roma', province: 'RM' }, delivery: { recipient_code: '0000000' } }).error!.issues[0]!;
    expect(toDomainIssue(recipient)).toMatchObject({ code: 'invalid_recipient_code', pointer: '/delivery/recipient_code', sdi_code: '00311', message: DOMAIN_ISSUES.invalid_recipient_code.reasons!.placeholder });
    expect(domainIssueMessage('invalid_pec', 'en', 'sdi_mailbox')).toContain('sdiXX@pec.fatturapa.it');
    expect(domainIssueMessage('invalid_pec', 'en', 'no_such_reason')).toBe(DOMAIN_ISSUES.invalid_pec.message.en);
  });
});

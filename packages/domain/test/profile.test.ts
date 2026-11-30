import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  COCKPIT_FIELDS, companyFiscalProfileSchema, partySchema, createSyntheticIdentifiers, DOMAIN_ISSUES, domainIssueMessage, FORFETTARIO_DEFAULTS, forfettarioSettings, INVOICE_CRITICAL_FIELDS,
  invoiceCriticalProfileSchema, legalFormEntry, legalFormList, legalForms, pendingCockpitCards, profileIssues, profileUncertainSettings,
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
    ['two default bank accounts', { ...forfettario(), bank_accounts: [{ iban: ids.iban(), default: true }, { iban: ids.iban(), default: true }] }, ['profile.bank_accounts.single_default@bank_accounts']],
    ['no default bank account', { ...forfettario(), bank_accounts: [{ iban: ids.iban(), default: false }] }, ['profile.bank_accounts.single_default@bank_accounts']],
  ] as const)('refuses %s', (_name, input, expected) => {
    expect(codesOf(input)).toEqual(expected);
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
  const cockpit = { ateco2025: ['62.10.00'], ateco2007_for_coefficient: [{ code: '62.01.00', coefficient: '67.00', evidence: 'unique' }], start_date: '2026-03-01', startup_rate: '15', gs_rate: '26.07', health_professional: false, eligibility_flags: { employment_income_over_cap: false }, prior_collections_this_year: '1500.00', foreign_suppliers: true, vies_registered: 'unknown' } as const;

  it('validates the invoice-critical tier alone, and refuses cockpit data there', () => {
    expect(codesOf(forfettario(), invoiceCriticalProfileSchema)).toEqual([]);
    expect(codesOf({ ...forfettario(), cockpit }, invoiceCriticalProfileSchema)).toEqual(['Unrecognized key: "cockpit"@']);
    expect(codesOf({ ...forfettario(), cockpit })).toEqual([]);
    expect(INVOICE_CRITICAL_FIELDS).not.toContain('cockpit');
    expect(COCKPIT_FIELDS).toContain('ateco2025');
  });

  it('lists the cockpit cards still to complete, for forfettari only', () => {
    expect(pendingCockpitCards(companyFiscalProfileSchema.parse(forfettario()))).toEqual(['activity', 'rate', 'contributions', 'requirements', 'year_to_date', 'foreign_suppliers', 'health']);
    expect(pendingCockpitCards(companyFiscalProfileSchema.parse({ ...forfettario(), cockpit }))).toEqual([]);
    expect(pendingCockpitCards(companyFiscalProfileSchema.parse({ ...forfettario(), cockpit: { ...cockpit, startup_rate: '5' } }))).toEqual(['rate']);
    expect(pendingCockpitCards(companyFiscalProfileSchema.parse(ordinario()))).toEqual([]);
  });

  it('stores the 5% start-up attestation with who, when, the answers and the rule pack', () => {
    const attestation = { attested_by: 'usr_01', attested_at: '2026-11-30T10:00:00+01:00', rules_version: 'it-2026.1', answers: { no_activity_in_prior_three_years: true, not_mere_continuation: true, predecessor_revenue_within_limit: true } };
    expect(codesOf({ ...forfettario(), cockpit: { ...cockpit, startup_rate: '5', startup_attestation: attestation } })).toEqual([]);
    expect(codesOf({ ...forfettario(), cockpit: { startup_attestation: { ...attestation, answers: { no_activity_in_prior_three_years: true } } } })).toHaveLength(2);
  });
});

describe('[U] settings', () => {
  it('fills forfettario defaults explicitly, with their register IDs', () => {
    const { settings, defaults_applied } = forfettarioSettings({ stamp_duty_policy: 'absorb' });
    expect(settings).toEqual({ ...FORFETTARIO_DEFAULTS, stamp_duty_policy: 'absorb' });
    expect(defaults_applied).toEqual([
      { pointer: '/forfettario/inps_recharge', value: { enabled: false, rate: '4.00' } },
      { pointer: '/forfettario/eu_services_nature', value: 'N2.2', uncertainty: 'U-05' },
      { pointer: '/forfettario/recharge_in_social_security_base', value: false, uncertainty: 'U-19' },
      { pointer: '/forfettario/c67_on_business_invoices', value: true, uncertainty: 'U-23' },
      { pointer: '/forfettario/eu_services_reverse_charge_note', value: true, uncertainty: 'U-20' },
    ]);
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
    expect(profileUncertainSettings(companyFiscalProfileSchema.parse({ ...ordinario(), foreign_consumer_placeholder: 'abc123' }))).toEqual([
      { id: 'U-13', pointer: '/ordinario/withholding/causale', value: 'A', is_default: true },
      { id: 'U-22', pointer: '/foreign_consumer_placeholder', value: 'ABC123', is_default: false },
    ]);
  });
});

describe('OpenAPI', () => {
  it('converts the party and profile schemas to JSON Schema, for input and output', () => {
    for (const io of ['input', 'output'] as const) {
      expect(JSON.stringify(z.toJSONSchema(partySchema, { io }))).toContain('it_entity');
      expect(JSON.stringify(z.toJSONSchema(companyFiscalProfileSchema, { io }))).toContain('cockpit');
      expect(JSON.stringify(z.toJSONSchema(invoiceCriticalProfileSchema, { io }))).not.toContain('cockpit');
    }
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

  it('covers every code a profile or party schema can raise', () => {
    const raised = new Set<string>();
    const inputs = [{ ...forfettario(), tax_regime: 'RF02' }, { ...societa('srl'), rea: undefined, contacts: { email: 'x' } }, { ...ordinario(), segment: 'societa', activity_kind: 'business' }];
    for (const input of inputs) for (const issue of companyFiscalProfileSchema.safeParse(input).error?.issues ?? []) raised.add(issue.message);
    for (const code of raised) expect(DOMAIN_ISSUES, code).toHaveProperty([code]);
  });
});

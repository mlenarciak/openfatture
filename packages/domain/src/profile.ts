/**
 * The company fiscal profile (plan §3.3 `CompanyFiscalProfile`; UX-01, UX-03, FISC-03).
 *
 * Two tiers (UX-01):
 * - **invoice-critical** data, asked at onboarding, is everything a correct invoice needs:
 *   segment, legal form, regime, professional or business activity, identity, seat, REA,
 *   contacts, bank accounts, social security, and the forfettario or ordinario settings;
 * - **cockpit-critical** data (`cockpit`) feeds the forfettario dashboard and is asked later, from
 *   dashboard cards: ATECO and coefficient, the 5% start-up attestation, eligibility, collections.
 *
 * `invoiceCriticalProfileSchema` validates the first tier alone; `companyFiscalProfileSchema`
 * validates both. Both apply the segment invariants of `profileIssues`, whose issue codes have
 * IT/EN messages in `DOMAIN_ISSUES`.
 *
 * The [U] settings (plan §3.9) have no hidden schema defaults: `forfettarioSettings()` fills them
 * and lists what it filled, and `profileUncertainSettings()` reports every one in effect.
 */
import { z } from 'zod';
import { causalePagamentoSchema, regimeFiscaleSchema, socioUnicoSchema, statoLiquidazioneSchema, tipoCassaSchema } from './codes/index.js';
import type { BilingualText } from './codes/code-list.js';
import { civilDateSchema } from './civil-date.js';
import { validateCodiceFiscale, validateIban } from './identifiers.js';
import { DOMAIN_ISSUES, type DomainIssueCode } from './issues.js';
import { legalFormEntry, legalForms } from './legal-forms.js';
import { amountSchema, percentageSchema } from './money.js';
import { codiceFiscaleSchema, contactEmailSchema, fatturapaTextSchema, foreignTaxIdSchema, italianAddressSchema, normalizedIdentifierSchema, partitaIvaSchema, pecSchema } from './parties.js';
import { FATTURAPA_TEXT_FIELDS } from './sanitize.js';

export const segments = ['forfettario', 'ordinario', 'societa'] as const;
/** F (forfettario), O (ordinario individual), S (società, studio associato or ente): the onboarding paths of §2.1.2. */
export type Segment = (typeof segments)[number];
export const activityKinds = ['professional', 'business'] as const;
/** Lavoro autonomo or impresa (FISC-03): it decides withholding, cassa and the c.67 wording. */
export type ActivityKind = (typeof activityKinds)[number];
export const socialSecuritySchemes = ['gestione_separata', 'cassa', 'artigiani_commercianti', 'unknown'] as const;
export type SocialSecurityScheme = (typeof socialSecuritySchemes)[number];

const nonNegativeAmount = amountSchema.check(ctx => {
  if (ctx.value.startsWith('-')) ctx.issues.push({ code: 'custom', message: 'invalid_amount_negative', input: ctx.value });
});
const positivePercentage = percentageSchema.check(ctx => {
  if (/^0+\.00$/.test(ctx.value)) ctx.issues.push({ code: 'custom', message: 'invalid_rate_zero', input: ctx.value });
});

// ---------------------------------------------------------------------------------------------
// Invoice-critical tier
// ---------------------------------------------------------------------------------------------

const personNameSchema = z.strictObject({
  first_name: fatturapaTextSchema(FATTURAPA_TEXT_FIELDS.nome),
  last_name: fatturapaTextSchema(FATTURAPA_TEXT_FIELDS.cognome),
  title: fatturapaTextSchema(FATTURAPA_TEXT_FIELDS.titolo).optional(),
});
const denominationSchema = z.strictObject({ denomination: fatturapaTextSchema(FATTURAPA_TEXT_FIELDS.denominazione) });

export const issuerIdentitySchema = z.strictObject({
  vat_number: partitaIvaSchema,
  tax_code: codiceFiscaleSchema(),
  country: z.literal('IT', { error: 'invalid_country' }).default('IT'),
  name: z.union([denominationSchema, personNameSchema], { error: 'invalid_text' }),
});

/** XSD `IscrizioneREAType`. Required only for legal forms registered in the Registro delle Imprese. */
export const reaSchema = z.strictObject({
  office: normalizedIdentifierSchema('invalid_province', value => (/^[A-Z]{2}$/.test(value) ? undefined : 'format'), 'Province of the REA office (Ufficio).', 'RM'),
  number: z.string({ error: 'invalid_rea_number' }).trim().regex(/^[\x20-\x7E]{1,20}$/, { error: 'invalid_rea_number' }),
  share_capital: nonNegativeAmount.optional(),
  sole_shareholder: socioUnicoSchema.optional(),
  liquidation_status: statoLiquidazioneSchema,
});

export const contactsSchema = z.strictObject({
  email: contactEmailSchema,
  pec: pecSchema.optional(),
  /** XSD `TelFaxType`: 5 to 12 characters; spaces are removed. */
  phone: normalizedIdentifierSchema('invalid_phone', value => (/^[\x21-\x7E]{5,12}$/.test(value) ? undefined : 'format'), 'Phone number, 5 to 12 characters (FatturaPA Telefono).', '0612345678').optional(),
});

export const bankAccountSchema = z.strictObject({
  iban: normalizedIdentifierSchema('invalid_iban', value => { const check = validateIban(value); return check.valid ? undefined : check.reason; }, 'IBAN in electronic format (spaces are removed).', 'IT60X0542811101000000123456'),
  bic: normalizedIdentifierSchema('invalid_bic', value => (/^[A-Z]{6}[A-Z2-9][A-NP-Z0-9]([A-Z0-9]{3})?$/.test(value) ? undefined : 'format'), 'BIC (SWIFT code).', 'BPPIITRRXXX').optional(),
  label: z.string().trim().min(1).max(80).optional(),
  default: z.boolean(),
});

export const socialSecuritySchema = z.strictObject({
  scheme: z.enum(socialSecuritySchemes),
  /** The professional pension fund, with scheme `cassa`. */
  cassa: tipoCassaSchema.optional(),
});

/** Forfettario (RF19) invoicing settings. Every [U] item is an explicit value here (plan §3.9). */
export const forfettarioSettingsSchema = z.strictObject({
  /** Rivalsa INPS 4% (Gestione separata only), as a TC22 cassa block by default (U-06). */
  inps_recharge: z.strictObject({ enabled: z.boolean(), rate: z.literal('4.00') }),
  /** Who bears the €2 stamp duty: recharged on the invoice (default) or absorbed (U-03 warning). */
  stamp_duty_policy: z.enum(['charge_customer', 'absorb']),
  /** U-05: Natura for services to EU businesses. Default N2.2; N2.1 with a warning. */
  eu_services_nature: z.enum(['N2.2', 'N2.1']),
  /** U-19: is the recharged stamp duty part of the rivalsa or cassa base? Default no. */
  recharge_in_social_security_base: z.boolean(),
  /** U-23: print the c.67 "non soggetta a ritenuta" Causale on business (non-professional) invoices too. Default yes. */
  c67_on_business_invoices: z.boolean(),
  /** U-20: the "Inversione contabile" Causale on services to EU businesses. Default yes. [reviewer, unverified] */
  eu_services_reverse_charge_note: z.boolean(),
  /** The cassa integrativo charged on invoices by a forfettario enrolled in a cassa professionale (rate "da verificare"). */
  cassa: z.strictObject({ type: tipoCassaSchema, rate: positivePercentage }).optional(),
});
export type ForfettarioSettings = z.output<typeof forfettarioSettingsSchema>;

/** Ordinario and società (RF01) settings. */
export const ordinarioSettingsSchema = z.strictObject({
  vat_default_rate: z.enum(['22.00', '10.00', '5.00', '4.00']),
  /** I (immediata) or D (differita, IVA per cassa). S (split payment, PA) is v1.1. */
  esigibilita_default: z.enum(['I', 'D']),
  /** Default withholding for professionals, applied only to withholding-agent customers (FISC-03). U-13 on `causale`. */
  withholding: z.strictObject({ type: z.enum(['RT01', 'RT02']), rate: positivePercentage, causale: causalePagamentoSchema }).optional(),
  /** The DatiCassaPrevidenziale block for professionals: TC22 for the INPS 4% recharge, or the cassa. */
  cassa: z.strictObject({ type: tipoCassaSchema, rate: positivePercentage, withholding_on_cassa: z.boolean() }).optional(),
});
export type OrdinarioSettings = z.output<typeof ordinarioSettingsSchema>;

const invoiceCriticalShape = {
  segment: z.enum(segments),
  legal_form: z.enum(legalForms),
  /** RF21 is not accepted (v1 never issues it); RF02 parses and is refused with `regime.rf02.not_supported`. */
  tax_regime: regimeFiscaleSchema,
  activity_kind: z.enum(activityKinds),
  identity: issuerIdentitySchema,
  seat: italianAddressSchema,
  rea: reaSchema.optional(),
  contacts: contactsSchema,
  bank_accounts: z.array(bankAccountSchema).max(10).default([]),
  /** Required for individuals and studi associati; "unknown" is allowed and adds a checklist item. */
  social_security: socialSecuritySchema.optional(),
  forfettario: forfettarioSettingsSchema.optional(),
  ordinario: ordinarioSettingsSchema.optional(),
  /** U-22: the IdCodice used for a foreign consumer with no tax ID. No default: the company sets it. */
  foreign_consumer_placeholder: foreignTaxIdSchema.optional(),
  /** 4-eyes approval before sending. */
  approval_required: z.boolean().optional(),
};

// ---------------------------------------------------------------------------------------------
// Cockpit-critical tier
// ---------------------------------------------------------------------------------------------

const yesNoUnknown = z.union([z.boolean(), z.literal('unknown')]);
const atecoCode = z.string({ error: 'invalid_ateco_code' }).regex(/^\d{2}\.\d{2}\.\d{2}$/, { error: 'invalid_ateco_code' });

/**
 * The three conditions of the 5% start-up rate (L. 190/2014 art. 1 c. 65; from 2027 TUIR art. 235
 * c. 2) [V: R:forfettario §3.5]. The user attests them; OpenFatture never decides them.
 */
export const startupRateConditions = Object.freeze({
  no_activity_in_prior_three_years: { it: 'Nei tre anni precedenti non hai svolto attività d\'impresa, artistica o professionale, anche in forma associata o familiare.', en: 'In the three previous years you carried on no business, artistic or professional activity, including in associated or family form.' },
  not_mere_continuation: { it: 'L\'attività non è la semplice prosecuzione di un precedente lavoro dipendente o autonomo (salvo la pratica obbligatoria).', en: 'The activity is not a mere continuation of previous employment or self-employment (mandatory internships excepted).' },
  predecessor_revenue_within_limit: { it: 'Se prosegui l\'attività di un altro soggetto, i suoi ricavi dell\'anno precedente non superavano il limite del regime.', en: 'If you continue someone else\'s business, their revenue of the previous year was within the regime limit.' },
} satisfies Record<string, BilingualText>);

const attestationBase = {
  /** The user who attested (a user id). */
  attested_by: z.string().trim().min(1).max(128),
  attested_at: z.iso.datetime({ offset: true }),
  /** The rule pack the answers were given against, such as `it-2026.1`. */
  rules_version: z.string().trim().min(1).max(64),
};
export const startupAttestationSchema = z.strictObject({
  ...attestationBase,
  answers: z.strictObject({ no_activity_in_prior_three_years: z.boolean(), not_mere_continuation: z.boolean(), predecessor_revenue_within_limit: z.boolean() }),
});

export const linkedPartySchema = z.strictObject({
  /** Current or former employer, or a company the user directs or controls (the prevalence and exclusion checks). */
  relation: z.enum(['current_employer', 'former_employer', 'directed_company', 'controlled_company']),
  name: z.string().trim().min(1).max(200),
  vat_number: partitaIvaSchema.optional(),
  tax_code: codiceFiscaleSchema().optional(),
  customer: z.string().regex(/^cus_[0-9A-Za-z]{1,64}$/).optional(),
});

/** The eligibility checklist (an amber/red list, never a blocking gate). */
export const eligibilityFlagsSchema = z.strictObject({
  employment_income_over_cap: yesNoUnknown.optional(),
  invoices_current_or_former_employer: yesNoUnknown.optional(),
  holds_partnership_or_controlled_company: yesNoUnknown.optional(),
  tax_resident_in_italy: yesNoUnknown.optional(),
});

const cockpitShape = {
  ateco2025: z.array(atecoCode).max(20).optional(),
  ateco2007_for_coefficient: z.array(z.strictObject({ code: atecoCode, coefficient: positivePercentage, evidence: z.enum(['unique', 'user_choice']) })).max(20).optional(),
  start_date: civilDateSchema.optional(),
  startup_rate: z.enum(['5', '15', 'unknown']).optional(),
  startup_attestation: startupAttestationSchema.optional(),
  gs_rate: z.enum(['24.00', '26.07']).optional(),
  health_professional: z.boolean().optional(),
  linked_parties: z.array(linkedPartySchema).max(50).optional(),
  prior_collections_this_year: nonNegativeAmount.optional(),
  eligibility_flags: eligibilityFlagsSchema.optional(),
  foreign_suppliers: z.boolean().optional(),
  vies_registered: yesNoUnknown.optional(),
};
export const cockpitProfileSchema = z.strictObject(cockpitShape);
export type CockpitProfile = z.output<typeof cockpitProfileSchema>;

/** The top-level fields of each tier. */
export const INVOICE_CRITICAL_FIELDS = Object.freeze(Object.keys(invoiceCriticalShape) as Array<keyof typeof invoiceCriticalShape>);
export const COCKPIT_FIELDS = Object.freeze(Object.keys(cockpitShape) as Array<keyof typeof cockpitShape>);

// ---------------------------------------------------------------------------------------------
// Segment invariants
// ---------------------------------------------------------------------------------------------

type InvoiceCriticalShape = z.output<z.ZodObject<typeof invoiceCriticalShape>>;
export type ProfileRuleCode = Extract<DomainIssueCode, `regime.${string}` | `profile.${string}`>;
export interface ProfileIssue {
  readonly code: ProfileRuleCode;
  readonly path: readonly (string | number)[];
  /** JSON pointer of `path`. */
  readonly pointer: string;
  readonly message: BilingualText;
  readonly params?: Readonly<Record<string, string>>;
  readonly source_url?: string;
}

const pointerOf = (path: readonly (string | number)[]) => (path.length === 0 ? '' : `/${path.join('/')}`);
function makeIssue(code: ProfileRuleCode, path: readonly (string | number)[], params?: Record<string, string>): ProfileIssue {
  const definition: { message: BilingualText; source_url?: string } = DOMAIN_ISSUES[code];
  return { code, path, pointer: pointerOf(path), message: definition.message, ...(params ? { params } : {}), ...(definition.source_url ? { source_url: definition.source_url } : {}) };
}

/** The regime each segment uses in v1 (plan §2.1.2). */
export const SEGMENT_REGIME: Readonly<Record<Segment, 'RF19' | 'RF01'>> = Object.freeze({ forfettario: 'RF19', ordinario: 'RF01', societa: 'RF01' });

/**
 * The segment invariants (PR-08, UX-03, FISC-03), checked on an already well-formed profile:
 * - F ⇒ RF19 and an individual; O ⇒ an individual; S ⇒ not an individual;
 * - RF02 is recognised and refused (`regime.rf02.not_supported`); other regimes are not supported in v1;
 * - REA and PEC are required only for legal forms registered in the Registro delle Imprese;
 *   a studio associato is professional (withholding and cassa allowed) with no REA, and an
 *   association or other entity needs no REA;
 * - withholding and the cassa block are for professionals only, and the cassa type follows the
 *   social-security scheme; the 4% INPS recharge needs Gestione separata.
 */
export function profileIssues(profile: InvoiceCriticalShape): ProfileIssue[] {
  const issues: ProfileIssue[] = [];
  const form = legalFormEntry(profile.legal_form);
  const scheme = profile.social_security?.scheme;

  // Regime and segment
  if (profile.tax_regime === 'RF02') issues.push(makeIssue('regime.rf02.not_supported', ['tax_regime']));
  else if (profile.tax_regime !== SEGMENT_REGIME[profile.segment]) {
    issues.push(profile.tax_regime === 'RF01' || profile.tax_regime === 'RF19'
      ? makeIssue('profile.segment.regime_mismatch', ['tax_regime'], { segment: profile.segment, expected: SEGMENT_REGIME[profile.segment] })
      : makeIssue('regime.not_supported', ['tax_regime'], { regime: profile.tax_regime }));
  }
  if (profile.segment !== 'societa' && !form.natural_person) issues.push(makeIssue('profile.segment.requires_individual', ['legal_form'], { segment: profile.segment }));
  if (profile.segment === 'societa' && form.natural_person) issues.push(makeIssue('profile.segment.requires_legal_entity', ['legal_form']));

  // Identity
  const isPersonName = 'first_name' in profile.identity.name;
  if (form.natural_person && !isPersonName) issues.push(makeIssue('profile.identity.person_name_required', ['identity', 'name']));
  if (!form.natural_person && isPersonName) issues.push(makeIssue('profile.identity.denomination_required', ['identity', 'name']));
  const taxCode = validateCodiceFiscale(profile.identity.tax_code);
  const expectedKind = form.natural_person ? 'person' : 'entity';
  if (taxCode.valid && taxCode.kind !== expectedKind) issues.push(makeIssue('profile.identity.tax_code_kind', ['identity', 'tax_code'], { expected: expectedKind }));

  // Activity kind
  if (form.professional_only && profile.activity_kind !== 'professional') issues.push(makeIssue('profile.activity_kind.studio_associato_is_professional', ['activity_kind']));
  if (!form.professional_allowed && profile.activity_kind === 'professional') issues.push(makeIssue('profile.activity_kind.professional_not_allowed', ['activity_kind'], { legal_form: profile.legal_form }));

  // Registro delle Imprese
  if (form.registro_imprese && !profile.rea) issues.push(makeIssue('profile.rea.required', ['rea'], { legal_form: profile.legal_form }));
  if (form.registro_imprese && !profile.contacts.pec) issues.push(makeIssue('profile.contacts.pec_required', ['contacts', 'pec'], { legal_form: profile.legal_form }));

  // Social security
  if ((form.natural_person || form.professional_only) && !profile.social_security) issues.push(makeIssue('profile.social_security.required', ['social_security']));
  if (profile.social_security) {
    const { cassa } = profile.social_security;
    if (scheme === 'cassa' && !cassa) issues.push(makeIssue('profile.social_security.cassa_required', ['social_security', 'cassa']));
    if (scheme !== 'cassa' && cassa) issues.push(makeIssue('profile.social_security.cassa_not_applicable', ['social_security', 'cassa']));
    if (scheme === 'cassa' && (cassa === 'TC22' || cassa === 'TC07')) issues.push(makeIssue('profile.social_security.cassa_invalid', ['social_security', 'cassa'], { cassa }));
  }

  // Forfettario settings
  if (profile.segment === 'forfettario' && !profile.forfettario) issues.push(makeIssue('profile.forfettario.required', ['forfettario']));
  if (profile.segment !== 'forfettario' && profile.forfettario) issues.push(makeIssue('profile.forfettario.not_applicable', ['forfettario']));
  if (profile.segment === 'forfettario' && profile.forfettario) {
    const settings = profile.forfettario;
    if (settings.inps_recharge.enabled && scheme !== 'gestione_separata') issues.push(makeIssue('profile.forfettario.inps_recharge_requires_gestione_separata', ['forfettario', 'inps_recharge', 'enabled']));
    if (settings.cassa && (scheme !== 'cassa' || settings.cassa.type !== profile.social_security?.cassa)) issues.push(makeIssue('profile.forfettario.cassa_mismatch', ['forfettario', 'cassa', 'type']));
  }

  // Ordinario settings
  if (profile.segment !== 'forfettario' && !profile.ordinario) issues.push(makeIssue('profile.ordinario.required', ['ordinario']));
  if (profile.segment === 'forfettario' && profile.ordinario) issues.push(makeIssue('profile.ordinario.not_applicable', ['ordinario']));
  if (profile.segment !== 'forfettario' && profile.ordinario) {
    const { withholding, cassa } = profile.ordinario;
    if (withholding && profile.activity_kind !== 'professional') issues.push(makeIssue('profile.withholding.requires_professional', ['ordinario', 'withholding']));
    if (cassa && profile.activity_kind !== 'professional') issues.push(makeIssue('profile.cassa.requires_professional', ['ordinario', 'cassa']));
    else if (cassa) {
      const expected = scheme === 'gestione_separata' ? 'TC22' : scheme === 'cassa' ? profile.social_security?.cassa : undefined;
      if (cassa.type !== expected) issues.push(makeIssue('profile.cassa.scheme_mismatch', ['ordinario', 'cassa', 'type'], { scheme: scheme ?? 'missing' }));
    }
  }

  // Bank accounts
  if (profile.bank_accounts.length > 0 && profile.bank_accounts.filter(account => account.default).length !== 1) issues.push(makeIssue('profile.bank_accounts.single_default', ['bank_accounts']));
  return issues;
}

const refineProfile = (profile: InvoiceCriticalShape, ctx: z.RefinementCtx) => {
  for (const issue of profileIssues(profile)) ctx.addIssue({ code: 'custom', message: issue.code, path: [...issue.path], ...(issue.params ? { params: issue.params } : {}) });
};

/** The invoice-critical tier alone, with the segment invariants: what onboarding must collect. */
export const invoiceCriticalProfileSchema = z.strictObject(invoiceCriticalShape).superRefine(refineProfile)
  .meta({ description: 'Invoice-critical company fiscal profile: everything a correct invoice needs.' });
/** The full profile: the invoice-critical tier plus the optional cockpit tier. */
export const companyFiscalProfileSchema = z.strictObject({ ...invoiceCriticalShape, cockpit: cockpitProfileSchema.optional() }).superRefine(refineProfile)
  .meta({ description: 'Company fiscal profile. Stored per mode: the live profile is authoritative, the test profile is a copy.' });
export type InvoiceCriticalProfile = z.output<typeof invoiceCriticalProfileSchema>;
export type CompanyFiscalProfile = z.output<typeof companyFiscalProfileSchema>;
export type CompanyFiscalProfileInput = z.input<typeof companyFiscalProfileSchema>;

// ---------------------------------------------------------------------------------------------
// [U] settings and cockpit completeness
// ---------------------------------------------------------------------------------------------

export type ProfileUncertaintyId = 'U-05' | 'U-13' | 'U-19' | 'U-20' | 'U-22' | 'U-23';

/** The defaults of the forfettario settings. The [U] ones carry their register ID in `FORFETTARIO_UNCERTAIN_SETTINGS`. */
export const FORFETTARIO_DEFAULTS: Readonly<ForfettarioSettings> = Object.freeze({
  inps_recharge: Object.freeze({ enabled: false, rate: '4.00' as const }),
  stamp_duty_policy: 'charge_customer' as const,
  eu_services_nature: 'N2.2' as const,
  recharge_in_social_security_base: false,
  c67_on_business_invoices: true,
  eu_services_reverse_charge_note: true,
});
export const FORFETTARIO_UNCERTAIN_SETTINGS = Object.freeze([
  { id: 'U-05', key: 'eu_services_nature' },
  { id: 'U-19', key: 'recharge_in_social_security_base' },
  { id: 'U-20', key: 'eu_services_reverse_charge_note' },
  { id: 'U-23', key: 'c67_on_business_invoices' },
] as const satisfies ReadonlyArray<{ id: ProfileUncertaintyId; key: keyof ForfettarioSettings }>);
/** U-13: the CausalePagamento default for professionals' withholding. */
export const WITHHOLDING_CAUSALE_DEFAULT = 'A' as const;

export interface ProfileDefaultApplied {
  readonly pointer: string;
  readonly value: unknown;
  readonly uncertainty?: ProfileUncertaintyId;
}

/** Completes partial forfettario settings with the defaults, and lists every default it applied. */
export function forfettarioSettings(partial: Partial<ForfettarioSettings> = {}): { settings: ForfettarioSettings; defaults_applied: ProfileDefaultApplied[] } {
  const settings = { ...FORFETTARIO_DEFAULTS, ...partial } as ForfettarioSettings;
  const defaults_applied: ProfileDefaultApplied[] = [];
  for (const key of Object.keys(FORFETTARIO_DEFAULTS) as Array<keyof ForfettarioSettings>) {
    if (partial[key] !== undefined) continue;
    const uncertainty = FORFETTARIO_UNCERTAIN_SETTINGS.find(setting => setting.key === key)?.id;
    defaults_applied.push({ pointer: `/forfettario/${key}`, value: FORFETTARIO_DEFAULTS[key], ...(uncertainty ? { uncertainty } : {}) });
  }
  return { settings: { ...settings, inps_recharge: { ...settings.inps_recharge } }, defaults_applied };
}

export interface UncertainSetting {
  readonly id: ProfileUncertaintyId;
  readonly pointer: string;
  /** `undefined` when the setting is not set (U-22 has no default). */
  readonly value: unknown;
  readonly is_default: boolean;
}

/** The [U] settings in effect for a profile, so the UI can show each one with its warning (plan §3.9). */
export function profileUncertainSettings(profile: InvoiceCriticalProfile): UncertainSetting[] {
  const settings: UncertainSetting[] = [];
  if (profile.forfettario) {
    for (const { id, key } of FORFETTARIO_UNCERTAIN_SETTINGS) settings.push({ id, pointer: `/forfettario/${key}`, value: profile.forfettario[key], is_default: profile.forfettario[key] === FORFETTARIO_DEFAULTS[key] });
  }
  if (profile.ordinario?.withholding) settings.push({ id: 'U-13', pointer: '/ordinario/withholding/causale', value: profile.ordinario.withholding.causale, is_default: profile.ordinario.withholding.causale === WITHHOLDING_CAUSALE_DEFAULT });
  settings.push({ id: 'U-22', pointer: '/foreign_consumer_placeholder', value: profile.foreign_consumer_placeholder, is_default: false });
  return settings;
}

/** The forfettario dashboard cards that collect the cockpit tier (§2.1.2). */
export const cockpitCards = ['activity', 'rate', 'contributions', 'requirements', 'year_to_date', 'foreign_suppliers', 'health'] as const;
export type CockpitCard = (typeof cockpitCards)[number];

/** The cockpit cards still to complete, in display order. Only forfettario profiles have a cockpit. */
export function pendingCockpitCards(profile: CompanyFiscalProfile): CockpitCard[] {
  if (profile.segment !== 'forfettario') return [];
  const cockpit = profile.cockpit ?? {};
  const pending: CockpitCard[] = [];
  if (!cockpit.ateco2025?.length || !cockpit.ateco2007_for_coefficient?.length) pending.push('activity');
  if (!cockpit.start_date || !cockpit.startup_rate || cockpit.startup_rate === 'unknown' || (cockpit.startup_rate === '5' && !cockpit.startup_attestation)) pending.push('rate');
  if (profile.social_security?.scheme === 'gestione_separata' && !cockpit.gs_rate) pending.push('contributions');
  if (!cockpit.eligibility_flags) pending.push('requirements');
  if (cockpit.prior_collections_this_year === undefined) pending.push('year_to_date');
  if (cockpit.foreign_suppliers === undefined || cockpit.vies_registered === undefined) pending.push('foreign_suppliers');
  if (cockpit.health_professional === undefined) pending.push('health');
  return pending;
}


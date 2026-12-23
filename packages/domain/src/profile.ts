/**
 * The company fiscal profile (plan §3.3 `CompanyFiscalProfile`; UX-01, UX-03, FISC-03).
 *
 * Two tiers (UX-01):
 * - **invoice-critical** data, asked at onboarding, is everything a correct invoice needs:
 *   segment, legal form, regime, professional or business activity, identity, seat, REA,
 *   contacts, bank accounts, social security, the forfettario or ordinario settings, and the
 *   health-professional flag (it decides whether SdI may be used at all, U-18);
 * - **cockpit-critical** data (`cockpit`) feeds the forfettario dashboard and is asked later, from
 *   dashboard cards: ATECO and coefficient, the 5% start-up attestation, eligibility, collections.
 *
 * `invoiceCriticalProfileSchema` validates the first tier alone; `companyFiscalProfileSchema`
 * validates both, as stored. `companyFiscalProfileRequestSchema` is what API handlers parse: the
 * start-up attestation carries only the answers, and the server adds who, when and the rule pack
 * (`attestStartupConditions`). All apply the segment invariants of `profileIssues`, whose issue
 * codes have IT/EN messages in `DOMAIN_ISSUES`.
 *
 * The [U] settings (plan §3.9) have no hidden schema defaults: `forfettarioSettings()` fills them
 * and lists what it filled, and `profileUncertainSettings()` reports every one in effect.
 */
import { z } from 'zod';
import { causalePagamentoSchema, regimeFiscaleSchema, socioUnicoSchema, statoLiquidazioneSchema, tipoCassaSchema } from './codes/index.js';
import type { BilingualText, Confidence } from './codes/code-list.js';
import type { DefaultApplied } from './invoice/explain.js';
import { civilDateSchema } from './civil-date.js';
import { validateCodiceFiscale, validateIban } from './identifiers.js';
import { DOMAIN_ISSUES, type DomainIssueCode } from './issues.js';
import { legalFormEntry, legalForms } from './legal-forms.js';
import { amountSchema, percentageSchema } from './money.js';
import { codiceFiscaleSchema, contactEmailSchema, dropUndefinedKeys, fatturapaTextSchema, foreignConsumerPlaceholderSchema, italianAddressSchema, normalizedIdentifierSchema, partitaIvaSchema, pecSchema } from './parties.js';
import { FATTURAPA_TEXT_FIELDS, sanitizeFields, type SanitizedFields, type SanitizeFieldPath, type SanitizeOptions } from './sanitize.js';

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

/** Denominazione, or Nome + Cognome (+ Titolo): the XSD choice (00200). */
export type IssuerName = { denomination: string } | { first_name: string; last_name: string; title?: string };
const PERSON_NAME_KEYS = ['first_name', 'last_name', 'title'] as const;
const issuerNameObject = z.strictObject({
  denomination: fatturapaTextSchema(FATTURAPA_TEXT_FIELDS.denominazione).optional(),
  first_name: fatturapaTextSchema(FATTURAPA_TEXT_FIELDS.nome).optional(),
  last_name: fatturapaTextSchema(FATTURAPA_TEXT_FIELDS.cognome).optional(),
  title: fatturapaTextSchema(FATTURAPA_TEXT_FIELDS.titolo).optional(),
}).superRefine((name, ctx) => {
  // Chosen by key, so a too-long or missing field reports its own code and pointer.
  if (typeof name !== 'object' || name === null) return;
  const has = (key: string) => (name as Record<string, unknown>)[key] !== undefined;
  if (has('denomination')) {
    if (PERSON_NAME_KEYS.some(has)) ctx.addIssue({ code: 'custom', message: 'invalid_name', input: name });
    return;
  }
  if (!has('first_name') && !has('last_name')) ctx.addIssue({ code: 'custom', message: 'invalid_name', input: name });
  else for (const key of ['first_name', 'last_name'] as const) if (!has(key)) ctx.addIssue({ code: 'custom', message: 'required', path: [key], input: undefined });
}, { when: () => true }).overwrite(dropUndefinedKeys).meta({
  description: 'Either `denomination`, or `first_name` and `last_name` (with an optional `title`).',
  oneOf: [
    { required: ['denomination'], not: { anyOf: PERSON_NAME_KEYS.map(key => ({ required: [key] })) } },
    { required: ['first_name', 'last_name'], not: { required: ['denomination'] } },
  ],
});

export const issuerIdentitySchema = z.strictObject({
  vat_number: partitaIvaSchema,
  tax_code: codiceFiscaleSchema(),
  country: z.literal('IT', { error: 'invalid_italian_country' }).default('IT'),
  name: issuerNameObject as unknown as z.ZodType<IssuerName, IssuerName>,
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

/** Additional activities selected independently on each invoice of a multi-activity company. */
export const operationRegimes = ['RF11', 'RF18'] as const;
export type OperationRegime = (typeof operationRegimes)[number];

/** Ordinario and società (RF01) settings. */
export const ordinarioSettingsSchema = z.strictObject({
  vat_default_rate: z.enum(['22.00', '10.00', '5.00', '4.00']),
  additional_tax_regimes: z.array(z.enum(operationRegimes)).max(operationRegimes.length)
    .meta({ uniqueItems: true, description: 'Optional activities of an RF01 business S.r.l. or S.r.l.s. Select an enabled code on each applicable invoice with operation_regime. RF11 covers travel agencies. RF18 (Other) supports explicitly exempt N4 sales.' }).optional(),
  /** I (immediata) or D (differita, IVA per cassa). S (split payment, PA) is v1.1. */
  esigibilita_default: z.enum(['I', 'D']),
  /**
   * Default withholding for professionals, applied only to withholding-agent customers (FISC-03).
   * U-13 on `causale`. RT01 (persone fisiche) for an individual; a studio associato may use either.
   */
  withholding: z.strictObject({ type: z.enum(['RT01', 'RT02']), rate: positivePercentage, causale: causalePagamentoSchema }).optional(),
  /**
   * The DatiCassaPrevidenziale block for professionals: TC22 for the INPS 4% recharge, or the cassa.
   * `withholding_on_cassa` decides Ritenuta = SI for an order cassa's contributo integrativo; the TC22
   * recharge is part of the fee, so an invoice with a withholding always has it in the base.
   */
  cassa: z.strictObject({ type: tipoCassaSchema, rate: positivePercentage, withholding_on_cassa: z.boolean() }).optional(),
  /** Who bears the 2 euro stamp duty on exempt or excluded sales: absorbed by default (U-03 warning), or recharged with an N1 line (U-02). */
  stamp_duty_policy: z.enum(['charge_customer', 'absorb']).optional(),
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
  /** U-22: the IdCodice and CodiceFiscale used for a foreign consumer with no tax ID. No default: the company sets it. */
  foreign_consumer_placeholder: foreignConsumerPlaceholderSchema.optional(),
  /**
   * U-18: a health professional (operatore sanitario). With a private patient, SdI is blocked and the
   * invoice is PDF only (D.Lgs. 81/2025 art. 2). Asked on onboarding Screen 2 for a health cassa
   * (`healthQuestionPending`), and from the Salute dashboard card.
   */
  health_professional: z.boolean().optional(),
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

export const startupAttestationAnswersSchema = z.strictObject({ no_activity_in_prior_three_years: z.boolean(), not_mere_continuation: z.boolean(), predecessor_revenue_within_limit: z.boolean() });
export type StartupAttestationAnswers = z.output<typeof startupAttestationAnswersSchema>;
/** What a client sends: the answers only. Who, when and the rule pack are never taken from a request. */
export const startupAttestationInputSchema = z.strictObject({ answers: startupAttestationAnswersSchema });
/** The stored attestation (plan §2.1.2 card 2): the answers, with who, when and the rule pack set by the server. */
export const startupAttestationSchema = z.strictObject({
  /** The user who attested (a user id, from the authenticated session). */
  attested_by: z.string().trim().min(1).max(128),
  attested_at: z.iso.datetime({ offset: true }),
  /** The rule pack the answers were given against, such as `it-2026.1`. */
  rules_version: z.string().trim().min(1).max(64),
  answers: startupAttestationAnswersSchema,
});
export type StartupAttestation = z.output<typeof startupAttestationSchema>;

/** Builds the stored attestation from a client's answers and the server's provenance (the session user, the server clock, the active rule pack). */
export function attestStartupConditions(input: z.input<typeof startupAttestationInputSchema>, provenance: { attested_by: string; attested_at: string; rules_version: string }): StartupAttestation {
  return startupAttestationSchema.parse({ ...provenance, answers: startupAttestationInputSchema.parse(input).answers });
}

/** True when every start-up condition was answered yes. */
export const startupConditionsMet = (answers: StartupAttestationAnswers) => answers.no_activity_in_prior_three_years && answers.not_mere_continuation && answers.predecessor_revenue_within_limit;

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
  /** The substitute-tax rate, as a canonical percentage. 5.00 needs the three start-up conditions. */
  startup_rate: z.enum(['5.00', '15.00', 'unknown']).optional(),
  startup_attestation: startupAttestationSchema.optional(),
  gs_rate: z.enum(['24.00', '26.07']).optional(),
  /** The cassa professionale contribution rate, for members of a cassa (card 3, "aggiornato al"). */
  cassa_contribution: z.strictObject({ rate: positivePercentage, updated_at: civilDateSchema }).optional(),
  linked_parties: z.array(linkedPartySchema).max(50).optional(),
  prior_collections_this_year: nonNegativeAmount.optional(),
  eligibility_flags: eligibilityFlagsSchema.optional(),
  foreign_suppliers: z.boolean().optional(),
  vies_registered: yesNoUnknown.optional(),
};
const refineCockpit = (cockpit: { startup_rate?: string; startup_attestation?: { answers: StartupAttestationAnswers } }, ctx: z.RefinementCtx) => {
  if (cockpit.startup_rate === '5.00' && cockpit.startup_attestation && !startupConditionsMet(cockpit.startup_attestation.answers)) {
    ctx.addIssue({ code: 'custom', message: 'profile.cockpit.startup_conditions_not_met', path: ['startup_rate'], input: cockpit.startup_rate });
  }
};
export const cockpitProfileSchema = z.strictObject(cockpitShape).superRefine(refineCockpit);
export type CockpitProfile = z.output<typeof cockpitProfileSchema>;
/** The cockpit as a client sends it: the attestation carries only the answers. */
export const cockpitProfileRequestSchema = z.strictObject({ ...cockpitShape, startup_attestation: startupAttestationInputSchema.optional() }).superRefine(refineCockpit);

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

/** Only this profile can select an additional activity, even when a caller skips profile parsing. */
export function supportsOperationRegimes(profile: Partial<Pick<InvoiceCriticalShape, 'segment' | 'legal_form' | 'activity_kind' | 'tax_regime'>>): boolean {
  return profile.tax_regime === 'RF01' && profile.segment === 'societa' && profile.activity_kind === 'business'
    && (profile.legal_form === 'srl' || profile.legal_form === 'srls');
}

/**
 * The segment invariants (PR-08, UX-03, FISC-03), checked on an already well-formed profile:
 * - F ⇒ RF19 and an individual; O ⇒ an individual; S ⇒ not an individual;
 * - RF02 is recognised and refused (`regime.rf02.not_supported`). RF11/RF18 can only be additional activities;
 * - REA and PEC are required only for legal forms registered in the Registro delle Imprese;
 *   a studio associato is professional (withholding and cassa allowed) with no REA (one is refused),
 *   and an association or other entity needs no REA;
 * - withholding, the cassa block and the 4% INPS recharge are for professionals only, in both
 *   regimes (L. 662/1996 art. 1 c. 212; DPR 600/1973 art. 25); the cassa type follows the
 *   social-security scheme; the 4% INPS recharge needs Gestione separata and is exactly 4%;
 * - an individual's withholding is RT01 (persone fisiche), never RT02.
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
  const isPersonName = (profile.identity.name as { denomination?: string }).denomination === undefined;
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
  // A studio associato is not in the REA (UX-03): its invoices never carry IscrizioneREA.
  if (form.professional_only && profile.rea) issues.push(makeIssue('profile.rea.not_applicable', ['rea'], { legal_form: profile.legal_form }));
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
    const professional = profile.activity_kind === 'professional';
    if (settings.inps_recharge.enabled && !professional) issues.push(makeIssue('profile.forfettario.inps_recharge_requires_professional', ['forfettario', 'inps_recharge', 'enabled']));
    else if (settings.inps_recharge.enabled && scheme !== 'gestione_separata') issues.push(makeIssue('profile.forfettario.inps_recharge_requires_gestione_separata', ['forfettario', 'inps_recharge', 'enabled']));
    if (settings.cassa && !professional) issues.push(makeIssue('profile.cassa.requires_professional', ['forfettario', 'cassa']));
    else if (settings.cassa && (scheme !== 'cassa' || settings.cassa.type !== profile.social_security?.cassa)) issues.push(makeIssue('profile.forfettario.cassa_mismatch', ['forfettario', 'cassa', 'type']));
  }

  // Ordinario settings
  if (profile.segment !== 'forfettario' && !profile.ordinario) issues.push(makeIssue('profile.ordinario.required', ['ordinario']));
  if (profile.segment === 'forfettario' && profile.ordinario) issues.push(makeIssue('profile.ordinario.not_applicable', ['ordinario']));
  const additional = profile.ordinario?.additional_tax_regimes;
  if (additional?.length) {
    if (!supportsOperationRegimes(profile)) issues.push(makeIssue('profile.additional_regimes.not_applicable', ['ordinario', 'additional_tax_regimes']));
    if (new Set(additional).size !== additional.length) issues.push(makeIssue('profile.additional_regimes.duplicate', ['ordinario', 'additional_tax_regimes']));
  }
  if (profile.segment !== 'forfettario' && profile.ordinario) {
    const { withholding, cassa } = profile.ordinario;
    if (withholding && profile.activity_kind !== 'professional') issues.push(makeIssue('profile.withholding.requires_professional', ['ordinario', 'withholding']));
    else if (withholding?.type === 'RT02' && form.natural_person) issues.push(makeIssue('profile.withholding.type_mismatch', ['ordinario', 'withholding', 'type'], { expected: 'RT01' }));
    if (cassa && profile.activity_kind !== 'professional') issues.push(makeIssue('profile.cassa.requires_professional', ['ordinario', 'cassa']));
    else if (cassa) {
      const expected = scheme === 'gestione_separata' ? 'TC22' : scheme === 'cassa' ? profile.social_security?.cassa : undefined;
      if (cassa.type !== expected) issues.push(makeIssue('profile.cassa.scheme_mismatch', ['ordinario', 'cassa', 'type'], { scheme: scheme ?? 'missing' }));
      if (cassa.type === 'TC22' && cassa.rate !== '4.00') issues.push(makeIssue('profile.cassa.inps_rate', ['ordinario', 'cassa', 'rate'], { expected: '4.00' }));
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
/** The full profile as stored: the invoice-critical tier plus the optional cockpit tier. */
export const companyFiscalProfileSchema = z.strictObject({ ...invoiceCriticalShape, cockpit: cockpitProfileSchema.optional() }).superRefine(refineProfile)
  .meta({ description: 'Company fiscal profile. Stored per mode: the live profile is authoritative, the test profile is a copy.' });
/**
 * The full profile as a client sends it, for API handlers (PR-25): the start-up attestation has only
 * `answers`. The handler stores `attestStartupConditions(answers, { attested_by, attested_at, rules_version })`
 * with the session's user, the server clock and the active rule pack, never provenance from the request.
 */
export const companyFiscalProfileRequestSchema = z.strictObject({ ...invoiceCriticalShape, cockpit: cockpitProfileRequestSchema.optional() }).superRefine(refineProfile)
  .meta({ description: 'Company fiscal profile in a request. The start-up attestation carries only the answers.' });
export type InvoiceCriticalProfile = z.output<typeof invoiceCriticalProfileSchema>;
export type CompanyFiscalProfile = z.output<typeof companyFiscalProfileSchema>;
export type CompanyFiscalProfileInput = z.input<typeof companyFiscalProfileSchema>;
export type CompanyFiscalProfileRequest = z.input<typeof companyFiscalProfileRequestSchema>;

// ---------------------------------------------------------------------------------------------
// [U] settings and cockpit completeness
// ---------------------------------------------------------------------------------------------

export type ProfileUncertaintyId = 'U-03' | 'U-05' | 'U-13' | 'U-18' | 'U-19' | 'U-20' | 'U-22' | 'U-23';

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

const L_662_1996_ART_1 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1996-12-23;662~art1';
const L_190_2014 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2014-12-23;190';
const DPR_642_1972 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;642';
const DPR_633_1972_ART_21 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art21';
const AGE_FE_GUIDE = 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/guida_compilazione-fe-esterometro-v1-10_aprile_2025';

type DefaultedForfettarioKey = Exclude<keyof ForfettarioSettings, 'cassa'>;
/** Why each forfettario default is what it is: the explanation, its source and the confidence (plan §3.4 `defaults_applied`). */
export const FORFETTARIO_DEFAULT_RULES: Readonly<Record<DefaultedForfettarioKey, { explanation: BilingualText; source_url: string; confidence: Confidence }>> = Object.freeze({
  inps_recharge: { explanation: { it: 'Rivalsa INPS 4% non applicata finché non la scegli: è facoltativa e possibile solo per i professionisti in Gestione separata.', en: 'The 4% INPS recharge is off until you choose it: it is optional and possible only for professionals in Gestione separata.' }, source_url: L_662_1996_ART_1, confidence: 'V' },
  stamp_duty_policy: { explanation: { it: 'L\'imposta di bollo di 2 euro, dovuta sopra 77,47 euro senza IVA, è addebitata al cliente con una riga di rimborso.', en: 'The 2 euro stamp duty, due above 77.47 euro without VAT, is charged to the customer with a reimbursement line.' }, source_url: DPR_642_1972, confidence: 'V' },
  eu_services_nature: { explanation: { it: 'Servizi a imprese UE: Natura N2.2, come per ogni operazione del forfettario; N2.1 è selezionabile.', en: 'Services to EU businesses: Natura N2.2, as for every forfettario operation; N2.1 can be selected.' }, source_url: AGE_FE_GUIDE, confidence: 'U' },
  recharge_in_social_security_base: { explanation: { it: 'Il bollo addebitato non entra nella base della rivalsa o della cassa: la rivalsa si calcola sui soli compensi.', en: 'The recharged stamp duty is not part of the recharge or cassa base: the recharge is computed on fees only.' }, source_url: L_662_1996_ART_1, confidence: 'U' },
  c67_on_business_invoices: { explanation: { it: 'La dicitura "non soggetta a ritenuta" (art. 1 c. 67 L. 190/2014) è stampata anche sulle fatture per attività d\'impresa.', en: 'The "not subject to withholding" wording (art. 1 c. 67 L. 190/2014) is printed on business-activity invoices too.' }, source_url: L_190_2014, confidence: 'U' },
  eu_services_reverse_charge_note: { explanation: { it: 'Sui servizi a imprese UE è aggiunta la dicitura "Inversione contabile" (da confermare con il commercialista).', en: 'Services to EU businesses get the "Inversione contabile" wording (to be confirmed by the commercialista).' }, source_url: DPR_633_1972_ART_21, confidence: 'U' },
});

/** The rule IDs of the profile helpers' defaults: `profile.forfettario.<setting>`. */
export type ProfileDefaultRuleId = `profile.forfettario.${DefaultedForfettarioKey}`;
/** A default the profile helpers applied: the package's one `defaults_applied` shape (plan §3.4), with a profile pointer. */
export type ProfileDefaultApplied = DefaultApplied<ProfileDefaultRuleId>;

/** Completes partial forfettario settings with the defaults, and lists every default it applied. */
export function forfettarioSettings(partial: Partial<ForfettarioSettings> = {}): { settings: ForfettarioSettings; defaults_applied: ProfileDefaultApplied[] } {
  const settings = { ...FORFETTARIO_DEFAULTS, ...partial } as ForfettarioSettings;
  const defaults_applied: ProfileDefaultApplied[] = [];
  for (const key of Object.keys(FORFETTARIO_DEFAULTS) as DefaultedForfettarioKey[]) {
    if (partial[key] !== undefined) continue;
    const uncertainty = FORFETTARIO_UNCERTAIN_SETTINGS.find(setting => setting.key === key)?.id;
    defaults_applied.push({ pointer: `/forfettario/${key}`, rule: `profile.forfettario.${key}`, ...FORFETTARIO_DEFAULT_RULES[key], value: FORFETTARIO_DEFAULTS[key], ...(uncertainty ? { uncertainty } : {}) });
  }
  return { settings: { ...settings, inps_recharge: { ...settings.inps_recharge } }, defaults_applied };
}

export interface UncertainSetting {
  readonly id: ProfileUncertaintyId;
  readonly pointer: string;
  /** `undefined` when the setting is not set (U-22 has no default; U-18 may not be answered yet). */
  readonly value: unknown;
  readonly is_default: boolean;
}

/**
 * The cassa professionali of health professions (ENPAM, ENPAF, ENPAV, ENPAB, ENPAPI, ENPAP): with
 * one of them, onboarding asks the health question on Screen 2 (plan §2.1.2 card 7). Which
 * professions and services the SdI ban covers is U-18; the user answers it.
 */
export const HEALTH_CASSE = Object.freeze(['TC09', 'TC10', 'TC11', 'TC19', 'TC20', 'TC21'] as const);
export const isHealthCassa = (cassa: string | undefined) => cassa !== undefined && (HEALTH_CASSE as readonly string[]).includes(cassa);

/** True when the health-professional question is still to ask during onboarding: a health cassa and no answer yet. */
export function healthQuestionPending(profile: InvoiceCriticalProfile): boolean {
  return profile.health_professional === undefined && isHealthCassa(profile.social_security?.cassa);
}

/** The [U] settings in effect for a profile, so the UI can show each one with its warning (plan §3.9). */
export function profileUncertainSettings(profile: InvoiceCriticalProfile): UncertainSetting[] {
  const settings: UncertainSetting[] = [];
  if (profile.forfettario) {
    for (const { id, key } of FORFETTARIO_UNCERTAIN_SETTINGS) settings.push({ id, pointer: `/forfettario/${key}`, value: profile.forfettario[key], is_default: profile.forfettario[key] === FORFETTARIO_DEFAULTS[key] });
    // U-03: with `absorb`, the 2 euro are left out of ImportoTotaleDocumento.
    if (profile.forfettario.stamp_duty_policy === 'absorb') settings.push({ id: 'U-03', pointer: '/forfettario/stamp_duty_policy', value: 'absorb', is_default: false });
  }
  // U-03 for RF01: an exempt or excluded sale's stamp duty is absorbed unless the profile recharges it.
  if (profile.ordinario && (profile.ordinario.stamp_duty_policy ?? 'absorb') === 'absorb') settings.push({ id: 'U-03', pointer: '/ordinario/stamp_duty_policy', value: 'absorb', is_default: profile.ordinario.stamp_duty_policy === undefined });
  if (profile.ordinario?.withholding) settings.push({ id: 'U-13', pointer: '/ordinario/withholding/causale', value: profile.ordinario.withholding.causale, is_default: profile.ordinario.withholding.causale === WITHHOLDING_CAUSALE_DEFAULT });
  if (profile.health_professional !== undefined || isHealthCassa(profile.social_security?.cassa)) settings.push({ id: 'U-18', pointer: '/health_professional', value: profile.health_professional, is_default: false });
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
  const scheme = profile.social_security?.scheme;
  const pending: CockpitCard[] = [];
  if (!cockpit.ateco2025?.length || !cockpit.ateco2007_for_coefficient?.length) pending.push('activity');
  const startupAttested = cockpit.startup_attestation !== undefined && startupConditionsMet(cockpit.startup_attestation.answers);
  if (!cockpit.start_date || !cockpit.startup_rate || cockpit.startup_rate === 'unknown' || (cockpit.startup_rate === '5.00' && !startupAttested)) pending.push('rate');
  if (scheme === undefined || scheme === 'unknown' || (scheme === 'gestione_separata' && !cockpit.gs_rate) || (scheme === 'cassa' && !cockpit.cassa_contribution)) pending.push('contributions');
  if (!cockpit.eligibility_flags) pending.push('requirements');
  if (cockpit.prior_collections_this_year === undefined) pending.push('year_to_date');
  if (cockpit.foreign_suppliers === undefined || cockpit.vies_registered === undefined) pending.push('foreign_suppliers');
  if (profile.health_professional === undefined) pending.push('health');
  return pending;
}

// ---------------------------------------------------------------------------------------------
// Sanitising the issuer's own text
// ---------------------------------------------------------------------------------------------

/** The issuer text that becomes CedentePrestatore on every invoice. */
export const PROFILE_TEXT_FIELDS: readonly SanitizeFieldPath[] = [
  [['identity', 'name', 'denomination'], 'denominazione'],
  [['identity', 'name', 'first_name'], 'nome'],
  [['identity', 'name', 'last_name'], 'cognome'],
  [['identity', 'name', 'title'], 'titolo'],
  [['seat', 'street'], 'indirizzo'],
  [['seat', 'street_number'], 'numero_civico'],
  [['seat', 'city'], 'comune'],
];

/** Projects the issuer's name and seat onto their FatturaPA charsets, with pointers relative to the profile (`/identity/name/denomination`). */
export function sanitizeProfileText<P extends InvoiceCriticalProfile>(profile: P, options: Omit<SanitizeOptions, 'pointer'> = {}): SanitizedFields<P> {
  return sanitizeFields(profile, PROFILE_TEXT_FIELDS, options);
}

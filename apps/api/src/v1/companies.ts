import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { when } from '@openfatture/storage';
import {
  attestStartupConditions, cockpitCards, companyFiscalProfileRequestSchema, companyFiscalProfileSchema, createPresetProfile, createSyntheticIdentifiers, developerPresetIds, developerPresets,
  forfettarioSettings, forfettarioSettingsSchema, isSyntheticPartitaIva, isSyntheticProfile, pendingCockpitCards, SYNTHETIC_CF_SURNAME, profileUncertainSettings, rulePackFor, startupAttestationInputSchema, todayInRome,
  type CompanyFiscalProfile, type CompanyFiscalProfileRequest,
} from '@openfatture/domain';
import {
  absentOrExpired, ACCOUNT_ID, accountCompanyItem, accountCreationGuardKey, accountItem, COMPANY_ID, companyItem, creationIdempotencyKey, keys, listQuerySchema, membershipItems, partitionSeed, profileItem, ttlFor,
  UnitOfWorkConflict, type Company, type CreationOwner, type FiscalProfileRecord, type Repository, type Storage, type TenantScope, type UnitOfWork,
} from '../repo/index.js';
import { accountAccess, accountScopeOf, companyAccess, creationScope, sees, type AccountAccess, type CompanyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { ulid } from './context.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { validationProblem } from './index.js';
import { matches } from './preconditions.js';
import { json, problemResponses } from './schemas.js';

/**
 * Accounts and companies (plan §2.1.2, §2.2 "Platform model", §4.7, PR-25): `POST`/`GET /v1/companies`,
 * `GET`/`PATCH /v1/companies/{id}` and the `/v1/company` alias, and the per-mode fiscal profiles
 * `GET`/`PATCH /v1/company/profile` with `reset_from_live`. Authorization is v1/authz.ts; scopes come from v1/auth.ts.
 */
export interface CompanyOptions { storage: Storage; now: () => Date }

const timestamp = z.iso.datetime();
/** The examples' fictional forfettario professional: synthetic, checksum-valid identifiers, never registered. */
const EXAMPLE_IDS = createSyntheticIdentifiers(4242);
const SAMPLE: CompanyFiscalProfile = {
  ...createPresetProfile('forfettario_professional'),
  identity: { vat_number: EXAMPLE_IDS.partitaIva(), tax_code: EXAMPLE_IDS.codiceFiscale({ sex: 'F', birth_date: '1991-03-15' }), country: 'IT', name: { first_name: 'Giulia', last_name: 'Esempio' } },
  seat: { street: 'Via di Prova', street_number: '12', postal_code: '00100', city: 'Roma', province: 'RM', country: 'IT' },
  contacts: { email: 'giulia@example.com' },
  bank_accounts: [{ iban: EXAMPLE_IDS.iban(), default: true }],
};
const COMPANY_EXAMPLE = {
  object: 'company', id: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD', account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA', display_name: 'Giulia Esempio', sandbox_only: false,
  live_status: 'inactive', vat_verification: { state: 'unverified' }, live_adapter: null, created: '2026-12-07T09:00:00.000Z', updated: '2026-12-07T09:00:00.000Z',
};

export const companyResponseSchema = z.object({
  object: z.literal('company'),
  id: z.string().regex(COMPANY_ID).describe('The company ID (`cmp_…`): send it as `OpenFatture-Company`.'),
  account: z.string().regex(ACCOUNT_ID).describe('The account that owns the company.'),
  display_name: z.string().describe('The name shown in the app; the fiscal name is in the profile.'),
  sandbox_only: z.boolean().describe('A developer sandbox: test mode only, never live (UX-02).'),
  live_status: z.enum(['inactive', 'pending_provider', 'active', 'suspended']).describe('Live mode: `inactive` until the live activation; then `finalize` and `send` work in live.'),
  vat_verification: z.object({ state: z.enum(['unverified', 'pending', 'verified', 'rejected']), method: z.enum(['aruba_delegation', 'pec_challenge', 'operator_kyc', 'document_selfie']).optional(), verified_at: timestamp.optional() }).describe('Proof that the company controls its VAT number (SEC-01).'),
  live_adapter: z.enum(['manual', 'aruba', 'pec', 'sdi-direct']).nullable().describe('How live invoices are sent, once chosen.'),
  created: timestamp, updated: timestamp,
}).meta({ id: 'Company', description: 'A company of an account: its metadata, shared by test and live mode.', examples: [COMPANY_EXAMPLE] });

const companyListSchema = z.object({
  object: z.literal('list'), data: z.array(companyResponseSchema), has_more: z.boolean(),
  next_cursor: z.string().nullable().describe('The cursor of the next page; null on the last page.'),
}).meta({ id: 'CompanyList', description: 'One page of an account\'s companies.', examples: [{ object: 'list', data: [COMPANY_EXAMPLE], has_more: false, next_cursor: null }] });

const name = (what: string) => z.string().trim().min(1).max(200).describe(what);
const shared = {
  display_name: name('The name shown in the app. Default: the denomination, or first and last name, of the profile.').optional(),
  account: z.string().regex(ACCOUNT_ID).describe('The account the company joins: one where you hold an account role. Default: the account you own; without one, a new account is created with you as its owner (also when you only administer someone else\'s). Owning several, name one (`400 account_required`). An account key creates in its own account.').optional(),
  account_name: name('The name of the account created with the company, when one is. Default: the company\'s display name.').optional(),
};
/**
 * Path F asks the rivalsa and the stamp duty; the other forfettario settings are [U] items (plan §3.9) it does not
 * ask: the server fills OpenFatture's defaults (`forfettarioSettings`), which the profile then lists as defaults.
 */
const forfettarioRequestSchema = forfettarioSettingsSchema.partial({ eu_services_nature: true, recharge_in_social_security_base: true, c67_on_business_invoices: true, eu_services_reverse_charge_note: true })
  .extend({ inps_recharge: z.strictObject({ enabled: z.boolean().describe('Rivalsa INPS 4% (Gestione separata only).'), rate: z.literal('4.00').optional() }) })
  .describe('Forfettario settings: `inps_recharge.enabled` and `stamp_duty_policy` as Path F asks them; the [U] settings left out get OpenFatture\'s defaults, listed in `uncertain_settings`.');
const profileRequestSchema = z.strictObject({ ...companyFiscalProfileRequestSchema.shape, forfettario: forfettarioRequestSchema.optional() })
  .describe('The fiscal profile, the same in live and in the test copy: the invoice-critical data of onboarding (§2.1.2 Paths F, O and S); the cockpit can wait. `contacts.email` is required (the web app pre-fills the sign-up email). A start-up attestation carries only its answers; who and when are recorded by the server, and only a signed-in user attests. Cross-field rules, checked by the server (`422 validation_failed`, one item each): `segment: forfettario` needs `tax_regime: RF19` and `forfettario`, never `ordinario`; `ordinario` and `societa` need `RF01` and `ordinario`; `forfettario` and `ordinario` are for `legal_form: individual`, `societa` for the other forms; `forfettario.inps_recharge.enabled` needs `activity_kind: professional` and `social_security.scheme: gestione_separata`; an individual or a studio associato needs `social_security`; a form in the Registro Imprese needs `rea` and `contacts.pec`; bank accounts have exactly one `default`.');
export const createCompanyRequestSchema = z.discriminatedUnion('sandbox_only', [
  z.strictObject({
    profile: profileRequestSchema,
    sandbox_only: z.literal(false).optional(),
    next_invoice_number: z.int().min(1).max(999_999_999).describe('The next invoice number of this year in the default series, for a business that already issued invoices this year. Default 1.').optional(),
    ...shared,
  }),
  z.strictObject({
    sandbox_only: z.literal(true).describe('A developer sandbox: test mode only, with a synthetic identity; it never goes live.'),
    preset: z.enum(developerPresetIds).describe(`The regime preset: ${developerPresets.map(preset => `\`${preset.id}\` (${preset.label.en})`).join(', ')}.`),
    ...shared,
  }),
]).meta({
  id: 'CompanyCreateRequest',
  description: 'A company with its fiscal profile (Paths F, O and S), or a developer sandbox from a preset (Path D).',
  examples: [
    { profile: { ...SAMPLE, forfettario: { inps_recharge: { enabled: true }, stamp_duty_policy: 'charge_customer' } }, next_invoice_number: 7 },
    { sandbox_only: true, preset: 'forfettario_professional' },
  ],
});
type CreateCompany = z.output<typeof createCompanyRequestSchema>;

const settingsPatchSchema = z.strictObject({ display_name: name('The name shown in the app.').optional() })
  .meta({ id: 'CompanyPatchRequest', description: 'Company settings to change (JSON Merge Patch: `application/json` or `application/merge-patch+json`). `display_name` cannot be removed: `null` is refused.', examples: [{ display_name: 'Studio Rossi' }] });

const uncertainSettingSchema = z.object({
  id: z.string().regex(/^U-\d{2}$/).describe('The uncertainty register item (plan §3.9), such as `U-19`.'), pointer: z.string().describe('Where the setting is in `profile`.'),
  value: z.unknown().optional().describe('The value in effect; absent when unset.'), is_default: z.boolean().describe('True when the value equals OpenFatture\'s default, whether sent or filled by the server; false when it differs or the setting has no default.'),
});
export const profileResponseSchema = z.object({
  object: z.literal('fiscal_profile'),
  company: z.string().regex(COMPANY_ID), livemode: z.boolean().describe('True for the live profile (authoritative), false for the test copy.'),
  profile: companyFiscalProfileSchema,
  version: z.int().min(1).describe('Increases with every change.'), updated: timestamp,
  uncertain_settings: z.array(uncertainSettingSchema).describe('The settings whose fiscal treatment is uncertain (plan §3.9): show each with its warning.'),
  pending_cockpit_cards: z.array(z.enum(cockpitCards)).describe('The forfettario dashboard cards still to complete, in display order.'),
}).meta({
  id: 'FiscalProfile', description: 'The fiscal profile of one mode: live is authoritative, test is a copy (SEC-02).',
  examples: [{ object: 'fiscal_profile', company: COMPANY_EXAMPLE.id, livemode: false, profile: SAMPLE, version: 1, updated: COMPANY_EXAMPLE.updated, uncertain_settings: profileUncertainSettings(SAMPLE), pending_cockpit_cards: pendingCockpitCards(SAMPLE) }],
});
const profilePatchSchema = z.record(z.string(), z.unknown()).meta({
  id: 'FiscalProfilePatchRequest',
  description: 'A JSON Merge Patch (RFC 7396) of `profile`: members replace, `null` removes, arrays are replaced whole. The result must be a valid profile. A start-up attestation (`cockpit.startup_attestation`) carries only its answers.',
  examples: [{ forfettario: { inps_recharge: { enabled: true } }, bank_accounts: [{ iban: 'IT60X0542811101000000123456', default: true }] }],
});
const modeQuery = z.object({ mode: z.enum(['test', 'live']).optional().describe('The profile to address. Default: the credential\'s mode. Test credentials address only the test copy.') });

/** `company` as the API shows it. */
export const presentCompany = (company: Company) => ({
  object: 'company' as const, id: company.id, account: company.account, display_name: company.display_name, sandbox_only: company.sandbox_only,
  live_status: company.live_status, vat_verification: company.vat_verification, live_adapter: company.live_adapter ?? null, created: company.created, updated: company.updated,
});
const presentProfile = (record: FiscalProfileRecord) => ({
  object: 'fiscal_profile' as const, company: record.company, livemode: record.livemode, profile: record.profile, version: record.version, updated: record.updated,
  uncertain_settings: profileUncertainSettings(record.profile), pending_cockpit_cards: pendingCockpitCards(record.profile),
});

/** RFC 7396. */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const result: Record<string, unknown> = target && typeof target === 'object' && !Array.isArray(target) ? { ...target as Record<string, unknown> } : {};
  for (const [name, value] of Object.entries(patch)) {
    if (value === null) delete result[name];
    else result[name] = mergePatch(result[name], value);
  }
  return result;
}
export const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}` : JSON.stringify(value ?? null);
const displayName = (profile: CompanyFiscalProfile) => {
  const issuer = profile.identity.name;
  return 'denomination' in issuer ? issuer.denomination : `${issuer.first_name} ${issuer.last_name}`;
};
/** A synthetic identity per sandbox: the seed comes from the company ID, so two sandboxes of one preset differ. */
const presetSeed = (company: string) => (createHash('sha256').update(company).digest().readUInt32BE(0) % 2_000_000_000) + 1;

/**
 * The request as it is created and fingerprinted (§2.2: canonical values): booleans and defaults made explicit, and
 * the forfettario settings completed with the server's defaults.
 */
function normalized(body: CreateCompany) {
  if (body.sandbox_only === true) return { ...body, sandbox_only: true as const, display_name: body.display_name ?? displayName(createPresetProfile(body.preset)) };
  const { forfettario, ...profile } = body.profile;
  const settings = forfettario && forfettarioSettings({ ...forfettario, inps_recharge: { enabled: forfettario.inps_recharge.enabled, rate: '4.00' } }).settings;
  return { ...body, sandbox_only: false as const, display_name: body.display_name ?? displayName(profile as CompanyFiscalProfile), next_invoice_number: body.next_invoice_number ?? 1, profile: { ...profile, ...(settings ? { forfettario: settings } : {}) } };
}
/** A developer sandbox's identity stays synthetic (UX-02): its partita IVA, and its codice fiscale (`XXX…`, or a synthetic number). */
const syntheticIdentity = (profile: CompanyFiscalProfile) => isSyntheticProfile(profile)
  && (profile.identity.tax_code === undefined || (profile.identity.tax_code.length === 16 ? profile.identity.tax_code.startsWith(SYNTHETIC_CF_SURNAME) : isSyntheticPartitaIva(profile.identity.tax_code)));

const KEY_MODE: Record<'sandbox' | 'real', Record<Locale, string>> = {
  sandbox: { en: 'Create developer sandboxes with a test API key or a session.', it: 'Crea le sandbox per sviluppatori con una chiave API di test o con una sessione.' },
  real: { en: 'A test API key creates only developer sandboxes: use a live account key or a session.', it: 'Una chiave API di test crea solo sandbox per sviluppatori: usa una chiave di account live o una sessione.' },
};
const SANDBOX_IDENTITY: Record<Locale, string> = {
  en: 'A developer sandbox keeps a synthetic identity: it never invoices as a real business.',
  it: 'Una sandbox per sviluppatori mantiene un’identità sintetica: non fattura mai come un’attività reale.',
};
const ATTESTATION_NEEDS_PERSON: Record<Locale, string> = { en: 'Only a signed-in person attests the start-up conditions: an API key cannot.', it: 'Solo una persona che ha effettuato l’accesso attesta le condizioni di avvio: una chiave API non può.' };
/**
 * The stored profile of a request: the start-up attestation's answers get who, when and the rule pack from the server
 * (`attestStartupConditions`), never from the request; an API key cannot attest.
 */
function attested<P extends { cockpit?: { startup_attestation?: unknown } }>(profile: P, access: { principal: { type: string; subject?: string } }, now: Date, locale: Locale, pointer: string): P {
  const answers = profile.cockpit?.startup_attestation;
  // Absent, or `null` in a merge patch (it removes the attestation): nothing to attest.
  if (answers === undefined || answers === null) return profile;
  if (access.principal.type !== 'session') throw new ProblemError('permission_denied', { errors: [{ pointer: `${pointer}/cockpit/startup_attestation`, code: 'person_required', detail: ATTESTATION_NEEDS_PERSON[locale] }] });
  const parsed = startupAttestationInputSchema.safeParse(answers);
  if (!parsed.success) throw validationProblem(parsed.error, locale, answers, `${pointer}/cockpit/startup_attestation`);
  const attestation = attestStartupConditions(parsed.data, { attested_by: access.principal.subject!, attested_at: now.toISOString(), rules_version: rulePackFor(todayInRome(now)).version });
  return { ...profile, cockpit: { ...profile.cockpit, startup_attestation: attestation } };
}

/** The `Idempotency-Key` header, when sent: 1 to 255 characters (§2.2 "Idempotency"). */
function idempotencyKey(request: FastifyRequest): string | undefined {
  const value = request.headers['idempotency-key'];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length < 1 || value.length > 255) throw new ProblemError('invalid_request', { errors: [{ parameter: 'Idempotency-Key', code: 'invalid', detail: request.locale === 'it' ? 'Da 1 a 255 caratteri.' : '1 to 255 characters.' }] });
  return value;
}

/**
 * Commits a change of one versioned item, re-reading and re-applying it up to five times, with a jittered wait, when
 * another request won.
 */
export async function withRetries<T>(attempt: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try { return await attempt(); } catch (error) {
      if (!(error instanceof UnitOfWorkConflict) || !error.labels.includes('version')) throw error;
      if (tries === 5) throw new ProblemError('concurrent_modification');
      await new Promise(resolve => setTimeout(resolve, tries * (10 + Math.random() * 40)));
    }
  }
}

export function companyRoutes(app: FastifyInstance, options: CompanyOptions) {
  const { storage, now } = options;
  const repository: Repository = storage.repository;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
  const companyHeaders = z.object({
    'openfatture-company': z.string().optional().describe('The company (`cmp_…`). Required for sessions and account keys; a company key may send its own.'),
    'openfatture-mode': z.string().optional().describe('`test` or `live`. Required for sessions, with no default; an API key works in its own mode.'),
  });

  async function readCompany(access: CompanyAccess) {
    requirePermission(access.subject, 'company.read');
    return presentCompany(access.company);
  }

  /** Company settings, in a live unit (a test unit never changes company items), or a sandbox's test unit. */
  async function patchCompany(access: CompanyAccess, patch: z.output<typeof settingsPatchSchema>) {
    const { administer } = requirePermission(access.subject, 'company.settings.write');
    if (access.mode === 'test' && !access.company.sandbox_only) throw new ProblemError('live_credentials_required');
    return withRetries(async () => {
      const current = await repository.company(access.scope);
      if (!current) throw new ProblemError('resource_not_found');
      if (patch.display_name === undefined || patch.display_name === current.display_name) return presentCompany(current);
      const updated = { ...current, display_name: patch.display_name, updated: now().toISOString(), version: current.version + 1 };
      await repository.unitOfWork(access.scope, access.actor, { administer, sandbox: access.company.sandbox_only })
        .update(keys.company(access.scope), { set: { display_name: updated.display_name, updated: updated.updated, version: updated.version } }, { when: when.eq('version', current.version), label: 'version' })
        .commit({ event: { type: 'company.updated', object: presentCompany(updated) }, audit: { action: 'company.update', target: current.id, details: { fields: ['display_name'] } } });
      return presentCompany(updated);
    });
  }

  api.post('/companies', {
    schema: {
      operationId: 'createCompany', summary: 'Create a company', tags: ['Companies'], 'x-i18n': { it: { summary: 'Crea un’azienda' } },
      description: 'Creates a company in one transaction (§4.7): the account when you have none (you become its owner), the company, the live fiscal profile and its test copy, your memberships, the default numbering series `FV` and the test partition. Live starts `inactive`. A developer sandbox (`sandbox_only` with a `preset`) gets a synthetic identity and a test partition only. Sessions and account keys only: a real company needs a session or a live key, a sandbox a session or a test key. Send an `Idempotency-Key` (required with a live key): a retry with the same key and body answers `201` again with the same company and `Idempotent-Replayed: true`.',
      security, 'x-openfatture-scopes': ['companies:write'], 'x-openfatture-response-headers': { 201: ['Location', 'Idempotent-Replayed'] },
      headers: z.object({ 'idempotency-key': z.string().optional() }),
      body: createCompanyRequestSchema,
      response: { 201: json('The company; on a retry with the same Idempotency-Key and body, the company created then, with `Idempotent-Replayed: true`.', companyResponseSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const body = normalized(request.body as CreateCompany);
    const sandbox = body.sandbox_only;
    const principal = request.principal!;
    const locale = request.locale!;
    const key = idempotencyKey(request);
    let owner: CreationOwner;
    if (principal.type === 'session') owner = { subject: principal.subject };
    else {
      if (principal.mode === 'manage') throw new ProblemError('permission_denied');
      owner = { account: principal.account, mode: principal.mode };
    }
    const fingerprint = createHash('sha256').update(canonical(body)).digest('hex');
    const replay = async () => {
      const record = key === undefined ? undefined : await repository.creationRecord(owner, 'POST', '/v1/companies', key);
      if (!record) return undefined;
      if (record.fingerprint !== fingerprint) throw new ProblemError('idempotency_key_reused');
      const company = await repository.companyRecord(String(record.resource_id));
      // The company as it is now, to a credential that still sees it (§5.1: a company it cannot see is not found).
      if (!company || !await sees(principal, company, repository)) throw new ProblemError('resource_not_found');
      // The status of the first response (§2.2 "Idempotency").
      return reply.code(record.status === 201 ? 201 : 200).header('Idempotent-Replayed', 'true').header('Location', `/v1/companies/${company.id}`).send(presentCompany(company));
    };
    // A session's record is the user's own: it replays before the account is resolved, which may have changed since.
    if (principal.type === 'session') { const replayed = await replay(); if (replayed) return replayed; }
    const permitted = async () => {
      const access = await accountAccess(request, repository, body.account, 'create');
      // A user without an account creates their first; everyone else needs an account role or an account key.
      if (access.account !== undefined || principal.type === 'api_key') requirePermission(access.subject, 'companies.create');
      return access;
    };
    let access = await permitted();
    if (principal.type === 'api_key' && sandbox && principal.mode === 'live') throw new ProblemError('sandbox_only', { errors: [{ pointer: '/sandbox_only', code: 'test_credentials_required', detail: KEY_MODE.sandbox[locale] }] });
    if (principal.type === 'api_key' && !sandbox && principal.mode === 'test') throw new ProblemError('live_credentials_required', { errors: [{ pointer: '/sandbox_only', code: 'live_credentials_required', detail: KEY_MODE.real[locale] }] });
    if (key === undefined && principal.type === 'api_key' && principal.mode === 'live') throw new ProblemError('idempotency_key_required');
    if (principal.type === 'api_key') { const replayed = await replay(); if (replayed) return replayed; }

    let staleGuard: string | undefined;
    for (let attempt = 1; ; attempt++) {
      try {
        const company = await create(access, body, key === undefined ? undefined : { owner, key, fingerprint }, locale, staleGuard);
        return reply.code(201).header('Location', `/v1/companies/${company.id}`).send(company);
      } catch (error) {
        if (!(error instanceof UnitOfWorkConflict)) throw error;
        // A concurrent request with the same key won: answer as its replay.
        if (error.labels.includes('idempotency')) { const again = await replay(); if (again) return again; }
        if (error.labels.includes('account_guard') && attempt < 3 && principal.type === 'session') {
          // The guard first: it commits with its account's owner membership, so a guard read before the memberships
          // names an account the memberships then show, unless the user no longer owns it.
          const guard = await repository.accountCreationGuard(principal.subject);
          // A concurrent first creation made the user's account: create in it.
          access = await permitted();
          if (access.account !== undefined) { staleGuard = undefined; continue; }
          // The guard names an account the user no longer owns (an ownership change within 72 hours): take it over.
          if (guard && guard.account !== undefined) { staleGuard = guard.account; continue; }
          throw new ProblemError('concurrent_modification');
        }
        if (error.labels.includes('account_guard')) throw new ProblemError('concurrent_modification');
        if (error.labels.includes('account')) throw new ProblemError('resource_not_found');
        throw error;
      }
    }
  });

  /**
   * The §4.7 transaction: the account (with the user's account-creation guard) when the user has none, the link, the
   * company, the profiles, the memberships, the default series and the sandbox clock, with `company.created`.
   */
  async function create(access: AccountAccess, body: ReturnType<typeof normalized>, idempotent: { owner: CreationOwner; key: string; fingerprint: string } | undefined, locale: Locale, staleGuard?: string) {
    const { principal } = access;
    const sandbox = body.sandbox_only;
    const at = now(), stamp = at.toISOString(), ms = at.getTime();
    const { scope, test, account: accountScope } = creationScope(access, sandbox, ms);
    let profile: CompanyFiscalProfile;
    if (body.sandbox_only) profile = createPresetProfile(body.preset, { seed: presetSeed(scope.company) });
    else {
      const input = attested(body.profile as CompanyFiscalProfileRequest, access, at, locale, '/profile');
      const parsed = companyFiscalProfileSchema.safeParse(input);
      if (!parsed.success) throw validationProblem(parsed.error, locale, input, '/profile');
      profile = parsed.data;
    }
    const company = { object: 'company' as const, id: scope.company, account: scope.account, display_name: body.display_name ?? displayName(profile), sandbox_only: sandbox, live_status: 'inactive' as const, vat_verification: { state: 'unverified' as const }, created: stamp, updated: stamp, version: 1 };
    const absent = { when: when.itemAbsent };
    const unit: UnitOfWork = repository.unitOfWork(scope, access.actor, { administer: 'account' });
    if (access.account === undefined) {
      unit.put(accountItem(scope, { object: 'account', id: scope.account, name: body.account_name ?? company.display_name, kind: sandbox ? 'developer' : 'standard', created: stamp, updated: stamp, version: 1 }), absent);
      // Two concurrent first creations of one user make one account: the second fails here and retries in it.
      const once = absentOrExpired(ms);
      const guarded = staleGuard === undefined ? once : when.or(...(once.op === 'or' ? once.all : [once]), when.eq('account', staleGuard));
      if (principal.type === 'session') unit.put({ ...accountCreationGuardKey(principal.subject), account: scope.account, created: stamp, ...ttlFor('idempotency', ms) }, { when: guarded, label: 'account_guard' });
    } else unit.check(keys.account(scope), when.itemPresent, 'account');
    unit.put(accountCompanyItem(scope, stamp), absent);
    // People become members; a key belongs to the account and is no member (§5.2: memberships are never made with a key).
    // The creator owns the company in a new account or one they own; an account admin creating in someone else's account
    // becomes its admin, since owner-only actions are never an account admin's (§5.2, §4.8): the owner comes with an
    // invitation (PR-33) or an activation link (PR-50).
    if (principal.type === 'session') {
      const members = access.account === undefined ? membershipItems(accountScope, principal.subject, 'account_owner', stamp) : [];
      const role = access.account === undefined || (access.subject.kind === 'person' && access.subject.account_role === 'account_owner') ? 'owner' : 'admin';
      for (const item of [...members, ...membershipItems(scope, principal.subject, role, stamp)]) unit.put(item, absent);
    }
    const year = Number(todayInRome(at).slice(0, 4));
    const modes: TenantScope[] = sandbox ? [test] : [scope, test];
    for (const mode of modes) {
      unit.put(profileItem(mode, { object: 'fiscal_profile', company: scope.company, livemode: mode.mode === 'live', profile, updated: stamp, version: 1 }), absent);
      // One series per mode: objects never cross modes.
      for (const item of partitionSeed(mode, { series: `ser_${ulid(ms)}`, year, next: body.sandbox_only ? 1 : body.next_invoice_number, created: stamp })) unit.put(item, absent);
    }
    unit.put(companyItem(scope, company), absent);
    const idempotency = idempotent === undefined ? undefined
      : { put: { ...creationIdempotencyKey(idempotent.owner, 'POST', '/v1/companies', idempotent.key), state: 'done', status: 201, resource_id: scope.company, fingerprint: idempotent.fingerprint, created: stamp, ...ttlFor('idempotency', ms) }, when: absentOrExpired(ms) };
    await unit.commit({
      event: { type: 'company.created', object: presentCompany(company) },
      audit: { action: 'company.create', target: scope.company, details: { sandbox_only: sandbox, segment: profile.segment, ...(body.sandbox_only ? { preset: body.preset } : {}), account_created: access.account === undefined } },
      ...(idempotency ? { idempotency } : {}),
    });
    return presentCompany(company);
  }

  api.get('/companies', {
    schema: {
      operationId: 'listCompanies', summary: 'List an account\'s companies', tags: ['Companies'], 'x-i18n': { it: { summary: 'Elenca le aziende di un account' } },
      description: 'The companies of one account, oldest first: for a session, an account where you hold an account role (`account`, or your only one; none yet gives an empty list); for an account key, its own. Companies you reach only through a company membership are listed by `GET /v1/me`.',
      security, 'x-openfatture-scopes': ['companies:read'], 'x-openfatture-default-sort': 'created asc', 'x-openfatture-response-headers': { 200: ['Link'] },
      querystring: listQuerySchema.extend({ account: z.string().regex(ACCOUNT_ID).optional().describe('The account; default your only one.') }),
      response: { 200: json('A page of companies.', companyListSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const { limit, cursor, account } = request.query;
    const access = await accountAccess(request, repository, account);
    if (access.account === undefined) return { object: 'list' as const, data: [], has_more: false, next_cursor: null };
    requirePermission(access.subject, 'companies.read');
    const page = await repository.accountCompanies(await storage.cursors(), accountScopeOf({ ...access, account: access.account }), { limit, ...(cursor !== undefined ? { cursor } : {}) });
    if (page.next_cursor) {
      const next = new URLSearchParams({ limit: String(limit), cursor: page.next_cursor, ...(account ? { account } : {}) });
      reply.header('Link', `</v1/companies?${next}>; rel="next"`);
    }
    return { object: 'list' as const, data: page.companies.map(presentCompany), has_more: page.has_more, next_cursor: page.next_cursor };
  });

  const idParams = z.object({ id: z.string().describe('The company ID (`cmp_…`).') });
  const pathModeHeader = z.object({ 'openfatture-mode': z.string().optional() });
  api.get('/companies/:id', {
    schema: {
      operationId: 'retrieveCompany', summary: 'Retrieve a company', tags: ['Companies'], 'x-i18n': { it: { summary: 'Recupera un’azienda' } },
      description: 'A company you are a member of, or of an account where you hold an account role (or of your account key). Any other ID is not found. A session acts in the company\'s home mode unless it sends `OpenFatture-Mode`: live on a developer sandbox is `403 sandbox_only`. A live account key reads its account\'s sandboxes too.',
      security, 'x-openfatture-scopes': ['company:read'], params: idParams, headers: pathModeHeader,
      response: { 200: json('The company.', companyResponseSchema), ...problemResponses },
    },
  }, async request => readCompany(await companyAccess(request, repository, { company: request.params.id, shared: true })));

  api.patch('/companies/:id', {
    schema: {
      operationId: 'updateCompany', summary: 'Update a company', tags: ['Companies'], 'x-i18n': { it: { summary: 'Modifica un’azienda' } },
      description: 'Changes company settings: owners and admins (account roles included), or keys with `company:write`. A test key, or a session in `OpenFatture-Mode: test`, changes only a sandbox (`403 live_credentials_required` otherwise); a live key never changes a sandbox (`403 sandbox_only`). Live status, verification and the live adapter change through their own flows.',
      security, 'x-openfatture-scopes': ['company:write'], 'x-openfatture-merge-patch': true, params: idParams, headers: pathModeHeader, body: settingsPatchSchema,
      response: { 200: json('The company.', companyResponseSchema), ...problemResponses },
    },
  }, async request => patchCompany(await companyAccess(request, repository, { company: request.params.id }), request.body));

  api.get('/company', {
    schema: {
      operationId: 'retrieveCurrentCompany', summary: 'Retrieve the current company', tags: ['Companies'], 'x-i18n': { it: { summary: 'Recupera l’azienda corrente' } },
      description: 'The company the credential acts for: `OpenFatture-Company` (and, for a session, `OpenFatture-Mode`), or a company key\'s own company. The alias of `GET /v1/companies/{id}`.',
      security, 'x-openfatture-scopes': ['company:read'], headers: companyHeaders,
      response: { 200: json('The company.', companyResponseSchema), ...problemResponses },
    },
  }, async request => readCompany(await companyAccess(request, repository, { shared: true })));

  api.patch('/company', {
    schema: {
      operationId: 'updateCurrentCompany', summary: 'Update the current company', tags: ['Companies'], 'x-i18n': { it: { summary: 'Modifica l’azienda corrente' } },
      description: 'The alias of `PATCH /v1/companies/{id}` for the company the credential acts for. Needs live credentials, except on a sandbox.',
      security, 'x-openfatture-scopes': ['company:write'], 'x-openfatture-merge-patch': true, headers: companyHeaders, body: settingsPatchSchema,
      response: { 200: json('The company.', companyResponseSchema), ...problemResponses },
    },
  }, async request => patchCompany(await companyAccess(request, repository), request.body));

  /** The scope of the profile a request addresses: test credentials never address live. */
  const profileScope = (access: CompanyAccess, mode = access.mode) => {
    if (mode === 'live' && access.company.sandbox_only) throw new ProblemError('sandbox_only');
    const scope = access.scopes[mode];
    if (!scope) throw new ProblemError('live_credentials_required');
    return scope;
  };
  const profileOf = async (scope: TenantScope) => {
    const record = await repository.profile(scope);
    if (!record) throw new ProblemError('resource_not_found');
    return record;
  };

  api.get('/company/profile', {
    schema: {
      operationId: 'retrieveFiscalProfile', summary: 'Retrieve the fiscal profile', tags: ['Companies'], 'x-i18n': { it: { summary: 'Recupera il profilo fiscale' } },
      description: 'The fiscal profile of one mode (`mode`, default the credential\'s), with its uncertain settings (plan §3.9) and the cockpit cards still to complete. The live profile is authoritative; the test profile is a copy. Test credentials never read the live profile (`403 live_credentials_required`). The `ETag` names this profile version for `If-Match`.',
      security, 'x-openfatture-scopes': ['company:read'], 'x-openfatture-response-headers': { 200: ['ETag'] }, headers: companyHeaders, querystring: modeQuery,
      response: { 200: json('The profile.', profileResponseSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await companyAccess(request, repository);
    const scope = profileScope(access, request.query.mode);
    requirePermission(access.subject, 'company.read');
    const record = await profileOf(scope);
    reply.header('ETag', `"${record.version}"`);
    return presentProfile(record);
  });

  api.patch('/company/profile', {
    schema: {
      operationId: 'updateFiscalProfile', summary: 'Update the fiscal profile', tags: ['Companies'], 'x-i18n': { it: { summary: 'Modifica il profilo fiscale' } },
      description: 'Changes the profile of one mode with a JSON Merge Patch (RFC 7396). The live profile is written only with live credentials, by owners and admins; the test copy also by members, and `reset_from_live` copies live over it again. Pass the ETag of this mode in `If-Match` to reject a stale edit with `412 precondition_failed`. Send `application/json` or `application/merge-patch+json`.',
      security, 'x-openfatture-scopes': ['company:write'], 'x-openfatture-merge-patch': true, 'x-openfatture-response-headers': { 200: ['ETag'] },
      headers: companyHeaders.extend({ 'if-match': z.string().optional() }), querystring: modeQuery, body: profilePatchSchema,
      response: { 200: json('The profile.', profileResponseSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await companyAccess(request, repository);
    const mode = request.query.mode ?? access.mode;
    const scope = profileScope(access, mode);
    const { administer } = requirePermission(access.subject, mode === 'live' ? 'profile.live.write' : 'profile.test.write');
    const updated = await withRetries(async () => {
      const current = await profileOf(scope);
      matches(request, current);
      const at = now();
      const locale = request.locale!;
      // A new attestation in the patch gets the server's provenance before the merge; the stored one, sent back as
      // it was read, is no change.
      let body = request.body as { cockpit?: { startup_attestation?: unknown } };
      const stored = current.profile.cockpit?.startup_attestation;
      if (stored && body.cockpit && body.cockpit.startup_attestation && canonical(body.cockpit.startup_attestation) === canonical(stored)) {
        const { startup_attestation: _unchanged, ...cockpit } = body.cockpit;
        body = { ...body, cockpit };
      }
      const merged = mergePatch(current.profile, attested(body, access, at, locale, ''));
      const parsed = companyFiscalProfileSchema.safeParse(merged);
      if (!parsed.success) throw validationProblem(parsed.error, locale, merged);
      // A developer sandbox never takes a real identity (UX-02).
      if (access.company.sandbox_only && !syntheticIdentity(parsed.data)) throw new ProblemError('validation_failed', { errors: [{ pointer: '/identity', code: 'sandbox_identity_synthetic', detail: SANDBOX_IDENTITY[locale] }] });
      const pending = access.company.vat_verification.state === 'pending';
      const locked = pending || access.company.live_adapter === 'sdi-direct' || access.company.vat_verification.state === 'verified';
      if (mode === 'live' && locked &&
          ((['country', 'vat_number', 'tax_code'] as const).some(k => parsed.data.identity[k] !== current.profile.identity[k])
          || canonical(parsed.data.identity.name) !== canonical(current.profile.identity.name)
          || parsed.data.legal_form !== current.profile.legal_form
          || (pending && (parsed.data.tax_regime !== current.profile.tax_regime || parsed.data.segment !== current.profile.segment)))) {
        throw new ProblemError('validation_failed', { errors: [{ pointer: '/identity', code: 'verified_identity_locked',
          detail: pending
            ? (locale === 'it' ? 'Ritira prima la richiesta di verifica.' : 'Withdraw the review request first.')
            : (locale === 'it' ? 'Per modificare i dati verificati contatta il supporto.' : 'Contact support to change verified identity details.') }] });
      }
      // Nothing changed: no new version, no event.
      if (canonical(parsed.data) === canonical(current.profile)) return presentProfile(current);
      const record = { ...current, profile: parsed.data, updated: at.toISOString(), version: current.version + 1 };
      const unit = repository.unitOfWork(scope, access.actor, { ...(administer ? { administer } : {}), sandbox: access.company.sandbox_only });
      if (mode === 'live') unit.check(keys.company(scope), when.eq('version', access.company.version), 'version');
      await unit.put(profileItem(scope, record), { when: when.eq('version', current.version), label: 'version' })
        .commit({ event: { type: 'company.updated', object: presentCompany(access.company) }, audit: { action: 'company.profile.update', target: access.company.id, details: { livemode: mode === 'live', version: record.version } } });
      return presentProfile(record);
    });
    reply.header('ETag', `"${updated.version}"`);
    return updated;
  });

  api.post('/company/profile/test/reset_from_live', {
    schema: {
      operationId: 'resetTestProfileFromLive', summary: 'Reset the test profile from live', tags: ['Companies'], 'x-i18n': { it: { summary: 'Ripristina il profilo di test dal live' } },
      description: 'Replaces the test copy with the live profile. It reads live, so it needs live credentials (a live key, or a session with `OpenFatture-Mode: live`). Not on a sandbox, which has no live profile.',
      security, 'x-openfatture-scopes': ['company:write'], headers: companyHeaders,
      response: { 200: json('The test profile.', profileResponseSchema), ...problemResponses },
    },
  }, async request => {
    const access = await companyAccess(request, repository);
    if (access.company.sandbox_only) throw new ProblemError('sandbox_only');
    const { administer } = requirePermission(access.subject, 'profile.test.reset');
    const live = access.scopes.live!;
    return withRetries(async () => {
      const [source, copy] = await Promise.all([profileOf(live), profileOf(access.scopes.test)]);
      // Already the same: no new version, no event.
      if (canonical(source.profile) === canonical(copy.profile)) return presentProfile(copy);
      const record = { ...copy, profile: source.profile, updated: now().toISOString(), version: copy.version + 1 };
      await repository.unitOfWork(live, access.actor, { administer })
        .put(profileItem(access.scopes.test, record), { when: when.eq('version', copy.version), label: 'version' })
        .commit({ event: { type: 'company.updated', object: presentCompany(access.company) }, audit: { action: 'company.profile.reset_from_live', target: access.company.id, details: { version: record.version, live_version: source.version } } });
      return presentProfile(record);
    });
  });
}

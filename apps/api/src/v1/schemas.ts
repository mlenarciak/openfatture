import { z } from 'zod';
import { IT_RULE_PACKS } from '@openfatture/domain';
import sandboxCatalogue from '@openfatture/providers/catalogue/sandbox.json' with { type: 'json' };
import { ACCOUNT_ROLES, COMPANY_ROLES, employeeScopes } from '../repo/entities.js';
import { API_KEY_ID } from '../repo/credential-policy.js';
import { ACCOUNT_ID, COMPANY_ID } from '../repo/ids.js';
import { PROBLEM_CONTENT_TYPE, problemSchema } from './errors/problem.js';

/** Bilingual text as code lists carry it. */
const bilingual = z.object({ it: z.string(), en: z.string() });

export const codeListSchema = z.object({
  object: z.literal('code_list'),
  id: z.string().regex(/^[a-z][a-z_]{0,63}$/).describe('Stable snake_case ID of the list, the `{list}` of this path.'),
  fatturapa_element: z.string().describe('The FatturaPA element the list fills.'),
  title: bilingual,
  sources: z.array(z.object({
    kind: z.enum(['xsd', 'specification']), document: z.string(), source_url: z.url(),
    file: z.string().optional(), sha256: z.string().optional(), xsd_type: z.string().optional(),
  })).describe('Where the codes and labels come from.'),
  label_confidence: z.enum(['V', 'S', 'U']).describe('Confidence of the labels: verified, secondary source or uncertain. The codes always come from an official source.'),
  label_note: bilingual.optional(),
  entries: z.array(z.object({
    code: z.string(),
    label: bilingual,
    xsd_documentation: z.string().optional().describe('Initial XSD text of this code with normalized whitespace.'),
    xsd_updates: z.array(z.object({
      version: z.string(), effective_from: z.iso.date(), documentation: z.string(),
    })).optional().describe('Later XSD text revisions in chronological order. Use the last one effective on the SdI reception date, or the initial text if none applies.'),
    status: z.enum(['active', 'retired']).describe('Retired codes stay readable on old documents but are never issued.'),
    retired: z.object({ since: z.iso.date(), reason: bilingual, sdi_error: z.string().optional(), source_url: z.url() }).optional(),
    available_from: z.iso.date().optional().describe('First SdI reception date on which the code is accepted.'),
    xsd_version_added: z.string().optional(),
    restricted_to: z.string().optional().describe('Offered only behind an explicit choice, never as a default.'),
    note: bilingual.optional(),
  })),
}).meta({
  id: 'CodeList',
  description: 'A FatturaPA code list, generated from the checksum-pinned XSD and the official specifications.',
  examples: [{
    object: 'code_list', id: 'socio_unico', fatturapa_element: 'CedentePrestatore/IscrizioneREA/SocioUnico', title: { it: 'Socio unico', en: 'Sole shareholder' },
    sources: [{ kind: 'xsd', document: 'FatturaPA XSD 1.2.3 (FPR12/FPA12)', source_url: 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.4/Schema_VFPR12_v1.2.3.xsd' }],
    label_confidence: 'V', entries: [{ code: 'SU', label: { it: 'Socio unico', en: 'Sole shareholder' }, status: 'active' }],
  }],
});

export const rulePackSchema = z.object({
  object: z.literal('rule_pack'),
  id: z.string().regex(/^[a-z0-9.+-]{1,64}$/).describe('Fiscal pack ID, the prefix of an invoice’s `rules_version`.'),
  country: z.string().length(2),
  year: z.number().int(),
  covers: z.object({ from: z.iso.date(), to: z.iso.date() }).describe('Inclusive range of invoice dates.'),
  last_reviewed: z.iso.date(),
  sdi_rule_sets: z.array(z.object({
    id: z.string().regex(/^[a-z0-9][a-z0-9.+-]{0,63}$/), xsd_version: z.string(), from: z.iso.date(), to: z.iso.date().optional(), source_url: z.url(),
  })).describe('The SdI rule sets available to this pack, selected by expected reception date.'),
}).meta({ id: 'RulePack', description: 'Metadata for a fiscal rule pack bundled with this release.' });

export const rulePackList = {
  object: 'list' as const, has_more: false, next_cursor: null,
  data: IT_RULE_PACKS.map(({ version, country, year, covers, last_reviewed, sdi }) => ({
    object: 'rule_pack' as const, id: version, country, year, covers, last_reviewed,
    sdi_rule_sets: sdi.value.map(({ id, xsd_version, from, to, source_url }) => ({ id, xsd_version, from, ...(to ? { to } : {}), source_url })),
  })),
};
export const rulePackListSchema = z.object({
  object: z.literal('list'),
  data: z.array(rulePackSchema),
  has_more: z.boolean(),
  next_cursor: z.string().nullable().describe('The cursor of the next page; null on the last page.'),
}).meta({
  id: 'RulePackList',
  description: 'The fiscal rule packs this deployment applies, versioned separately from the API.',
  examples: [rulePackList],
});

// Use the published snapshot so the API does not import the sandbox adapter or the XML worker.
const { $comment: _generator, ...catalogue } = sandboxCatalogue;
const sdiCode = z.string().regex(/^\d{5}$/);
const outcome = z.enum(['RC', 'MC', 'NS', 'TF']);
const fieldValue = z.object({ field: z.string(), value: z.string() });
export const sandboxSchema = z.object({
  object: z.literal('sandbox'),
  version: z.number().int().describe('Version of the provider catalogue.'),
  live_mode: bilingual, precedence: z.array(bilingual), consumers: bilingual, look_alikes: bilingual,
  recipient_code_template: z.string(),
  magic_values: z.array(fieldValue.extend({
    fatturapa_path: z.string(), outcome, status: z.enum(['delivered', 'not_delivered', 'rejected', 'transmission_failed']),
    sdi_codes: z.array(sdiCode), delay: z.string().optional(), applies_to: z.array(z.string()), description: bilingual,
  })).describe('Reserved customer values for test mode only, and the outcomes they request.'),
  test_scenario: z.object({
    fields: z.object({
      outcome: z.object({ values: z.array(outcome), required: z.boolean(), description: bilingual }),
      errors: z.object({ min_items: z.number().int(), max_items: z.number().int(), example: z.array(sdiCode), description: bilingual }),
      delay: z.object({ max: z.string(), example: z.string(), description: bilingual }),
    }),
    examples: z.array(z.object({ outcome, errors: z.array(sdiCode).optional(), delay: z.string().optional() })),
    issues: z.array(z.object({ code: z.string(), message: bilingual })),
  }),
  speeds: z.object({ instant: bilingual, realistic: bilingual }).describe('Provider capabilities. There is no per-request speed setting.'),
  clock: z.object({
    description: bilingual, max_ahead: z.string(), moves: z.object({ by: bilingual, to: bilingual }),
    errors: z.array(z.object({ reason: z.string(), message: bilingual })),
  }).describe('Provider clock semantics. This API version has no endpoint to advance it.'),
  error_origins: z.array(z.object({ origin: z.string(), description: bilingual })),
  provider_issues: z.array(z.object({ code: z.string(), description: bilingual })),
  receipts: z.object({ schema: z.string(), file_name_template: z.string(), sdi_id: bilingual, signature_method: z.string(), note: z.string() }),
  sdi_error_codes: z.array(z.object({
    code: sdiCode, description: z.string(), summary: bilingual, hint: bilingual,
    checked_locally: z.boolean().describe('True if the local validator covers at least part of this check.'),
    source_url: z.url(),
    sandbox: z.object({ recipient_code: z.string(), magic_value: fieldValue.optional() }),
  })).describe('Supported rejection codes. Preserve leading zeros when using a code in `test_scenario.errors`.'),
}).meta({
  id: 'SandboxReference',
  description: 'The bilingual sandbox catalogue. All scenarios and receipts are simulations. The example shows a subset of the available values and codes.',
  examples: [{
    object: 'sandbox', ...catalogue,
    magic_values: catalogue.magic_values.filter(value => value.sdi_codes.some(code => code === '00305')),
    sdi_error_codes: catalogue.sdi_error_codes.filter(value => value.code === '00305'),
    test_scenario: { ...catalogue.test_scenario, issues: catalogue.test_scenario.issues.slice(0, 1) },
  }],
});
export const sandbox = sandboxSchema.parse({ object: 'sandbox', ...catalogue });

export const meSchema = z.object({
  object: z.literal('me'),
  credential: z.object({
    id: z.string().regex(API_KEY_ID).optional(), kind: z.enum(['management', 'operational']).optional(), scopes: z.array(z.string()).nullable().optional(),
    expires_at: z.iso.datetime().nullable().optional(), agent: z.boolean().optional(), installation: z.string().optional(),
    grantable_scopes: z.array(z.string()).optional(), grantable_modes: z.array(z.enum(['test', 'live'])).optional(),
    type: z.enum(['session', 'api_key']).describe('How the request authenticated.'),
    livemode: z.boolean().optional().describe('For API keys: true for an `of_live_` key, false for an `of_test_` key. A session has no mode of its own.'),
    account: z.string().regex(ACCOUNT_ID).optional().describe('For API keys: the account the key belongs to.'),
    company: z.string().regex(COMPANY_ID).nullable().optional().describe('For API keys: the company of a company key; null for an account key, which sends `OpenFatture-Company`.'),
  }),
  user: z.object({ subject: z.string().describe('The identity provider subject of the signed-in user.') }).nullable().describe('The signed-in user; null for API keys, which belong to a company or account.'),
  locale: z.enum(['en', 'it']).describe('The language negotiated from `Accept-Language`, used for problem messages.'),
  memberships: z.object({
    accounts: z.array(z.object({
      id: z.string().regex(ACCOUNT_ID), name: z.string(), kind: z.enum(['standard', 'developer']).describe('`developer`: created with a developer sandbox (Path D).'),
      role: z.enum(ACCOUNT_ROLES).describe('Account roles create companies and act as admin on every company of the account, except the owner\'s own actions.'),
    })).describe('The accounts where the user holds an account role.'),
    companies: z.array(z.object({
      id: z.string().regex(COMPANY_ID).describe('Send it as `OpenFatture-Company`.'), account: z.string().regex(ACCOUNT_ID), display_name: z.string(), sandbox_only: z.boolean(),
      live_status: z.enum(['inactive', 'pending_provider', 'active', 'suspended']), role: z.enum(COMPANY_ROLES), scopes: employeeScopes.optional(),
      access_expires_at: z.iso.datetime().optional().describe('End of this direct grant, in UTC. Inherited access is independent.'),
    })).describe('Direct memberships and inherited account access, with the effective role in each company. Member scopes narrow that role.'),
  }).nullable().describe('For a session, the user\'s memberships; null for API keys.'),
}).meta({
  id: 'Me',
  description: 'The credential of the request.',
  examples: [{
    object: 'me', credential: { type: 'session' }, user: { subject: '3f6c2a9e-0b1d-4c55-9a7e-2d8f1e4b6c0a' }, locale: 'it',
    memberships: {
      accounts: [{ id: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA', name: 'Studio Sintetico', kind: 'standard', role: 'account_owner' }],
      companies: [{ id: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD', account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA', display_name: 'Studio Sintetico', sandbox_only: false, live_status: 'inactive', role: 'owner' }],
    },
  }],
});

export const sessionSchema = z.object({
  object: z.literal('session'),
  access_token: z.string().describe('The access token (JWT) for `Authorization: Bearer`. Keep it in memory only.'),
  id_token: z.string().describe('The OpenID Connect ID token (JWT) of the signed-in user. Keep it in memory only.'),
  token_type: z.literal('Bearer'),
  expires_in: z.int().positive().describe('Seconds until both tokens expire (15 minutes); refresh shortly before.'),
}).meta({
  id: 'Session',
  description: 'The tokens of a browser session. The refresh token never leaves the API: it stays in the `__Host-of_rt` cookie.',
  examples: [{ object: 'session', access_token: 'eyJraWQiOiJleGFtcGxlIn0.eyJzdWIiOiJleGFtcGxlIn0.c2lnbmF0dXJl', id_token: 'eyJraWQiOiJleGFtcGxlIn0.eyJlbWFpbCI6ImV4YW1wbGUifQ.c2lnbmF0dXJl', token_type: 'Bearer', expires_in: 900 }],
});

/** The `default` response of every operation: any 4xx or 5xx, as problem+json. */
export const problemResponses = {
  default: { description: 'A problem (RFC 9457). See the `code` and the docs page at `type`.', content: { [PROBLEM_CONTENT_TYPE.split(';')[0]!]: { schema: problemSchema } } },
};
export const json = <T extends z.ZodType>(description: string, schema: T) => ({ description, content: { 'application/json': { schema } } });

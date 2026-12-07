import { z } from 'zod';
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
    xsd_documentation: z.string().optional().describe('Verbatim `xs:documentation` of the pinned XSD.'),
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
  id: z.string().regex(/^[a-z0-9.+-]{1,64}$/).describe('Rule pack version, such as `it-2026.1+sdi-1.8.4`.'),
}).meta({ id: 'RulePack', description: 'A versioned fiscal rule pack. Further fields are added as rule packs ship.' });

export const rulePackListSchema = z.object({
  object: z.literal('list'),
  data: z.array(rulePackSchema),
  has_more: z.boolean(),
  next_cursor: z.string().nullable().describe('The cursor of the next page; null on the last page.'),
}).meta({
  id: 'RulePackList',
  description: 'The fiscal rule packs this deployment applies, versioned separately from the API. Empty until the first rule pack ships.',
  examples: [{ object: 'list', data: [], has_more: false, next_cursor: null }],
});

export const meSchema = z.object({
  object: z.literal('me'),
  credential: z.object({
    type: z.enum(['session', 'api_key']).describe('How the request authenticated.'),
    livemode: z.boolean().optional().describe('For API keys: true for an `of_live_` key, false for an `of_test_` key. A session has no mode of its own.'),
  }),
  user: z.object({ subject: z.string().describe('The identity provider subject of the signed-in user.') }).nullable().describe('The signed-in user; null for API keys, which belong to a company or account.'),
  locale: z.enum(['en', 'it']).describe('The language negotiated from `Accept-Language`, used for problem messages.'),
}).meta({
  id: 'Me',
  description: 'The credential of the request.',
  examples: [{ object: 'me', credential: { type: 'session' }, user: { subject: '3f6c2a9e-0b1d-4c55-9a7e-2d8f1e4b6c0a' }, locale: 'it' }],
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

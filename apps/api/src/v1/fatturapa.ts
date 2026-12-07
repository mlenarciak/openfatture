import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  adapterIds, civilDateSchema, createPresetProfile, derive, developerPresetIds, invoiceCriticalProfileSchema, invoiceInputSchema, IT_RULE_PACKS, rulePackFor, todayInRome,
  type AdapterId, type BilingualText, type CivilDate,
} from '@openfatture/domain';
import { selectSchema, type SchemaSelection } from '@openfatture/fatturapa/schema-select';
import type { FatturapaWorker, WorkerReport } from '@openfatture/fatturapa-worker/contract';
import type { Locale } from './errors/catalog.js';
import { ProblemError, type ProblemItem } from './errors/problem.js';
import { json, problemResponses } from './schemas.js';
import { callWorker } from './worker.js';

/** The request body limit: the 5 MB SdI file limit (00003) plus room for the JSON envelope and its escaping. */
export const FATTURAPA_BODY_LIMIT = 5.5 * 1024 * 1024;
/** Per credential (per IP before authentication) and per container: a safety net. Hosted, WAF also limits per IP. */
export const FATTURAPA_RATE_LIMIT = { max: 30, timeWindow: 60_000 } as const;

const sendOptions = {
  send_date: civilDateSchema.optional().describe('The day the file is handed to the transmission channel, Europe/Rome; default today. With the channel\'s latency allowance it gives the expected SdI reception date, which picks the XSD (1.2.4 from 2027-01-11) and the SdI rule set, and bounds the invoice date (00403).'),
  adapter: z.enum(adapterIds).optional().describe('The transmission channel, for its latency allowance; default `sandbox`. `aruba` also validates against XSD 1.2.3, the version Aruba declares.'),
};

export const validateRequestSchema = z.strictObject({
  xml: z.string().min(1).optional().describe('The FatturaPA file as text. Text is read as UTF-8 whatever the XML declaration says; send `xml_base64` for a file in another encoding.'),
  xml_base64: z.base64().min(1).optional().describe('The exact bytes of the file, base64-encoded: for ISO-8859-1 or Windows-1252 files, or to check the 5 MB limit (00003) byte for byte.'),
  file_name: z.string().min(1).max(64).optional().describe('The file name, to check the SdI naming rule (00001), such as `IT01234567890_00001.xml`.'),
  ...sendOptions,
}).refine(body => (body.xml === undefined) !== (body.xml_base64 === undefined), { message: 'exactly_one_of_xml_or_xml_base64', path: ['xml'] })
  .meta({ id: 'FatturapaValidateRequest', description: 'A FatturaPA file to validate: exactly one of `xml` and `xml_base64`.' });

/** The invoice input without `fatturapa_overrides`, which the renderer refuses until they are typed (SEC-03); derive() re-checks the rest. */
const { fatturapa_overrides: _overrides, ...invoiceShape } = invoiceInputSchema.shape;

export const renderRequestSchema = z.strictObject({
  issuer: z.union([z.enum(developerPresetIds), invoiceCriticalProfileSchema]).describe('The issuer: a fiscal profile, or the ID of a developer preset with a synthetic identity (no company needed).'),
  invoice: z.strictObject(invoiceShape).describe('The invoice as a client writes it. `customer` must be an inline party: this endpoint reads no saved customer.'),
  number: z.string().min(1).max(20).optional().describe('Numero; default `1`. 1 to 20 printable ASCII characters with at least one digit.'),
  ...sendOptions,
}).meta({ id: 'FatturapaRenderRequest', description: 'An invoice to derive, render as FatturaPA and validate. Nothing is stored.' });

const issueSchema = z.object({
  code: z.string().describe('The rule ID: the SdI error code it mirrors.'),
  sdi_code: z.string(),
  layer: z.enum(['L0', 'L1', 'L2']).describe('`L0` the file and the XSD, `L1` the SdI-equivalent content checks, `L2` the identifier checksums.'),
  message: z.string().describe('What SdI checks, in the language of `Accept-Language`.'),
  detail: z.string().optional().describe('For a schema error, what exactly is wrong.'),
  hint: z.string().describe('How to fix it.'),
  fatturapa_path: z.string().optional().describe('The element, with the index of repeated elements. Absent for a file-level issue.'),
  pointer: z.string().optional().describe('On a render: the JSON Pointer of the request field the element comes from.'),
  source_url: z.url().describe('The official source of the rule.'),
  params: z.record(z.string(), z.unknown()).optional().describe('Details: the schema, the `reason`, the line and column, the parser message with the document\'s values removed (`detail_raw`), the amounts compared.'),
}).meta({ id: 'FatturapaIssue', description: 'A failed check, with its SdI code.' });

const ISSUE_EXAMPLE = {
  code: '00200', sdi_code: '00200', layer: 'L0', message: 'The file does not match the format: the XSD schema is not met (elements, order, lengths, characters, the choice between a company name and a first and last name).',
  detail: 'The value does not have the format this field requires.', hint: 'Fix the field shown; text fields accept Latin characters only (Latin-1).',
  fatturapa_path: '/FatturaElettronica/FatturaElettronicaHeader/CessionarioCommittente/DatiAnagrafici/Anagrafica/Denominazione',
  source_url: 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Schema_VFPR12_v1.2.4.xsd',
  params: { schema: 'fatturapa-1.2.4', reason: 'pattern', element: 'Denominazione', line: 48, column: 0 },
};
const VALIDATION_EXAMPLE = {
  object: 'fatturapa_validation', valid: false, send_date: '2026-12-07', adapter: 'sandbox', expected_reception_date: '2026-12-07', xsd_version: '1.2.3', rule_set: 'sdi-1.8.4',
  schemas: [{ schema: 'fatturapa-1.2.3', valid: false }], issues: [ISSUE_EXAMPLE], issues_truncated: false, file_bytes: 3412,
};

export const validationSchema = z.object({
  object: z.literal('fatturapa_validation'),
  valid: z.boolean().describe('True when the file passes every schema and every check. SdI may still refuse it for what needs its registries: a reused file name (00002), a duplicate invoice (00404) or a recipient code that does not exist.'),
  send_date: civilDateSchema, adapter: z.enum(adapterIds),
  expected_reception_date: civilDateSchema.describe('`send_date` plus the channel\'s latency allowance.'),
  xsd_version: z.enum(['1.2.3', '1.2.4']).describe('The XSD in force on the expected reception date.'),
  rule_set: z.string().describe('The SdI rule set in force on that date, such as `sdi-1.8.4`.'),
  schemas: z.array(z.object({ schema: z.string(), valid: z.boolean() })).describe('Each schema the file was validated against.'),
  issues: z.array(issueSchema).describe('Every failed check: L0, then L1 and L2. SdI stops at the first failing layer; this list does not.'),
  issues_truncated: z.boolean().describe('True when there were more issues than the 200 listed.'),
  file_bytes: z.int().describe('The size of the file validated (UTF-8 bytes for `xml`).'),
}).meta({ id: 'FatturapaValidation', description: 'The result of validating a FatturaPA file. Nothing is stored.', examples: [VALIDATION_EXAMPLE] });

const noticeSchema = z.object({
  code: z.string(), pointer: z.string().describe('JSON Pointer into the request.'), message: z.string(),
  sdi_code: z.string().optional(), fatturapa_path: z.string().optional(), source_url: z.url().optional(),
});
export const renderSchema = z.object({
  object: z.literal('fatturapa_render'),
  xml: z.string().describe('The FatturaPA file (FPR12, UTF-8). Always a test document: its first Causale is the test marker, and DatiTrasmissione is the neutral profile of a canonical render.'),
  validation: validationSchema.describe('The validation of `xml`, with pointers back into the request.'),
  warnings: z.array(noticeSchema).describe('Advisories of the derivation and the renderer.'),
  changes: z.array(z.object({ pointer: z.string(), fatturapa_path: z.string(), original: z.string(), replacement: z.string(), reason: z.string() }))
    .describe('What the sanitiser changed to fit the FatturaPA character set: `’` to `\'`, `€` to `EUR`, `–` to `-`.'),
}).meta({
  id: 'FatturapaRender', description: 'A rendered and validated FatturaPA test file. Nothing is stored.',
  examples: [{ object: 'fatturapa_render', xml: '<?xml version="1.0" encoding="UTF-8"?>\n<p:FatturaElettronica …', validation: { ...VALIDATION_EXAMPLE, valid: true, issues: [], file_bytes: 2981 }, warnings: [], changes: [] }],
});

type Located = { readonly target?: string; readonly pointer?: string };
/** The request pointer of an engine pointer: into `/invoice` (the derived invoice's customer is the input's `customer`) or `/issuer`. */
function requestPointer({ target, pointer }: Located, preset: boolean): string | undefined {
  if (pointer === undefined) return undefined;
  if (target === 'profile' || target === 'issuer') return preset ? '/issuer' : `/issuer${pointer}`;
  if (target === 'render') return pointer;
  return `/invoice${pointer.replace(/^\/customer_details(?=\/|$)/, '/customer')}`;
}

type Notice = Located & { readonly code: string; readonly message: BilingualText; readonly sdi_code?: string; readonly fatturapa_path?: string; readonly source_url?: string };
const optional = <T>(key: string, value: T | undefined) => (value === undefined ? {} : { [key]: value });
const notice = (item: Notice, locale: Locale, preset: boolean) => ({
  code: item.code, pointer: requestPointer(item, preset) ?? '', message: item.message[locale],
  ...optional('sdi_code', item.sdi_code), ...optional('fatturapa_path', item.fatturapa_path), ...optional('source_url', item.source_url),
});
/** Blocking derivation or render errors, as `422 validation_failed` items pointing into the request. */
const invalid = (errors: readonly Notice[], locale: Locale, preset: boolean) => new ProblemError('validation_failed', {
  errors: errors.map((error): ProblemItem => ({ pointer: requestPointer(error, preset) ?? '/', code: error.code, detail: error.message[locale], ...optional('sdi_code', error.sdi_code), ...optional('fatturapa_path', error.fatturapa_path) })),
});

function validation(report: WorkerReport, selection: SchemaSelection, locale: Locale, preset = false): z.output<typeof validationSchema> {
  return {
    object: 'fatturapa_validation', valid: report.valid, send_date: selection.send_date, adapter: selection.adapter, expected_reception_date: selection.expected_reception_date,
    xsd_version: selection.xsd_version, rule_set: selection.rule_set.id, schemas: report.schemas.map(({ schema, valid }) => ({ schema, valid })),
    issues: report.issues.map(issue => ({
      code: issue.code, sdi_code: issue.sdi_code, layer: issue.layer, message: issue.message[locale], ...optional('detail', issue.detail?.[locale]), hint: issue.hint[locale],
      ...optional('fatturapa_path', issue.fatturapa_path), ...optional('pointer', requestPointer(issue, preset)), source_url: issue.source_url, ...optional('params', issue.params),
    })),
    issues_truncated: report.truncated, file_bytes: report.file_bytes,
  };
}

/** The XSD and SdI rule set for a send (ARCH-10); a date no rule pack covers is the client's error. */
function schemaSelection(sendDate: CivilDate | undefined, adapter: AdapterId, now: () => Date, locale: Locale): SchemaSelection {
  const send_date = sendDate ?? todayInRome(now());
  try {
    return selectSchema({ send_date, adapter, rules: rulePackFor(send_date) });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    const [from, to] = [IT_RULE_PACKS[0]!.covers.from, IT_RULE_PACKS.at(-1)!.covers.to];
    throw new ProblemError('validation_failed', { errors: [{ pointer: '/send_date', code: 'out_of_range', detail: locale === 'it' ? `Indica una data dal ${from} al ${to}.` : `Send a date from ${from} to ${to}.` }] });
  }
}

/** Test keys and dashboard sessions only (plan PR-20): a live key never needs these, and never reaches the worker. */
function testCredentialOnly(request: FastifyRequest) {
  if (request.principal?.type === 'api_key' && request.principal.mode === 'live') throw new ProblemError('live_key_not_allowed');
}
/** The per-container limiter's key: the credential once authenticated. */
const credentialKey = (request: FastifyRequest) => {
  const principal = request.principal;
  return principal?.type === 'api_key' ? `key:${principal.keyId}` : principal?.type === 'session' ? `session:${principal.subject}` : `ip:${request.ip}`;
};

const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const route = { bodyLimit: FATTURAPA_BODY_LIMIT, config: { rateLimit: { ...FATTURAPA_RATE_LIMIT, keyGenerator: credentialKey } } };

/**
 * The stateless FatturaPA tools (plan §2.2, PR-20, UX-02): validate a file, or derive, render and validate an invoice,
 * with any test key or session and no company. The work runs in the fatturapa worker, which has no data access
 * (SEC-12); these routes read and store nothing.
 */
export function fatturapaRoutes(app: FastifyInstance, worker: FatturapaWorker | undefined, now: () => Date) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  api.post('/fatturapa/validate', {
    ...route,
    schema: {
      operationId: 'validateFatturapa', summary: 'Validate a FatturaPA file', tags: ['FatturaPA'], security, 'x-openfatture-scopes': [],
      description: 'Runs the checks SdI runs that need no registry: the XSD (L0), the SdI content checks (L1) and the identifier checksums (L2), each failure with its SdI code, the element, an explanation and a fix. An invalid file is a `200` with `valid: false`. Test API keys and sessions only; no company needed. The body is at most 5.5 MB (`413 payload_too_large`); the file itself at most 5 MB (00003). Nothing is stored.',
      body: validateRequestSchema,
      response: { 200: json('The validation result.', validationSchema), ...problemResponses },
    },
  }, async request => {
    testCredentialOnly(request);
    const body = request.body;
    const selection = schemaSelection(body.send_date, body.adapter ?? 'sandbox', now, request.locale!);
    const response = await callWorker(worker, {
      op: 'validate', ...(body.xml !== undefined ? { xml: body.xml } : { xml_base64: body.xml_base64! }), ...optional('file_name', body.file_name),
      schemas: selection.validate_with, reception_date: selection.expected_reception_date,
    });
    if (!response.ok || response.op !== 'validate') throw new Error(`fatturapa worker answered ${response.op} ${response.ok ? 'ok' : response.error}`);
    return validation(response.report, selection, request.locale!);
  });

  api.post('/fatturapa/render', {
    ...route,
    schema: {
      operationId: 'renderFatturapa', summary: 'Render an invoice as FatturaPA', tags: ['FatturaPA'], security, 'x-openfatture-scopes': [],
      description: 'Derives the invoice with the issuer\'s regime defaults, renders it as a FatturaPA **test** file and validates the result like `POST /v1/fatturapa/validate`. An invoice that cannot be derived or rendered is `422 validation_failed`, each error pointing into the request. Test API keys and sessions only; no company needed. Nothing is stored and nothing is numbered.',
      body: renderRequestSchema,
      response: { 200: json('The rendered file and its validation.', renderSchema), ...problemResponses },
    },
  }, async request => {
    testCredentialOnly(request);
    const locale = request.locale!;
    const { issuer: given, invoice: input, number = '1', send_date, adapter = 'sandbox' } = request.body;
    const preset = typeof given === 'string';
    const issuer = preset ? createPresetProfile(given) : given;
    const selection = schemaSelection(send_date, adapter, now, locale);
    const derived = derive(input, { profile: issuer, rules: IT_RULE_PACKS, today: todayInRome(now()), adapter });
    if (!derived.invoice || derived.errors.length > 0) throw invalid(derived.errors, locale, preset);
    const response = await callWorker(worker, { op: 'render_check', invoice: derived.invoice, issuer, number, mode: 'test', schemas: selection.validate_with, reception_date: selection.expected_reception_date });
    if (response.op !== 'render_check' || (!response.ok && response.error !== 'render_failed')) throw new Error(`fatturapa worker answered ${response.op}`);
    if (!response.ok) throw invalid(response.errors, locale, preset);
    return {
      object: 'fatturapa_render' as const, xml: response.xml, validation: validation(response.report, selection, locale, preset),
      warnings: [...derived.warnings, ...response.warnings].map(item => notice(item, locale, preset)),
      changes: response.changes.map(change => ({ pointer: requestPointer(change, preset) ?? '', fatturapa_path: change.fatturapa_path, original: change.original, replacement: change.replacement, reason: change.reason })),
    };
  });
}

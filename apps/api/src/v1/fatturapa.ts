import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  adapterIds, civilDateSchema, compareDecimals, createPresetProfile, derive, developerPresetIds, findSdiRuleSet, invoiceCriticalProfileSchema, invoiceInputSchema, IT_RULE_PACKS, noteText, rulePackFor,
  sanitizeText, todayInRome, uncertaintyItem, type AdapterId, type BilingualText, type CivilDate, type UncertaintyId,
} from '@openfatture/domain';
import { RULE_SOURCES } from '@openfatture/fatturapa/rules';
import { selectSchema, XSD_SCHEMA, type SchemaSelection } from '@openfatture/fatturapa/schema-select';
import { REFERENCES, type SchemaId } from '@openfatture/fatturapa/references';
import type { FatturapaWorker, WorkerReport } from '@openfatture/fatturapa-worker/contract';
import type { Locale } from './errors/catalog.js';
import { itemDetail, PROBLEM_CONTENT_TYPE, ProblemError, problemSchema, type ProblemItem } from './errors/problem.js';
import { json, problemResponses } from './schemas.js';
import { callWorker } from './worker.js';

/** The request body limit, 5.5 MiB (5,767,168 bytes): the 5 MiB SdI file limit (00003) plus room for the JSON envelope. */
export const FATTURAPA_BODY_LIMIT = 5.5 * 1024 * 1024;
/** Per credential, per route and per container: a safety net. Hosted, WAF also limits per IP. */
export const FATTURAPA_RATE_LIMIT = { max: 30, timeWindow: 60_000 } as const;

const sendOptions = {
  send_date: civilDateSchema.optional().describe('The day the file is handed to the transmission channel, Europe/Rome; default today. It is the earliest day SdI can receive the file, so it bounds the invoice date (00403); with the channel\'s latency allowance it gives the latest (`expected_reception_date`). The file is checked against every XSD in force on either day (1.2.4 from 2027-01-11).'),
  adapter: z.enum(adapterIds).optional().describe('The transmission channel, for its latency allowance: `sandbox` (default), `sdi-direct` and `manual` 0 days, `pec` 1, `aruba` 2. `aruba` also validates against XSD 1.2.3, the version Aruba declares.'),
};

/** Base64 as `base64` prints it: RFC 4648, line breaks allowed (they are removed before decoding). */
const BASE64_TEXT = /^[A-Za-z0-9+/=\s]+$/;
export const validateRequestSchema = z.strictObject({
  xml: z.string().min(1).optional().describe('The FatturaPA file as text. Text is read as UTF-8 whatever the XML declaration says; send `xml_base64` for a file in another encoding.'),
  xml_base64: z.string().min(1).regex(BASE64_TEXT).optional().describe('The exact bytes of the file, base64-encoded (RFC 4648; line breaks are ignored): for ISO-8859-1 or Windows-1252 files. Base64 adds a third, so within the body limit the largest file is about 4.1 MiB; send a larger UTF-8 file as `xml`.'),
  file_name: z.string().min(1).max(255).optional().describe('The file name, to check the SdI naming rule (00001), such as `IT01234567890_00001.xml`.'),
  ...sendOptions,
}).refine(body => (body.xml === undefined) !== (body.xml_base64 === undefined), { message: 'exactly_one_of_xml' })
  .meta({
    id: 'FatturapaValidateRequest', description: 'A FatturaPA file to validate: exactly one of `xml` and `xml_base64`.',
    oneOf: [{ required: ['xml'] }, { required: ['xml_base64'] }],
    examples: [{ xml: '<?xml version="1.0" encoding="UTF-8"?><p:FatturaElettronica versione="FPR12" …>…</p:FatturaElettronica>', file_name: 'IT01234567890_00001.xml', adapter: 'sandbox' }],
  });

/** The invoice input without `fatturapa_overrides`, which the renderer refuses until they are typed (SEC-03); derive() re-checks the rest. */
const { fatturapa_overrides: _overrides, ...invoiceShape } = invoiceInputSchema.shape;

export const renderRequestSchema = z.strictObject({
  issuer: z.union([z.enum(developerPresetIds), invoiceCriticalProfileSchema]).describe('The issuer: a fiscal profile, or the ID of a developer preset with a synthetic identity (no company needed).'),
  invoice: z.strictObject(invoiceShape).describe('The invoice as a client writes it. `customer` must be an inline party: this endpoint reads no saved customer.'),
  number: z.string().min(1).max(20).optional().describe('Numero; default `1`. 1 to 20 printable ASCII characters with at least one digit.'),
  ...sendOptions,
}).meta({
  id: 'FatturapaRenderRequest', description: 'An invoice to derive, render as FatturaPA and validate. Nothing is stored.',
  examples: [{
    issuer: 'forfettario_professional',
    invoice: {
      customer: { type: 'it_business', name: 'Cliente Esempio Srl', vat_number: '01234567897', address: { street: 'Via di Prova', street_number: '1', postal_code: '20121', city: 'Milano', province: 'MI' }, delivery: { recipient_code: 'SBX0000' } },
      lines: [{ description: 'Consulenza', unit_price: '1000.00' }],
    },
  }],
});

/** One text for every `invoice_pointer`, and one for the request `pointer` of render items. */
const INVOICE_POINTER = 'for an element of the invoice the request derives (the domain model the renderer reads; not returned), its JSON Pointer there.';
const REQUEST_POINTER = 'JSON Pointer of the request field that gives the element; empty when no request field does.';
const WARNING_POINTER = `${REQUEST_POINTER} A \`fiscal.uncertain_default\` points at the field that chooses the value, when the request has one.`;
const issueSchema = z.object({
  code: z.string().describe('The rule ID: the SdI error code it mirrors.'),
  sdi_code: z.string().describe('The SdI error code (`00200`, `00423`, …) SdI would answer with.'),
  layer: z.enum(['L0', 'L1', 'L2']).describe('`L0` the file and the XSD, `L1` the SdI-equivalent content checks, `L2` the identifier checksums.'),
  message: z.string().describe('What SdI checks, in the language of `Accept-Language`.'),
  detail: z.string().optional().describe('For a schema error, what exactly is wrong.'),
  hint: z.string().describe('How to fix it.'),
  fatturapa_path: z.string().optional().describe('The element, with the index of repeated elements. Absent for a file-level issue.'),
  line: z.int().positive().optional().describe('The line of the file, when the parser reports one.'),
  column: z.int().positive().optional().describe('The column, when the parser reports one.'),
  pointer: z.string().optional().describe(`On a render: the ${REQUEST_POINTER} Absent for a file-level issue.`),
  invoice_pointer: z.string().optional().describe(`On a render: ${INVOICE_POINTER}`),
  source_url: z.url().describe('The official source of the rule.'),
  params: z.record(z.string(), z.unknown()).optional().describe('Details: the schema, the `reason`, the parser message with the document\'s values removed (`detail_raw`), the amounts compared.'),
}).meta({ id: 'FatturapaIssue', description: 'A failed check, with its SdI code.' });

const ISSUE_EXAMPLE = {
  code: '00200', sdi_code: '00200', layer: 'L0', message: 'The file does not match the format: the XSD schema is not met (elements, order, lengths, characters, the choice between a company name and a first and last name).',
  detail: 'The value does not have the format this field requires.', hint: 'Fix the field shown; text fields accept Latin characters only (Latin-1).',
  fatturapa_path: '/FatturaElettronica/FatturaElettronicaHeader/CessionarioCommittente/DatiAnagrafici/Anagrafica/Denominazione', line: 48,
  source_url: 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.4/Schema_VFPR12_v1.2.3.xsd',
  params: { schema: 'fatturapa-1.2.3', reason: 'pattern', element: 'Denominazione' },
};
const VALIDATION_EXAMPLE = {
  object: 'fatturapa_validation', valid: false, format: 'FPR12', send_date: '2026-12-07', adapter: 'sandbox', expected_reception_date: '2026-12-07', xsd_version: '1.2.3', rule_set: 'sdi-1.8.4',
  schemas: [{ schema: 'fatturapa-1.2.3', valid: false }], issues: [ISSUE_EXAMPLE], issues_truncated: false, file_bytes: 3412,
};

export const validationSchema = z.object({
  object: z.literal('fatturapa_validation'),
  valid: z.boolean().describe('True when the file passes every schema and every check. SdI may still refuse it for what needs its registries: a reused file name (00002), a duplicate invoice (00404) or a recipient code that does not exist.'),
  format: z.enum(['FPR12', 'FSM10']).describe('`FPR12` an ordinary invoice, `FSM10` a simplified one (FatturaElettronicaSemplificata, XSD 1.0.3), from the root element.'),
  send_date: civilDateSchema.describe('The earliest reception date: the bound of the invoice date (00403).'), adapter: z.enum(adapterIds),
  expected_reception_date: civilDateSchema.describe('The latest reception date: `send_date` plus the channel\'s latency allowance.'),
  xsd_version: z.enum(['1.2.3', '1.2.4']).describe('The FPR12 XSD in force on the expected reception date.'),
  rule_set: z.string().describe('The SdI rule set in force on the expected reception date, such as `sdi-1.8.4`; the checks are those of the Elenco controlli 2.1.'),
  schemas: z.array(z.object({ schema: z.string(), valid: z.boolean() })).describe('Each schema the file was validated against: every one in force between `send_date` and `expected_reception_date`, plus any the channel declares.'),
  issues: z.array(issueSchema).describe('Every failed check: L0, then L1 and L2. SdI stops at the first failing layer; this list does not.'),
  issues_truncated: z.boolean().describe('True when there were more issues than the 200 listed.'),
  file_bytes: z.int().nonnegative().describe('The size of the file validated (UTF-8 bytes for `xml`).'),
}).meta({ id: 'FatturapaValidation', description: 'The result of validating a FatturaPA file. Nothing is stored.', examples: [VALIDATION_EXAMPLE] });

const noticeSchema = z.object({
  code: z.string(), pointer: z.string().describe(WARNING_POINTER),
  invoice_pointer: z.string().optional().describe(`Present ${INVOICE_POINTER}`),
  uncertainty: z.string().regex(/^U-\d{2}$/).optional().describe('The item of the uncertainty register (`U-05`, …) the warning depends on, to confirm with the commercialista. A `fiscal.uncertain_default` message names it and says where the request can choose the value.'),
  message: z.string(), sdi_code: z.string().optional(), fatturapa_path: z.string().optional(), source_url: z.url().optional(),
});
export const renderSchema = z.object({
  object: z.literal('fatturapa_render'),
  xml: z.string().describe('The FatturaPA file (FPR12, UTF-8). Always a test document: its first Causale is the test marker, and DatiTrasmissione is the neutral profile of a canonical render. It is still a well-formed FatturaPA file; never send it.'),
  validation: validationSchema.describe('The validation of `xml`, with pointers back into the request.'),
  warnings: z.array(noticeSchema).describe('Advisories of the derivation and the renderer, such as a default the regime applied.'),
  changes: z.array(z.object({ pointer: z.string().describe(REQUEST_POINTER), invoice_pointer: z.string().optional().describe(`Present ${INVOICE_POINTER}`), fatturapa_path: z.string(), original: z.string(), replacement: z.string(), reason: z.string() }))
    .describe('What the sanitiser changed to fit the FatturaPA character set: `’` to `\'`, `€` to `EUR`, `–` to `-`. A change in a note points at the note and at `Causale`.'),
}).meta({
  id: 'FatturapaRender', description: 'A rendered and validated FatturaPA test file. Nothing is stored.',
  examples: [{ object: 'fatturapa_render', xml: '<?xml version="1.0" encoding="UTF-8"?>\n<p:FatturaElettronica …', validation: { ...VALIDATION_EXAMPLE, valid: true, schemas: [{ schema: 'fatturapa-1.2.3', valid: true }], issues: [], file_bytes: 4002 },
    warnings: [
      { code: 'fiscal.uncertain_default', pointer: '', invoice_pointer: '/social_security/0/encoding', uncertainty: 'U-06', message: 'A fiscal choice to confirm with the commercialista (U-06: Encoding of the 4% INPS recharge: TC22 cassa block or a line): OpenFatture used a conservative default; this route always applies it (a company chooses its value in its settings).' },
      { code: 'fiscal.uncertain_default', pointer: '/issuer', invoice_pointer: '/social_security/0/base', uncertainty: 'U-19', message: 'A fiscal choice to confirm with the commercialista (U-19: Is the recharged stamp duty part of the recharge or cassa base?): OpenFatture used a conservative default, as it always does for a developer preset; to choose another value, send a full issuer profile with `/issuer/forfettario/recharge_in_social_security_base`.' },
      { code: 'fiscal.uncertain_default', pointer: '', invoice_pointer: '/lines/1/vat/nature', uncertainty: 'U-02', message: 'A fiscal choice to confirm with the commercialista (U-02: Natura of the stamp-duty recharge line): OpenFatture used a conservative default; this route always applies it (a company chooses its value in its settings).' },
    ],
    changes: [] }],
});

export type Located = { readonly target?: string; readonly pointer?: string };
export type Where = { pointer: string; invoice_pointer?: string };
type Vat = { readonly rate?: string; readonly nature?: string; readonly legal_reference?: string };
export interface RenderContext {
  readonly preset: boolean;
  /**
   * Where the invoice is in the request: `/invoice` in `/v1/fatturapa/render` (the default), the root in
   * `/v1/invoices` (PR-31), whose requests carry no issuer: a profile pointer has no request member there.
   */
  readonly prefix?: '/invoice' | '';
  readonly input: Readonly<Record<string, unknown>> & { readonly lines: readonly { readonly vat?: Vat }[]; readonly overrides?: { readonly stamp_duty?: { readonly charge_customer?: unknown } } };
  /** The derived invoice, to trace a summary's legal reference back to the client line that gave it. */
  readonly derived?: { readonly lines?: readonly { readonly vat?: Vat }[]; readonly vat_summary?: readonly Vat[] };
}
/** Derived-invoice fields that come straight from the request's invoice, under the same name. */
const INPUT_FIELDS = new Set(['type', 'document_type', 'date', 'series', 'payment', 'related_document', 'references', 'altri_dati_gestionali', 'overrides', 'metadata']);
/**
 * Where an engine pointer is in the request. `input` pointers are already into the invoice input; derived-invoice
 * pointers (`invoice`, and the renderer's) are translated when a request field gives the element (the customer, a
 * client line, a line's legal reference, the stamp-duty override, a field of the same name), and are always kept as
 * `invoice_pointer` too; with no request field the request pointer is empty.
 */
export function locate({ target, pointer }: Located, context: RenderContext): Where | undefined {
  if (pointer === undefined) return undefined;
  const invoice = context.prefix ?? '/invoice';
  const own = invoice === '/invoice';
  if (target === 'profile' || target === 'issuer') return own ? { pointer: context.preset ? '/issuer' : `/issuer${pointer}` } : { pointer: '' };
  if (target === 'input') return { pointer: `${invoice}${pointer}` };
  if (pointer === '/number') return { pointer: own ? pointer : '' };
  const derived = (request: string) => ({ pointer: request, invoice_pointer: pointer });
  const [, head = '', index] = /^\/([^/]+)(?:\/([^/]+))?/.exec(pointer) ?? [];
  if (head === 'customer_details') return derived(`${invoice}/customer${pointer.slice('/customer_details'.length)}`);
  if (head === 'customer_tax_ids') return derived(`${invoice}/customer`);
  if (head === 'delivery') return derived(`${invoice}/customer${pointer}`);
  if (head === 'lines' && index !== undefined && Number(index) < context.input.lines.length) return derived(`${invoice}${pointer}`);
  if (head === 'stamp_duty' && pointer.startsWith('/stamp_duty/charged_to_customer') && context.input.overrides?.stamp_duty?.charge_customer !== undefined) return derived(`${invoice}/overrides/stamp_duty/charge_customer`);
  if (head === 'vat_summary' && pointer.endsWith('/legal_reference')) {
    // The first client line of the same summary group (rate, Natura and reference) that wrote the reference.
    const group = context.derived?.vat_summary?.[Number(index)];
    const line = group?.legal_reference === undefined ? -1 : context.input.lines.findIndex((item, at) => {
      const vat = context.derived?.lines?.[at]?.vat;
      return item.vat?.legal_reference === group.legal_reference && vat?.nature === group.nature && compareDecimals(vat?.rate, group.rate, 'percentage') === 0;
    });
    if (line >= 0) return derived(`${invoice}/lines/${line}/vat/legal_reference`);
  }
  if (INPUT_FIELDS.has(head) && context.input[head] !== undefined) return derived(`${invoice}${pointer}`);
  return derived('');
}
const NO_CONTEXT: RenderContext = { preset: false, input: { lines: [] } };

/** Where a client note lands: a Causale (a long note fills several, so no index is given). */
const CAUSALE_PATH = '/FatturaElettronica/FatturaElettronicaBody[1]/DatiGenerali/DatiGeneraliDocumento/Causale';
/** The derivation sanitises client notes before the renderer sees them: their changes, which the renderer cannot report. */
const noteChanges = (notes: Parameters<typeof noteText>[0][] = []) => notes.flatMap((note, index) => sanitizeText(noteText(note), 'latin1', { pointer: `/invoice/notes/${index}` }).changes
  .map(change => ({ pointer: change.pointer, fatturapa_path: CAUSALE_PATH, original: change.original, replacement: change.replacement, reason: change.reason })));

/**
 * Invoice fields that choose an uncertain value for one invoice, besides the profile. U-13 only: with
 * `overrides.withholding` set, the derivation records no U-13 default at all. U-14's register choice (stamp duty on a
 * credit note) is not `overrides.stamp_duty.charge_customer`, which only says whether the 2 euro are credited back.
 */
const INVOICE_CHOICES: Partial<Record<UncertaintyId, string>> = { 'U-13': '/invoice/overrides/withholding' };
/** U-05: the client line of a summary group that gave the group's Natura itself. */
function lineNature(invoicePointer: string | undefined, context: RenderContext): string | undefined {
  const group = context.derived?.vat_summary?.[Number(/^\/vat_summary\/(\d+)\//.exec(invoicePointer ?? '')?.[1] ?? -1)];
  if (!group) return undefined;
  const line = context.input.lines.findIndex((item, at) => item.vat?.nature !== undefined && item.vat.nature === group.nature && compareDecimals(context.derived?.lines?.[at]?.vat?.rate, group.rate, 'percentage') === 0);
  return line >= 0 ? `/invoice/lines/${line}/vat/nature` : undefined;
}
/**
 * The domain's advice for a fiscal default ends "change it, or mark it as verified, in the settings". A stateless
 * caller has no settings, so the API names the item and says what chose the value and where this request can choose
 * it: an invoice field, the issuer profile (a developer preset always takes the default), or nowhere (a setting a
 * company makes).
 */
function uncertainDefault(item: Notice, where: Where, context: RenderContext): { pointer: string; message: BilingualText } {
  const entry = item.uncertainty ? uncertaintyItem(item.uncertainty) : undefined;
  const title = entry ? { en: ` (${entry.id}: ${entry.title.en})`, it: ` (${entry.id}: ${entry.title.it})` } : { en: '', it: '' };
  const say = (pointer: string, en: string, it: string) => ({ pointer, message: { en: `A fiscal choice to confirm with the commercialista${title.en}: ${en}`, it: `Scelta fiscale da confermare con il commercialista${title.it}: ${it}` } });
  const used = { en: 'OpenFatture used a conservative default', it: "OpenFatture ha usato un valore predefinito prudente" };
  const fromRequest = (pointer: string) => say(pointer, `the value comes from the request (\`${pointer}\`).`, `il valore viene dalla richiesta (\`${pointer}\`).`);
  const choice = item.uncertainty ? INVOICE_CHOICES[item.uncertainty] : undefined;
  // U-05 set by the request: the line's own Natura (`line_choice`, or `line_differs` from a verified profile).
  const lineChoice = (item.params?.reason === 'line_choice' || item.params?.reason === 'line_differs') && item.target === 'input' ? where.pointer : undefined;
  const nature = item.uncertainty === 'U-05' ? lineNature(where.invoice_pointer, context) ?? lineChoice : undefined;
  if (nature) return fromRequest(nature);
  const input = where.pointer && item.target === 'input' ? where.pointer : choice;
  const orInput = { en: input ? ` or set \`${input}\`` : '', it: input ? ` oppure imposta \`${input}\`` : '' };
  const profilePointer = entry?.setting?.location === 'profile' ? entry.setting.profile_pointer : undefined;
  if (profilePointer !== undefined) {
    const field = `/issuer${profilePointer}`;
    if (context.preset) {
      return input
        ? say(input, `${used.en}, as it always does for a developer preset; to choose another value, set \`${input}\` or send a full issuer profile with \`${field}\`.`, `${used.it}, come sempre con un preset per sviluppatori; per sceglierne un altro, imposta \`${input}\` oppure invia un profilo completo con \`${field}\`.`)
        : say('/issuer', `${used.en}, as it always does for a developer preset; to choose another value, send a full issuer profile with \`${field}\`.`, `${used.it}, come sempre con un preset per sviluppatori; per sceglierne un altro, invia un profilo completo con \`${field}\`.`);
    }
    if (item.params?.is_default === false) return say(field, `the value comes from the issuer profile (\`${field}\`)${input ? `; \`${input}\` can override it` : ''}.`, `il valore viene dal profilo dell'emittente (\`${field}\`)${input ? `; \`${input}\` può sostituirlo` : ''}.`);
    return say(field, `the issuer profile gives the default value (\`${field}\`); to choose another value, change it${orInput.en}.`, `il profilo dell'emittente indica il valore predefinito (\`${field}\`); per sceglierne un altro, modificalo${orInput.it}.`);
  }
  if (input) return say(input, `${used.en}; to choose another value, set \`${input}\`.`, `${used.it}; per sceglierne un altro, imposta \`${input}\`.`);
  if (entry?.setting?.location === 'register') return say(where.pointer, `${used.en}; this route always applies it (a company chooses its value in its settings).`, `${used.it}; questa rotta lo applica sempre (un'azienda configurata sceglie il valore nelle impostazioni).`);
  return say(where.pointer, `${used.en}.`, `${used.it}.`);
}

/** Domain texts that send the caller to the company settings, which a stateless caller does not have; `code:reason` first. */
const STATELESS_TEXT: Partial<Record<string, BilingualText>> = {
  'customer.foreign_consumer_placeholder_missing': {
    en: 'The foreign private customer has no tax ID: give `/invoice/customer/tax_id`, or add a placeholder at `/issuer/foreign_consumer_placeholder` (in a full issuer profile; a developer preset has none), to confirm with the commercialista.',
    it: "Il cliente privato estero non ha un codice fiscale: indica `/invoice/customer/tax_id`, oppure aggiungi un codice segnaposto in `/issuer/foreign_consumer_placeholder` (in un profilo completo dell'emittente; un preset per sviluppatori non lo ha), da confermare con il commercialista.",
  },
  'withholding.not_configured': {
    en: 'The issuer is a professional and the customer a withholding agent, but the issuer profile has no withholding: the invoice has none. Add it at `/issuer/ordinario/withholding` in a full issuer profile, or give `/invoice/overrides/withholding` for this invoice; if this customer does not withhold (for example a forfettario), set `/invoice/customer/is_withholding_agent` to `false`.',
    it: "L'emittente è un professionista e il cliente un sostituto d'imposta, ma il profilo dell'emittente non ha una ritenuta d'acconto: la fattura è senza ritenuta. Aggiungila in `/issuer/ordinario/withholding` in un profilo completo, oppure indica `/invoice/overrides/withholding` per questa fattura; se il cliente non opera ritenute (per esempio è un forfettario), imposta `/invoice/customer/is_withholding_agent` a `false`.",
  },
  'social_security.recharge_not_available:rf01_profile': {
    en: 'The 4% INPS recharge is possible only for professionals in Gestione separata, and a cassa only when the profile has one. Under the standard regime, add the 4% INPS recharge or the cassa at `/issuer/ordinario/cassa` in a full issuer profile first.',
    it: "La rivalsa INPS 4% è possibile solo per i professionisti in Gestione separata, e la cassa solo se è indicata nel profilo. Nel regime ordinario indica prima la rivalsa INPS 4% o la cassa in `/issuer/ordinario/cassa`, in un profilo completo dell'emittente.",
  },
  'customer.foreign_consumer_placeholder': {
    en: "Foreign customer with no tax ID: OpenFatture used the issuer profile's placeholder (`/issuer/foreign_consumer_placeholder`), to confirm with the commercialista.",
    it: "Cliente estero senza codice fiscale: OpenFatture ha usato il codice segnaposto del profilo dell'emittente (`/issuer/foreign_consumer_placeholder`), da confermare con il commercialista.",
  },
  'delivery.health_question_pending': {
    en: 'Before invoicing a private customer, state whether the issuer is a health professional: set `/issuer/health_professional` in a full issuer profile. Health services to private patients must not be sent to SdI.',
    it: "Prima di fatturare a un privato, indica se l'emittente è un operatore sanitario: imposta `/issuer/health_professional` in un profilo completo dell'emittente. Le prestazioni sanitarie ai privati non si inviano allo SdI.",
  },
  'regime.rf19.wording_2027': {
    en: 'From 1 January 2027 the flat-rate scheme is in the new TUIR. The Agenzia delle Entrate has not published new wording yet: OpenFatture uses the 2026 wording, and this route always does (a company chooses with its commercialista, in its settings).',
    it: "Dal 1° gennaio 2027 il regime forfettario è nel nuovo TUIR. L'Agenzia delle Entrate non ha ancora pubblicato le nuove diciture: OpenFatture usa quelle del 2026, e questa rotta le usa sempre (un'azienda sceglie con il commercialista, nelle impostazioni).",
  },
};

/** The domain's relative element paths (`FatturaElettronicaBody/…`) as the absolute form of every other path. */
export const absolutePath = (path: string) => (path.startsWith('/') ? path : `/FatturaElettronica/${path.replace(/^FatturaElettronicaBody(?=\/|$)/, 'FatturaElettronicaBody[1]')}`);
/** The render's date bound is the send date, not today: the domain's "in the future" would mislead. */
const afterSendDate = ({ date, given }: { date: CivilDate; given: boolean }): BilingualText => ({
  en: `The invoice date is after the send date (${given ? '' : 'today, '}${date}): SdI refuses a file it receives before the invoice date (00403), and it can receive it on the send date.`,
  it: `La data della fattura è successiva alla data di invio (${given ? '' : 'oggi, '}${date}): lo SdI scarta un file ricevuto prima della data della fattura (00403), e può riceverlo già il giorno dell'invio.`,
});

type Notice = Located & {
  readonly code: string; readonly message: BilingualText; readonly sdi_code?: string; readonly fatturapa_path?: string; readonly source_url?: string;
  readonly uncertainty?: UncertaintyId; readonly params?: Readonly<Record<string, unknown>>;
};
const optional = <T>(key: string, value: T | undefined) => (value === undefined ? {} : { [key]: value });
const statelessText = (item: Notice) => STATELESS_TEXT[`${item.code}:${String(item.params?.reason)}`] ?? STATELESS_TEXT[item.code];
const notice = (item: Notice, locale: Locale, context: RenderContext) => {
  const located = locate(item, context) ?? { pointer: '' };
  const { pointer, message } = item.code === 'fiscal.uncertain_default' ? uncertainDefault(item, located, context) : { pointer: located.pointer, message: statelessText(item) ?? item.message };
  return {
    code: item.code, pointer, ...optional('invoice_pointer', located.invoice_pointer), ...optional('uncertainty', item.uncertainty), message: message[locale],
    ...optional('sdi_code', item.sdi_code), ...optional('fatturapa_path', item.fatturapa_path && absolutePath(item.fatturapa_path)), ...optional('source_url', item.source_url),
  };
};
/** Blocking derivation or render errors, as `422 validation_failed` items pointing into the request (and the derived invoice). */
const invalid = (errors: readonly Notice[], locale: Locale, context: RenderContext, send?: { date: CivilDate; given: boolean }) => new ProblemError('validation_failed', {
  errors: errors.map((error): ProblemItem => {
    const where = locate(error, context);
    const late = error.code === 'date.in_future' && send !== undefined;
    return {
      pointer: where?.pointer ?? '', ...optional('invoice_pointer', where?.invoice_pointer), code: error.code, detail: (late ? afterSendDate(send) : statelessText(error) ?? error.message)[locale],
      ...optional('sdi_code', error.sdi_code), ...optional('fatturapa_path', error.fatturapa_path && absolutePath(error.fatturapa_path)),
      ...optional('source_url', error.source_url ?? (late ? RULE_SOURCES.elenco_controlli : undefined)),
    };
  }),
});

/** The schema each issue was found with: its official source (`references/sources.json`), not always the in-force one. */
const XSD_SOURCES: Partial<Record<string, string>> = Object.fromEntries(REFERENCES.sources.filter(source => source.kind === 'xsd').map(source => [source.id, source.url]));
/** The fix for a file that is not XML at all; the 00200 rule's own fix is about field formats. */
const NOT_WELL_FORMED_HINT: BilingualText = {
  en: 'Fix the XML syntax at the line shown: an unclosed tag, or a raw `&` or `<` in a text (write `&amp;`, `&lt;`).',
  it: 'Correggi la sintassi XML alla riga indicata: un tag non chiuso, oppure un `&` o un `<` scritti così in un testo (scrivi `&amp;`, `&lt;`).',
};
const integer = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined);

export interface Selection { readonly format: 'FPR12' | 'FSM10'; readonly schemas: readonly SchemaId[]; readonly latest: SchemaSelection; readonly reception_date: CivilDate }
function validation(report: WorkerReport, selection: Selection, locale: Locale, context: RenderContext = NO_CONTEXT): z.output<typeof validationSchema> {
  const { latest } = selection;
  return {
    object: 'fatturapa_validation', valid: report.valid, format: selection.format, send_date: latest.send_date, adapter: latest.adapter, expected_reception_date: latest.expected_reception_date,
    xsd_version: latest.xsd_version, rule_set: latest.rule_set.id, schemas: report.schemas.map(({ schema, valid }) => ({ schema, valid })),
    issues: report.issues.map(issue => {
      const { line, column, ...params } = (issue.params ?? {}) as Record<string, unknown>;
      const where = locate(issue, context);
      const source = (typeof params.schema === 'string' && issue.code === '00200' && XSD_SOURCES[params.schema]) || issue.source_url;
      const hint = params.reason === 'not_well_formed' ? NOT_WELL_FORMED_HINT : issue.hint;
      return {
        code: issue.code, sdi_code: issue.sdi_code, layer: issue.layer, message: issue.message[locale], ...optional('detail', issue.detail?.[locale]), hint: hint[locale],
        ...optional('fatturapa_path', issue.fatturapa_path), ...optional('line', integer(line)), ...optional('column', integer(column)),
        ...optional('pointer', where?.pointer), ...optional('invoice_pointer', where?.invoice_pointer), source_url: source,
        ...(Object.keys(params).length > 0 ? { params } : {}),
      };
    }),
    issues_truncated: report.truncated, file_bytes: report.file_bytes,
  };
}

/** The earliest and latest dates a rule pack and an SdI rule set cover: the range of `send_date`. */
const SEND_RANGE = (() => {
  const first = IT_RULE_PACKS[0]!;
  const earliestRuleSet = first.sdi.value.map(set => set.from).sort()[0] ?? first.covers.from;
  return { from: earliestRuleSet > first.covers.from ? earliestRuleSet : first.covers.from, to: IT_RULE_PACKS.at(-1)!.covers.to };
})();

/**
 * The schemas a send is checked against (ARCH-10). SdI can receive the file on any day from the send date to the
 * end of the channel's allowance, so the file must pass every XSD in force in that window, and its date must not
 * be after the send date (00403). A simplified invoice (FSM10) has one schema. A date no rule pack covers is the
 * client's error; a default date (today) that none covers is ours.
 */
export function schemaSelection(given: CivilDate | undefined, adapter: AdapterId, format: Selection['format'], now: () => Date, locale: Locale): Selection {
  const send_date = given ?? todayInRome(now());
  try {
    const rules = rulePackFor(send_date);
    const latest = selectSchema({ send_date, adapter, rules });
    const earliest = findSdiRuleSet(rules, send_date);
    if (!earliest) throw new RangeError(`No SdI rule set for ${send_date}`);
    const inForce = (XSD_SCHEMA as Readonly<Record<string, SchemaId>>)[earliest.xsd_version];
    const fpr = [...new Set([...latest.validate_with, ...(inForce ? [inForce] : [])])];
    return { format, schemas: format === 'FSM10' ? ['fsm-1.0.3'] : fpr, latest, reception_date: send_date };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    if (given === undefined) throw new Error(`No rule pack covers today (${send_date}): add the next rule pack`);
    const { from, to } = SEND_RANGE;
    throw new ProblemError('validation_failed', { errors: [{ pointer: '/send_date', code: 'out_of_range', detail: locale === 'it' ? `Indica una data dal ${from} al ${to}.` : `Send a date from ${from} to ${to}.` }] });
  }
}

/** The first bytes of the file, enough to find its root element, and whether it is a container this version does not open. */
function sniff(xml: string | undefined, base64: string | undefined): { format: Selection['format']; container: boolean } {
  // 64 KiB: long enough for any prolog, comments included, before the root.
  const head = xml !== undefined ? Buffer.from(xml.slice(0, 65_536), 'utf8') : Buffer.from(base64!.slice(0, 87_384), 'base64');
  const container = head[0] === 0x30 || head.subarray(0, 4).equals(Buffer.from('PK\x03\x04', 'latin1')) || head.subarray(0, 2).toString('latin1') === 'MI';
  // UTF-16 interleaves NULs: drop them, then the first element after the prolog names the format.
  const text = head.toString('latin1').replace(/\0/g, '').replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, '');
  const root = /<(?:[^\s:/>!?]+:)?([^\s:/>!?]+)[\s/>]/.exec(text)?.[1];
  return { format: root === 'FatturaElettronicaSemplificata' ? 'FSM10' : 'FPR12', container };
}

/** The per-container limiter's key: the credential (authentication runs first, so there always is one). */
export const credentialKey = (request: FastifyRequest) => {
  const principal = request.principal;
  return principal?.type === 'api_key' ? `key:${principal.keyId}` : principal?.type === 'session' ? `session:${principal.subject}` : `ip:${request.ip}`;
};

const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const route = { bodyLimit: FATTURAPA_BODY_LIMIT, config: { rateLimit: { ...FATTURAPA_RATE_LIMIT, keyGenerator: credentialKey } } };
const problem = (description: string) => ({ description, content: { [PROBLEM_CONTENT_TYPE.split(';')[0]!]: { schema: problemSchema } } });
const errorResponses = {
  413: { ...problem('`payload_too_large`: the body is over 5,767,168 bytes. A body of 6,000,000 bytes or more is refused at the edge, as `application/json`.'), content: { [PROBLEM_CONTENT_TYPE.split(';')[0]!]: { schema: problemSchema }, 'application/json': { schema: problemSchema } } },
  429: problem('`rate_limited`: more than 30 requests a minute from this credential on this route (per container). Wait for `Retry-After`. Past 300 requests per IP in 5 minutes the edge answers `403 request_blocked`.'),
  503: problem('`service_unavailable`: every worker execution is busy. Retry after `Retry-After`.'),
  ...problemResponses,
};
/** The 200 body is localised too (issues, warnings), so it carries `Content-Language` like a problem. */
const localised = (reply: FastifyReply, locale: Locale) => reply.header('Content-Language', locale);

/**
 * The stateless FatturaPA tools (plan §2.2, PR-20, UX-02): validate a file, or derive, render and validate an invoice,
 * with any API key or session and no company. The work runs in the fatturapa worker, which has no data access
 * (SEC-12); these routes read and store nothing.
 */
export function fatturapaRoutes(app: FastifyInstance, worker: FatturapaWorker | undefined, now: () => Date) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  api.post('/fatturapa/validate', {
    ...route,
    schema: {
      operationId: 'validateFatturapa', summary: 'Validate a FatturaPA file', tags: ['FatturaPA'], security, 'x-openfatture-scopes': [], 'x-openfatture-localised': true,
      description: 'Runs the checks SdI runs that need no registry: the XSD (L0), the SdI content checks (L1) and the identifier checksums (L2), each failure with its SdI code, the element, an explanation and a fix. An invalid file is a `200` with `valid: false`. Any API key or session; no company needed. The body is at most 5,767,168 bytes (`413 payload_too_large`); the file itself at most 5 MiB (00003). Signed (`.p7m`) and ZIP files are not opened yet (`422`, `unsupported_container`). Nothing is stored.',
      body: validateRequestSchema,
      response: { 200: json('The validation result.', validationSchema), 422: problem('`validation_failed`: the request is malformed; each item points at the field.'), ...errorResponses },
    },
  }, async (request, reply) => {
    const body = request.body;
    const locale = request.locale!;
    const base64 = body.xml_base64?.replace(/\s+/g, '');
    if (base64 !== undefined && !z.base64().safeParse(base64).success) throw new ProblemError('validation_failed', { errors: [{ pointer: '/xml_base64', code: 'invalid_format', detail: itemDetail('invalid_format', locale) }] });
    const { format, container } = sniff(body.xml, base64);
    if (container) throw new ProblemError('validation_failed', { errors: [{ pointer: body.xml !== undefined ? '/xml' : '/xml_base64', code: 'unsupported_container', detail: itemDetail('unsupported_container', locale) }] });
    const selection = schemaSelection(body.send_date, body.adapter ?? 'sandbox', format, now, locale);
    const response = await callWorker(worker, {
      op: 'validate', ...(body.xml !== undefined ? { xml: body.xml } : { xml_base64: base64! }), ...optional('file_name', body.file_name),
      schemas: [...selection.schemas], reception_date: selection.reception_date,
    });
    if (!response.ok || response.op !== 'validate') throw new Error(`fatturapa worker answered ${response.op} ${response.ok ? 'ok' : response.error}`);
    localised(reply, locale);
    return validation(response.report, selection, locale);
  });

  api.post('/fatturapa/render', {
    ...route,
    schema: {
      operationId: 'renderFatturapa', summary: 'Render an invoice as FatturaPA', tags: ['FatturaPA'], security, 'x-openfatture-scopes': [], 'x-openfatture-localised': true,
      description: 'Derives the invoice with the issuer\'s regime defaults, renders it as a FatturaPA **test** file and validates the result like `POST /v1/fatturapa/validate`. The invoice date defaults to `send_date` and must not be after it. Any API key or session; no company needed. Nothing is stored and nothing is numbered.',
      body: renderRequestSchema,
      response: { 200: json('The rendered file and its validation.', renderSchema), 422: problem('`validation_failed`: the request is malformed, or the invoice cannot be derived or rendered; each item points at the request field, with its code and, for a fiscal rule, `sdi_code`, `fatturapa_path` and `source_url`.'), ...errorResponses },
    },
  }, async (request, reply) => {
    const locale = request.locale!;
    const { issuer: given, invoice: input, number = '1', send_date, adapter = 'sandbox' } = request.body;
    let context: RenderContext = { preset: typeof given === 'string', input: input as RenderContext['input'] };
    const issuer = typeof given === 'string' ? createPresetProfile(given) : given;
    const selection = schemaSelection(send_date, adapter, 'FPR12', now, locale);
    // The send date is "today" for the derivation: the default invoice date and the future-date bound (00403).
    const derived = derive(input, { profile: issuer, rules: IT_RULE_PACKS, today: selection.reception_date, adapter });
    if (!derived.invoice || derived.errors.length > 0) throw invalid(derived.errors, locale, context, { date: selection.reception_date, given: send_date !== undefined });
    context = { ...context, derived: derived.invoice as RenderContext['derived'] };
    const response = await callWorker(worker, { op: 'render_check', invoice: derived.invoice, issuer, number, mode: 'test', schemas: [...selection.schemas], reception_date: selection.reception_date });
    if (response.op !== 'render_check' || (!response.ok && response.error !== 'render_failed')) throw new Error(`fatturapa worker answered ${response.op}`);
    if (!response.ok) throw invalid(response.errors, locale, context);
    localised(reply, locale);
    return {
      object: 'fatturapa_render' as const, xml: response.xml, validation: validation(response.report, selection, locale, context),
      warnings: [...derived.warnings, ...response.warnings].map(item => notice(item, locale, context)),
      changes: [...response.changes.map(change => {
        const where = locate(change, context) ?? { pointer: '' };
        return { pointer: where.pointer, ...optional('invoice_pointer', where.invoice_pointer), fatturapa_path: change.fatturapa_path, original: change.original, replacement: change.replacement, reason: change.reason };
      }), ...noteChanges(input.notes)],
    };
  });
}

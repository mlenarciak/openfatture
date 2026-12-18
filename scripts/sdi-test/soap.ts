/**
 * SdIRiceviFile, operation RiceviFile: the SOAP 1.1 request (MTOM by default) and the strict reading of its answer.
 * Contract: apps/sdi-gateway/references/SdIRiceviFile_v1.0.wsdl (SOAPAction, document/literal, input
 * `fileSdIAccoglienza`, output `rispostaSdIRiceviFile`) and TrasmissioneTypes_v1.0.xsd (unqualified children,
 * `nomeFile_Type`, `identificativoSdI_Type`, `erroreInvio_Type` EI01-EI03), as the transmission manual 3.3 §1.3 cites
 * them; channel rules 1.8.4 §3.1.2: HTTPS on TLS 1.2, SOAP with MTOM, at most 5 MB per file.
 */
import { randomBytes } from 'node:crypto';
import { parseXml, type XmlElement } from '@openfatture/fatturapa';
import { contentId, mediaType, parseMime, strictBase64 } from '../../apps/sdi-gateway/src/mime.js';

export const SOAP_NS = 'http://schemas.xmlsoap.org/soap/envelope/';
export const TYPES_NS = 'http://www.fatturapa.gov.it/sdi/ws/trasmissione/v1.0/types';
export const XOP_NS = 'http://www.w3.org/2004/08/xop/include';
export const RECEIVE_TYPES_NS = 'http://www.fatturapa.gov.it/sdi/ws/ricezione/v1.0/types';
export const ESITO_ACTION = 'http://www.fatturapa.it/SdIRicezioneNotifiche/NotificaEsito';
export const RICEVI_FILE_ACTION = 'http://www.fatturapa.it/SdIRiceviFile/RiceviFile';
/** Spec 1.8.4 §3.1.2: at most "5 megabyte" per file; read as 5,000,000 bytes, the stricter reading. */
export const MAX_FILE_BYTES = 5_000_000;
export const MAX_RESPONSE_BYTES = 1024 * 1024;
/** `nomeFile_Type` of TrasmissioneTypes_v1.0.xsd. */
export const NOME_FILE = /^[a-zA-Z0-9_.]{9,50}$/;
export const ERRORI = Object.freeze({ EI01: 'file vuoto', EI02: 'servizio non disponibile', EI03: 'utente non abilitato' } as const);
/** Replaces C0/C1 control characters (terminal escapes) in text that came from elsewhere before it is printed or journaled. */
export const printable = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');

export type Encoding = 'mtom' | 'inline';
export interface RiceviFileRequest {
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
  /** The SOAP envelope: the MTOM root part (File is an xop:Include), or the whole inline body. */
  readonly envelope: string;
  readonly summary: { encoding: Encoding; contentType: string; soapAction: string; bytes: number; rootPartBytes: number; attachmentBytes: number; contentId?: string };
}

const hex = (bytes: number) => randomBytes(bytes).toString('hex');
const envelopeOf = (fileName: string, file: string) => `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="${SOAP_NS}"><soapenv:Body><ns2:fileSdIAccoglienza xmlns:ns2="${TYPES_NS}"><NomeFile>${fileName}</NomeFile><File>${file}</File></ns2:fileSdIAccoglienza></soapenv:Body></soapenv:Envelope>`;

/** Builds the RiceviFile call. Refuses what SdI would answer EI01 for, an oversized file and a name outside `nomeFile_Type`. */
export function buildRiceviFile(fileName: string, file: Uint8Array, encoding: Encoding = 'mtom', token = hex(24)): RiceviFileRequest {
  return buildRequest(fileName, file, encoding, token, RICEVI_FILE_ACTION, envelopeOf);
}

/** SdIRiceviNotifica_v1.0.wsdl uses fileSdI (not notificaEsito), with unqualified children in this order. */
export function buildNotificaEsito(id: string, fileName: string, file: Uint8Array): RiceviFileRequest {
  if (!/^[1-9][0-9]{0,11}$/.test(id)) throw new Error('Invalid IdentificativoSdI');
  if (!/^IT[0-9]{11}_PA2[A-Z0-9]{2}_EC_00[12]\.xml$/.test(fileName)) throw new Error('Invalid PA TEST outcome file name');
  return buildRequest(fileName, file, 'mtom', hex(24), ESITO_ACTION, (name, data) =>
    `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="${SOAP_NS}"><soapenv:Body><r:fileSdI xmlns:r="${RECEIVE_TYPES_NS}"><IdentificativoSdI>${id}</IdentificativoSdI><NomeFile>${name}</NomeFile><File>${data}</File></r:fileSdI></soapenv:Body></soapenv:Envelope>`);
}

function buildRequest(fileName: string, file: Uint8Array, encoding: Encoding, token: string, action: string, makeEnvelope: (name: string, data: string) => string): RiceviFileRequest {
  if (!NOME_FILE.test(fileName)) throw new Error('NomeFile does not match nomeFile_Type');
  if (file.byteLength === 0) throw new Error('The file is empty (SdI would answer EI01)');
  if (file.byteLength > MAX_FILE_BYTES) throw new Error('The file exceeds the SdI limit of 5 MB (5,000,000 bytes)');
  const soapAction = `"${action}"`;
  if (encoding === 'inline') {
    const envelope = makeEnvelope(fileName, Buffer.from(file).toString('base64'));
    const body = Buffer.from(envelope, 'utf8');
    const contentType = 'text/xml; charset=UTF-8';
    return { headers: { 'Content-Type': contentType, SOAPAction: soapAction, 'Content-Length': String(body.length) }, body, envelope, summary: { encoding, contentType, soapAction, bytes: body.length, rootPartBytes: body.length, attachmentBytes: 0 } };
  }
  if (!/^[0-9a-f]{16,64}$/.test(token)) throw new Error('Invalid MIME token');
  const boundary = `MIMEBoundary_${token}`;
  const rootId = `0.${token}@openfatture.com`, fileId = `1.${token}@openfatture.com`;
  // A boundary inside the payload would end the part early: never send such a framing.
  if (Buffer.from(file).includes(`--${boundary}`)) throw new Error('MIME boundary collides with the file content');
  // The id holds only URI-safe characters, so the cid: URL (RFC 2392) is the id as written, like SdI's own Axis2 stack.
  const envelope = makeEnvelope(fileName, `<xop:Include xmlns:xop="${XOP_NS}" href="cid:${fileId}"/>`);
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/xop+xml; charset=UTF-8; type="text/xml"\r\nContent-Transfer-Encoding: binary\r\nContent-ID: <${rootId}>\r\n\r\n${envelope}\r\n`, 'utf8'),
    Buffer.from(`--${boundary}\r\nContent-Type: application/octet-stream\r\nContent-Transfer-Encoding: binary\r\nContent-ID: <${fileId}>\r\n\r\n`, 'ascii'),
    Buffer.from(file),
    Buffer.from(`\r\n--${boundary}--\r\n`, 'ascii'),
  ]);
  const contentType = `multipart/related; type="application/xop+xml"; boundary="${boundary}"; start="<${rootId}>"; start-info="text/xml"`;
  return {
    headers: { 'Content-Type': contentType, SOAPAction: soapAction, 'MIME-Version': '1.0', 'Content-Length': String(body.length) }, body, envelope,
    summary: { encoding, contentType, soapAction, bytes: body.length, rootPartBytes: Buffer.byteLength(envelope), attachmentBytes: file.byteLength, contentId: fileId },
  };
}

export type RiceviFileResult =
  | { readonly kind: 'response'; readonly identificativoSdI: string; readonly dataOraRicezione: string; readonly errore?: keyof typeof ERRORI }
  | { readonly kind: 'fault'; readonly faultcode: string; readonly faultstring: string };

interface Node { readonly ns: string; readonly local: string; readonly children: readonly Node[]; readonly text: string; readonly attributes: number; readonly href?: string }
/** Resolves prefixes against the in-scope declarations (parseXml keeps them as `xmlns` attributes). */
function resolve(element: XmlElement, scope: ReadonlyMap<string, string>): Node {
  const inScope = new Map(scope);
  let attributes = 0;
  for (const [name, value] of Object.entries(element.attributes ?? {})) {
    if (name === 'xmlns') inScope.set('', value);
    else if (name.startsWith('xmlns:')) inScope.set(name.slice(6), value);
    else attributes++;
  }
  const colon = element.name.indexOf(':');
  const prefix = colon < 0 ? '' : element.name.slice(0, colon);
  const ns = inScope.get(prefix);
  if (ns === undefined && prefix) throw new Error('Undeclared namespace prefix in the SdI response');
  return { ns: ns ?? '', local: element.name.slice(colon + 1), text: element.text ?? '', attributes, href: element.attributes?.href, children: (element.children ?? []).map(child => resolve(child, inScope)) };
}
const fail = (reason: string): never => { throw new Error(`Unexpected SdI response: ${reason}`); };
const leaf = (node: Node | undefined, name: string): string => (node && node.ns === '' && node.local === name && !node.children.length && !node.attributes ? node.text.trim() : fail(`expected ${name}`));

/**
 * True when XML bytes hold a processing instruction after the root element's start tag. The tree reader behind
 * parseXml and validateInvoiceXml stops at one (libxml2-wasm, issue #35), so such a document would be half read: it
 * is refused instead. A prolog PI (`<?xml-stylesheet …?>`) is a sibling of the root and harmless. The root starts at
 * the first `<` that opens neither a PI nor a comment/declaration. UTF-16 (with or without BOM) is decoded first, so a
 * name character cannot alias `?` or `!`; any other text holding NUL bytes (UCS-4, say) is refused. Anything that
 * looks like a start tag earlier (in a prolog comment) only widens the search (fail closed), and a `<?` inside a
 * comment or CDATA in the body is refused too.
 */
export function hasLateProcessingInstruction(bytes: Uint8Array): boolean {
  const text = xmlText(bytes);
  if (text === undefined) return true;
  const root = /<[^?!]/.exec(text);
  return root !== null && text.includes('<?', root.index);
}

function xmlText(bytes: Uint8Array): string | undefined {
  const [a, b, c] = bytes;
  if ((a === 0xff && b === 0xfe) || (a === 0x3c && b === 0 && c !== 0)) return utf16(bytes, 'utf-16le');
  if ((a === 0xfe && b === 0xff) || (a === 0 && b === 0x3c)) return utf16(bytes, 'utf-16be');
  return bytes.includes(0) ? undefined : Buffer.from(bytes).toString('latin1');
}

function utf16(bytes: Uint8Array, encoding: 'utf-16le' | 'utf-16be'): string | undefined {
  // A NUL is never legal XML text: UTF-32 read as UTF-16 lands here and is refused.
  try { const text = new TextDecoder(encoding, { fatal: true }).decode(bytes); return text.includes('\u0000') ? undefined : text; } catch { return undefined; }
}

const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
/** xsd:dateTime, lexically and by range (no 24:00:00, no leap second). */
export function isXsdDateTime(value: string): boolean {
  const match = /^(-?\d{4,})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))?$/.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (month < 1 || month > 12 || day < 1 || day > (month === 2 && !leap ? 28 : DAYS[month - 1]!) || hour > 23 || minute > 59 || second > 59) return false;
  return match[7] === undefined || (Number(match[8]) * 60 + Number(match[9]) <= 14 * 60 && Number(match[9]) <= 59);
}

async function soapPayload(contentType: string, body: Buffer) {
  if (body.length === 0) fail('empty body');
  if (body.length > MAX_RESPONSE_BYTES) fail('body over 1 MiB');
  let type: ReturnType<typeof mediaType>;
  try { type = mediaType(contentType); } catch (error) { return fail(error instanceof Error ? error.message : 'unreadable content type'); }
  if (type.mime !== 'multipart/related' && type.mime !== 'text/xml') fail(`content type ${type.mime}`);
  let xml: Buffer = body, attachments = new Map<string, Buffer>();
  if (type.mime === 'multipart/related') {
    try { ({ root: xml, attachments } = parseMime(body, type)); } catch (error) { return fail(error instanceof Error ? error.message : 'unreadable MIME'); }
  }
  if (hasLateProcessingInstruction(xml)) fail('processing instruction or encoding');
  const envelope = resolve(await parseXml(xml, MAX_RESPONSE_BYTES), new Map([['xml', 'http://www.w3.org/XML/1998/namespace']]));
  if (envelope.ns !== SOAP_NS || envelope.local !== 'Envelope') fail('not a SOAP 1.1 Envelope');
  const first = envelope.children[0];
  const parts = first?.ns === SOAP_NS && first.local === 'Header' ? envelope.children.slice(1) : envelope.children;
  const body0 = parts.length === 1 && parts[0]!.ns === SOAP_NS && parts[0]!.local === 'Body' ? parts[0]! : fail('expected one Body');
  if (body0.children.length !== 1) fail('expected one Body child');
  return { payload: body0.children[0]!, attachments };
}

/** Reads the HTTP answer of RiceviFile: rispostaSdIRiceviFile or a SOAP fault. */
export async function parseRiceviFileResponse(contentType: string, body: Buffer): Promise<RiceviFileResult> {
  const { payload } = await soapPayload(contentType, body);
  if (payload.ns === SOAP_NS && payload.local === 'Fault') {
    // SOAP 1.1 children are unqualified; some stacks qualify them, so fall back to any namespace.
    const field = (name: string) => (payload.children.find(child => child.ns === '' && child.local === name) ?? payload.children.find(child => child.local === name))?.text.trim() ?? '';
    return { kind: 'fault', faultcode: field('faultcode').slice(0, 200), faultstring: field('faultstring').slice(0, 1000) };
  }
  if (payload.ns !== TYPES_NS || payload.local !== 'rispostaSdIRiceviFile') fail('expected rispostaSdIRiceviFile');
  const [id, received, error, ...extra] = payload.children;
  const rawId = leaf(id, 'IdentificativoSdI');
  // identificativoSdI_Type: xsd:integer with totalDigits 12; kept in canonical form, as the gateway stores it.
  if (!/^[+]?0*[0-9]{1,12}$/.test(rawId)) fail('IdentificativoSdI is not an integer of at most 12 digits');
  const identificativoSdI = BigInt(rawId).toString();
  const dataOraRicezione = leaf(received, 'DataOraRicezione');
  if (!isXsdDateTime(dataOraRicezione)) fail('DataOraRicezione is not an xsd:dateTime');
  if (extra.length) fail('unexpected elements');
  if (error === undefined) return { kind: 'response', identificativoSdI, dataOraRicezione };
  const errore = leaf(error, 'Errore');
  if (!Object.hasOwn(ERRORI, errore)) fail('Errore outside EI01-EI03');
  return { kind: 'response', identificativoSdI, dataOraRicezione, errore: errore as keyof typeof ERRORI };
}

export type EsitoResponse =
  | { readonly esito: 'ES01' | 'ES02' }
  | { readonly esito: 'ES00'; readonly name: string; readonly receipt: Buffer };

/** `ScartoEsito` is synchronous. Only an ES00 can carry it, either inline or as one local XOP part. */
export async function parseEsitoResponse(contentType: string, body: Buffer): Promise<EsitoResponse> {
  const { payload, attachments } = await soapPayload(contentType, body);
  if (payload.ns !== RECEIVE_TYPES_NS || payload.local !== 'rispostaSdINotificaEsito' || payload.attributes) fail('expected rispostaSdINotificaEsito');
  const [code, scarto, ...extra] = payload.children;
  const esito = leaf(code, 'Esito');
  if (esito === 'ES01' || esito === 'ES02') {
    if (scarto || attachments.size) fail('unexpected ScartoEsito or attachment');
    return { esito };
  }
  if (esito !== 'ES00' || !scarto || scarto.ns || scarto.local !== 'ScartoEsito' || scarto.attributes || extra.length) return fail('expected ES00 with ScartoEsito');
  const [fileName, file, ...rest] = scarto.children;
  const name = leaf(fileName, 'NomeFile');
  if (!NOME_FILE.test(name) || name.includes('..') || !file || file.ns || file.local !== 'File' || file.attributes || rest.length) return fail('invalid ScartoEsito fields');
  if (!file.children.length && !attachments.size) return { esito, name, receipt: strictBase64(file.text, MAX_RESPONSE_BYTES) };
  const [include] = file.children;
  if (attachments.size !== 1 || file.children.length !== 1 || include?.ns !== XOP_NS || include.local !== 'Include' || include.children.length ||
      include.text.trim() || include.attributes !== 1 || !include.href?.startsWith('cid:')) return fail('invalid ScartoEsito attachment');
  const receipt = attachments.get(contentId(decodeURIComponent(include.href.slice(4))));
  if (!receipt?.length) return fail('missing ScartoEsito attachment');
  return { esito, name, receipt };
}

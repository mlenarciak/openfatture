/**
 * L0 schema validation (plan §3.5) with libxml2 compiled to WebAssembly: the same checks SdI applies
 * as 00200, in Node and in the browser, against the vendored, checksum-pinned XSDs. The WASM module
 * (about 1 MB, under the 2 MB target) loads on the first call.
 *
 * - Every schema violation is an `00200` issue with a `reason` (pattern, length, enumeration, datatype,
 *   unexpected or missing element, …) that `XSD_REASONS` explains in IT and EN, the element, line, column and
 *   the FatturaPA path of the element, in the same form as the renderer and L1 (`xml.ts`, `pathSegment`).
 *   Above 50 of them SdI stops and reports `00201`; so does this validator.
 * - libxml2's English message is kept for developers, with **every value of the document removed**: a value
 *   may carry personal data (plan §5.7, "problem details never echo identifiers back").
 * - A file above the 5 MB SdI limit is `00003`; a DOCTYPE or a document that is not well-formed is `00200`.
 * - The choice rules of the schema (Denominazione or Nome + Cognome) are XSD rules, so they are here.
 */
import type { BilingualText } from '@openfatture/domain';
import { libxml, MAX_INVOICE_FILE_BYTES, parseDocument, schemaValidator, XmlInputError } from './libxml.js';
import type { SchemaId } from './references.js';
import { pathSegment } from './xml.js';

export type XsdIssueReason =
  | 'pattern' | 'length' | 'enumeration' | 'range' | 'datatype' | 'unexpected_element' | 'missing_element' | 'other'
  | 'doctype' | 'not_well_formed' | 'too_large' | 'too_many_errors';

const t = (it: string, en: string): BilingualText => Object.freeze({ it, en });
/** What each kind of schema failure means, in IT and EN, for the user. */
export const XSD_REASONS: Readonly<Record<XsdIssueReason, BilingualText>> = Object.freeze({
  pattern: t('Il valore non ha il formato richiesto per questo campo.', 'The value does not have the format this field requires.'),
  length: t('Il valore è troppo lungo o troppo corto per questo campo.', 'The value is too long or too short for this field.'),
  enumeration: t('Il valore non è tra quelli ammessi per questo campo.', 'The value is not one of those allowed for this field.'),
  range: t('Il valore è fuori dall\'intervallo o dal numero di cifre ammessi.', 'The value is outside the allowed range or number of digits.'),
  datatype: t('Il valore non è del tipo richiesto: per esempio un importo con la virgola invece del punto, o una data non nel formato AAAA-MM-GG.', 'The value is not of the required type: for example an amount with a comma instead of a dot, or a date not in the form YYYY-MM-DD.'),
  unexpected_element: t('Elemento non previsto in questa posizione: è in più, oppure è nell\'ordine sbagliato.', 'Element not expected here: it is extra, or in the wrong order.'),
  missing_element: t('Manca un elemento obbligatorio.', 'A required element is missing.'),
  other: t('Il file non rispetta lo schema in questo punto.', 'The file does not match the schema at this point.'),
  doctype: t('Il file contiene una dichiarazione DOCTYPE o di entità, che la fattura elettronica non ammette.', 'The file contains a DOCTYPE or entity declaration, which e-invoices do not allow.'),
  not_well_formed: t('Il file non è XML valido (non è ben formato).', 'The file is not well-formed XML.'),
  too_large: t('Il file supera i 5 MB.', 'The file is larger than 5 MB.'),
  too_many_errors: t('Più di 50 errori di formato: i controlli si fermano qui.', 'More than 50 format errors: checking stops here.'),
});

export interface XsdIssue {
  readonly code: '00200' | '00201' | '00003';
  readonly reason: XsdIssueReason;
  /** libxml2's message (English, for developers), with every value of the document removed. */
  readonly message: string;
  /** The local name of the element, when libxml2 names it. */
  readonly element?: string;
  readonly line?: number;
  readonly column?: number;
  /** The FatturaPA path of the element, when libxml2 knows it. */
  readonly path?: string;
}

export interface XsdResult {
  readonly schema: SchemaId;
  readonly valid: boolean;
  readonly issues: readonly XsdIssue[];
}

/** SdI reports at most 50 format errors, then 00201 [R:fatturapa-sdi-rules §7]. */
export const MAX_FORMAT_ERRORS = 50;

/**
 * libxml2's XPath as a FatturaPA path: prefixes dropped, and indexed the way `xml.ts` indexes (1-based on the
 * elements the schema lets repeat, and on any second occurrence), so L0, L1 and the renderer agree.
 */
export function fatturapaPathOf(xpath: string): string {
  return xpath.split('/').map(segment => {
    const match = /^(?:[A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)(?:\[(\d+)\])?$/.exec(segment);
    return match ? pathSegment(match[1]!, match[2] ? Number(match[2]) - 1 : 0) : segment;
  }).join('/');
}

/** The kind of a libxml2 schema error, from its message. */
function reasonOf(message: string): XsdIssueReason {
  const facet = /\[facet '(\w+)'\]/.exec(message)?.[1];
  if (facet === 'pattern') return 'pattern';
  if (facet === 'length' || facet === 'minLength' || facet === 'maxLength') return 'length';
  if (facet === 'enumeration') return 'enumeration';
  if (facet !== undefined) return 'range';
  if (/is not a valid value of the /.test(message)) return 'datatype';
  if (/This element is not expected/.test(message)) return 'unexpected_element';
  if (/Missing child element|is required but missing/.test(message)) return 'missing_element';
  return 'other';
}

/** The longest redacted message kept: the names of an element, a type and a facet fit easily. */
export const MAX_REDACTED_MESSAGE = 300;
const capped = (path: string) => {
  const short = path.split('/').map(step => (step.length > 64 ? '…' : step)).join('/');
  return short.length > MAX_REDACTED_MESSAGE ? `${short.slice(0, MAX_REDACTED_MESSAGE)}…` : short;
};
/**
 * libxml2's message without any value of the document; the names of elements, types and facets stay. libxml2 cuts a
 * message at 64,000 bytes, so a long value can lose its closing quote: everything from the value on is then dropped.
 */
export function redactXsdMessage(message: string): string {
  const redacted = message
    // A namespace URI is the document's text too, unless it is one of the format's own.
    // Only in a name ('{uri}Local'): an enumeration set or a pattern quantifier is the schema's text and stays.
    .replace(/\{([^}]*)\}(?=[A-Za-z_][\w.-]*(?:'|[\s,)]|$))/g, (whole, uri: string) => (KNOWN_NAMESPACES.has(uri) ? whole : '{…}'))
    // No FatturaPA name is this long: such a name is made of the document's text.
    .replace(/(Element|attribute) '[^']{65,}(?:'|$)/g, "$1 '(name removed)'")
    .replace(/The value '[\s\S]*' (is not accepted by the pattern|has a length of|is not an element of the set|is less than|is greater than|has more digits|has more fractional digits)/, 'The value $1')
    .replace(/^(Element '[^']*'(?:, attribute '[^']*')?: )'[\s\S]*' (is not a valid value)/, '$1the value $2')
    .replace(/The QName value '[\s\S]*?' (of the xsi:type attribute)/, 'The QName value $1')
    .replace(/The QName value '[\s\S]*$/, 'The QName value (removed)')
    .replace(/(Entity|Namespace prefix|xmlns:?[\w.-]*:?) '[^']*'?/g, '$1 (removed)')
    .replace(/The value '[\s\S]*$/, 'The value (removed)')
    .replace(/^(Element '[^']*'(?:, attribute '[^']*')?: )'[\s\S]*$/, '$1the value (removed)')
    .trim();
  return redacted.length > MAX_REDACTED_MESSAGE ? `${redacted.slice(0, MAX_REDACTED_MESSAGE)}…` : redacted;
}

/** Namespaces a FatturaPA file uses: naming them leaks nothing. */
const KNOWN_NAMESPACES = new Set([
  'http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2', 'http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.0',
  'http://www.w3.org/2000/09/xmldsig#', 'http://www.w3.org/2001/XMLSchema-instance',
]);

/**
 * libxml2's well-formedness errors, by template: most quote the document (the text of an unfinished CDATA section or
 * comment, a name made of text after a raw `<`), so only the template is kept, never the rest of the message.
 */
const WELL_FORMEDNESS: readonly (readonly [RegExp, string])[] = [
  [/^Opening and ending tag mismatch/, 'Opening and ending tag mismatch'],
  [/^Premature end of data in tag/, 'Premature end of data in a tag'],
  [/^Couldn't find end of Start Tag/, 'A start tag is not closed'],
  [/^Extra content at the end of the document/, 'Extra content at the end of the document'],
  [/^Start tag expected/, 'Start tag expected'],
  [/^Document is empty/, 'The document is empty'],
  [/^CData section not finished/, 'A CDATA section is not finished'],
  [/^Comment not terminated/, 'A comment is not terminated'],
  [/^Double hyphen within comment/, 'A comment contains a double hyphen'],
  [/^Specification mandates value for attribute/, 'An attribute has no value'],
  [/^Attribute .* redefined/s, 'An attribute is repeated'],
  [/^AttValue: /, 'An attribute value is not quoted'],
  [/^attributes construct error/, 'Malformed attributes'],
  [/^error parsing attribute name/, 'Malformed attribute name'],
  [/^StartTag: invalid element name/, 'Invalid element name'],
  [/^EndTag: /, 'Malformed end tag'],
  [/^(?:xmlParseEntityRef: no name|EntityRef: expecting ';'|Entity '.*' not defined)/s, 'A raw `&` or an undefined entity'],
  [/^(?:ParsePI|xmlParsePI)/, 'Malformed processing instruction'],
  [/^Failed to parse QName/, 'Invalid qualified name'],
  [/^(?:Unsupported encoding|Document labelled UTF-16)/, 'Unsupported or wrong encoding'],
  [/^Input is not proper UTF-8/, 'The input is not proper UTF-8'],
  [/^Namespace prefix .* is not defined/s, 'A namespace prefix is not defined'],
  [/^xmlns.*(?:not a valid URI|is not absolute|redefined)/s, 'Invalid namespace declaration'],
  [/^(?:Char 0x[0-9A-F]+ out of allowed range|PCDATA invalid Char value|xmlParseCharRef: invalid xmlChar value|invalid character in attribute value)/, 'A character not allowed in XML'],
  [/^Sequence '\]\]>' not allowed in content/, "The sequence ']]>' is not allowed in text"],
  [/^XML declaration allowed only at the start of the document/, 'The XML declaration is not at the start'],
  [/^(?:String not closed|Blank needed here|Malformed declaration|Unsupported version|parsing XML declaration|Missing encoding|standalone)/, 'Malformed XML declaration'],
  [/^Excessive depth in document/, 'The document is nested too deeply'],
];
/** The template of a libxml2 well-formedness error, or a generic sentence: never the document's text. */
export function wellFormednessMessage(message: string): string {
  const text = message.replace(/^not_well_formed:\s*/, '');
  return WELL_FORMEDNESS.find(([pattern]) => pattern.test(text))?.[1] ?? 'The document is not well-formed XML';
}

/** The results for a document that could not be parsed (too large, DOCTYPE, not well-formed). */
export function inputFailure(error: XmlInputError, schemas: readonly SchemaId[]): XsdResult[] {
  const base = { reason: error.reason, message: error.reason === 'not_well_formed' ? wellFormednessMessage(error.message) : redactXsdMessage(error.message), ...(error.line ? { line: error.line } : {}), ...(error.column ? { column: error.column } : {}) };
  const issue: XsdIssue = error.reason === 'too_large' ? { code: '00003', ...base } : { code: '00200', ...base };
  return schemas.map(schema => ({ schema, valid: false, issues: [issue] }));
}

/** Validates a parsed document against each schema. */
export async function validateParsed(document: Awaited<ReturnType<typeof parseDocument>>, schemas: readonly SchemaId[]): Promise<XsdResult[]> {
  const lib = await libxml();
  const results: XsdResult[] = [];
  for (const schema of schemas) {
    const validator = await schemaValidator(schema);
    try {
      validator.validate(document);
      results.push({ schema, valid: true, issues: [] });
    } catch (error) {
      if (!(error instanceof lib.XmlValidateError)) throw error;
      const issues: XsdIssue[] = error.details.slice(0, MAX_FORMAT_ERRORS).map(detail => {
        // A FatturaPA element name: anything longer or stranger is the document's, and is left out.
        const element = /^Element '(?:\{[^}]*\})?(?:[^':{}]*:)?([A-Za-z_][\w.-]{0,63})'/.exec(detail.message)?.[1];
        return {
          code: '00200', reason: reasonOf(detail.message), message: redactXsdMessage(detail.message), ...(element ? { element } : {}), line: detail.line, column: detail.col,
          ...(detail.xpath ? { path: capped(fatturapaPathOf(detail.xpath)) } : {}),
        };
      });
      // An invalid verdict always carries at least one issue, so no report can call it valid.
      if (issues.length === 0) issues.push({ code: '00200', reason: 'other', message: 'Schema validation failed' });
      if (error.details.length > MAX_FORMAT_ERRORS) issues.push({ code: '00201', reason: 'too_many_errors', message: `More than ${MAX_FORMAT_ERRORS} format errors` });
      results.push({ schema, valid: false, issues });
    }
  }
  return results;
}

/** Validates `xml` against each schema in `schemas`, parsing it once. */
export async function validateXsdAll(xml: string | Uint8Array, schemas: readonly SchemaId[], options: { readonly max_bytes?: number } = {}): Promise<XsdResult[]> {
  let document;
  try {
    document = await parseDocument(xml, options.max_bytes ?? MAX_INVOICE_FILE_BYTES);
  } catch (error) {
    if (!(error instanceof XmlInputError)) throw error;
    return inputFailure(error, schemas);
  }
  try {
    return await validateParsed(document, schemas);
  } finally {
    document.dispose();
  }
}

/** Validates `xml` against one vendored schema. */
export async function validateXsd(xml: string | Uint8Array, schema: SchemaId, options: { readonly max_bytes?: number } = {}): Promise<XsdResult> {
  const [result] = await validateXsdAll(xml, [schema], options);
  return result!;
}

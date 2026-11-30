/**
 * L0 schema validation (plan §3.5) with libxml2 compiled to WebAssembly: the same checks SdI applies
 * as 00200, in Node and in the browser, against the vendored, checksum-pinned XSDs. The WASM module
 * (about 1 MB, under the 2 MB target) loads on the first call.
 *
 * - Every schema violation is an `00200` issue with libxml2's message, line, column and the FatturaPA
 *   path of the element. Above 50 of them SdI stops and reports `00201`; so does this validator.
 * - A file above the 5 MB SdI limit is `00003`; a DOCTYPE or a document that is not well-formed is `00200`.
 * - The choice rules of the schema (Denominazione or Nome + Cognome) are XSD rules, so they are here.
 */
import { libxml, MAX_INVOICE_FILE_BYTES, parseDocument, schemaValidator, XmlInputError } from './libxml.js';
import type { SchemaId } from './references.js';

export interface XsdIssue {
  readonly code: '00200' | '00201' | '00003';
  readonly message: string;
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

const normalizePath = (xpath: string | undefined) => xpath?.replace(/\/[A-Za-z_][\w.-]*:/g, '/');

/** The results for a document that could not be parsed (too large, DOCTYPE, not well-formed). */
export function inputFailure(error: XmlInputError, schemas: readonly SchemaId[]): XsdResult[] {
  const base = { message: error.message, ...(error.line ? { line: error.line } : {}), ...(error.column ? { column: error.column } : {}) };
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
      const issues: XsdIssue[] = error.details.slice(0, MAX_FORMAT_ERRORS).map(detail => ({
        code: '00200', message: detail.message.trim(), line: detail.line, column: detail.col,
        ...(detail.xpath ? { path: normalizePath(detail.xpath) } : {}),
      }));
      if (error.details.length > MAX_FORMAT_ERRORS) issues.push({ code: '00201', message: `More than ${MAX_FORMAT_ERRORS} format errors` });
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

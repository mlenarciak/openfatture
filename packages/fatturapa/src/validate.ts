/**
 * The validation pipeline of a FatturaPA file (plan §3.5): L0 (file and XSD, `validate-xsd.ts`) against
 * each schema of the selection (`schema-select.ts`), then L1 and L2 (`validate-l1.ts`) on the same parse.
 * L3 fiscal advisories run on the model, in `@openfatture/domain` (`derive`, `validateL3`).
 *
 * SdI stops at the first failing layer; this pipeline still runs L1 on a schema-invalid document (L1
 * never throws on one, skips what it cannot read, and is linear in the size of the file), so a user sees
 * every problem at once. It stops at L0 when the file cannot be parsed (not well-formed, a DOCTYPE, over
 * 5 MB) and after more than 50 format errors (00201).
 *
 * Paths and pointers: every issue carries the FatturaPA path in one form across L0, L1 and the renderer.
 * Pass the renderer's `pointers` (`renderInvoice(...).pointers`) and each issue also gets the JSON pointer of
 * the invoice or profile field (the element's own, or its nearest mapped ancestor's).
 */
import { todayInRome, type CivilDate } from '@openfatture/domain';
import { libxml, MAX_INVOICE_FILE_BYTES, parseDocument, toTree, XmlInputError } from './libxml.js';
import { referenceSource, type SchemaId } from './references.js';
import type { RenderPointers } from './render.js';
import type { InvoiceFormat } from './rules.js';
import { validateL1, validationIssue, type L1Context, type ValidationIssue } from './validate-l1.js';
import { inputFailure, validateParsed, XSD_REASONS, type XsdResult } from './validate-xsd.js';

export interface ValidationReport {
  /** Recognized format on the parsed root. A PA invoice uses the same XSD as FPR12. */
  readonly format?: InvoiceFormat;
  /** True when at least one schema ran, every schema passed and no L1/L2 rule failed. */
  readonly valid: boolean;
  readonly schemas: readonly XsdResult[];
  /** Every issue: L0 (00001-00003, 00200, 00201), L1 and L2, each format error once across schemas. */
  readonly issues: readonly ValidationIssue[];
}

export interface ValidateOptions extends L1Context {
  /** All schemas required for this file, from `selectInvoiceSchemas(...).schemas`. */
  readonly schemas: readonly SchemaId[];
  /** Standalone validation may supply both calendars. Only a simplified root selects this list instead. */
  readonly simplified_schemas?: readonly SchemaId[];
  /** The renderer's map from FatturaPA path to JSON pointer, for an OpenFatture render. */
  readonly pointers?: RenderPointers;
}

/**
 * The schema issues, each violation once across schemas; an issue with no element of its own points at `root`
 * (none for a file that could not be parsed). `detail` explains the reason in IT and EN; `params.detail_raw`
 * keeps libxml2's message, values removed, for developers.
 */
function schemaIssues(results: readonly XsdResult[], reception: CivilDate, root?: string, format?: InvoiceFormat): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  for (const result of results) {
    const source = referenceSource(result.schema);
    const xsdUrl = format === 'FPA12' ? source.pa_url ?? source.url : source.url;
    for (const issue of result.issues) {
      const key = `${issue.code}|${issue.path ?? ''}|${issue.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const params = { schema: result.schema, reason: issue.reason, ...(issue.element ? { element: issue.element } : {}), detail_raw: issue.message, ...(issue.line ? { line: issue.line, column: issue.column } : {}) };
      const failure = validationIssue(issue.code, issue.path ?? root, params, XSD_REASONS[issue.reason], reception);
      // A receiver or adapter may require two schemas. Cite the one that failed.
      issues.push(issue.code === '00200' ? { ...failure, source_url: xsdUrl } : failure);
    }
  }
  return issues;
}

/** The pointer of `path`, or of its nearest ancestor the renderer mapped. */
function pointerOf(pointers: RenderPointers, path: string) {
  for (let at = path; at.length > 0; at = at.slice(0, at.lastIndexOf('/'))) {
    const found = pointers[at];
    if (found) return found;
  }
  return undefined;
}

const withPointers = (issues: readonly ValidationIssue[], pointers: RenderPointers | undefined): ValidationIssue[] => issues.map(issue => {
  const found = pointers && issue.fatturapa_path ? pointerOf(pointers, issue.fatturapa_path) : undefined;
  return found ? { ...issue, pointer: found.pointer, target: found.target } : issue;
});

/** Validates FatturaPA bytes (or a string): L0 for each schema, then L1 and L2, on one parse. */
export async function validateInvoiceXml(xml: string | Uint8Array, options: ValidateOptions): Promise<ValidationReport> {
  const reception = options.reception_date ?? todayInRome();
  const lib = await libxml();
  let document;
  try {
    document = await parseDocument(xml, options.file?.max_bytes ?? MAX_INVOICE_FILE_BYTES);
  } catch (error) {
    if (!(error instanceof XmlInputError)) throw error;
    const schemas = inputFailure(error, options.schemas);
    return { valid: false, schemas, issues: schemaIssues(schemas, reception) };
  }
  try {
    const root = document.root;
    // XML permits arbitrary whitespace, comments and processing instructions before the root.
    // Choose the schema family here on the same parse that the checks use.
    const required = root.name === 'FatturaElettronicaSemplificata' && options.simplified_schemas
      ? options.simplified_schemas : options.schemas;
    const schemas = await validateParsed(document, required);
    const version = [...root.attrs].find(attr => !attr.prefix && attr.name === 'versione')?.value;
    const format = root.name === 'FatturaElettronicaSemplificata' && version === 'FSM10' ? version :
      root.name === 'FatturaElettronica' && (version === 'FPR12' || version === 'FPA12') ? version : undefined;
    const issues = schemaIssues(schemas, reception, `/${root.name}`, format);
    if (!issues.some(issue => issue.code === '00201')) issues.push(...validateL1(toTree(lib, root), { ...options, reception_date: reception }));
    return {
      valid: schemas.length > 0 && schemas.every(result => result.valid) && issues.length === 0,
      ...(format ? { format } : {}), schemas, issues: withPointers(issues, options.pointers),
    };
  } finally {
    document.dispose();
  }
}

/**
 * The validation pipeline of a FatturaPA file (plan §3.5): L0 (file and XSD, `validate-xsd.ts`) against
 * each schema of the selection (`schema-select.ts`), then L1 and L2 (`validate-l1.ts`) on the same parse.
 * L3 fiscal advisories run on the model, in `@openfatture/domain` (`derive`, `validateL3`).
 *
 * SdI stops at the first failing layer; this pipeline still runs L1 on a schema-invalid document (L1
 * never throws on one), so a user sees every problem at once. It stops at L0 when the file cannot be
 * parsed (not well-formed, a DOCTYPE, over 5 MB) and after more than 50 format errors (00201).
 */
import { libxml, MAX_INVOICE_FILE_BYTES, parseDocument, toTree, XmlInputError } from './libxml.js';
import type { SchemaId } from './references.js';
import { validateL1, validationIssue, type L1Context, type ValidationIssue } from './validate-l1.js';
import { inputFailure, validateParsed, type XsdResult } from './validate-xsd.js';

export interface ValidationReport {
  /** True when every schema and every L1/L2 rule passes. */
  readonly valid: boolean;
  readonly schemas: readonly XsdResult[];
  /** Every issue: L0 (00001-00003, 00200, 00201), L1 and L2, each format error once across schemas. */
  readonly issues: readonly ValidationIssue[];
}

export interface ValidateOptions extends L1Context {
  /** The schemas to validate against: `selectSchema(...).validate_with`. */
  readonly schemas: readonly SchemaId[];
}

/** The schema issues, each violation once across schemas; an issue with no element of its own points at `root`. */
function schemaIssues(results: readonly XsdResult[], root = ''): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  for (const result of results) {
    for (const issue of result.issues) {
      const key = `${issue.code}|${issue.path ?? ''}|${issue.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      issues.push(validationIssue(issue.code, issue.path ?? root, { schema: result.schema, detail: issue.message, ...(issue.line ? { line: issue.line, column: issue.column } : {}) }));
    }
  }
  return issues;
}

/** Validates FatturaPA bytes (or a string): L0 for each schema, then L1 and L2, on one parse. */
export async function validateInvoiceXml(xml: string | Uint8Array, options: ValidateOptions): Promise<ValidationReport> {
  const lib = await libxml();
  let document;
  try {
    document = await parseDocument(xml, options.file?.max_bytes ?? MAX_INVOICE_FILE_BYTES);
  } catch (error) {
    if (!(error instanceof XmlInputError)) throw error;
    const schemas = inputFailure(error, options.schemas);
    return { valid: false, schemas, issues: schemaIssues(schemas) };
  }
  try {
    const schemas = await validateParsed(document, options.schemas);
    const issues = schemaIssues(schemas, `/${document.root.name}`);
    if (!issues.some(issue => issue.code === '00201')) issues.push(...validateL1(toTree(lib, document.root), options));
    return { valid: issues.length === 0, schemas, issues };
  } finally {
    document.dispose();
  }
}

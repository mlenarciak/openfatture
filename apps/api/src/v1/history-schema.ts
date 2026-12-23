import { z } from 'zod';
import { amountSchema, civilDateSchema } from '@openfatture/domain';
import { digest } from './invoice-files.js';

export const importId = z.string().regex(/^imp_[0-9A-HJKMNP-TV-Z]{26}$/);
export const exportId = z.string().regex(/^exp_[0-9A-HJKMNP-TV-Z]{26}$/);
const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_:.+/=-]{0,127}$/);
const fileName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_(). -]{0,180}$/);
const sdiId = z.string().regex(/^[1-9][0-9]{0,19}$/);
const direction = z.enum(['outbound', 'inbound']);
const vat = z.string().regex(/^[0-9]{11}$/);
const index = z.int().positive().max(50);
const status = z.enum(['unknown', 'queued', 'sent', 'received', 'rejected', 'delivered', 'not_delivered', 'failed']);
const attempt = z.strictObject({
  reference: token, status, sdi_id: sdiId.optional(), observed_at: z.iso.datetime({ offset: true }).optional(),
  file_sha256: digest.optional(),
});
const expected = z.strictObject({
  body_index: index, number: z.string().min(1).max(20), date: civilDateSchema, document_total: amountSchema,
  document_type: z.string().regex(/^TD[0-9]{2}$/).optional(), currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  supplier_vat: z.string().min(1).max(28).optional(), buyer_vat: z.string().min(1).max(28).optional(),
});
const related = z.enum(['notice', 'metadata', 'register', 'attempt_original', 'provider_report', 'extracted_xml']);
const bytes = z.base64().min(4).describe('Exact original bytes in canonical RFC 4648 base64. No line breaks.');
const extraFile = z.strictObject({
  kind: related, file_name: fileName, content_base64: bytes, sha256: digest.optional(),
  attempt: token.optional().describe('Reference of the provider attempt this evidence belongs to.'),
});
export const importRequest = z.strictObject({
  source: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/), reference: token, direction,
  company_vat_number: vat.describe('VAT number of the active company, as seller for outbound or buyer for inbound.'),
  file_name: fileName, content_base64: bytes, sha256: digest.optional().describe('Independent pin for the original. A mismatch fails before storage.'),
  sdi_id: sdiId.optional(), attempts: z.array(attempt).max(16).default([]),
  evidence: z.array(extraFile).max(15).default([]), expected: z.array(expected).max(50).default([]),
  allow_unreadable: z.boolean().default(false).describe('Explicitly retain an opaque file in this company for review. Never infer the buyer or seller from it.'),
  revises: importId.optional().describe('Append a revision of this exact original and reference. Retain all earlier files and attempt references.'),
}).meta({ id: 'InvoiceImportRequest', examples: [{
  source: 'aruba', reference: 'archive:01', direction: 'inbound', company_vat_number: '01234567897',
  file_name: 'example.p7m', content_base64: 'MIIA', allow_unreadable: true,
}] });
export type ImportRequest = z.output<typeof importRequest>;
export const evidence = z.object({
  index: z.int().nonnegative().max(15), kind: z.enum(['original', ...related.options]), file_name: fileName,
  bytes: z.int().positive(), sha256: digest, attempt: token.nullable(),
});
export type Evidence = z.output<typeof evidence>;
export const historyParty = z.object({
  country: z.string().nullable(), vat_country: z.string().nullable(), vat_number: z.string().nullable(),
  tax_code: z.string().nullable(), name: z.string().nullable(),
});
export const historyBody = z.object({
  index, document_type: z.string().nullable(), currency: z.string().nullable(), date: z.string().nullable(),
  number: z.string().nullable(), document_total: z.string().nullable(), summary_total: z.string().nullable(),
  taxable: z.string().nullable(), tax: z.string().nullable(), payable: z.string().nullable(), due_date: z.string().nullable(),
  attachment_count: z.int().nonnegative(), referenced_invoices: z.array(z.object({ number: z.string().nullable(), date: z.string().nullable() })), duplicate_of: importId.nullable(),
});
const issue = z.enum([
  'missing_notice', 'missing_metadata', 'missing_attempts', 'missing_sdi_id', 'unknown_outcome', 'missing_attempt_original',
  'incomplete_attempt_evidence', 'unreadable', 'unverified_identity', 'signed_envelope', 'zip', 'xml_signature',
  'validation_failed', 'unsupported_format', 'issuer_role', 'multiple_bodies', 'inspection_limit', 'test_marker',
  'totals_require_review', 'missing_register_check', 'register_difference', 'possible_duplicate', 'credit_requires_reconciliation',
  'rejected_attempt', 'extracted_copy', 'conflicting_claim', 'missing_counterparty',
]);
export type HistoryIssue = z.output<typeof issue>;
export const zero = '0'.repeat(64);
const sample = {
  object: 'invoice_import', id: 'imp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false,
  sequence: 1, revision: 1, revises: null, profile_version: 1, created: '2026-12-01T10:00:00.000Z',
  source: 'aruba', reference: 'archive:01', direction: 'inbound', company_vat_number: '01234567897', sdi_id: null,
  dispatch_allowed: false, credit_allowed: false, outcome_verified: false, preservation_verified: false,
  files: [{ index: 0, kind: 'original', file_name: 'example.p7m', bytes: 3, sha256: zero, attempt: null }],
  attempts: [], expected: [], supplier: null, buyer: null, format: null, documents: [], body_count: 0, valid: false, issue_codes: [],
  findings: ['signed_envelope', 'missing_metadata'], previous_sha256: zero, record_sha256: zero,
};
export const historyEntry = z.object({
  object: z.literal('invoice_import'), id: importId, company: z.string(), livemode: z.boolean(), sequence: z.int().positive(),
  revision: z.int().positive(), revises: importId.nullable(), profile_version: z.int().positive(), created: z.iso.datetime(),
  source: z.string(), reference: token, direction, company_vat_number: vat, sdi_id: sdiId.nullable(),
  dispatch_allowed: z.literal(false), credit_allowed: z.literal(false), outcome_verified: z.literal(false), preservation_verified: z.literal(false),
  files: z.array(evidence), attempts: z.array(attempt), expected: z.array(expected), supplier: historyParty.nullable(),
  buyer: historyParty.nullable(), format: z.string().nullable(), documents: z.array(historyBody), body_count: z.int().nonnegative(),
  valid: z.boolean(), issue_codes: z.array(z.string()), findings: z.array(issue),
  previous_sha256: digest, record_sha256: digest,
}).meta({ id: 'InvoiceImport', examples: [sample] });
export type HistoryEntry = z.output<typeof historyEntry>;
const snapshotSample = {
  object: 'export', kind: 'invoice_imports', id: 'exp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', company: sample.company,
  livemode: false, created: sample.created, entries: 0, root_sha256: zero, version: 1,
};
export const snapshot = z.object({
  object: z.literal('export'), kind: z.literal('invoice_imports'), id: exportId, company: z.string(), livemode: z.boolean(),
  created: z.iso.datetime(), entries: z.int().nonnegative(), root_sha256: digest, version: z.literal(1),
}).meta({ id: 'HistoryExport', examples: [snapshotSample] });
export const exportRequest = z.strictObject({ kind: z.literal('invoice_imports') }).meta({ id: 'HistoryExportRequest', examples: [{ kind: 'invoice_imports' }] });
export const listQuery = z.object({
  before: z.coerce.number().int().positive().optional().describe('Exclusive journal sequence, newest first.'),
  limit: z.coerce.number().int().min(1).max(10).default(5),
});
export const importList = z.object({
  object: z.literal('list'), data: z.array(historyEntry), next_before: z.int().positive().nullable(), has_more: z.boolean(),
}).meta({ id: 'InvoiceImportList', examples: [{ object: 'list', data: [], next_before: null, has_more: false }] });
export const exportQuery = z.object({
  after: z.coerce.number().int().nonnegative().default(0).describe('Exclusive sequence in this frozen journal. Start at zero.'),
  limit: z.coerce.number().int().min(1).max(10).default(5),
});
const location = z.object({ id: importId, index: z.int().nonnegative(), sha256: digest });
export const manifest = z.object({
  object: z.literal('export_page'), snapshot, data: z.array(historyEntry), next_after: z.int().positive().nullable(),
  has_more: z.boolean(), unavailable: z.array(location).describe('File availability at retrieval time. Always verify the bytes independently.'),
}).meta({ id: 'HistoryManifest', examples: [{ object: 'export_page', snapshot: snapshotSample, data: [], next_after: null, has_more: false, unavailable: [] }] });
export const download = z.object({ object: z.literal('import_file'), id: importId, file: evidence, content_base64: bytes })
  .meta({ id: 'InvoiceImportFile', examples: [{ object: 'import_file', id: sample.id, file: sample.files[0], content_base64: 'MIIA' }] });

import { z } from 'zod';
import { amountSchema, civilDateSchema } from '@openfatture/domain';
import { historyBody, historyParty } from './history-schema.js';
import { digest } from './invoice-files.js';

export const receivedIdSchema = z.string().regex(/^rin_[0-9A-HJKMNP-TV-Z]{26}$/);
export const purchaseId = z.string().regex(/^pur_[0-9A-HJKMNP-TV-Z]{26}$/);
const deliveryId = z.string().regex(/^[1-9][0-9]{0,11}$/);
const bodyIndex = z.int().min(0).max(50);
const fileName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,120}$/);
const id = 'rin_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const examplePurchase = 'pur_01JF9B6Z3V8Q4W2N7R5T0YXKCC';
const exampleCompany = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const now = '2026-12-01T10:00:00.000Z';
const hash = 'a'.repeat(64);
const sample = { object: 'received_invoice', id, livemode: false, sdi_id: '18200', received_at: now, file_name: 'example.p7m', sha256: hash };
const base = z.object({
  object: z.literal('received_invoice'), id: receivedIdSchema, livemode: z.boolean(), sdi_id: deliveryId,
  received_at: z.iso.datetime(), file_name: fileName, sha256: digest,
});
const part = z.object({ sha256: digest, bytes: z.int().positive() });
const metadataMode = z.enum(['generate', 'missing', 'wrong_hash']);
export const simulation = base.extend({ livemode: z.literal(false) }).meta({ id: 'ReceivedSimulation', examples: [sample] });
export const testInput = z.strictObject({
  sdi_id: deliveryId.describe('Synthetic delivery ID, unique within this test company.'),
  file_name: fileName, content_base64: z.base64().min(4).optional().describe('Exact synthetic XML or opaque bytes. Maximum 4 MiB.'),
  sample: z.literal('domestic').optional().describe('Generate a marked domestic invoice for the selected test profile instead of uploading bytes.'),
  metadata: metadataMode.default('generate').describe('Generate synthetic MT, simulate a missing file or insert a wrong source digest.'),
}).refine(row => (row.content_base64 === undefined) !== (row.sample === undefined)).meta({
  id: 'ReceivedSimulationRequest', oneOf: [{ required: ['content_base64'] }, { required: ['sample'] }], examples: [{ sdi_id: '18200', file_name: 'example.p7m', content_base64: 'MIIA' }] });
export const storedDelivery = base.extend({
  file: part, metadata: part.nullable(), version: z.literal(1), simulation: metadataMode.optional(),
});
export type StoredDelivery = z.output<typeof storedDelivery>;
const actor = z.object({ type: z.enum(['user', 'api_key']), id: z.string().regex(/^[0-9A-Za-z_-]{1,128}$/) });
const action = z.enum(['hold', 'exclude', 'reopen', 'approve']);
const reason = z.enum(['missing_evidence', 'duplicate', 'supplier_query', 'personal', 'amount', 'unsupported', 'other']);
const state = z.enum(['pending', 'held', 'excluded', 'approved']);
export const decisionRequest = z.strictObject({
  action, reason: reason.optional(), body_index: bodyIndex.describe('One-based XML body. Zero is reserved for an unreadable whole file.'),
  sha256: digest.describe('The exact received file digest shown during review.'), version: z.int().nonnegative().describe('Current review version, zero before the first decision.'),
  expected_amount: amountSchema.optional().describe('Exact EUR payable shown in this body. Required only for approval.'),
}).refine(row => (row.action === 'approve') === (row.expected_amount !== undefined) &&
  ((row.action === 'hold' || row.action === 'exclude') === (row.reason !== undefined)))
  .meta({ id: 'PurchaseReviewRequest', examples: [{ action: 'hold', reason: 'missing_evidence', body_index: 0, sha256: hash, version: 0 }] });
export type DecisionInput = z.output<typeof decisionRequest>;
export const review = z.object({
  object: z.literal('purchase_review'), id: z.string().regex(/^prv_[0-9A-HJKMNP-TV-Z]{26}$/), livemode: z.boolean(),
  received_invoice: receivedIdSchema, sha256: digest, body_index: bodyIndex, version: z.int().positive(), created: z.iso.datetime(),
  actor, action, reason: reason.nullable(), state, purchase: purchaseId.nullable(), sdi_changed: z.literal(false),
}).meta({ id: 'PurchaseReview', examples: [{
  object: 'purchase_review', id: 'prv_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false, received_invoice: id,
  sha256: hash, body_index: 0, version: 1, created: now, actor: { type: 'user', id: 'operator' }, action: 'hold', reason: 'missing_evidence',
  state: 'held', purchase: null, sdi_changed: false,
}] });
export type Decision = z.output<typeof review>;
export const purchase = z.object({
  object: z.literal('purchase'), id: purchaseId, company: z.string(), livemode: z.boolean(), created: z.iso.datetime(),
  received_invoice: receivedIdSchema, sdi_id: deliveryId, body_index: z.int().positive(), sha256: digest, metadata_sha256: digest,
  supplier: historyParty, buyer_vat_number: z.string(), document_type: z.literal('TD01'), number: z.string(), date: civilDateSchema,
  currency: z.literal('EUR'), document_total: z.string(), taxable: z.string(), tax: z.string(), payable: z.string(), due_date: civilDateSchema.nullable(),
  review: z.string(), approved_by: actor, version: z.literal(1),
}).meta({ id: 'Purchase', examples: [{
  object: 'purchase', id: examplePurchase, company: exampleCompany, livemode: false, created: now, received_invoice: id,
  sdi_id: '18200', body_index: 1, sha256: hash, metadata_sha256: 'b'.repeat(64),
  supplier: { country: 'IT', vat_country: 'IT', vat_number: '20150261996', tax_code: null, name: 'Fornitore' },
  buyer_vat_number: '73635221994', document_type: 'TD01', number: '1', date: '2026-12-01', currency: 'EUR',
  document_total: '122.00', taxable: '100.00', tax: '22.00', payable: '122.00', due_date: null,
  review: 'prv_01JF9B6Z3V8Q4W2N7R5T0YXKCB', approved_by: { type: 'user', id: 'operator' }, version: 1,
}] });
export type Purchase = z.output<typeof purchase>;
const issue = z.enum([
  'missing_original', 'missing_metadata', 'metadata_mismatch', 'file_too_large', 'signed_envelope', 'zip', 'invalid_xml',
  'unsupported_format', 'xml_signature', 'inspection_limit', 'validation_failed', 'test_marker', 'buyer_mismatch', 'inactive_buyer',
  'supplier_unverified', 'issuer_role', 'document_type', 'currency', 'incomplete', 'amount', 'duplicate', 'payment_schedule',
]);
export type PurchaseIssue = z.output<typeof issue>;
export const reviewBody = historyBody.omit({ duplicate_of: true }).extend({
  payable: z.string().nullable(), issues: z.array(issue), eligible: z.boolean(), state, version: z.int().nonnegative(),
  latest: review.nullable(), possible_duplicate: purchaseId.nullable(),
});
export const detail = base.extend({
  company: z.string(), source: z.enum(['sdicoop', 'simulation']), bytes: z.int().positive(),
  metadata: part.nullable(), buyer_matches: z.boolean(), buyer: historyParty.nullable(), supplier: historyParty.nullable(),
  format: z.string().nullable(), body_count: z.int().nonnegative(), documents: z.array(reviewBody),
  issues: z.array(issue), issue_codes: z.array(z.string()), file_review: review.nullable(), sdi_changed: z.literal(false),
}).meta({ id: 'ReceivedInvoiceDetail', examples: [{ ...sample, company: exampleCompany, source: 'simulation', bytes: 3, metadata: null,
  buyer_matches: false, buyer: null, supplier: null, format: null, body_count: 0, documents: [], issues: ['signed_envelope', 'missing_metadata'],
  issue_codes: [], file_review: null, sdi_changed: false }] });
export type Detail = z.output<typeof detail>;
export const fileKind = z.enum(['original', 'metadata']);
export const download = z.object({
  object: z.literal('received_file'), received_invoice: receivedIdSchema, livemode: z.boolean(), kind: fileKind,
  bytes: z.int().positive(), sha256: digest, content_base64: z.base64(),
}).meta({ id: 'ReceivedFile', examples: [{ object: 'received_file', received_invoice: id, livemode: false, kind: 'original',
  bytes: 3, sha256: hash, content_base64: 'MIIA' }] });
const page = <T extends z.ZodType>(schema: T, name: string) => z.object({
  object: z.literal('list'), data: z.array(schema), has_more: z.boolean(), next_cursor: z.string().nullable(),
}).meta({ id: name, examples: [{ object: 'list', data: [], has_more: false, next_cursor: null }] });
export const testList = page(simulation, 'ReceivedSimulationList');
export const purchaseList = page(purchase, 'PurchaseList');
export const reviewList = page(review, 'PurchaseReviewList');

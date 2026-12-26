import { z } from 'zod';
import { COMPANY_ID } from '../repo/index.js';
import { digest } from './invoice-files.js';
import { purchaseId, receivedIdSchema, review } from './purchases-schema.js';

export const category = z.enum(['goods', 'services', 'travel', 'accommodation', 'transport', 'commissions',
  'software', 'professional_services', 'equipment', 'rent', 'utilities', 'office', 'other']);
const action = z.enum(['assign', 'reopen']);
const reason = z.enum(['initial', 'correction', 'reallocation', 'reviewed', 'missing_evidence', 'needs_review']);
const version = z.int().positive().max(999_999_999_999);
const fields = {
  source_sha256: digest, review: review.shape.id, body_index: z.int().min(1).max(50),
  action, reason, category: category.nullable(), previous_sha256: digest.nullable(),
};
const example = { source_sha256: 'a'.repeat(64), review: 'prv_01JF9B6Z3V8Q4W2N7R5T0YXKCB', body_index: 1,
  action: 'assign', reason: 'initial', category: 'transport', previous_sha256: null };

export const classificationInput = z.strictObject({
  ...fields, version: z.int().min(0).max(999_999_999_998).describe('Previous classification version. Zero for the first assignment.'),
}).refine(value =>
  (value.version === 0) === (value.previous_sha256 === null) && (value.version === 0) === (value.reason === 'initial') &&
  (value.action === 'assign' ? value.category !== null && !['needs_review', 'missing_evidence'].includes(value.reason)
    : value.category === null && ['needs_review', 'missing_evidence'].includes(value.reason)))
  .meta({ id: 'PurchaseClassificationRequest', examples: [{ ...example, version: 0 }] });
export type ClassificationInput = z.output<typeof classificationInput>;

export const classification = z.object({
  object: z.literal('purchase_classification'), purchase: purchaseId, received_invoice: receivedIdSchema,
  company: z.string().regex(COMPANY_ID), livemode: z.boolean(), version, ...fields,
  actor: review.shape.actor, created: z.iso.datetime(), record_sha256: digest,
}).meta({ id: 'PurchaseClassification', description: 'Immutable internal cost allocation. Reopening concerns only the category. It leaves supplier approval, payable, tax and cash intact.',
  examples: [{ object: 'purchase_classification', purchase: 'pur_01JF9B6Z3V8Q4W2N7R5T0YXKCC', received_invoice: 'rin_01JF9B6Z3V8Q4W2N7R5T0YXKCB',
    company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false, ...example, version: 1, actor: { type: 'user', id: 'operator' },
    created: '2026-12-07T10:00:00.000Z', record_sha256: 'b'.repeat(64) }] });
export type Classification = z.output<typeof classification>;
export const classificationList = z.object({
  object: z.literal('list'), data: z.array(classification), has_more: z.boolean(), next_cursor: z.string().nullable(),
}).meta({ id: 'PurchaseClassificationList', examples: [{ object: 'list', data: [], has_more: false, next_cursor: null }] });

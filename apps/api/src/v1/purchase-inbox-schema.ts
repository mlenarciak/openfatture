import { z } from 'zod';
import { civilDateSchema } from '@openfatture/domain';
import { listQuerySchema } from '../repo/index.js';
import { supplierLookup } from '../repo/purchase-index.js';
import { digest } from './invoice-files.js';
import { category } from './purchase-classification-schema.js';
import { purchaseId, receivedIdSchema, review } from './purchases-schema.js';

const text = z.string().trim().min(1).max(160).refine(value => !/\p{Cc}/u.test(value));
export const inboxPaging = listQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(20).default(12).describe('Files per page before body filters. The service may return a shorter page.'),
});
export const inboxSearch = z.strictObject({
  received_invoice: receivedIdSchema.optional(), sdi_id: z.string().regex(/^[1-9][0-9]{0,11}$/).optional(),
  sha256: digest.optional(), purchase: purchaseId.optional(),
  supplier: text.optional().describe('Case-insensitive substring in the supplier name or exact VAT number, optionally with its country prefix.'),
  number: text.optional().describe('Exact document number including suffix, ignoring case.'),
  from: civilDateSchema.optional().describe('First document date, included.'), through: civilDateSchema.optional().describe('Last document date, included.'),
  state: review.shape.state.optional(), category: z.enum([...category.options, 'unclassified', 'reopened']).optional(),
  missing_metadata: z.boolean().optional().describe('The metadata reference is absent. Presence alone does not verify its content.'),
  inspect_unindexed: z.boolean().default(false).describe('Request bounded inspection of older files without a lookup. Does not persist the results.'),
}).refine(value => !value.from || !value.through || value.from <= value.through)
  .meta({ id: 'SearchPurchaseInboxRequest', examples: [{ supplier: 'Fornitore', from: '2026-12-01', through: '2026-12-31', state: 'pending' }] });
export type InboxSearch = z.output<typeof inboxSearch>;
const count = z.int().nonnegative();
export const inboxDocument = z.object({
  body_index: count.describe('One-based body. Zero represents an unparsed file or an outstanding file-wide decision.'),
  number: z.string().nullable(), date: civilDateSchema.nullable(), document_type: z.string().nullable(),
  currency: z.string().nullable(), document_total: z.string().nullable(),
  state: review.shape.state, reason: review.shape.reason, review_version: count, review: review.shape.id.nullable(),
  purchase: purchaseId.nullable(), category: category.nullable(), classification_version: count,
  classification_reopened: z.boolean(),
});
export type InboxDocument = z.output<typeof inboxDocument>;
export const inboxFile = z.object({
  received_invoice: receivedIdSchema, sdi_id: z.string(), received_at: z.iso.datetime(), file_name: z.string(),
  sha256: digest, metadata_present: z.boolean(), supplier: supplierLookup.shape.supplier.nullable(),
  body_count: count.nullable(), incomplete: z.boolean(), documents: z.array(inboxDocument),
});
const counts = z.object({
  pending: count, held: count, approved: count, excluded: count, unclassified: count, reopened: count,
  missing_metadata: count, incomplete_files: count, files_examined: count,
}).describe('Counts for this page before supplier, document and decision filters. A whole-file review occupies one slot. A file with incomplete fields can have more bodies.');
export const inboxPage = z.object({
  object: z.literal('purchase_inbox'), company: z.string(), livemode: z.boolean(), data: z.array(inboxFile),
  page: counts, has_more: z.boolean(), next_cursor: z.string().nullable(),
}).meta({ id: 'PurchaseInboxPage', examples: [{ object: 'purchase_inbox', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false,
  data: [], page: { pending: 0, held: 0, approved: 0, excluded: 0, unclassified: 0, reopened: 0,
    missing_metadata: 0, incomplete_files: 0, files_examined: 0 }, has_more: false, next_cursor: null }] });

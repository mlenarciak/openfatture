import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { COMPANY_ID, listQuerySchema } from '../repo/index.js';
import { inboxPage } from './purchase-inbox-schema.js';

const header = {
  company: z.string().regex(COMPANY_ID), livemode: z.boolean(),
  observed_at: z.iso.datetime().describe('Time of this page. Refresh all pages after review or a new receipt.'),
  has_more: z.boolean(), next_cursor: z.string().nullable(),
};
const example = { company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false, observed_at: '2026-12-01T10:00:00.000Z',
  has_more: false, next_cursor: null };
const count = z.int().nonnegative();
export const purchaseReviewSummary = z.object({
  object: z.literal('purchase_inbox_summary'), ...header, page: inboxPage.shape.page,
}).meta({ id: 'PurchaseInboxSummary', examples: [{ object: 'purchase_inbox_summary', ...example,
  page: { files_examined: 3, missing_metadata: 1, incomplete_files: 0, pending: 1, held: 1, approved: 1, excluded: 0,
    unclassified: 1, reopened: 0 } }] });

export const casePaging = listQuerySchema.extend({
  limit: z.coerce.number().int().min(1).max(50).default(25).describe('Invoices with transmission history per page, 1 to 50.'),
});
export const caseSummary = z.object({
  object: z.literal('transmission_exception_summary'), ...header,
  page: z.object({
    invoices_examined: count, open: count, acknowledged: count,
    evidence_conflict: count, unknown_outcome: count, submission_overdue: count,
    outcome_overdue: count, provider_refused: count, rejected: count, customer_notice: count.optional(),
  }).describe('Unresolved cases by ownership and by current reason on this page. Each case contributes to one count in each group.'),
}).meta({ id: 'TransmissionExceptionSummary', examples: [{ object: 'transmission_exception_summary', ...example,
  page: { invoices_examined: 20, open: 1, acknowledged: 1, evidence_conflict: 0, unknown_outcome: 1,
    submission_overdue: 0, outcome_overdue: 0, provider_refused: 0, rejected: 1, customer_notice: 0 } }] });

export function summaryHeaders(request: FastifyRequest, reply: FastifyReply, limit: number, cursor: string | null) {
  reply.header('Cache-Control', 'private, no-store');
  if (cursor) reply.header('Link', '<' + request.url.split('?')[0] + '?' +
    new URLSearchParams({ limit: String(limit), cursor }) + '>; rel="next"');
}

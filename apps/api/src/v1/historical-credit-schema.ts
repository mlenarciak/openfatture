import { z } from 'zod';
import { amountSchema, civilDateSchema } from '@openfatture/domain';
import { INVOICE_ID, INVOICE_STATUSES } from '../repo/index.js';
import { importId, zero } from './history-schema.js';
import { digest } from './invoice-files.js';

export const block = z.enum([
  'superseded', 'unsupported_sale', 'issuer_changed', 'original_evidence', 'native_sale', 'ambiguous_history',
  'prior_evidence', 'too_many_credits', 'excess_credit', 'fully_credited',
]);
export type Block = z.output<typeof block>;
export const limit = 8;
export const amounts = z.object({ taxable: amountSchema, tax: amountSchema, total: amountSchema });
export const row = z.object({ rate: z.enum(['4.00', '5.00', '10.00', '22.00']), ...amounts.shape });
export type Row = z.output<typeof row>;
export const proof = z.object({
  source: importId, number: z.string(), date: civilDateSchema, sdi_id: z.string(),
  original_sha256: digest, receipt_sha256: digest, receipt_type: z.enum(['RC', 'MC']), rows: z.array(row).min(1).max(4),
});
export type Proof = z.output<typeof proof>;
const snapshot = {
  source: importId, original_sha256: digest, company: z.string(), livemode: z.boolean(), profile_version: z.int().positive(),
  history_entries: z.int().positive(), history_sha256: digest,
};
const components = {
  original: proof, prior_credits: z.array(proof).max(limit), available_after_imports: z.array(row).min(1).max(4),
};
const sample = 'imp_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const header = {
  source: sample, original_sha256: zero, company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false,
  profile_version: 1, history_entries: 1, history_sha256: zero,
};
const sampleRows = [{ rate: '22.00', taxable: '100.00', tax: '22.00', total: '122.00' }];
const example = {
  ...header, original: { source: sample, number: '101/01', date: '2026-03-16', sdi_id: '12345',
    original_sha256: zero, receipt_sha256: '1'.repeat(64), receipt_type: 'RC', rows: sampleRows },
  prior_credits: [], available_after_imports: sampleRows, evidence_sha256: '3'.repeat(64),
};
export const review = z.object({
  object: z.literal('historical_credit_review'), ...snapshot, ...components, action: z.enum(['approve', 'withdraw']),
  evidence_sha256: digest, sequence: z.int().positive(), previous_sha256: digest, record_sha256: digest,
  reviewed_by: z.string(), reviewed_at: z.iso.datetime(), reconciliation_sha256: digest,
  external_evidence_verified: z.literal(false),
}).meta({ id: 'HistoricalCreditReview', examples: [{
  ...example, object: 'historical_credit_review', action: 'approve', sequence: 1,
  reviewed_by: 'owner', reviewed_at: '2026-12-01T10:00:00.000Z', previous_sha256: zero, record_sha256: '4'.repeat(64),
  reconciliation_sha256: '5'.repeat(64), external_evidence_verified: false,
}] });
export type Review = z.output<typeof review>;
export const reviewPage = z.object({
  object: z.literal('list'), data: z.array(review), has_more: z.boolean(), next_cursor: z.string().nullable(),
}).meta({ id: 'HistoricalCreditReviewList', examples: [{ object: 'list', data: [], has_more: false, next_cursor: null }] });

export const noteLimit = 64;
export const linkedNote = z.object({
  id: z.string().regex(INVOICE_ID), source: importId, review_sha256: digest, status: z.enum(INVOICE_STATUSES),
  number: z.string().nullable(), date: civilDateSchema, version: z.int().positive(),
  reserved: z.boolean(), rows: z.array(row).min(1).max(4),
});
export type LinkedNote = z.output<typeof linkedNote>;
export const basis = z.object({
  object: z.literal('historical_credit_basis'), ...snapshot,
  original: proof.nullable(), prior_credits: z.array(proof).max(limit), available_after_imports: z.array(row).max(4),
  status: z.enum(['blocked', 'review', 'approved']), blocked_by: block.nullable(), related_import: importId.nullable(),
  notes: z.array(linkedNote).max(noteLimit).optional().describe('OpenFatture notes linked to the exact original, including unnumbered drafts.'),
  available_for_new_notes: z.array(row).max(4).optional().describe('After both prior imports and current reservations. Empty when a review or reconciliation is needed.'),
  review_token: digest, latest: review.nullable(), external_evidence_verified: z.literal(false),
}).meta({ id: 'HistoricalCreditBasis', examples: [{
  ...header, object: 'historical_credit_basis', original: example.original, prior_credits: [], available_after_imports: sampleRows,
  status: 'review', blocked_by: null, related_import: null, review_token: '6'.repeat(64), latest: null, external_evidence_verified: false,
}] });
export type Basis = z.output<typeof basis>;
export const reviewRequest = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('approve'), review_token: digest, original_sha256: digest, evidence_sha256: digest,
    expected_prior_credits: z.array(importId).max(limit), originals_and_receipts_checked: z.literal(true),
    full_credit_register_reconciled: z.literal(true), previous_writer_stopped: z.literal(true),
  }),
  z.strictObject({ action: z.literal('withdraw'), record_sha256: digest }),
]).meta({ id: 'HistoricalCreditReviewRequest', examples: [{
  action: 'approve', review_token: '6'.repeat(64), original_sha256: zero, evidence_sha256: '3'.repeat(64),
  expected_prior_credits: [], originals_and_receipts_checked: true, full_credit_register_reconciled: true, previous_writer_stopped: true,
}] });
export type ReviewCommand = z.output<typeof reviewRequest>;

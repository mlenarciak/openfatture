import { z } from 'zod';
import { amountSchema } from '@openfatture/domain';
import { COMPANY_ID, listQuerySchema } from '../repo/index.js';
import { canonical } from './canonical.js';
import { itemId, paymentId, paymentRecord, samplePayment, side } from './collections-schema.js';
import { period } from './period-schema.js';
import { digest, sha256 } from './invoice-files.js';
import { direction, exampleMovement, movement, movementId, positiveAmount, statementActor, statementVersion } from './statements-schema.js';

const action = z.enum(['allocate', 'release', 'exclude', 'reopen']);
const reason = z.enum(['wrong_payment', 'duplicate', 'correction', 'outside_books', 'bad_import', 'review']);
const input = {
  action, version: statementVersion.max(999_999_999_998), review_sha256: digest,
  payment: paymentId.optional(), payment_review_sha256: digest.optional(), amount: positiveAmount.optional(),
  releases: statementVersion.positive().optional().describe('Version of the allocation on this movement to release in full.'),
  reason: reason.optional(),
};
const pay = {
  payment: samplePayment, direction: 'credit', eligible: true, matched: '0.00', remaining: '40.00', version: 0, previous_sha256: null,
};
const request = { version: 0, review_sha256: exampleMovement.review_sha256, action: 'allocate', payment: samplePayment.id,
  payment_review_sha256: sha256(canonical(pay)), amount: '40.00' };
export const adjustmentInput = z.strictObject(input).refine(row => {
  const hasPayment = !!row.payment && !!row.payment_review_sha256;
  if (row.action === 'allocate') return hasPayment && !!row.amount && !row.releases && !row.reason;
  if (row.action === 'release') return hasPayment && !row.amount && !!row.releases && row.releases <= row.version &&
    ['wrong_payment', 'duplicate', 'correction'].includes(row.reason ?? '');
  if (row.payment || row.payment_review_sha256 || row.amount || row.releases) return false;
  return row.action === 'reopen' ? row.reason === 'review' : ['outside_books', 'duplicate', 'bad_import'].includes(row.reason ?? '');
}).meta({ id: 'StatementAdjustmentRequest', examples: [request] });
const sample = {
  object: 'statement_adjustment', company: exampleMovement.company, livemode: false, movement: exampleMovement.id, request,
  version: 1, previous_sha256: null, payment_version: 1, payment_previous_sha256: null, document: samplePayment.document,
  amount: '40.00', matched_after: '40.00', payment_matched_after: '40.00', actor: exampleMovement.actor, created: exampleMovement.created,
};
const example = { ...sample, record_sha256: sha256(canonical(sample)) };
export const adjustment = z.object({
  object: z.literal('statement_adjustment'), company: z.string().regex(COMPANY_ID), livemode: z.boolean(),
  movement: movementId, request: z.object(input), version: statementVersion.positive(), previous_sha256: digest.nullable(),
  payment_version: statementVersion.positive().nullable(), payment_previous_sha256: digest.nullable(),
  document: itemId.nullable(), amount: positiveAmount.nullable(), matched_after: amountSchema, payment_matched_after: amountSchema.nullable(),
  actor: statementActor, created: z.iso.datetime(), record_sha256: digest,
}).meta({ id: 'StatementAdjustment', examples: [example] });
const page = { data: z.array(adjustment), has_more: z.boolean(), next_cursor: z.string().nullable() };
const empty = { data: [], has_more: false, next_cursor: null };
export const adjustmentList = z.object({
  object: z.literal('statement_adjustment_list'), movement, ...page,
}).meta({ id: 'StatementAdjustmentList', examples: [{ object: 'statement_adjustment_list', movement: exampleMovement, ...empty }] });
const paymentFields = {
  payment: paymentRecord, direction,
  eligible: z.boolean().describe('False on clerical corrections and the payments they cancel. A returned payment and its return have opposite directions.'),
  matched: amountSchema, remaining: amountSchema, version: statementVersion, previous_sha256: digest.nullable(),
  review_sha256: digest.describe('SHA-256 of canonical JSON for the payment header, omitting object, review_sha256, data, has_more and next_cursor.'),
};
export const paymentFilter = listQuerySchema.extend({
  direction: direction.optional(), period: period.optional(), document: itemId.optional(), side: side.optional(),
  state: z.enum(['available', 'unmatched', 'partial', 'matched', 'cancelled', 'all']).default('available'),
});
export const paymentHeader = z.object(paymentFields);
export const paymentReconciliationList = z.object({
  object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable(), data: z.array(paymentHeader),
}).meta({ id: 'PaymentReconciliationList', examples: [
  { object: 'list', has_more: false, next_cursor: null, data: [{ ...pay, review_sha256: request.payment_review_sha256 }] },
] });
export const paymentReconciliation = z.object({
  object: z.literal('payment_reconciliation'), ...paymentFields, ...page,
}).meta({ id: 'PaymentReconciliation', examples: [
  { object: 'payment_reconciliation', ...pay, review_sha256: request.payment_review_sha256, ...empty },
] });
export type Adjustment = z.output<typeof adjustment>;
export type AdjustmentInput = z.output<typeof adjustmentInput>;
export type PaymentReview = Omit<z.output<typeof paymentReconciliation>, 'object' | keyof typeof page>;

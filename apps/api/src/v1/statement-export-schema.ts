import { z } from 'zod';
import { civilDateSchema } from '@openfatture/domain';
import { COMPANY_ID } from '../repo/index.js';
import { canonical } from './canonical.js';
import { digest, sha256 } from './invoice-files.js';
import { period, periodId } from './period-schema.js';
import { adjustment, paymentHeader } from './statement-matching-schema.js';
import { movement } from './statements-schema.js';

export const exportId = z.string().regex(/^stx_[0-9A-HJKMNP-TV-Z]{26}$/);
const count = z.int().nonnegative();
const money = z.string().regex(/^(0|[1-9]\d*)\.\d{2}$/);
const amounts = z.object({
  count, amount: money, matched: money,
  remaining: money.describe('Eligible unmatched amount including the residual on partially matched rows.'),
  unmatched_count: count, partial_count: count, set_aside_count: count,
  set_aside: money.describe('Excluded statement amounts or cancelled cash postings. Excluded from remaining.'),
});
const side = z.object({
  movements: amounts, payments: amounts,
  within_month: money.describe('Active matches with both dates in the selected month through the cutoff.'),
  other_payments: money.describe('Matched on in-month movements against postings outside the month.'),
  other_movements: money.describe('Matched on in-month postings against movements outside the month.'),
  previous_movement_remaining: money, previous_payment_remaining: money,
});
const totals = z.object({
  credit: side, debit: side, later_movements: count, later_payments: count,
});
const link = { period_export: periodId, period_sha256: digest };
const common = {
  ...link, bank_coverage_verified: z.literal(false).describe('Only imported entries are visible. Check statement completeness independently.'),
  company: z.string().regex(COMPANY_ID), livemode: z.boolean(), currency: z.literal('EUR'),
  period, through: civilDateSchema, totals,
};
export const statementReport = z.object({
  object: z.literal('statement_report.v1'), ...common,
  basis: z.literal('cash_at_close_latest_matching'),
  movements: z.array(movement), payments: z.array(paymentHeader), adjustments: z.array(adjustment),
});
const zero = '0.00';
const empty = { count: 0, amount: zero, matched: zero, remaining: zero, unmatched_count: 0, partial_count: 0, set_aside_count: 0, set_aside: zero };
const section = { movements: empty, payments: empty, within_month: zero, other_payments: zero, other_movements: zero,
  previous_movement_remaining: zero, previous_payment_remaining: zero };
const input = { period_export: 'pex_01JF9B6Z3V8Q4W2N7R5T0YXKCB', period_sha256: 'a'.repeat(64) };
const sample = { ...input, bank_coverage_verified: false, company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false, currency: 'EUR', period: '2026-12',
  through: '2026-12-03', totals: { credit: section, debit: section, later_movements: 0, later_payments: 0 } };
const example = { object: 'statement_report.v1', ...sample, basis: 'cash_at_close_latest_matching',
  movements: [], payments: [], adjustments: [] };
const header = {
  object: 'statement_export', ...sample, id: 'stx_01JF9B6Z3V8Q4W2N7R5T0YXKCB', created: '2026-12-03T08:02:00.000Z',
  bytes: Buffer.byteLength(canonical(example)), sha256: sha256(canonical(example)),
};
export const exportRequest = z.strictObject(link).meta({ id: 'StatementExportRequest', examples: [input] });
export const snapshot = z.object({
  object: z.literal('statement_export'), ...common, id: exportId, created: z.iso.datetime(), bytes: count.positive(),
  sha256: digest.describe('SHA-256 of report as canonical UTF-8 JSON with recursively sorted keys and no whitespace.'),
}).meta({ id: 'StatementExport', examples: [header] });
export const download = z.object({ ...snapshot.shape, report: statementReport }).meta({
  id: 'StatementExportFile', examples: [{ ...header, report: example }],
});
export const exportList = z.object({
  object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable(), data: z.array(snapshot),
}).meta({ id: 'StatementExportList', examples: [{ object: 'list', has_more: false, next_cursor: null, data: [header] }] });
export type StatementReport = z.output<typeof statementReport>;
export type StatementSnapshot = z.output<typeof snapshot>;
export type StatementInput = z.output<typeof exportRequest>;

import { z } from 'zod';
import { civilDateSchema } from '@openfatture/domain';
import { COMPANY_ID, INVOICE_ID } from '../repo/index.js';
import { canonical } from './canonical.js';
import { holdEvent, itemId, paymentRecord, side } from './collections-schema.js';
import { digest, sha256 } from './invoice-files.js';
import { classification } from './purchase-classification-schema.js';
import { receivedIdSchema, review } from './purchases-schema.js';

export const period = z.string().regex(/^2\d{3}-(0[1-9]|1[0-2])$/);
export const periodId = z.string().regex(/^pex_[0-9A-HJKMNP-TV-Z]{26}$/);
const company = z.string().regex(COMPANY_ID);
const invoice = z.string().regex(INVOICE_ID);
const money = z.string().regex(/^-?(0|[1-9]\d*)\.\d{2}$/);
const version = z.int().positive();
const count = z.int().nonnegative();
const now = z.iso.datetime();
const hold = holdEvent.shape.reason;
const nature = z.object({
  rate: z.string(), nature: z.string().nullable(), esigibilita: z.string().nullable(), taxable: money, tax: money,
});
export const entry = z.strictObject({
  id: itemId, side, version, kind: z.enum(['invoice', 'credit_note', 'debit_note', 'purchase']),
  document_type: z.string(), tax_regime: z.string().nullable(), counterparty: z.string(), date: civilDateSchema,
  number: z.string(), series: z.string().nullable(), origin_invoice: invoice.nullable(),
  origin_import: z.object({ id: z.string().regex(/^imp_[0-9A-HJKMNP-TV-Z]{26}$/), sha256: digest, review_sha256: digest }).optional(),
  origin_lines: z.array(version).nullable(), due_date: civilDateSchema.nullable(),
  document_total: money, taxable: money, tax: money, withholding: money.nullable(), payable: money,
  vat_summary: z.array(nature).nullable().describe('Breakdown for sales. For a purchase consult its original XML.'),
  delivery: z.enum(['received', 'delivered', 'not_delivered']), sdi_id: z.string().nullable(),
  sha256: digest.nullable(), metadata_sha256: digest.nullable(), received_invoice: receivedIdSchema.nullable(),
  body_index: version.nullable(), review: z.string().nullable(), approved_at: now.nullable(),
  applied_to_balance: z.boolean().describe('A historical credit with no verified allocation is recorded separately from cash balances.'),
});
export type Entry = z.output<typeof entry>;
export const leg = z.strictObject({
  invoice, attempt: version, version, state: z.string(), file_name: z.string().nullable(), sdi_id: z.string().nullable(),
  prepared_sha256: digest.nullable(), created: now, updated: now,
  notifications: z.array(z.strictObject({ type: z.string(), file_name: z.string(), sha256: digest })),
});
export type Leg = z.output<typeof leg>;
export const intake = z.strictObject({
  id: receivedIdSchema, sdi_id: z.string(), received_at: now, sha256: digest, metadata_sha256: digest.nullable(),
  document_count: count.nullable(), reviews: z.array(review),
});
export type Intake = z.output<typeof intake>;
const concern = z.enum([
  'awaiting_send', 'awaiting_outcome', 'rejected', 'uncertain', 'not_delivered', 'missing_original',
  'supplier_review', 'supplier_hold', 'supplier_evidence', 'supplier_body_count', 'supplier_classification', 'unallocated_credit',
  'credit_review', 'hold', 'overpayment', 'missing_due_date',
]);
export const exception = z.strictObject({
  code: concern, id: z.string().regex(/^(inv|pur|rin)_[0-9A-HJKMNP-TV-Z]{26}$/), version: count, number: z.string().nullable(),
  date: civilDateSchema, status: z.string(), body_index: count.nullable(),
});
export type Exception = z.output<typeof exception>;
export const balance = z.strictObject({
  id: itemId, side, version: count, status: z.enum(['unpaid', 'partial', 'settled', 'excess']),
  paid: money, credited: money, remaining: money, excess: money, overdue_days: count, hold, credit_review: z.boolean(),
});
export type Balance = z.output<typeof balance>;
const sheet = z.strictObject({
  count, taxable: money, tax: money, document_total: money, payable: money,
});
const position = z.strictObject({
  opening_net: money, charges: money, credit_applied: money, posted: money, reversed: money,
  closing_net: money, remaining: money, excess: money, overdue: money, undated: money, on_hold: money,
  days_1_30: money, days_31_60: money, days_61_90: money, days_91_plus: money,
});
export const totals = z.strictObject({
  invoice: sheet, debit_note: sheet, credit_note: sheet, purchase: sheet, receivable: position, payable: position,
  exceptions: count, unallocated_credit: money,
});
export type Totals = z.output<typeof totals>;
const common = {
  company, livemode: z.boolean(), period, through: civilDateSchema, currency: z.literal('EUR'),
};
export const report = z.strictObject({
  object: z.literal('period_report.v1'), ...common,
  basis: z.literal('document_and_cash_dates_at_export'), totals,
  documents: z.array(entry), balances: z.array(balance), payments: z.array(paymentRecord), holds: z.array(holdEvent),
  classifications: z.array(classification).optional().describe('Complete cost category journal for included purchases, observed at export. Omitted on older reports and empty journals.'),
  attempts: z.array(leg), received: z.array(intake), exceptions: z.array(exception),
  history: z.strictObject({ entries: count, root_sha256: digest }).describe('Independent imported journal. Never included in the operating totals.'),
});
export type Report = z.output<typeof report>;
const zero = '0.00';
const emptySheet = { count: 0, taxable: zero, tax: zero, document_total: zero, payable: zero };
const emptyPosition = {
  opening_net: zero, charges: zero, credit_applied: zero, posted: zero, reversed: zero,
  closing_net: zero, remaining: zero, excess: zero, overdue: zero, undated: zero, on_hold: zero,
  days_1_30: zero, days_31_60: zero, days_61_90: zero, days_91_plus: zero,
};
const sample = { company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false, period: '2026-12', through: '2026-12-03', currency: 'EUR',
  totals: { invoice: emptySheet, debit_note: emptySheet, credit_note: emptySheet, purchase: emptySheet, receivable: emptyPosition, payable: emptyPosition,
    exceptions: 0, unallocated_credit: zero } };
const example = { object: 'period_report.v1', ...sample, basis: 'document_and_cash_dates_at_export',
  documents: [], balances: [], payments: [], holds: [], attempts: [], received: [], exceptions: [], history: { entries: 0, root_sha256: '0'.repeat(64) } };
const header = {
  object: 'period_export', ...sample, id: 'pex_01JF9B6Z3V8Q4W2N7R5T0YXKCB', created: '2026-12-03T08:00:00.000Z',
  bytes: Buffer.byteLength(canonical(example)), sha256: sha256(canonical(example)),
};
export const periodRequest = z.strictObject({ period }).meta({ id: 'PeriodExportRequest', examples: [{ period: sample.period }] });
export const snapshot = z.strictObject({
  object: z.literal('period_export'), ...common, id: periodId, created: now,
  sha256: digest.describe('SHA-256 of report as canonical UTF-8 JSON with recursively sorted keys and no whitespace.'),
  bytes: version, totals,
}).meta({ id: 'PeriodExport', examples: [header] });
export type Snapshot = z.output<typeof snapshot>;
export const download = z.strictObject({ ...snapshot.shape, report }).meta({ id: 'PeriodExportFile', examples: [{ ...header, report: example }] });
export const exportList = z.strictObject({
  object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable(), data: z.array(snapshot),
}).meta({ id: 'PeriodExportList', examples: [{ object: 'list', has_more: false, next_cursor: null, data: [header] }] });

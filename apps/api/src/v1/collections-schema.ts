import { z } from 'zod';
import { amountSchema, civilDateSchema, decimalToUnits } from '@openfatture/domain';
import { COMPANY_ID, INVOICE_ID } from '../repo/index.js';
import { digest } from './invoice-files.js';

export const side = z.enum(['receivable', 'payable']);
export const itemId = z.string().regex(/^(inv|pur)_[0-9A-HJKMNP-TV-Z]{26}$/);
export const paymentId = z.string().regex(/^pay_[0-9A-HJKMNP-TV-Z]{26}$/);
const instant = z.iso.datetime();
const holdCode = z.enum(['dispute', 'missing_evidence', 'agreed_pause', 'review']);
const reference = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/)
  .refine(value => !/^of_(test|live|manage)_/i.test(value)).describe('Opaque unique reference, also for a reversal. Never use bank details or a secret.');
const reason = z.enum(['duplicate', 'returned', 'wrong_document', 'correction']);
const method = z.enum(['transfer', 'card', 'cash', 'direct_debit', 'other']);
const positive = amountSchema.refine(value => decimalToUnits(value, 'amount') > 0n);
const example = 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const key = 'a'.repeat(64);
const now = '2026-12-01T10:00:00.000Z';
const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const actor = z.object({ type: z.enum(['user', 'api_key']), id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
export const samplePayment = { object: 'payment', id: 'pay_01JF9B6Z3V8Q4W2N7R5T0YXKCB', document: example,
  side: 'receivable', livemode: false, company, version: 1, actor: { type: 'user', id: 'owner' }, created: now,
  action: 'record', method: 'transfer', amount: '40.00', date: '2026-12-01', reference: 'deposit-001',
  reverses: null, reason: null, balance_after: '82.00' };
export const paymentRecord = z.object({
  object: z.literal('payment'), id: paymentId, company: z.string().regex(COMPANY_ID), livemode: z.boolean(), document: itemId,
  side, version: z.int().positive(), actor, created: instant, action: z.enum(['record', 'reverse']),
  method, amount: z.string().describe('Positive EUR amount. Subtract reversals from cash.'), date: civilDateSchema,
  reference, reversed_by: paymentId.optional().describe('On a list, the posting that reversed this entry, when present.'), reverses: paymentId.nullable(), reason: reason.nullable(), balance_after: z.string(),
}).meta({ id: 'Payment', examples: [samplePayment] });
export type Payment = z.output<typeof paymentRecord>;
export const paymentInput = z.strictObject({
  action: z.enum(['record', 'reverse']), reference, date: civilDateSchema,
  balance_token: digest.describe('Token from a fresh read of this open item. Changes with cash, holds, invoice, or credit state.'),
  amount: positive.optional().describe('Required for record. Exact positive EUR amount with two decimals.'),
  method: method.optional(), reverses: paymentId.optional(), reason: reason.optional(),
}).refine(value => value.action === 'record'
  ? !!value.amount && !!value.method && !value.reverses && !value.reason
  : !!value.reverses && !!value.reason && !value.method && !value.amount)
  .meta({ id: 'PaymentRequest', examples: [
    { action: 'record', date: '2026-12-01', amount: '40.00', method: 'transfer', reference: 'deposit-001', balance_token: key },
    { action: 'reverse', date: '2026-12-02', reverses: samplePayment.id, reason: 'returned', reference: 'return-001', balance_token: key },
  ] });
export type PaymentInput = z.output<typeof paymentInput>;
export const holdInput = z.strictObject({ balance_token: digest, reason: holdCode.nullable().describe('A collection hold reason, or null to release an existing hold.') })
  .meta({ id: 'CollectionHoldRequest', examples: [{ balance_token: key, reason: 'dispute' }] });
export const collectionState = z.object({
  object: z.literal('collection'), document: itemId, version: z.int().positive(), paid: amountSchema,
  hold: holdCode.nullable(), updated: instant,
});
export const holdEvent = z.object({
  object: z.literal('collection_hold'), document: itemId, version: z.int().positive(), created: instant, actor,
  reason: holdCode.nullable(), company: z.string().regex(COMPANY_ID), livemode: z.boolean(),
}).meta({ id: 'CollectionHold', examples: [{ object: 'collection_hold', document: example, version: 2,
  created: now, reason: 'dispute', actor: { type: 'user', id: 'owner' }, company, livemode: false }] });
const credit = z.object({
  id: z.string().regex(INVOICE_ID), status: z.string(), date: civilDateSchema, number: z.string(), version: z.int().positive(),
  amount: z.string(), applied: z.boolean(), origin_lines: z.array(z.int().positive()).nullable(),
});
export type Credit = z.output<typeof credit>;
export const item = z.object({
  object: z.literal('open_item'), id: itemId, livemode: z.boolean(), company: z.string().regex(COMPANY_ID),
  side, number: z.string(), counterparty: z.string(), date: civilDateSchema, due_date: civilDateSchema.nullable(),
  source_version: z.int().positive(), version: z.int().nonnegative(), balance_token: digest,
  delivery: z.enum(['delivered', 'not_delivered', 'received']), currency: z.literal('EUR'),
  payable: z.string(), credited: z.string(), paid: z.string(), remaining: z.string(), excess: z.string(),
  status: z.enum(['unpaid', 'partial', 'settled', 'excess']), overdue_days: z.int().nonnegative(),
  credits: z.array(credit), credit_review: z.boolean(), hold: holdCode.nullable(), reminder_eligible: z.boolean(),
}).meta({ id: 'OpenItem', examples: [{
  object: 'open_item', id: example, livemode: false, company, side: 'receivable', number: '1', counterparty: 'Example',
  date: '2026-12-01', due_date: null, source_version: 6, version: 1, balance_token: key, currency: 'EUR', delivery: 'delivered',
  payable: '122.00', credited: '0.00', paid: '40.00', remaining: '82.00', excess: '0.00',
  status: 'partial', overdue_days: 0, credits: [], credit_review: false, hold: null, reminder_eligible: false,
}] });
export type OpenItem = z.output<typeof item>;
const pagination = { object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable() };
const exampleList = { object: 'list', has_more: false, next_cursor: null, data: [] };
export const itemList = z.object({ ...pagination, data: z.array(item) }).meta({ id: 'OpenItemList', examples: [exampleList] });
export const payments = z.object({ ...pagination, data: z.array(paymentRecord) }).meta({ id: 'PaymentList', examples: [exampleList] });

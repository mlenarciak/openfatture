import { expect } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { sha256 } from '../../src/v1/invoice-files.js';
import type { Payment } from '../../src/v1/collections-schema.js';
import type { PaymentReview } from '../../src/v1/statement-matching-schema.js';
import { exampleInput, type Movement } from '../../src/v1/statements-schema.js';
import { books, payment } from './books.js';

export const path = '/v1/statement_movements';
export const journal = (id: string) => path + '/' + id + '/adjustments';
export const cash = (id: string) => '/v1/payments/' + id + '/reconciliation';
export const payments = (id: string) => (id.startsWith('pur_') ? '/v1/purchases/' : '/v1/invoices/') + id + '/payments';
export const review = ({ version, review_sha256 }: Movement) => ({ version, review_sha256 });
export const write = ['statements:write', 'collections:write', 'invoices:read', 'received_invoices:read'];
export const read = ['statements:read', 'collections:read', 'invoices:read', 'received_invoices:read'];

export async function reconciliation(kv?: KeyValueStore) {
  const t = await books(kv);
  async function movement(reference: string, amount: string, direction = 'credit', date = '2026-12-07') {
    const response = await t.post(path, { ...exampleInput, amount, direction, date, reference_sha256: sha256(reference) });
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as Movement;
  }
  async function posting(document: string, reference: string, amount: string, date = '2026-12-07') {
    const response = await t.post(payments(document), payment(reference, amount, (await t.balance(document)).balance_token, date));
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as Payment;
  }
  async function reverse(pay: Payment, reason: string, date = '2026-12-07') {
    return t.post(payments(pay.document), { action: 'reverse', reason, date, reverses: pay.id, reference: 'return-' + pay.reference,
      balance_token: (await t.balance(pay.document)).balance_token });
  }
  async function current(id: string) {
    const response = await t.get(path + '/' + id);
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as Movement;
  }
  async function status(id: string) {
    const response = await t.get(cash(id));
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as PaymentReview;
  }
  async function draft(movement: string, payment: string, value: string | number) {
    const [item, paymentData] = await Promise.all([current(movement), status(payment)]);
    return { ...review(item), payment, payment_review_sha256: paymentData.review_sha256,
      ...(typeof value === 'string' ? { action: 'allocate', amount: value } : { action: 'release', releases: value, reason: 'wrong_payment' }) };
  }
  async function match(movement: string, payment: string, value: string | number) {
    return t.post(journal(movement), await draft(movement, payment, value));
  }
  return { ...t, movement, posting, reverse, current, status, draftMatch: draft, match };
}

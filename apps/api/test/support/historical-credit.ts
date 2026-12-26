import { expect } from 'vitest';
import { basis, type Basis } from '../../src/v1/historical-credit-schema.js';
import type { books } from './books.js';
import { archived } from './archive-sample.js';

export * from './archive-sample.js';
export const legacy = '/v1/invoice_imports';
export const lookup = (id: string) => legacy + '/' + id + '/credit_basis';
export const reviews = (id: string) => legacy + '/' + id + '/credit_reviews';
export type Books = Awaited<ReturnType<typeof books>>;
export async function upload(t: Books, input: object = archived()) {
  const result = await t.post(legacy, input);
  expect(result.statusCode, result.body).toBe(201);
  return result.json().id as string;
}
export async function inspect(t: Books, id: string) {
  const response = await t.get(lookup(id));
  expect(response.statusCode, response.body).toBe(200);
  return basis.parse(response.json());
}
export function decide(data: Basis) {
  return { action: 'approve', review_token: data.review_token, original_sha256: data.original_sha256, evidence_sha256: '3'.repeat(64),
    expected_prior_credits: data.prior_credits.map(row => row.source), originals_and_receipts_checked: true,
    full_credit_register_reconciled: true, previous_writer_stopped: true };
}
export async function approve(t: Books, id: string) {
  const result = await t.post(reviews(id), decide(await inspect(t, id)));
  expect(result.statusCode, result.body).toBe(201);
  return result.json();
}

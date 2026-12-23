import { expect } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import type { billing, preview } from '../../src/v1/delivery-billing-schema.js';
import { deliveries, guard, url, type Note } from './delivery-notes.js';

export const path = '/v1/delivery_billings';
export const reviewPath = path + '/preview';
export const forNote = (note: Note) => url(note) + '/billings';
export const take = (note: Note, quantity?: string, line = 1) => ({
  id: note.id, ...guard(note), lines: quantity ? [{ line, quantity }]
    : note.quantities.filter(entry => Number(entry.remaining) > 0).map(entry => ({ line: entry.line, quantity: entry.remaining })),
});
export const proposal = (reference: string, ...notes: ReturnType<typeof take>[]) => ({ reference, notes });
export type Preview = ReturnType<typeof preview.parse>;
export type Reservation = ReturnType<typeof billing.parse>;
export async function booksWithDDT(kv?: KeyValueStore) {
  const t = await deliveries(kv);
  const review = async (data: ReturnType<typeof proposal>, headers = t.as()) => {
    const response = await t.post(reviewPath, data, headers);
    expect(response.statusCode, response.body).toBe(200);
    const preview: Preview = response.json();
    return { preview, body: { ...data, review_sha256: preview.review_sha256, expected_total: preview.document_total, documents_checked: true } };
  };
  const bill = async (data: ReturnType<typeof proposal>, headers = t.as()) => {
    const { body } = await review(data, headers);
    const reply = await t.post(path, body, headers);
    expect(reply.statusCode, reply.body).toBe(201);
    return reply.json() as Reservation;
  };
  const remove = (entry: Reservation, headers = t.as()) => t.call({ method: 'DELETE', url: t.doc(entry.invoice), headers });
  const patch = (entry: Reservation, payload: object) => t.call({ method: 'PATCH', url: t.doc(entry.invoice), payload, headers: t.as() });
  return { ...t, review, bill, remove, patch };
}

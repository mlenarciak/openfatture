import { expect } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { books, saleInput } from './books.js';

export const path = '/v1/quotes';
export const date = '2026-12-07';
export const acceptance = (quote_sha256: string) => ({
  occurred_on: date, action: 'accept', channel: 'email', evidence_checked: true,
  evidence_sha256: 'a'.repeat(64), quote_sha256,
});
export const draft = (decision_sha256: string, expected_total = '122.00') => ({
  date, decision_sha256, expected_total, terms_checked: true,
});
export async function offers(kv?: KeyValueStore) {
  const t = await books(kv);
  const review = async (offer: object = saleInput, reference = 'OFF-01/26', valid_until = '2026-12-10', headers = t.as()) => {
    const preview = await t.post('/v1/invoices/preview', offer, headers);
    expect(preview.statusCode, preview.body).toBe(200);
    return { offer, reference, valid_until, review_hash: preview.json().review_hash as string };
  };
  const save = async (offer: object = saleInput, reference?: string, until?: string) => {
    const body = await review(offer, reference, until);
    const created = await t.post(path, body);
    expect(created.statusCode, created.body).toBe(201);
    const quote = created.json();
    const url = path + '/' + quote.id;
    return { quote, url, body, choice: acceptance(quote.quote_sha256) };
  };
  const accept = async (offer: object = saleInput, ref?: string) => {
    const saved = await save(offer, ref);
    const outcome = await t.post(saved.url + '/decisions', saved.choice);
    expect(outcome.statusCode, outcome.body).toBe(200);
    const accepted = outcome.json();
    const request = draft(accepted.decision.decision_sha256, accepted.offer.totals.document_total);
    return { ...saved, request, accepted };
  };
  return { ...t, review, save, accept };
}

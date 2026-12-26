import { expect } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import type { Source } from '../../src/v1/foreign-schemas.js';
import { books } from './books.js';

export const sources = '/v1/foreign_purchases';
export const preview = sources + '/preview';
export const drafts = '/v1/self_invoices';
export const seller = (country: string) => ({
  name: 'Fornitore & Esempio', tax_id: '1234567AA', tax_regime: 'RF18',
  address: { country, street: 'Example Road', street_number: '3', city: 'Dublin' },
});
export const purchase = {
  origin: 'foreign_supplier_invoice', kind: 'services', currency: 'EUR', supplier: seller('IE'),
  original: { number: 'S-487', date: '2026-11-30', received_on: '2026-12-03', sha256: 'a'.repeat(64) },
  operation_on: '2026-11-29', lines: [{ amount: '49.00', vat_rate: '22.00', description: 'Software' }],
};
export const confirm = (purchase: object, review_sha256: string) => ({
  purchase, review_sha256, classification_checked: true, prior_filing_checked: true,
});
export async function foreignTeam(kv?: KeyValueStore, worker?: FatturapaWorker) {
  const t = await books(kv, worker);
  async function proposal(overrides: object = {}, headers = t.as()) {
    const input = { ...purchase, ...overrides };
    const response = await t.post(preview, { purchase: input }, headers);
    expect(response.statusCode, response.body).toBe(200);
    return confirm(input, response.json().review_sha256);
  }
  async function save(overrides: object = {}, headers = t.as()) {
    const response = await t.post(sources, await proposal(overrides, headers), headers);
    expect(response.statusCode, response.body).toBe(201);
    return response.json<Source>();
  }
  return { ...t, proposal, save };
}

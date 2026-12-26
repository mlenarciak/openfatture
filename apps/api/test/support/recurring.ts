import { expect } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import type { RecordData } from '../../src/v1/recurring-schema.js';
import { EXAMPLE_INPUT } from '../../src/v1/invoice-schemas.js';
import { books, saleInput } from './books.js';

export const path = '/v1/recurring_invoices';
export const where = (id: string) => path + '/' + id;
export const guard = (row: RecordData) => ({ version: row.version, state_sha256: row.state_sha256 });
export const change = (row: RecordData, action: string) => ({
  ...guard(row), action, confirmed: true, ...(action === 'skip' ? { occurrence_key: row.next!.occurrence_key } : {}),
});
export const draft = (row: RecordData, runner = false) => ({
  ...guard(row), occurrence_key: row.next!.occurrence_key, expected_total: row.document_total,
  ...(runner ? { execution: 'runner' } : { execution: 'reviewed', draft_checked: true }),
});
export const source = ({ id, version, review_hash }: { id: string; version: number; review_hash: string }) => ({ id, version, review_hash });
export const cadence = { start_date: '2026-12-08', interval: 'monthly', short_month: 'last_day', weekend: 'keep', cycles: 12 };
export async function scheduleTeam(kv?: KeyValueStore, hosted = false, series?: string) {
  const t = await books(kv, undefined, hosted);
  const added = await t.post('/v1/customers', EXAMPLE_INPUT.customer);
  expect(added.statusCode, added.body).toBe(201);
  const customer: string = added.json().id;
  const invoice = await t.issue({ ...saleInput, customer, ...(series && { series }), client_reference_id: 'One-shot', notes: ['Dicembre'], metadata: { ref: 'private' } });
  expect(invoice.status).toBe('delivered');
  const input = { reference: 'RIN-01', source: source(invoice), cadence, release_policy: 'review_each' };
  const proposal = async (overrides: object = {}) => {
    const body = { ...input, ...overrides };
    const response = await t.post(path + '/preview', body);
    expect(response.statusCode, response.body).toBe(200);
    return { ...body, review_sha256: response.json().review_sha256, terms_checked: true };
  };
  const schedule = async (overrides: object = {}) => {
    const body = await proposal(overrides);
    const response = await t.post(path, body);
    expect(response.statusCode, response.body).toBe(201);
    return response.json<RecordData>();
  };
  const apply = async (row: RecordData, action: string) => {
    const response = await t.post(where(row.id) + '/actions', change(row, action));
    expect(response.statusCode, response.body).toBe(200);
    return response.json<RecordData>();
  };
  return { ...t, customer, invoice, input, proposal, schedule, apply };
}

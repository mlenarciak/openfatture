import { expect } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { EXAMPLE_INPUT } from '../../src/v1/invoice-schemas.js';
import type { deliveryNote } from '../../src/v1/delivery-notes-schema.js';
import { books } from './books.js';

export const path = '/v1/delivery_notes';
export type Note = ReturnType<typeof deliveryNote.parse>;
export const url = (row: Note) => path + '/' + row.id;
export const guard = ({ version, state_sha256 }: Note) => ({ version, state_sha256 });
export const approve = (row: Note) => ({
  ...guard(row), expected_number: row.next_number, reviewed: true, before_departure: true, dedicated_series_checked: true,
});
export const shipped = (row: Note) => ({
  ...guard(row), action: 'dispatched', evidence_checked: true, evidence_sha256: 'a'.repeat(64),
});
export const discard = (row: Note) => ({ ...guard(row), discard_unissued: true });
export const date = '2026-12-07';
export const product = (description = 'Quaderno A4', quantity = '10', unit_price = '1.50', vat_rate = '22.00') =>
  ({ description, quantity, unit_price, unit: 'PZ', vat_rate });

export async function deliveries(kv?: KeyValueStore, parser?: Parameters<typeof books>[1]) {
  const t = await books(kv, parser);
  const added = await t.post('/v1/customers', EXAMPLE_INPUT.customer);
  expect(added.statusCode, added.body).toBe(201);
  const buyer: string = added.json().id;
  const details = {
    customer: buyer, date, lines: [product()],
    shipping: { cause: 'sale', transport_by: 'seller', packages: 1, appearance: 'Cartone', destination: EXAMPLE_INPUT.customer.address },
  };
  const proposal = (reference: string, changes: object = {}) => ({ reference, details: { ...details, ...changes } });
  async function send(url: string, data: object, status = 200) {
    const response = await t.post(url, data);
    expect(response.statusCode, response.body).toBe(status);
    return response.json() as Note;
  }
  const register = (reference: string, changes: object = {}) => send(path, proposal(reference, changes), 201);
  const number = (row: Note) => send(url(row) + '/issue', approve(row));
  const dispatch = (row: Note) => send(url(row) + '/dispatch', shipped(row));
  const ready = async (reference: string, changes: object = {}) => dispatch(await number(await register(reference, changes)));
  const current = async (row: Note) => (await t.get(url(row))).json() as Note;
  return { ...t, buyer, details, proposal, noteAction: send, register, number, dispatch, ready, current };
}

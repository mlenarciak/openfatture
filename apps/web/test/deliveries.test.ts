import { expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { rightsFor } from '../src/features/access/rights';
import { canBill, changed, inspectNote, inspectRegister, pdfName, type Note, type Register } from '../src/features/invoices/delivery-model';

const id = 'ddt_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const ctx = { company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', live: false };
const number = 'OF-DDT-2026-000001';
const date = '2026-12-07';
const units = { line: 1, quantity: '2.12345678', committed: '1.00000001', remaining: '1.12345677' };
const terms = {
  object: 'delivery_note', id, company: ctx.company, livemode: false, reference: 'R-88',
  details: { date, customer: 'cus_1', lines: [{ quantity: units.quantity }], shipping: { transport_by: 'seller' } },
  buyer: { name: 'Buyer' }, issuer: { identity: { name: { denomination: 'Seller' } }, tax_regime: 'RF01' },
  profile_version: 1, customer_version: 1,
};
async function fixture(changes: object = {}) {
  const state = {
    ...terms, terms_sha256: await checksum(terms), status: 'dispatched', version: 3, number, issuance: {},
    dispatch: { evidence_sha256: 'a'.repeat(64) }, cancellation: null, quantities: [units], ...changes,
  };
  return { ...state, state_sha256: await checksum(state), next_number: null } as unknown as Note;
}

it('keeps read, warehouse, shipping and billing permissions separate', () => {
  for (const role of ['owner', 'admin', 'approver'] as const) {
    expect(rightsFor({ role })).toMatchObject({ deliveries: true, prepareDelivery: true, issueDelivery: true, prepareBilling: true });
  }
  expect(rightsFor({ role: 'accountant' })).toMatchObject({ deliveries: true, readBilling: true, writeDelivery: false, dispatchDelivery: false });
  expect(rightsFor({ role: 'member' }).deliveries).toBe(false);
  expect(rightsFor({ role: 'viewer' }).deliveries).toBe(false);
  expect(rightsFor({ role: 'member', scopes: ['delivery_notes:issue'] })).toMatchObject({
    deliveries: true, writeDelivery: false, issueDelivery: false, dispatchDelivery: true, prepareBilling: false, invoices: false,
  });
  expect(rightsFor({ role: 'member', scopes: ['delivery_notes:issue', 'customers:read'] })).toMatchObject({
    issueDelivery: true, prepareDelivery: false, draft: false, send: false,
  });
  expect(rightsFor({ role: 'member', scopes: ['delivery_notes:write', 'customers:read', 'invoices:write'] })).toMatchObject({
    issueDelivery: false, prepareDelivery: true, readBilling: true, prepareBilling: true, issue: false, send: false,
  });
});

it('binds the company, mode, state, original terms and 8-place quantities', async () => {
  const row = await fixture();
  expect(await inspectNote(row, ctx, id)).toEqual(row);
  expect(canBill(row)).toBe(true);
  expect(pdfName(row)).toBe('TEST-OF-DDT-2026-000001-v3.pdf');
  const full = await fixture({ quantities: [{ ...units, remaining: '0.00', committed: units.quantity }] });
  expect(canBill(await inspectNote(full, ctx))).toBe(false);
  for (const modified of [
    { ...row, company: 'other' }, { ...row, livemode: true }, { ...row, version: 4 }, { ...row, next_number: number },
    await fixture({ buyer: { name: 'Other' } }), await fixture({ dispatch: null }), await fixture({ status: 'issued' }),
    await fixture({ quantities: [{ ...units, remaining: '1.12345678' }] }), await fixture({ number: 'OF-DDT-2027-000001' }),
  ]) await expect(inspectNote(modified, ctx)).rejects.toThrow();
  const draft = { ...await fixture({ status: 'draft', number: null, issuance: null, dispatch: null,
    quantities: [{ ...units, committed: '0.00', remaining: units.quantity }] }), next_number: number };
  await inspectNote(draft, ctx);
  const next = { ...draft, next_number: 'OF-DDT-2026-000002' };
  expect(changed(draft, next)).toBe(false);
  expect(changed(draft, next, true)).toBe(true);
});

it('rejects repeated pages, header mix-ups and apparent matches that violate the active filters', async () => {
  const row = await fixture();
  const data = { object: 'list', has_more: true, next_cursor: 'two', data: [
    { ...row, date, customer: 'cus_1', customer_name: 'Buyer', available: true },
  ] } as Register;
  expect(inspectRegister(data, ctx, { month: '2026-12', available: 'true', customer: 'cus_1' })).toEqual(data);
  for (const filters of [{ month: '2026-11' }, { customer: 'cus_2' }, { reference: 'R-89' }, { number: 'OF-DDT-2026-000002' }]) {
    expect(() => inspectRegister(data, ctx, filters)).toThrow();
  }
  expect(() => inspectRegister(data, ctx, {}, 'two')).toThrow();
  expect(() => inspectRegister({ ...data, data: [...data.data, ...data.data] }, ctx, {})).toThrow();
});

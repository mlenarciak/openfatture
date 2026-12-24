import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initial, prepare, product, sameBuyer, scheduled, type Form } from '../src/features/invoices/delivery-form';
import { typed } from '../src/features/invoices/money';
import type { Note } from '../src/features/invoices/delivery-model';

const address = { street: 'Via delle Prove', city: 'Milano', postal_code: '20100', province: 'MI', country: 'IT' as const };
const customer = { id: 'cus_1', name: 'Client', vat_number: '01234567897', address };
function form(): Form {
  const item = { ...product('it'), description: 'Merce', unit_price: typed('0,12345678', 'it', 'price'), vat_rate: '22.00' as const };
  return { ...initial('it'), customer, lines: [item], reference: 'R-1', appearance: 'Cartone', destination: address };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-26T23:15:00Z'));
});
afterEach(() => { vi.useRealTimers(); });

it('constructs the exact draft without numbering, staff details, hidden carriers or empty optional fields', () => {
  const entry = form();
  expect(prepare(entry)).toEqual({
    reference: 'R-1', details: {
      date: '2026-03-27', customer: customer.id,
      lines: [{ description: 'Merce', quantity: '1.00', unit_price: '0.12345678', vat_rate: '22.00', unit: 'PZ' }],
      shipping: { destination: address, packages: 1, cause: 'sale', transport_by: 'seller', appearance: 'Cartone' },
    },
  });
  const carrier = { name: 'Trasporti', vat_number: '01234567897', address };
  expect(prepare({ ...entry, carrier, transport_by: 'carrier' })?.details.shipping.carrier).toEqual(carrier);
  expect(prepare({ ...entry, carrier, transport_by: 'buyer' })?.details.shipping).not.toHaveProperty('carrier');
  expect(sameBuyer(customer, { ...customer, address: { ...address, city: 'Rho' } })).toBe(false);
  expect(sameBuyer(customer, { ...customer, name: 'New' })).toBe(false);
});

it('refuses partial carriers, missing VAT choices, unbillable items, ambiguous quantity, old dates and invalid addresses', () => {
  const entry = form();
  for (const change of [{ transport_by: 'carrier' }, { customer: undefined }, { date: '2026-03-26' }, { packages: '0' },
    { packages: '1234567' }, { packages: '3.2' }, { reference: 'buyer@example.invalid' }, { lines: [] },
    { lines: Array(51).fill(entry.lines[0]) }, { destination: { ...address, postal_code: '1' } },
    { weight: typed('0', 'it', 'quantity') }] as Partial<Form>[]) expect(prepare({ ...entry, ...change })).toBeUndefined();
  for (const change of [{ vat_rate: '' as const }, { description: ' ' }, { unit: '' }, { item_code: 'Q A' },
    { quantity: typed('1.500', 'it', 'quantity') }, { unit_price: typed('0', 'it', 'price') }]) {
    expect(prepare({ ...entry, lines: [{ ...entry.lines[0]!, ...change }] })).toBeUndefined();
  }
});

it('checks Europe/Rome gaps, repeats and the scheduled day and round-trips the exact API time', () => {
  const entry = form();
  expect(prepare({ ...entry, time: '00:13' })).toBeUndefined();
  expect(prepare({ ...entry, date: '2026-03-29', time: '02:30' })).toBeUndefined();
  expect(prepare({ ...entry, date: '2026-10-25', time: '02:30' })).toBeUndefined();
  expect(prepare({ ...entry, date: '2026-03-29', time: '03:30' })?.details.shipping.starts_at).toBe('2026-03-29T01:30:00.000Z');
  const current = prepare({ ...entry, date: '2026-03-29', time: '03:31' })!;
  const starts_at = '2026-03-29T03:31:47.444+02:00';
  current.details.shipping.starts_at = starts_at;
  const row = { ...current, status: 'draft', buyer: customer } as unknown as Note;
  const saved = initial('en', row);
  expect(prepare(saved, row)?.details.shipping.starts_at).toBe(starts_at);
  expect(scheduled({ date: saved.date, time: '03:32' }, row)).toBe('2026-03-29T01:32:00.000Z');
  expect(prepare({ ...saved, reference: 'R-2' }, row)).toBeUndefined();
  expect(prepare(saved, { ...row, status: 'issued' })).toBeUndefined();
});

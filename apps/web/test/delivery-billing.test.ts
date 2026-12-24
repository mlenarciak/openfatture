import { expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { typed } from '../src/features/invoices/money';
import type { Invoice } from '../src/features/invoices/model';
import type { Note } from '../src/features/invoices/delivery-model';
import {
  compatible, inspectHistory, inspectLink, inspectPreview, inspectReservation, pick, quantityError, remaining, selection,
  type History, type Preview, type Reservation,
} from '../src/features/invoices/delivery-billing-model';

const ref = 'BILL-12';
const id = '01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const scope = { company: 'cmp_' + id, live: false };
const actor = { type: 'user', id: 'alice' };
function note() {
  return {
    object: 'delivery_note', id: 'ddt_' + id, company: scope.company, livemode: false, number: 'OF-DDT-2026-000001',
    details: { customer: 'cus_' + id, date: '2026-12-07', lines: [{ description: 'Merce', quantity: '10.00', unit_price: '1.50', unit: 'PZ', vat_rate: '22.00' }] },
    status: 'dispatched', dispatch: { evidence_sha256: 'c'.repeat(64), actor }, state_sha256: 'a'.repeat(64), version: 3,
    terms_sha256: 'b'.repeat(64), issuer: { identity: { vat_number: '05854431995' } }, buyer: { vat_number: '01234567897' },
    quantities: [{ line: 1, remaining: '6.00', committed: '4.00', quantity: '10.00' }],
  } as unknown as Note;
}

it('limits a selection by month, buyer, availability, company, exact cents and individual quantities', () => {
  const first = note();
  const next = { ...note(), id: first.id.slice(0, -1) + 'F', number: 'OF-DDT-2026-000002' };
  const entry = pick(first, 'it');
  const pages = [entry, pick(next, 'it')];
  expect(compatible(first, next)).toBe(true);
  for (const change of [{ company: 'other' }, { livemode: true }, { details: { ...next.details, customer: 'other' } },
    { details: { ...next.details, date: '2026-11-30' } }, { status: 'issued' }]) {
    expect(compatible(first, { ...next, ...change } as Note)).toBe(false);
  }
  expect(selection([entry, entry], ref)).toBeUndefined();
  expect(selection(pages, 'R / 1')).toBeUndefined();
  expect(selection(pages, ref)?.notes).toHaveLength(2);
  const line = entry.lines[0]!;
  line.amount = typed('4,00', 'it', 'quantity');
  expect(remaining(entry, 0)).toBe('2.00');
  line.amount = typed('6,00000001', 'it', 'quantity');
  expect(quantityError(entry, 0)).toBe('deferred.badQuantity');
  line.amount = typed('0,01', 'it', 'quantity');
  expect(quantityError(entry, 0)).toBe('deferred.split');
  line.include = false;
  expect(remaining(entry, 0)).toBe('6.00');
  expect(selection(pages, ref)).toBeUndefined();
});

async function preview() {
  const row = note();
  const entry = pick(row, 'it');
  entry.lines[0]!.amount = typed('4', 'it', 'quantity');
  const plan = selection([entry], ref)!;
  const allocation = {
    ...plan.notes[0], dispatch_sha256: await checksum(row.dispatch), number: row.number, date: row.details.date,
    terms_sha256: row.terms_sha256, lines: [{ line: 1, quantity: '4.00', invoice_line: 1, remaining_after: '2.00' }],
  };
  const terms = {
    reference: ref, company: scope.company, livemode: false, customer: row.details.customer, profile_version: 1, customer_version: 1,
    date: row.details.date, notes: [allocation], draft_review_hash: 'e'.repeat(64), document_total: '7.32',
  };
  const review_sha256 = await checksum(terms);
  const document = {
    type: 'invoice', document_type: 'TD24', date: terms.date, date_source: 'input', tax_regime: 'RF01', customer: terms.customer,
    customer_details: { type: 'it_business', vat_number: row.buyer.vat_number }, review_hash: terms.draft_review_hash,
    totals: { document_total: terms.document_total }, lines: [{ ...row.details.lines[0], quantity: '4.00', vat: { rate: '22.00' } }],
    references: { delivery_notes: [{ number: row.number, date: terms.date, lines: [1] }] },
  };
  const value = { object: 'delivery_billing_preview', ...terms, review_sha256, document } as unknown as Preview;
  const saved = { object: 'delivery_billing', ...terms, review_sha256, actor, release: null,
    status: 'committed', invoice: 'inv_' + id, id: 'dbi_' + id, created: '2026-12-07T10:00:00Z' } as unknown as Reservation;
  return { row, value, saved, plan, entry };
}

it('binds displayed lines, reservations, source hashes and inferred date to the exact selection', async () => {
  const { row, value, saved, entry, plan } = await preview();
  const check = (v: Preview) => inspectPreview(v, plan, [entry], scope);
  expect(await check(value)).toEqual(value);
  for (const patch of [{ date: '2026-12-08' }, { references: {} }, { review_hash: 'b'.repeat(64) },
    { lines: [{ ...value.document.lines[0], quantity: '6.00' }] }, { customer: 'other' }, { totals: { document_total: '9.00' } }]) {
    await expect(check({ ...value, document: { ...value.document, ...patch } } as Preview)).rejects.toThrow();
  }
  await expect(check({ ...value, document_total: '9.00' })).rejects.toThrow();
  entry.lines[0]!.amount = typed('5', 'it', 'quantity');
  await expect(check(value)).rejects.toThrow();
  expect(await inspectReservation(saved, scope, row)).toEqual(saved);
  await expect(inspectReservation(saved, { ...scope, live: true }, row)).rejects.toThrow();
});

it('does not present a stale or unrelated booking as a current invoice', async () => {
  const { row, saved } = await preview();
  const list: History = { object: 'list', data: [saved], has_more: true, next_cursor: 'two' };
  expect(await inspectHistory(list, scope, row)).toEqual(list);
  await expect(inspectHistory(list, scope, row, 'two')).rejects.toThrow();
  await expect(inspectHistory(list, scope, { ...row, terms_sha256: 'd'.repeat(64) })).rejects.toThrow();
  await expect(inspectReservation({ ...saved, status: 'released' }, scope, row)).rejects.toThrow();
  await expect(inspectReservation({ ...saved, invoice: '../other' }, scope, row)).rejects.toThrow();
});

it('links only the matching reservation in the current company, mode and invoice state', async () => {
  const { saved, value } = await preview();
  const document = { ...value.document, id: saved.invoice, livemode: false, status: 'draft',
    customer_tax_ids: { vat: { country: 'IT', id: '01234567897' } },
    origin_deliveries: { id: saved.id, review_sha256: saved.review_sha256, draft_review_hash: saved.draft_review_hash },
  } as unknown as Invoice;
  expect(await inspectLink(saved, scope, document)).toEqual(saved);
  const released = { ...saved, status: 'released', release: { reason: 'invoice_voided', actor, at: saved.created } } as Reservation;
  await expect(inspectLink(released, scope, document)).rejects.toThrow();
  expect(await inspectLink(released, scope, { ...document, status: 'voided' })).toEqual(released);
  await expect(inspectLink(saved, { ...scope, company: 'other' }, document)).rejects.toThrow();
  for (const patch of [{ id: 'inv_2' }, { livemode: true }, { customer: 'cus_3' }, { origin_deliveries: undefined },
    { references: {} }, { lines: [{ ...document.lines[0]!, quantity: '5.00' }] }]) {
    await expect(inspectLink(saved, scope, { ...document, ...patch })).rejects.toThrow();
  }
});

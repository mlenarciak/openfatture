import { expect, it } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { EXAMPLE_INPUT } from '../src/v1/invoice-schemas.js';
import { digestOf } from '../src/v1/commercial.js';
import { sales } from './support/books.js';
import { NOW } from './support/companies.js';
import { booksWithDDT, forNote, path, proposal, reviewPath, take, type Reservation } from './support/delivery-billing.js';
import { product } from './support/delivery-notes.js';

async function race(kv?: KeyValueStore) {
  const t = await booksWithDDT(kv);
  const a = await t.ready('ABC', { lines: [product(), product('Penna', '10', '0.50')] });
  t.advance(1);
  const b = await t.ready('DEF', { date: '2026-12-08', lines: [product('Album', '10', '2.00')] });
  const first = take(a);
  first.lines[0]!.quantity = '4';
  const { preview, body } = await t.review(proposal('RUN-1', first, take(b)));
  const { document, object, review_sha256, ...facts } = preview;
  expect(object).toBe('delivery_billing_preview');
  expect(review_sha256).toBe(digestOf(facts));
  expect(remaining(preview.notes[0]!.lines)).toEqual(['6.00', '0.00']);
  expect(document).toMatchObject({ customer: t.buyer, document_type: 'TD24', date: '2026-12-08',
    totals: { document_total: '37.82' }, references: { delivery_notes: [
      { number: a.number, date: a.details.date, lines: [1, 2] }, { number: b.number, date: b.details.date, lines: [3] },
    ] } });
  expect(await t.current(a)).toEqual(a);
  expect((await t.get(sales)).json().data).toEqual([]);
  const rival = await t.review(proposal('RIVAL', take(b)));
  const pair = await Promise.all([t.post(path, body), t.post(path, body)]);
  expect(pair.map(r => r.statusCode).sort(), pair.map(r => r.body).join()).toEqual([200, 201]);
  const entry: Reservation = pair[0]!.json();
  expect(pair[1]!.json()).toEqual(entry);
  expect(entry).toMatchObject({ ...facts, review_sha256, status: 'committed', release: null });
  expect(pair.find(r => r.statusCode === 201)!.headers.location).toBe(path + '/' + entry.id);
  expect((await t.post(path, rival.body)).statusCode).toBe(409);
  expect((await t.get(path + '/' + entry.id)).json()).toEqual(entry);
  expect((await t.get(forNote(a))).json().data).toEqual([entry]);
  expect((await t.get(forNote(b))).json().data).toEqual([entry]);
  const outstanding = await t.current(a);
  expect(outstanding.quantities.map(q => q.remaining)).toEqual(['6.00', '0.00']);
  expect((await t.current(b)).quantities[0]!.remaining).toBe('0.00');
  const bill = t.doc(entry.invoice);
  const stored = (await t.get(bill)).json();
  const origin = { id: entry.id, review_sha256, draft_review_hash: document.review_hash };
  expect(stored).toMatchObject({ origin_deliveries: origin, document_type: 'TD24', date: document.date, status: 'draft',
    number: null, references: document.references, review_hash: document.review_hash });
  expect((await t.get(sales)).json().data).toMatchObject([{ id: entry.invoice, origin_deliveries: origin }]);
  expect(t.queue).toHaveLength(0);
  const second = await t.bill(proposal('RUN-2', take(outstanding)));
  expect((await t.current(a)).quantities[0]!.remaining).toBe('0.00');
  expect((await t.remove(entry)).statusCode).toBe(200);
  expect((await t.current(a)).quantities.map(q => q.remaining)).toEqual(['4.00', '10.00']);
  expect((await t.current(b)).quantities[0]!.remaining).toBe('10.00');
  expect((await t.post(path, body)).json()).toMatchObject({ id: entry.id, invoice: entry.invoice,
    status: 'released', release: { reason: 'draft_deleted' } });
  expect((await t.post(path, { ...body, review_sha256: 'a'.repeat(64) })).statusCode).toBe(409);
  expect((await t.remove(entry)).statusCode).toBe(404);
  expect((await t.get(sales)).json().data).toMatchObject([{ id: second.invoice }]);
  expect((await t.remove(second)).statusCode).toBe(200);
  expect((await t.current(a)).quantities).toEqual(a.quantities);

  const same = await t.current(a);
  const [lhs, rhs] = await Promise.all(['A', 'B'].map(ref => t.review(proposal(ref, take(same)))));
  const competing = await Promise.all([t.post(path, lhs!.body), t.post(path, rhs!.body)]);
  expect(competing.map(r => r.statusCode).sort(), competing.map(r => r.body).join()).toEqual([201, 409]);
  expect((await t.get(sales)).json().data).toHaveLength(1);
  expect((await t.current(a)).quantities.map(q => q.remaining)).toEqual(['0.00', '0.00']);
}
const remaining = (lines: { remaining_after: string }[]) => lines.map(row => row.remaining_after);

it('consolidates two notes with partial allocation, replay and release independent of a second sale', () => race());
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(endpoint)('fences concurrent partial and competing reservations in DynamoDB', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await race(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('carries DDT references into the numbered XML, preserves them through reopening and releases only on a valid void', async () => {
  const t = await booksWithDDT();
  const a = await t.ready('TRANSPORT-1');
  const b = await t.ready('TRANSPORT-2');
  const entry = await t.bill(proposal('INVOICE-1', take(a), take(b)));
  const doc = t.doc(entry.invoice);
  const original = (await t.get(doc)).json();
  for (const payload of [
    { lines: original.lines.map((line: object) => ({ ...line, quantity: '5' })) },
    { date: '2026-12-06' }, { references: null }, { document_type: 'TD01', references: null },
    { references: { delivery_notes: original.references.delivery_notes.map((row: object) => ({ ...row, number: 'X-7' })) } },
  ]) expect([409, 422]).toContain((await t.patch(entry, payload)).statusCode);
  const revision = await t.patch(entry, { notes: ['Conferma'], payment: { method: 'MP01' }, origin_deliveries: null });
  expect(revision.statusCode, revision.body).toBe(200);
  expect(revision.json().origin_deliveries).toEqual(original.origin_deliveries);
  const finalized = await t.post(doc + '/finalize', { expected_review_hash: revision.json().review_hash });
  expect(finalized.statusCode, finalized.body).toBe(200);
  const file = await t.get(doc + '/xml?redirect=false');
  expect(file.statusCode, file.body).toBe(200);
  expect(file.body).toContain('<TipoDocumento>TD24</TipoDocumento>');
  expect(file.body).toContain('<NumeroDDT>' + a.number + '</NumeroDDT>');
  expect(file.body).toContain('<NumeroDDT>' + b.number + '</NumeroDDT>');
  expect(file.body).toContain('<RiferimentoNumeroLinea>2</RiferimentoNumeroLinea>');
  expect((await t.post(doc + '/reopen', {})).statusCode).toBe(200);
  expect((await t.current(a)).quantities[0]!.remaining).toBe('0.00');
  expect((await t.remove(entry)).statusCode).toBe(409);
  const voided = await t.call({ method: 'POST', url: doc + '/void', headers: t.as() });
  expect(voided.statusCode, voided.body).toBe(200);
  expect((await t.current(a)).quantities).toEqual(a.quantities);
  expect((await t.current(b)).quantities).toEqual(b.quantities);
  expect((await t.get(path + '/' + entry.id)).json()).toMatchObject({ status: 'released', release: { reason: 'invoice_voided' } });
});

it('does not release on a rejection, a reopened correction or successful delivery', async () => {
  const t = await booksWithDDT();
  const note = await t.ready('SHIP-1');
  const booking = await t.bill(proposal('RUN-1', take(note)));
  const rejected = await t.deliver(booking.invoice, { test_scenario: { outcome: 'NS', errors: ['00423'] } });
  expect(rejected.status).toBe('rejected');
  const doc = t.doc(booking.invoice);
  const reopened = await t.post(doc + '/reopen', { reason: 'sdi_rejected' });
  expect(reopened.statusCode, reopened.body).toBe(200);
  expect((await t.call({ url: doc + '/void', headers: t.as(), method: 'POST' })).statusCode).toBe(409);
  expect((await t.patch(booking, { notes: ['Correzione'] })).statusCode).toBe(200);
  const after = await t.current(note);
  expect(after.quantities[0]!.remaining).toBe('0.00');
  expect((await t.post(reviewPath, proposal('REPEAT', take(after, '1')))).statusCode).toBe(409);
  const result = await t.deliver(booking.invoice, { test_scenario: { outcome: 'RC' } });
  expect(result).toMatchObject({ status: 'delivered', number: rejected.number, origin_deliveries: { id: booking.id } });
  expect((await t.current(note)).quantities).toEqual(after.quantities);
  expect((await t.get(forNote(note))).json().data).toEqual([booking]);
});

it('refuses inconsistent quantities and partial rounding that would inflate the price by a cent', async () => {
  const t = await booksWithDDT();
  const note = await t.ready('PRICE-1', { lines: [product('P', '3', '0.015')] });
  const billed = async (quantity: string) => t.post(reviewPath, proposal('MICRO', take(note, quantity)));
  expect((await billed('1')).json().errors[0].code).toBe('delivery_billing.split');
  expect((await billed('0')).statusCode).toBe(422);
  expect((await billed('3.00000001')).statusCode).toBe(409);
  const work = take(note);
  for (const selection of [[work, work], [{ ...work, lines: [...work.lines, ...work.lines] }], [take(note, '1', 2)]]) {
    expect((await t.post(reviewPath, proposal('INVALID', ...selection))).statusCode).toBe(422);
  }
  const exact = await t.bill(proposal('MICRO-1', take(note, '2')));
  expect(exact.document_total).toBe('0.04');
  const left = await t.current(note);
  const rounded = await t.bill(proposal('MICRO-2', take(left)));
  expect(rounded.document_total).toBe('0.02');
  const small = await t.ready('PRICE-2', { lines: [product('P', '1.0001', '1.00')] });
  expect((await t.post(reviewPath, proposal('BAD', take(small, '1')))).statusCode).toBe(422);
  const fractional = await t.ready('PRICE-3', { lines: [product('P', '2.12345678', '1.00')] });
  const first = await t.bill(proposal('MICRO-3', take(fractional, '0.01')));
  expect(first.notes[0]!.lines[0]!.remaining_after).toBe('2.11345678');
  await t.remove(first);
  expect((await t.current(fractional)).quantities).toEqual(fractional.quantities);
});

it('blocks missing departures, mismatched buyers, calendar months, changed versions and altered totals', async () => {
  const t = await booksWithDDT();
  const one = await t.register('FIRST');
  const secondBuyer = await t.post('/v1/customers', { ...EXAMPLE_INPUT.customer, vat_number: createSyntheticIdentifiers(614).partitaIva() });
  expect(secondBuyer.statusCode).toBe(201);
  const two = await t.ready('OTHER', { customer: secondBuyer.json().id });
  // Another order has consumed the proposed number since this draft was opened.
  const number = await t.number(await t.current(one));
  for (const pending of [one, number]) expect((await t.post(reviewPath, proposal('LATE', take(pending)))).statusCode).toBe(409);
  const shipped = await t.dispatch(number);
  expect((await t.post(reviewPath, proposal('MIX', take(shipped), take(two)))).statusCode).toBe(422);
  const select = proposal('SOLO', take(shipped));
  const { body } = await t.review(select);
  for (const edit of [{ reference: 'OTHER' }, { review_sha256: '0'.repeat(64) }, { payment: { method: 'MP01' } },
    { expected_total: '0.10' }, { notes: [take(shipped, '4')] }]) expect((await t.post(path, { ...body, ...edit })).statusCode).toBe(409);
  expect((await t.post(path, { ...body, documents_checked: false })).statusCode).toBe(422);
  expect((await t.post(path, { ...body, send: true })).statusCode).toBe(422);
  expect((await t.call({ method: 'PATCH', url: '/v1/customers/' + t.buyer, headers: t.as(), payload: { name: 'Nuova ragione sociale' } })).statusCode).toBe(200);
  expect((await t.post(path, body)).statusCode).toBe(409);
  const newPreview = await t.review(select);
  expect(newPreview.preview.customer_version).toBe(2);
  expect(newPreview.preview.document.customer_details).toMatchObject({ name: 'Nuova ragione sociale' });
  t.advance(25);
  const next = await t.ready('OTHER-MONTH', { date: '2027-01-01' });
  expect((await t.post(reviewPath, proposal('MIX', take(shipped), take(next)))).statusCode).toBe(422);
  expect(await t.current(shipped)).toEqual(shipped);
  expect((await t.get(sales)).json().data).toEqual([]);
});

it('enforces combined scope, saved buyer, original company, actor and mode on reservations and releases', async () => {
  const t = await booksWithDDT();
  const note = await t.ready('GRANTS');
  const view = t.keyFor('delivery_notes:read', 'invoices:read');
  const preview = t.keyFor('delivery_notes:read', 'invoices:read', 'customers:read');
  const write = t.keyFor('delivery_notes:write', 'invoices:write', 'customers:read');
  const data = proposal('ACCESS', take(note));
  const { body } = await t.review(data, preview);
  expect((await t.post(reviewPath, data, view)).statusCode).toBe(403);
  for (const key of [preview, t.keyFor('invoices:write', 'customers:read'), t.keyFor('invoices:write', 'delivery_notes:write'),
    t.keyFor('delivery_notes:write', 'customers:read')]) expect((await t.post(path, body, key)).statusCode).toBe(403);
  const reservation = await t.post(path, body, write);
  expect(reservation.statusCode, reservation.body).toBe(201);
  const saved: Reservation = reservation.json();
  expect((await t.post(path, body)).statusCode).toBe(409);
  const read = path + '/' + saved.id;
  expect((await t.get(read, view)).json()).toEqual(saved);
  const other = await t.create('owner');
  for (const endpoint of [read, forNote(note)]) {
    for (const key of [t.keyFor('delivery_notes:read'), t.keyFor('invoices:read')]) expect((await t.get(endpoint, key)).statusCode).toBe(403);
    for (const key of [t.as('owner', 'test', other.id), t.as('owner', 'live'), t.as('unknown')]) expect((await t.get(endpoint, key)).statusCode).toBe(404);
  }
  expect((await t.remove(saved, t.keyFor('invoices:write'))).statusCode).toBe(403);
  expect((await t.current(note)).quantities[0]!.remaining).toBe('0.00');
  expect((await t.remove(saved, write)).statusCode).toBe(200);
  expect((await t.current(note)).quantities).toEqual(note.quantities);
  await t.bill(proposal('NEW', take(await t.current(note))));
  const page = await t.get(forNote(note) + '?limit=1');
  expect(page.json().has_more).toBe(true);
  expect(page.headers.link).toContain('rel="next"');
  const cursor = encodeURIComponent(page.json().next_cursor);
  expect((await t.get(forNote(note) + '?limit=1&cursor=' + cursor)).json().has_more).toBe(false);
  expect((await t.get(forNote(note) + '?limit=11')).statusCode).toBe(400);
});

it('supports 20 shipments and 200 rows in one draft, rejecting larger selections before any reservation', async () => {
  const t = await booksWithDDT();
  const notes = [];
  for (let i = 0; i < 20; i++) {
    const lines = Array.from({ length: 10 }, (_, j) => product('Riga ' + j));
    notes.push(await t.ready('MAX-' + i, { lines }));
  }
  const input = proposal('MANY', ...notes.map(note => take(note)));
  const excess = [...input.notes];
  excess[0] = { ...excess[0]!, lines: [...excess[0]!.lines, { line: 11, quantity: '1' }] };
  expect((await t.post(reviewPath, { ...input, notes: excess })).json().errors[0].code).toBe('delivery_billing.rows');
  expect((await t.post(reviewPath, { ...input, notes: [...input.notes, input.notes[0]] })).statusCode).toBe(422);
  const booking = await t.bill(input);
  expect(booking.notes).toHaveLength(20);
  expect(booking.notes[19]!.lines[9]!.invoice_line).toBe(200);
  expect((await t.current(notes[19]!)).quantities.every(row => row.remaining === '0.00')).toBe(true);
  expect((await t.remove(booking)).statusCode).toBe(200);
  for (const note of notes) expect((await t.current(note)).quantities).toEqual(note.quantities);
});

it('requires a new review after a directory change and cannot release through invoice-only void', async () => {
  const t = await booksWithDDT();
  const source = await t.ready('REVIEW-1');
  const booking = await t.bill(proposal('RUN-1', take(source)));
  const doc = t.doc(booking.invoice);
  const changed = await t.call({ method: 'PATCH', url: '/v1/customers/' + t.buyer, headers: t.as(), payload: { name: 'Cliente aggiornato' } });
  expect(changed.statusCode, changed.body).toBe(200);
  const refused = await t.post(doc + '/finalize', {});
  expect(refused.statusCode, refused.body).toBe(422);
  expect(refused.json().errors[0].code).toBe('invoice.review_changed');
  const refresh = await t.patch(booking, { notes: ['Verifica anagrafica'] });
  expect(refresh.statusCode, refresh.body).toBe(200);
  const issued = await t.post(doc + '/finalize', { expected_review_hash: refresh.json().review_hash });
  expect(issued.statusCode, issued.body).toBe(200);
  const blocked = await t.call({ method: 'POST', url: doc + '/void', headers: t.keyFor('invoices:issue') });
  expect(blocked.statusCode, blocked.body).toBe(403);
  expect((await t.current(source)).quantities[0]!.remaining).toBe('0.00');
  const release = await t.call({ method: 'POST', url: doc + '/void', headers: t.keyFor('invoices:issue', 'delivery_notes:write') });
  expect(release.statusCode, release.body).toBe(200);
  expect((await t.current(source)).quantities).toEqual(source.quantities);
});

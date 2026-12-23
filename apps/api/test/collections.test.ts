import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryKV, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { books, line, open, payment, purchasePath, saleInput } from './support/books.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
const local = (): KeyValueStore => new DynamoKV({ table: ledger!.table, client: ledger!.client });

for (const dynamo of endpoint ? [false, true] : [false]) describe(dynamo ? 'collections on DynamoDB Local' : 'collections in memory', () => {
  it('settles one issued sale with a partial payment and an issued credit. A pending credit blocks stale payments and reminders', async () => {
    const t = await books(dynamo ? local() : new MemoryKV());
    const sale = await t.issue();
    const id = sale.id;
    const doc = t.doc(id);
    const cash = doc + '/payments';
    expect((await t.balance(id))).toMatchObject({ remaining: '122.00', payable: '122.00', credited: '0.00', status: 'unpaid', reminder_eligible: false });
    t.advance(4);
    const initial = await t.balance(id);
    expect(initial).toMatchObject({ overdue_days: 1, reminder_eligible: true });
    const input = payment('receipt-1', '61.00', initial.balance_token);
    const paid = await t.post(cash, input);
    expect(paid.statusCode, paid.body).toBe(201);
    const after = await t.balance(id);
    expect(after).toMatchObject({ version: 1, paid: '61.00', remaining: '61.00', status: 'partial' });
    expect((await t.post(cash, { ...input, amount: '60.99' })).statusCode).toBe(409);
    const note = await t.post(doc + '/credit_note', { lines: [line('50.00')], origin_lines: [1] });
    expect(note.statusCode, note.body).toBe(201);
    const credit = note.json();
    expect(credit.origin_lines).toEqual([1]);
    expect((await t.post(t.doc(credit.id) + '/finalize', {})).statusCode).toBe(200);
    const pending = await t.balance(id);
    expect(pending).toMatchObject({ credit_review: true, credited: '0.00', reminder_eligible: false, credits: [{ applied: false }] });
    for (const token of [after.balance_token, pending.balance_token]) {
      expect((await t.post(cash, payment('receipt-2', '1.00', token))).statusCode).toBe(409);
    }
    await t.deliver(credit.id, { finalize: false });
    const settled = await t.balance(id);
    expect(settled).toMatchObject({ version: 1, status: 'settled', credited: '61.00', paid: '61.00', remaining: '0.00',
      reminder_eligible: false, overdue_days: 0, credit_review: false, credits: [{ id: credit.id, applied: true, origin_lines: [1] }] });
    expect((await t.get(open + '?state=settled')).json().data).toHaveLength(1);
    expect((await t.get(open)).json().data).toHaveLength(0);
    expect((await t.get(open + '/' + credit.id)).statusCode).toBe(404);
    const recovered = await t.post(cash, input);
    expect(recovered.statusCode).toBe(200);
    expect(recovered.json()).toEqual(paid.json());
    expect((await t.get(doc)).json()).toEqual(sale);
    expect(t.queue).toHaveLength(0);
  }, 30000);

  it('commits exactly one simultaneous allocation, retries safely, reverses once and refuses overpayments', async () => {
    const t = await books(dynamo ? local() : new MemoryKV());
    const sale = await t.issue();
    const cash = t.doc(sale.id) + '/payments';
    const token = (await t.balance(sale.id)).balance_token;
    const pair = await Promise.all(['r1', 'r2'].map(ref => t.post(cash, payment(ref, '80.01', token))));
    expect(pair.map(r => r.statusCode).sort()).toEqual([201, 409]);
    const entry = pair.find(row => row.statusCode === 201)!.json();
    const fresh = (await t.balance(sale.id)).balance_token;
    expect((await t.post(cash, payment('big', '42.00', fresh))).statusCode).toBe(409);
    expect((await t.post(cash, payment('future', '10.00', fresh, '2026-12-08'))).statusCode).toBe(409);
    const second = payment('r3', '41.99', fresh);
    const repeats = await Promise.all([t.post(cash, second), t.post(cash, second)]);
    expect(repeats.map(row => row.statusCode).sort()).toEqual([200, 201]);
    expect(repeats[0]!.json()).toEqual(repeats[1]!.json());
    const revoke = { action: 'reverse', reverses: entry.id, reference: 'return', reason: 'returned',
      date: '2026-12-07', balance_token: (await t.balance(sale.id)).balance_token };
    const reversed = await t.post(cash, revoke);
    expect(reversed.statusCode, reversed.body).toBe(201);
    expect(reversed.json()).toMatchObject({ amount: '80.01', action: 'reverse', reverses: entry.id, balance_after: '80.01' });
    expect((await t.post(cash, revoke)).json()).toEqual(reversed.json());
    const after = await t.balance(sale.id);
    for (const reverses of [entry.id, reversed.json().id]) {
      expect((await t.post(cash, { ...revoke, reverses, reference: 'duplicate', balance_token: after.balance_token })).statusCode).toBe(409);
    }
    const list = await t.get(cash + '?limit=2');
    expect(list.json().data.map((row: { version: number }) => row.version)).toEqual([3, 2]);
    expect(list.headers.link).toContain('cursor');
    expect((await t.get(cash + '?cursor=' + encodeURIComponent(list.json().next_cursor))).json().data[0]).toMatchObject({ id: entry.id, reversed_by: reversed.json().id });
    expect(await t.balance(sale.id)).toMatchObject({ paid: '41.99', remaining: '80.01', status: 'partial', version: 3 });
  }, 30000);
});

it('tracks an approved purchase separately from incoming documents, with an explicit combined grant', async () => {
  const t = await books();
  const purchase = await t.incoming('123');
  const held = await t.incoming('124', 'missing', false);
  const path = purchasePath + '/' + purchase.id + '/payments';
  const items = open + '?side=payable';
  const read = t.keyFor('collections:read', 'received_invoices:read');
  const write = t.keyFor('collections:write', 'received_invoices:read');
  const wrong = t.keyFor('collections:write', 'invoices:read');
  const response = await t.get(items, read);
  expect(response.json().data).toMatchObject([{ id: purchase.id, side: 'payable', remaining: '122.00', reminder_eligible: false }]);
  const input = payment('supplier-1', '120.00', response.json().data[0].balance_token);
  for (const headers of [t.keyFor('collections:write'), t.keyFor('received_invoices:read'), wrong, t.keyFor()]) {
    expect((await t.get(items, headers)).statusCode).toBe(403);
    expect((await t.get(path, headers)).statusCode).toBe(403);
    expect((await t.post(path, input, headers)).statusCode).toBe(403);
  }
  expect((await t.post(path, input, read)).statusCode).toBe(403);
  const paid = await t.post(path, input, write);
  expect(paid.statusCode, paid.body).toBe(201);
  const activity = async (...rights: string[]) => (await t.get('/v1/events?type=payable.updated', t.keyFor('events:read', ...rights)));
  expect((await activity('received_invoices:read')).statusCode).toBe(403);
  expect((await activity('collections:read')).statusCode).toBe(403);
  expect((await activity('received_invoices:read', 'collections:read')).json().data[0].data).toEqual({ id: purchase.id, version: 1 });
  const replay = await t.post(path, input, write);
  expect(replay.statusCode).toBe(200);
  expect(replay.json()).toEqual(paid.json());
  expect((await t.get(path, read)).json().data).toMatchObject([{ amount: '120.00', side: 'payable' }]);
  expect((await t.get(purchasePath + '/' + purchase.id)).json()).toEqual(purchase);
  expect((await t.get('/v1/received_invoices/' + held.id)).json().issues).toContain('missing_metadata');
  expect((await t.balance(purchase.id)).remaining).toBe('2.00');
  const sale = await t.issue();
  const current = await t.balance(sale.id);
  const record = payment('supplier-1', '1.00', current.balance_token);
  const receipt = t.doc(sale.id) + '/payments';
  expect((await t.post(receipt, record)).statusCode).toBe(409);
  expect((await t.post(receipt, { action: 'reverse', reason: 'wrong_document', date: input.date,
    reference: 'cross', reverses: paid.json().id, balance_token: current.balance_token })).statusCode).toBe(409);
  expect((await t.get(open + '/' + purchase.id, t.as('owner', 'live'))).statusCode).toBe(404);
});

it('blocks reminders for disputes and non-delivery. A read-only accountant sees the balance without a correction path', async () => {
  const t = await books();
  await t.join(t.company, 'books', 'accountant');
  await t.join(t.company, 'viewer', 'viewer');
  const accountant = t.as('books');
  const viewer = t.as('viewer');
  const other = await t.create('other');
  const otherCompany = t.as('other', 'test', other.id);
  const draft = await t.draft();
  expect((await t.get(open + '/' + draft)).statusCode).toBe(404);
  const issued = await t.deliver(draft);
  expect(issued.fiscal_issuance).toBe('issued');
  const refused = await t.deliver(await t.draft(), { test_scenario: { outcome: 'MC' } });
  t.advance(6);
  expect(await t.balance(refused.id)).toMatchObject({ delivery: 'not_delivered', overdue_days: 3, reminder_eligible: false });
  const doc = open + '/' + draft;
  const path = t.doc(draft) + '/payments';
  const holds = doc + '/holds';
  const initial = await t.balance(draft);
  expect(initial.reminder_eligible).toBe(true);
  const body = { reason: 'dispute', balance_token: initial.balance_token };
  expect((await t.get(doc, accountant)).statusCode).toBe(200);
  expect((await t.get(path, accountant)).statusCode).toBe(200);
  for (const headers of [viewer, t.keyFor('collections:read'), t.keyFor('invoices:read')]) {
    expect((await t.get(doc, headers)).statusCode).toBe(403);
    expect((await t.get(path, headers)).statusCode).toBe(403);
  }
  expect((await t.get(doc, otherCompany)).statusCode).toBe(404);
  expect((await t.get(path, otherCompany)).statusCode).toBe(404);
  expect((await t.post(holds, body, accountant)).statusCode).toBe(403);
  expect((await t.post(path, payment('cash-a', '1.00', body.balance_token), accountant)).statusCode).toBe(403);
  expect((await t.post(t.doc(draft) + '/credit_note', {}, accountant)).statusCode).toBe(403);
  const paused = await t.post(holds, body);
  expect(paused.statusCode, paused.body).toBe(200);
  expect((await t.post(holds, body)).json()).toEqual(paused.json());
  const current = await t.balance(draft);
  expect(current).toMatchObject({ hold: 'dispute', reminder_eligible: false, version: 1 });
  expect((await t.post(path, payment('cash-a', '1.00', current.balance_token))).statusCode).toBe(409);
  expect((await t.get(open + '?state=review')).json().data).toMatchObject([{ id: draft }]);
  expect((await t.post(holds, { ...body, reason: null })).statusCode).toBe(409);
  const released = await t.post(holds, { reason: null, balance_token: current.balance_token });
  expect(released.statusCode).toBe(200);
  expect(await t.balance(draft)).toMatchObject({ hold: null, reminder_eligible: true, version: 2 });
  expect((await t.get(open + '?state=overdue')).json().data).toHaveLength(2);
  expect((await t.post(path, payment('cash-a', '0.00', current.balance_token))).statusCode).toBe(422);
  expect((await t.post(path, payment('cash-a', '-1.00', current.balance_token))).statusCode).toBe(422);
});

it('preserves original line numbers, rejects VAT mismatches and limits concurrent partial credits for one line across books', async () => {
  const t = await books();
  const sale = await t.issue({ ...saleInput, lines: [line('60.00'), line('100.00'), line('100.00', '10.00')] });
  const credit = t.doc(sale.id) + '/credit_note';
  for (const origin_lines of [[0], [1, 2], [3], [4]]) {
    expect((await t.post(credit, { origin_lines, lines: [line('40.00')] })).statusCode).toBe(422);
  }
  for (const code of ['06', '07']) {
    expect((await t.post('/v1/numbering_series', { code, year: 2026, next_invoice_number: 1 })).statusCode).toBe(201);
  }
  const ids = await Promise.all(['06', '07'].map(async series => (await t.post(credit, { series, origin_lines: [1], lines: [line('40.00')] })).json().id));
  const attempts = await Promise.all(ids.map(id => t.post(t.doc(id) + '/finalize', {})));
  expect(attempts.map(row => row.statusCode).sort()).toEqual([200, 422]);
  const winner = attempts.find(row => row.statusCode === 200)!.json().id;
  expect((await t.balance(sale.id)).credits).toMatchObject([{ id: winner, origin_lines: [1] }]);
  expect((await t.post(t.doc(winner) + '/reopen', {})).statusCode).toBe(200);
  expect((await t.balance(sale.id)).credits).toEqual([]);
});

it('shows surplus cash after a later credit without scheduling a reminder or silently reversing an actual receipt', async () => {
  const t = await books();
  const sale = await t.issue();
  const before = await t.balance(sale.id);
  await t.post(t.doc(sale.id) + '/payments', payment('paid-in-full', '122.00', before.balance_token));
  const credit = await t.post(t.doc(sale.id) + '/credit_note', {});
  await t.deliver(credit.json().id);
  expect(await t.balance(sale.id)).toMatchObject({ status: 'excess', paid: '122.00', remaining: '0.00', excess: '122.00', reminder_eligible: false });
});

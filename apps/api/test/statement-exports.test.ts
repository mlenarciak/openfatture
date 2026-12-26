import { expect, it, vi } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { evidenceKey } from '../src/artifacts.js';
import { keys, statementBooksQuery } from '../src/repo/index.js';
import { limits } from '../src/v1/period-sources.js';
import { NOW } from './support/companies.js';
import { freeze, monthly, path, periods } from './support/statement-exports.js';
import { journal, read, reconciliation, review } from './support/statements.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
const rights = ['exports:read', ...read];
async function split(kv?: KeyValueStore) {
  const t = await reconciliation(kv);
  const sale = await t.issue();
  const supplier = await t.incoming('48291');
  const a = await t.posting(sale.id, 'first', '25.00');
  const b = await t.posting(sale.id, 'second', '30.50');
  const c = await t.posting(supplier.id, 'paid', '12.30');
  const incoming = await t.movement('split', '40.50');
  const outgoing = await t.movement('supplier', '20.00', 'debit');
  const excluded = await t.movement('excluded', '7.00');
  expect((await t.post(journal(excluded.id), { ...review(excluded), action: 'exclude', reason: 'outside_books' })).statusCode).toBe(201);
  expect((await t.match(incoming.id, a.id, '10.00')).statusCode).toBe(201);
  expect((await t.match(incoming.id, b.id, '30.50')).statusCode).toBe(201);
  expect((await t.match(outgoing.id, c.id, '12.30')).statusCode).toBe(201);
  const { proof, closed } = await monthly(t);
  await t.join(t.company, 'reader', 'accountant');
  const first = await freeze(t, proof, t.as('reader'));
  expect(first.bank_coverage_verified).toBe(false);
  expect(first.report.bank_coverage_verified).toBe(false);
  expect(first.report.movements).toHaveLength(3);
  expect(first.report.payments).toHaveLength(3);
  expect(first.report.adjustments).toHaveLength(4);
  expect(first.totals.credit).toMatchObject({
    movements: { amount: '47.50', matched: '40.50', remaining: '0.00', count: 2, set_aside: '7.00', set_aside_count: 1 },
    payments: { amount: '55.50', matched: '40.50', remaining: '15.00', count: 2, partial_count: 1 },
    within_month: '40.50', other_movements: '0.00', other_payments: '0.00',
  });
  expect(first.totals.debit).toMatchObject({
    movements: { matched: '12.30', remaining: '7.70', partial_count: 1 }, payments: { amount: '12.30', remaining: '0.00' },
  });
  const replay = await t.post(path, proof, t.keyFor(...rights));
  expect(replay.statusCode).toBe(200);
  expect(replay.json().id).toBe(first.id);
  expect((await t.match(incoming.id, a.id, 1)).statusCode).toBe(201);
  const second = await freeze(t, proof, t.keyFor(...rights));
  expect(second.totals.credit.movements).toMatchObject({ remaining: '10.00', partial_count: 1 });
  expect(second.totals.credit.payments).toMatchObject({ remaining: '25.00', unmatched_count: 1 });
  expect(second.sha256).not.toBe(first.sha256);
  expect((await t.get(path + '/' + first.id)).json()).toEqual(first);
  expect((await monthly(t)).closed).toEqual(closed);
  const revisions = await t.get(path + '?period_export=' + closed.id + '&limit=1');
  expect(revisions.headers.link).toContain('rel="next"');
  // Both observations use the same frozen clock. The contract sorts by ID, including its random suffix.
  const [higher, lower] = [first.id, second.id].sort().reverse();
  expect(revisions.json()).toMatchObject({ data: [{ id: higher }], has_more: true });
  const cursor = '&cursor=' + encodeURIComponent(revisions.json().next_cursor);
  expect((await t.get(path + '?period_export=' + closed.id + cursor)).json().data[0].id).toBe(lower);
  expect((await t.get(path + '?limit=1' + cursor)).statusCode).toBe(400);
}

it('freezes both directions with partial payments, exclusions and independent restatements', async () => split());
it.skipIf(!endpoint)('reconciles from the primary DynamoDB journals without rewriting the close', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await split(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
}, 30_000);

it('includes connected later entries and reversals without counting them in the earlier month', async () => {
  const t = await reconciliation();
  const sale = await t.issue();
  const payment = await t.posting(sale.id, 'advance', '20.00');
  const before = await t.movement('first', '9.00');
  const earlier = await t.movement('november', '15.00', 'credit', '2026-11-20');
  expect((await t.match(before.id, payment.id, '9.00')).statusCode).toBe(201);
  expect((await t.match(earlier.id, payment.id, '1.00')).statusCode).toBe(201);
  t.advance(30);
  const { proof } = await monthly(t);
  const reversal = await t.reverse(payment, 'returned', '2027-01-01');
  expect(reversal.statusCode).toBe(201);
  const january = '2027-01-05';
  const after = await t.movement('january', '11.00', 'credit', january);
  const later = await t.posting(sale.id, 'next', '2.00', january);
  await t.posting(sale.id, 'unrelated', '3.00', january);
  await t.movement('unrelated', '5.00', 'debit', january);
  expect((await t.match(after.id, payment.id, '10.00')).statusCode).toBe(201);
  expect((await t.match(after.id, later.id, '1.00')).statusCode).toBe(201);
  const december = await freeze(t, proof);
  expect(december.totals).toMatchObject({
    later_movements: 1, later_payments: 2,
    credit: { movements: { amount: '9.00', matched: '9.00' }, payments: { amount: '20.00', matched: '20.00' },
      other_movements: '11.00', other_payments: '0.00', within_month: '9.00', previous_movement_remaining: '14.00' },
    debit: { payments: { count: 0 } },
  });
  expect(december.report.movements).toHaveLength(3);
  expect(december.report.payments).toHaveLength(3);
  expect(december.report.payments.find(p => p.payment.id === payment.id)?.payment.reversed_by).toBe(reversal.json().id);
  const jan = await freeze(t, (await monthly(t, '2027-01')).proof);
  expect(jan.totals.credit).toMatchObject({ other_payments: '10.00', within_month: '1.00', payments: { remaining: '4.00' } });
  expect(jan.totals.debit.payments.amount).toBe('20.00');
});

it('treats a clerical correction as two set-aside postings and refuses to attach changed cash to a stale close', async () => {
  const t = await reconciliation();
  const sale = await t.issue();
  const paid = await t.posting(sale.id, 'slip', '33.00');
  const m = await t.movement('mistake', '42.00');
  expect((await t.match(m.id, paid.id, '10.00')).statusCode).toBe(201);
  expect((await t.match(m.id, paid.id, 1)).statusCode).toBe(201);
  const before = await monthly(t);
  expect((await t.reverse(paid, 'correction')).statusCode).toBe(201);
  expect((await t.post(path, before.proof)).json().code).toBe('period_changed');
  const { proof } = await monthly(t);
  const after = await freeze(t, proof);
  for (const info of [after.totals.credit.payments, after.totals.debit.payments]) {
    expect(info).toMatchObject({ count: 1, set_aside: '33.00', set_aside_count: 1, matched: '0.00', remaining: '0.00' });
  }
  expect(after.report.adjustments).toHaveLength(2);
  expect((await t.post(path, { ...proof, period_sha256: 'f'.repeat(64) })).statusCode).toBe(409);
  expect((await t.post(path, { ...proof, company: t.company.id })).statusCode).toBe(422);
  expect((await t.post(path, { ...proof, period_export: m.id })).statusCode).toBe(422);
});

it('keeps ordinary report credentials outside all statement exports', async () => {
  const t = await reconciliation();
  const entry = await t.movement('source', '1.00');
  const { closed, proof } = await monthly(t);
  const statement = await freeze(t, proof);
  const target = path + '/' + statement.id;
  const owner = { company: t.company.id, account: t.company.account };
  await t.join(t.company, 'member', 'member');
  for (const headers of [t.as('member'), t.as(t.key(owner, 'test', rights, true)), t.as(t.key(owner, 'test', null)),
    ...rights.map(omit => t.keyFor(...rights.filter(value => value !== omit)))]) {
    expect((await t.post(path, proof, headers)).statusCode).toBe(403);
    expect((await t.get(path, headers)).statusCode).toBe(403);
    expect((await t.get(target, headers)).statusCode).toBe(403);
  }
  const ordinary = t.keyFor(...rights.filter(value => value !== 'statements:read'));
  const monthlyCopy = await t.get(periods + '/' + closed.id, ordinary);
  expect(monthlyCopy.statusCode).toBe(200);
  expect(monthlyCopy.body).not.toContain(entry.id);
  expect(monthlyCopy.body).not.toContain(entry.reference_sha256);
  expect((await t.get(periods, ordinary)).body).not.toContain(statement.sha256);
  const other = await t.create('other');
  const outside = t.as('other', 'test', other.id);
  expect((await t.get(path, outside)).json().data).toEqual([]);
  expect((await t.get(target, outside)).statusCode).toBe(404);
  expect((await t.post(path, proof, outside)).statusCode).toBe(404);
  expect([403, 404]).toContain((await t.get(target, t.as('owner', 'live'))).statusCode);
  expect((await t.get(path + '?period_export=wrong')).statusCode).toBe(400);
  expect((await t.get(path + '/' + closed.id)).statusCode).toBe(400);
  expect(() => statementBooksQuery(t.scope, 'INV' as never)).toThrow();
});

it('creates one report on concurrent retries, restores missing evidence and never accepts corrupt bytes', async () => {
  const t = await reconciliation();
  const { proof, closed } = await monthly(t);
  const responses = await Promise.all([t.post(path, proof), t.post(path, proof)]);
  expect(responses.map(r => r.statusCode).sort()).toEqual([200, 201]);
  const first = responses[0]!.json();
  expect(responses[1]!.json()).toEqual(first);
  const target = path + '/' + first.id;
  const key = evidenceKey(first);
  const bytes = t.artifacts.evidence.get(key)!;
  t.artifacts.evidence.set(key, Buffer.alloc(bytes.length));
  expect((await t.get(target)).statusCode).toBe(410);
  t.artifacts.evidence.delete(key);
  expect((await t.get(target)).statusCode).toBe(410);
  expect((await t.post(path, proof)).json()).toEqual(first);
  expect(t.artifacts.evidence.get(key)).toEqual(bytes);
  t.artifacts.evidence.delete(evidenceKey(closed));
  expect((await t.post(path, proof)).statusCode).toBe(410);
  expect((await t.get(target)).statusCode).toBe(200);
  expect((await t.get(path)).json().data).toEqual([first]);
});

it('stops on mismatched movement heads, payment pointers, release claims or reversal evidence', async () => {
  const t = await reconciliation();
  const sale = await t.issue();
  const payment = await t.posting(sale.id, 'first', '25.00');
  const movement = await t.movement('initial', '20.00');
  await t.match(movement.id, payment.id, '10.00');
  await t.match(movement.id, payment.id, 1);
  await t.reverse(payment, 'returned');
  const { proof } = await monthly(t);
  for (const key of [keys.statementCash(t.scope, payment.id), keys.statementEntry(t.scope, movement.id, 1),
    keys.statementRelease(t.scope, movement.id, 1), keys.statementByPayment(t.scope, payment.id, 2),
    keys.paymentReversal(t.scope, payment.id), keys.entity(t.scope, 'STM', movement.id)]) {
    const saved = await t.kv.get(key);
    expect(saved).toBeTruthy();
    await t.kv.delete(key);
    expect((await t.post(path, proof)).statusCode).toBe(503);
    await t.kv.put(saved!);
  }
  const key = keys.statementByPayment(t.scope, payment.id, 2);
  const saved = await t.kv.get(key);
  await t.kv.put({ ...saved!, record_sha256: '6'.repeat(64) });
  expect((await t.post(path, proof)).statusCode).toBe(503);
  expect((await t.get(path)).json().data).toHaveLength(0);
  await t.kv.put(saved!);
  await freeze(t, proof);
});

it('discards changing journals, enforces hard limits and never publishes on object storage failure', async () => {
  const t = await reconciliation();
  const { proof } = await monthly(t);
  const read = t.repository.list.bind(t.repository);
  let passes = 0;
  const spy = vi.spyOn(t.repository, 'list').mockImplementation(async (codec, input) => {
    if (input.binding.list === 'period_source' && input.binding.filters?.prefix === 'STM' && ++passes === 2) await t.movement('late', '1.00');
    return read(codec, input);
  });
  const result = await t.post(path, proof);
  expect(result.json().code).toBe('period_changed');
  spy.mockRestore();
  const baseline = { ...limits };
  try {
    for (const field of ['reportBytes', 'rows', 'readBytes']) {
      Object.assign(limits, baseline, { [field]: 1 });
      expect((await t.post(path, proof)).json().code).toBe('period_too_large');
    }
  } finally { Object.assign(limits, baseline); }
  vi.spyOn(t.artifacts, 'putEvidence').mockRejectedValueOnce(new Error('offline'));
  expect((await t.post(path, proof)).statusCode).toBe(503);
  expect((await t.get(path)).json().data).toEqual([]);
  await freeze(t, proof);
});

import { expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { inspectSource, inspectTrace } from '../src/features/invoices/statement-links';
import { inspectJournal, inspectSaved } from '../src/features/invoices/statement-balances';
import { allowance, inspectCandidate, inspectCandidates, inspectPayment, type Candidate, type Entry } from '../src/features/invoices/statement-matching';
import type { Movement } from '../src/features/invoices/statement-model';

const suffix = '01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const company = 'cmp_' + suffix;
const scope = { company, live: false };
const actor = { type: 'user' as const, id: 'tester' };
const facts = { company, livemode: false, actor, created: '2026-12-01T10:00:00.000Z' };
const payment: Candidate['payment'] = {
  ...facts, object: 'payment', id: 'pay_' + suffix, document: 'pur_' + suffix, date: '2026-12-01', side: 'payable',
  action: 'record', amount: '25.00', balance_after: '97.00', method: 'transfer', reference: 'in-1', reason: null, reverses: null, version: 1,
};
const start = { version: 0, matched: '0.00', previous_sha256: null, direction: 'debit' as const };
async function header<T extends object>(row: T) { return { ...row, review_sha256: await checksum(row) }; }
async function journal() {
  const move = { ...facts, ...start, object: 'statement_movement' as const, id: 'stm_' + suffix,
    reference_sha256: 'a'.repeat(64), evidence_sha256: 'f'.repeat(64), account: 'main', currency: 'EUR' as const,
    date: payment.date, state: 'unmatched' as const, amount: '40.50', remaining: '40.50' };
  const cash = { ...start, payment, eligible: true, remaining: '25.00' };
  const movement = await header(move);
  const target = await header(cash);
  const input = {
    version: 0, action: 'allocate' as const, review_sha256: movement.review_sha256, payment: payment.id,
    payment_review_sha256: target.review_sha256, amount: '10.05',
  };
  const first = {
    ...facts, object: 'statement_adjustment' as const, movement: move.id, request: input, version: 1, previous_sha256: null,
    payment_version: 1, payment_previous_sha256: null, document: payment.document, amount: input.amount,
    matched_after: input.amount, payment_matched_after: input.amount,
  };
  const allocation = { ...first, record_sha256: await checksum(first) };
  const after = { version: 1, previous_sha256: allocation.record_sha256, matched: input.amount };
  const matched = await header({ ...move, ...after, remaining: '30.45', state: 'partial' as const });
  const partly = await header({ ...cash, ...after, remaining: '14.95' });
  const undo = {
    version: 1, action: 'release' as const, releases: 1, payment: payment.id, reason: 'wrong_payment' as const,
    review_sha256: matched.review_sha256, payment_review_sha256: partly.review_sha256,
  };
  const second = { ...first, request: undo, payment_version: 2, payment_previous_sha256: allocation.record_sha256,
    version: 2, previous_sha256: allocation.record_sha256, matched_after: '0.00', payment_matched_after: '0.00' };
  const release = { ...second, record_sha256: await checksum(second) };
  const last = { version: 2, previous_sha256: release.record_sha256 };
  return { movement, target, input, allocation, matched, partly, release, undo,
    released: await header({ ...move, ...last }), back: await header({ ...cash, ...last }) };
}
const page = (data: Entry[], next_cursor: string | null = null) => ({ data, next_cursor, has_more: !!next_cursor });

it('checks the payment and both balances before offering a direction-compatible candidate', async () => {
  const { matched, partly, back } = await journal();
  const options = { direction: 'debit' as const, side: 'payable' as const, period: '2026-12' };
  const result = { ...page([]), object: 'list' as const, data: [partly] };
  await inspectCandidates(result, scope, options);
  expect(allowance(matched, partly)).toBe('14.95');
  expect(() => allowance(matched, { ...partly, direction: 'credit' })).toThrow();
  for (const bad of [{ direction: 'credit' }, { side: 'receivable' }, { period: '2026-11' }] as const) {
    await expect(inspectCandidates(result, scope, { ...options, ...bad })).rejects.toThrow();
  }
  await expect(inspectCandidates({ ...result, data: [partly, partly] }, scope, options)).rejects.toThrow();
  for (const outside of [{ company, live: true }, { company: 'cmp_else', live: false }]) {
    await expect(inspectCandidate(partly, outside)).rejects.toThrow();
  }
  const { review_sha256, ...unsigned } = back;
  expect(review_sha256).toBeTruthy();
  for (const bad of [await header({ ...unsigned, matched: '0.01' }), await header({ ...unsigned, direction: 'credit' as const }),
    await header({ ...unsigned, eligible: false }), { ...back, payment: { ...payment, reference: 'changed' } }]) {
    await expect(inspectCandidate(bad, scope)).rejects.toThrow();
  }
});

it('reconstructs both journals across cursor boundaries, including a full release', async () => {
  const { released, allocation, release, back } = await journal();
  const result = { object: 'payment_reconciliation' as const, ...back, ...page([release], 'older') };
  expect(await inspectPayment(result, scope, payment.id)).toEqual(back);
  await expect(inspectPayment(result, scope, 'pay_wrong')).rejects.toThrow();
  for (const head of [released, back]) {
    const next = await inspectJournal(head, result);
    expect(next).toMatchObject({ version: 1, matched: '10.05', cursor: 'older', digest: allocation.record_sha256 });
    expect(await inspectJournal(head, page([allocation]), next)).toBeUndefined();
    await expect(inspectJournal(head, page([allocation], 'older'), next)).rejects.toThrow();
    await expect(inspectJournal(head, page([release, allocation], 'later'))).rejects.toThrow();
    await expect(inspectJournal(head, page([release]))).rejects.toThrow();
    await expect(inspectJournal(head, page([allocation]))).rejects.toThrow();
    await expect(inspectJournal(head, page([]))).rejects.toThrow();
    await expect(inspectJournal(head, page([{ ...release, actor: { ...actor, id: 'other' } }, allocation]))).rejects.toThrow();
    await expect(inspectJournal(head, page([allocation]), { ...next!, matched: '9.99' })).rejects.toThrow();
  }
});

it('requires the original movement review even when the adjustment itself has a valid digest', async () => {
  const { matched, allocation } = await journal();
  const { record_sha256, ...row } = allocation;
  expect(record_sha256).toBe(matched.previous_sha256);
  const changed = { ...row, request: { ...row.request, review_sha256: 'b'.repeat(64) } };
  const digest = await checksum(changed);
  const head: Movement = { ...matched, previous_sha256: digest };
  await expect(inspectJournal(head, page([{ ...changed, record_sha256: digest }]))).rejects.toThrow();
});

it('accepts a save only for the exact decision, user and resulting dual balance', async () => {
  const { movement, input, allocation, target, matched, partly, undo, release } = await journal();
  await inspectSaved(allocation, movement, actor.id, input, target);
  await inspectSaved(release, matched, actor.id, undo, partly, allocation);
  await expect(inspectSaved(allocation, movement, 'other', input, target)).rejects.toThrow();
  await expect(inspectSaved(allocation, movement, actor.id, { ...input, amount: '10.04' }, target)).rejects.toThrow();
  await expect(inspectSaved(allocation, movement, actor.id, input, { ...target, version: 1 })).rejects.toThrow();
  await expect(inspectSaved(release, matched, actor.id, undo, partly, { ...allocation, version: 2 })).rejects.toThrow();
});

it('traces an exact cash posting across two pages of a separate movement journal', async () => {
  const { allocation, released, release, back, partly, matched } = await journal();
  const response = { object: 'payment_reconciliation' as const, ...back, ...page([release], 'p2') };
  const top = await inspectTrace(payment, response, scope);
  expect(top.next).toBeDefined();
  const older = { ...response, ...page([allocation]) };
  expect((await inspectTrace(payment, older, scope, top.next)).entries).toEqual([allocation]);
  await expect(inspectTrace(payment, { ...older, ...partly }, scope, top.next)).rejects.toThrow();
  await expect(inspectTrace({ ...payment, reference: 'other' }, response, scope)).rejects.toThrow();

  const first = { object: 'statement_adjustment_list' as const, movement: released, ...page([release], 'm2') };
  const check = await inspectSource(back, allocation, first, scope);
  expect(check.row).toBeUndefined();
  const last = { ...first, ...page([allocation]) };
  expect((await inspectSource(back, allocation, last, scope, check.next)).row).toEqual(released);
  await expect(inspectSource(back, allocation, { ...last, movement: matched }, scope, check.next)).rejects.toThrow();
  await expect(inspectSource(back, { ...allocation, document: 'pur_other' }, last, scope, check.next)).rejects.toThrow();
  await expect(inspectSource(back, allocation, last, { ...scope, live: true }, check.next)).rejects.toThrow();
});

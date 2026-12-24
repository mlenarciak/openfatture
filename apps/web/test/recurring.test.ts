import { expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { rightsFor } from '../src/features/access/rights';
import { commands, confirmed, inspectAvailability } from '../src/features/invoices/recurrence-control';
import { inspectRegister, inspectSchedule, type Register, type Schedule } from '../src/features/invoices/recurrence-model';

const uid = '01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const id = 'rcr_' + uid;
const ctx = { company: 'cmp_' + uid, live: false };
const actor = { type: 'user', id: 'alice' };
const customer = 'cus_' + uid;
const stamp = { actor, at: '2027-01-11T08:00:00.000Z' };
const hash = 'a'.repeat(64);
const total = '122.00';
const cadence = { interval: 'monthly', short_month: 'skip', weekend: 'next_monday', start_date: '2027-01-31', cycles: 3 };
const first = { cycle: 1, month: '2027-01', scheduled_on: '2027-01-31', draft_on: '2027-02-01', due_date: '2027-02-04', adjustment: 'weekend' };
const march = { cycle: 3, month: '2027-03', scheduled_on: '2027-03-31', draft_on: '2027-03-31', due_date: '2027-04-03', adjustment: 'none' };
const invoice = 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCE';
const history = [{ ...stamp, at: '2027-02-01T08:00:00.000Z', cycle: 1, outcome: 'drafted', invoice, draft_review_hash: hash, date: first.draft_on, occurrence_key: id + '/001' }];
async function fixture(termsChange: object = {}, stateChange: object = {}) {
  const terms = {
    company: ctx.company, livemode: false, customer, customer_version: 1, profile_version: 1, payment_days: 3,
    source: { id: 'inv_' + uid, version: 3, review_hash: hash }, source_number: '7', source_date: '2027-01-01',
    reference: 'RIN-01', cadence, document_total: total, release_policy: 'review_each',
    template: { type: 'invoice', document_type: 'TD01', customer, tax_regime: 'RF01', date: '2027-01-11', totals: { document_total: total }, review_hash: hash },
    calendar: [first, { cycle: 2, month: '2027-02', scheduled_on: null, draft_on: null, due_date: null, adjustment: 'missing_day' }, march],
    ...termsChange,
  };
  const state = { ...terms, id, object: 'recurring_invoice', version: 2, created: stamp, updated: stamp, history, status: 'active',
    next: { ...march, occurrence_key: id + '/003' }, review_sha256: await checksum(terms), ...stateChange };
  return { ...state, state_sha256: await checksum(state) } as unknown as Schedule;
}

it('keeps schedule access, write and draft powers separate for a single business', () => {
  for (const role of ['owner', 'admin', 'approver'] as const) expect(rightsFor({ role })).toMatchObject({ recurring: true, manageRecurring: true, prepareRecurring: true });
  expect(rightsFor({ role: 'accountant' })).toMatchObject({ recurring: true, manageRecurring: false, prepareRecurring: false });
  expect(rightsFor({ role: 'viewer' }).recurring).toBe(false);
  expect(rightsFor({ role: 'member' }).recurring).toBe(false);
  expect(rightsFor({ role: 'member', scopes: ['recurring_invoices:write'] }).recurring).toBe(false);
  expect(rightsFor({ role: 'member', scopes: ['recurring_invoices:write', 'invoices:read'] })).toMatchObject({
    recurring: true, manageRecurring: true, prepareRecurring: false });
  expect(rightsFor({ role: 'member', scopes: ['recurring_invoices:write', 'invoices:write', 'customers:read'] })).toMatchObject({
    recurring: true, manageRecurring: true, prepareRecurring: true, owner: false, issue: false, send: false });
});

it('matches the digest and distinguishes a missing date from an explicit skip', async () => {
  const row = await fixture();
  await expect(inspectSchedule(row, ctx, id)).resolves.toEqual(row);
  const skipped = await fixture({}, { history: [{ ...history[0], outcome: 'skipped', invoice: null, draft_review_hash: null }] });
  await expect(inspectSchedule(skipped, ctx, id)).resolves.toEqual(skipped);
  await expect(inspectSchedule(row, { ...ctx, live: true }, id)).rejects.toThrow();
  await expect(inspectSchedule(row, { ...ctx, company: 'other' }, id)).rejects.toThrow();
  await expect(inspectSchedule(row, ctx, id + 'x')).rejects.toThrow();
  await expect(inspectSchedule({ ...row, version: 4 }, ctx, id)).rejects.toThrow();
  await expect(inspectSchedule({ ...row, state_sha256: hash }, ctx, id)).rejects.toThrow();
});

it('rejects recomputed state with a substituted calendar, buyer, next date, grant, draft or history', async () => {
  const row = await fixture();
  for (const changed of [
    await fixture({ calendar: [first, row.calendar[1], { ...march, due_date: '2027-04-01' }] }),
    await fixture({ customer: 'cus_01JF9B6Z3V8Q4W2N7R5T0YXKCD' }),
    await fixture({}, { next: { ...row.next, occurrence_key: id + '/002' } }),
    await fixture({}, { automation: { owner: 'bob', status: 'enabled', reason: null, authority_sha256: hash } }),
    await fixture({}, { history: [{ ...history[0], invoice: row.source.id }] }),
    await fixture({}, { history: [{ ...history[0], outcome: 'skipped' }] }),
    await fixture({}, { status: 'completed', next: null }),
    await fixture({}, { review_sha256: hash }),
  ]) await expect(inspectSchedule(changed, ctx, id)).rejects.toThrow();
});

it('checks filtered lists, scope and cursor progression even through empty intermediate pages', async () => {
  const row = { ...await fixture(), customer_name: 'Esempio SRL' };
  const page: Register = { object: 'list', has_more: true, next_cursor: 'two', data: [row] };
  expect(inspectRegister(page, ctx, 'today', 'one', '2027-03-31')).toEqual(page);
  expect(inspectRegister(page, ctx, 'overdue', undefined, '2027-04-01')).toEqual(page);
  expect(inspectRegister({ ...page, data: [] }, ctx, 'active').has_more).toBe(true);
  expect(() => inspectRegister(page, ctx, 'today', undefined, '2027-03-30')).toThrow();
  expect(() => inspectRegister(page, ctx, 'paused')).toThrow();
  expect(() => inspectRegister(page, ctx, 'active', 'two')).toThrow();
  expect(() => inspectRegister({ ...page, data: [row, row] }, ctx, '')).toThrow();
  expect(() => inspectRegister(page, { ...ctx, live: true }, '')).toThrow();
});

it('allows just the reviewed transition on the Rome date under the current grant', async () => {
  const role = rightsFor({ role: 'owner' });
  const employee = { ...role, owner: false, prepareRecurring: false };
  const draft = await fixture({ release_policy: 'draft_only' });
  const on = (day: string, row = draft, rights = role) => commands(row, rights, day);
  expect(on('2027-03-30')).toEqual(['pause', 'skip', 'enable', 'cancel']);
  expect(on('2027-03-31')).toEqual(['draft', 'pause', 'skip', 'enable', 'cancel']);
  expect(on('2027-03-31', draft, employee)).toEqual(['pause', 'skip', 'cancel']);
  expect(on('2027-03-31', draft, rightsFor({ role: 'accountant' }))).toEqual([]);
  expect(on('2027-04-01')).toEqual(['pause', 'skip', 'cancel']);
  expect(on('2027-04-01', { ...draft, status: 'paused' })).toEqual(['skip', 'cancel']);
  expect(on('2027-03-31', { ...draft, status: 'paused' })).toEqual(['resume', 'skip', 'cancel']);
  const enabled = await fixture({ release_policy: 'draft_only' }, { automation: { status: 'enabled' } });
  expect(on('2027-03-31', enabled)).toEqual(['pause', 'disable', 'cancel']);
  expect(on('2027-03-31', enabled, employee)).toEqual(['pause', 'cancel']);
  expect(on('2027-03-31', await fixture())).toEqual(['draft', 'pause', 'skip', 'cancel']);
  expect(on('2027-03-31', { ...draft, next: null, status: 'completed' })).toEqual([]);
});

it('binds hosted availability to the exact schedule revision and mode', async () => {
  const row = await fixture({ release_policy: 'draft_only' });
  const result = { object: 'recurring_invoice_automation', id, company: ctx.company, livemode: false, version: 2,
    state_sha256: row.state_sha256, available: true, reason: null } as const;
  expect(inspectAvailability(result, row)).toEqual(result);
  expect(inspectAvailability({ ...result, available: false, reason: 'overdue' }, row).available).toBe(false);
  for (const change of [{ id: 'other' }, { company: 'other' }, { version: 3 }, { state_sha256: hash }, { object: 'other' },
    { available: false }, { reason: 'overdue' }, { reason: 'unknown', available: false }, { livemode: true }]) {
    expect(() => inspectAvailability({ ...result, ...change } as typeof result, row)).toThrow();
  }
});

it('rejects a reply for another user, version, history, decision or occurrence', async () => {
  const row = await fixture();
  const last = { ...stamp, cycle: 3, occurrence_key: row.next!.occurrence_key, date: march.draft_on,
    invoice: null, draft_review_hash: null, outcome: 'skipped' };
  const after = await fixture({}, { version: 3, history: [...history, last], next: null, status: 'completed' });
  expect(confirmed(row, after, 'alice', 'skip')).toBe(after);
  expect(() => confirmed(row, after, 'alice', 'draft')).toThrow();
  expect(() => confirmed(row, after, 'tom', 'skip')).toThrow();
  for (const change of [{ id: 'other' }, { version: 4 }, { review_sha256: hash }, { status: 'active' }, { history },
    { history: [{ ...history[0], invoice: 'other' }, last] }, { history: [...history, { ...last, actor: { ...actor, id: 'other' } }] },
    { history: [...history, { ...last, occurrence_key: 'another' }] }]) {
    expect(() => confirmed(row, { ...after, ...change } as Schedule, 'alice', 'skip')).toThrow();
  }
});

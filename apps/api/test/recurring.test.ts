import { expect, it, vi } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createPresetProfile, daysBetween } from '@openfatture/domain';
import { EXAMPLE_INPUT } from '../src/v1/invoice-schemas.js';
import { digestOf } from '../src/v1/commercial.js';
import type { RecordData } from '../src/v1/recurring-schema.js';
import { saleInput, sales } from './support/books.js';
import { NOW } from './support/companies.js';
import { cadence, change, draft, path, scheduleTeam, source, where } from './support/recurring.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
async function cycle(kv?: KeyValueStore) {
  const t = await scheduleTeam(kv);
  const body = await t.proposal();
  const results = await Promise.all([t.post(path, body), t.post(path, body)]);
  expect(results.map(r => r.statusCode).sort(), results.map(r => r.body).join()).toEqual([200, 201]);
  const created = results.find(r => r.statusCode === 201)!;
  const row = created.json<RecordData>();
  const url = where(row.id);
  expect(created.headers.location).toBe(url);
  expect(row).toEqual(results[0]!.json());
  const { state_sha256, ...facts } = row;
  expect(state_sha256).toBe(digestOf(facts));
  expect(row).toMatchObject({ status: 'active', company: t.company.id, version: 1, livemode: false, customer: t.customer,
    payment_days: 3, document_total: '122.00', source: t.input.source, release_policy: 'review_each', history: [],
    next: { cycle: 1, occurrence_key: row.id + '/001', draft_on: '2026-12-08', due_date: '2026-12-11' } });
  expect(row.calendar).toHaveLength(12);
  for (const key of ['client_reference_id', 'metadata']) expect(row.template).not.toHaveProperty(key);
  expect(row.template.notes).not.toContainEqual(expect.objectContaining({ text: 'Dicembre' }));
  expect((await t.get(url)).json()).toEqual(row);
  expect((await t.get(path + '?due=today')).json().data).toEqual([]);
  const run = draft(row);
  expect((await t.post(url + '/drafts', run)).statusCode).toBe(409);
  expect((await t.post(path, await t.proposal({ reference: 'parallel' }))).statusCode).toBe(409);
  t.advance(1);
  const headers = await t.get(path + '?due=today&status=active');
  expect(headers.statusCode, headers.body).toBe(200);
  expect(headers.json().data).toMatchObject([{ id: row.id, next: row.next, state_sha256, customer_name: EXAMPLE_INPUT.customer.name }]);
  expect(headers.json().data[0]).not.toHaveProperty('template');
  const attempts = await Promise.all([t.post(url + '/drafts', run), t.post(url + '/drafts', run)]);
  expect(attempts.map(r => r.statusCode), attempts.map(r => r.body).join()).toEqual([200, 200]);
  const after = attempts[0]!.json<RecordData>();
  expect(attempts[1]!.json()).toEqual(after);
  expect(after.next).toMatchObject({ cycle: 2, draft_on: '2027-01-08', occurrence_key: row.id + '/002' });
  expect(after.history).toHaveLength(1);
  const { invoice, draft_review_hash } = after.history[0]!;
  const link = { id: row.id, cycle: 1, occurrence_key: row.id + '/001', draft_review_hash, review_sha256: row.review_sha256, source: t.invoice.id };
  const id = invoice!;
  expect((await t.get(sales)).json().data).toHaveLength(2);
  const initial = (await t.get(t.doc(id))).json();
  expect(initial).toMatchObject({ id, number: null, origin_recurrence: link, status: 'draft', review_hash: draft_review_hash, date: '2026-12-08',
    totals: t.invoice.totals, payment: { due_date: '2026-12-11' }, customer_details: t.invoice.customer_details });
  expect(initial).not.toHaveProperty('client_reference_id');
  expect(t.queue).toHaveLength(0);
  const updated = await t.call({ method: 'PATCH', url: t.doc(id), headers: t.as(), payload: { notes: ['Changed'], origin_recurrence: null } });
  expect(updated.statusCode, updated.body).toBe(200);
  expect(updated.json().review_hash).not.toBe(draft_review_hash);
  expect(updated.json().origin_recurrence).toEqual(link);
  expect((await t.call({ method: 'DELETE', url: t.doc(id), headers: t.as() })).statusCode).toBe(200);
  const cancelled = await t.apply(after, 'cancel');
  expect(cancelled).toMatchObject({ status: 'cancelled', next: null, history: after.history });
  expect((await t.post(url + '/drafts', run)).json()).toEqual(cancelled);
  expect((await t.post(path, body)).json()).toEqual(cancelled);
  // A fresh reference and cancellation must not permit billing the same source twice on the same day.
  expect((await t.post(path, await t.proposal({ reference: 'duplicate' }))).statusCode).toBe(409);
  const replacement = await t.schedule({ reference: 'next', cadence: { ...cadence, start_date: '2026-12-09' } });
  await t.apply(replacement, 'cancel');
  expect((await t.post(path, await t.proposal({ reference: 'another' }))).statusCode).toBe(409);
  expect((await t.get(sales)).json().data).toHaveLength(1);
}

it('commits and replays one occurrence and blocks source reuse through edits, deletion and cancellation', () => cycle());
it.runIf(endpoint)('fences the source, schedule and draft in DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await cycle(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('refuses inline buyers, unissued sources, spoofed origins, past starts and unconfirmed releases', async () => {
  const t = await scheduleTeam();
  const preview = (patch: object) => t.post(path + '/preview', { ...t.input, ...patch });
  const external = await t.issue();
  expect((await preview({ source: source(external) })).statusCode).toBe(422);
  const saved = await t.draft({ ...saleInput, customer: t.customer, origin_recurrence: { id: 'fake' } });
  const before = (await t.get(t.doc(saved))).json();
  expect(before).not.toHaveProperty('origin_recurrence');
  expect((await preview({ source: source(before) })).statusCode).toBe(409);
  expect((await preview({ cadence: { ...cadence, start_date: '2026-12-07' } })).statusCode).toBe(409);
  expect((await preview({ auto_send: true })).statusCode).toBeGreaterThanOrEqual(400);
  const body = await t.proposal();
  expect((await t.post(path, { ...body, cadence: { ...cadence, cycles: 5 } })).statusCode).toBe(409);
  expect((await t.post(path, { ...body, terms_checked: false })).statusCode).toBeGreaterThanOrEqual(400);
  expect((await t.get(path)).json().data).toHaveLength(0);
});

it('leaves missed dates visible, never backdates, and resolves a skipped month before completion', async () => {
  const t = await scheduleTeam();
  const row = await t.schedule({ cadence: { ...cadence, start_date: '2027-01-31', cycles: 3, weekend: 'next_monday', short_month: 'skip' } });
  const url = where(row.id);
  const actions = url + '/actions';
  expect(row.next).toMatchObject({ cycle: 1, draft_on: '2027-02-01', due_date: '2027-02-04', adjustment: 'weekend' });
  expect(row.calendar[1]).toMatchObject({ cycle: 2, draft_on: null, due_date: null, adjustment: 'missing_day' });
  const paused = await t.apply(row, 'pause');
  expect(paused.status).toBe('paused');
  expect((await t.post(actions, change(row, 'pause'))).json()).toEqual(paused);
  expect((await t.post(actions, change(row, 'cancel'))).statusCode).toBe(409);
  expect((await t.post(actions, change(paused, 'pause'))).statusCode).toBe(409);
  const resumed = await t.apply(paused, 'resume');
  t.advance(daysBetween('2026-12-07', '2027-02-02'));
  expect((await t.get(path + '?due=overdue')).json().data).toMatchObject([{ id: row.id }]);
  expect((await t.post(url + '/drafts', draft(resumed))).statusCode).toBe(409);
  const again = await t.apply(resumed, 'pause');
  expect((await t.get(path + '?due=overdue')).json().data).toHaveLength(0);
  expect((await t.post(actions, change(again, 'resume'))).statusCode).toBe(409);
  expect((await t.post(actions, { ...change(again, 'skip'), occurrence_key: row.id + '/003' })).statusCode).toBe(409);
  expect((await t.post(actions, { ...change(again, 'skip'), occurrence_key: undefined })).statusCode).toBe(409);
  const skipped = await t.apply(again, 'skip');
  expect(skipped.status).toBe('paused');
  expect(skipped.history).toMatchObject([{ cycle: 1, outcome: 'skipped', invoice: null, date: '2027-02-01' }]);
  expect(skipped.next).toMatchObject({ cycle: 3, occurrence_key: row.id + '/003', draft_on: '2027-03-31' });
  const final = await t.apply(await t.apply(skipped, 'resume'), 'skip');
  expect(final).toMatchObject({ next: null, status: 'completed' });
  expect((await t.post(actions, change(final, 'resume'))).statusCode).toBe(409);
  expect((await t.get(path + '?status=completed')).json().data).toMatchObject([{ id: row.id }]);
  expect((await t.get(path + '?source=' + t.invoice.id)).json().data).toHaveLength(1);
  expect((await t.get(sales)).json().data).toHaveLength(1);
});

it('binds the actor and separates maintenance, draft generation, runner authority, companies and modes', async () => {
  const t = await scheduleTeam();
  const owner = { account: t.company.account, company: t.company.id };
  const full = ['recurring_invoices:write', 'customers:read', 'invoices:write'];
  const runner = t.keyFor(...full);
  const manager = t.keyFor('recurring_invoices:write', 'invoices:read');
  const viewer = t.keyFor('recurring_invoices:read', 'invoices:read');
  const legacy = t.as(t.key(owner, 'test'));
  const agent = t.as(t.key(owner, 'test', full, true));
  const body = await t.proposal({ release_policy: 'draft_only', cadence: { ...cadence, cycles: 1 } });
  await t.join(t.company, 'operator', 'member');
  for (const keys of [legacy, agent, t.keyFor('invoices:write'), t.keyFor('recurring_invoices:write'), t.as('operator')]) {
    expect((await t.get(path, keys)).statusCode).toBe(403);
  }
  for (const keys of [manager, viewer, t.keyFor('recurring_invoices:write', 'invoices:write')]) {
    expect((await t.post(path, body, keys)).statusCode).toBe(403);
  }
  const created = await t.post(path, body, runner);
  expect(created.statusCode, created.body).toBe(201);
  expect((await t.post(path, body)).statusCode).toBe(409);
  const row = created.json<RecordData>();
  const url = where(row.id);
  const other = await t.create('owner');
  for (const keys of [t.as('owner', 'test', other.id), t.as('owner', 'live'), t.as('unknown')]) {
    expect((await t.get(url, keys)).statusCode).toBe(404);
    expect((await t.post(url + '/actions', change(row, 'pause'), keys)).statusCode).toBe(404);
    expect((await t.post(url + '/drafts', draft(row, true), keys)).statusCode).toBe(404);
  }
  expect((await t.get(url, viewer)).statusCode).toBe(200);
  expect((await t.post(url + '/actions', change(row, 'pause'), viewer)).statusCode).toBe(403);
  const paused = (await t.post(url + '/actions', change(row, 'pause'), manager)).json<RecordData>();
  const active = await t.apply(paused, 'resume');
  t.advance(1);
  const run = draft(active, true);
  expect((await t.post(url + '/drafts', run)).statusCode).toBe(403);
  expect((await t.post(url + '/drafts', run, manager)).statusCode).toBe(403);
  const result = await t.post(url + '/drafts', run, runner);
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json()).toMatchObject({ status: 'completed', next: null, history: [{ cycle: 1, outcome: 'drafted', actor: { type: 'api_key' } }] });
  expect((await t.post(url + '/drafts', run, runner)).json()).toEqual(result.json());
  expect((await t.post(url + '/drafts', run, t.keyFor(...full))).statusCode).toBe(409);
  expect(t.queue).toHaveLength(0);
});

it('does not turn a reviewed-only schedule into an automatic job and guards the total and occurrence', async () => {
  const t = await scheduleTeam();
  const row = await t.schedule();
  const url = where(row.id) + '/drafts';
  const runner = t.keyFor('recurring_invoices:write', 'customers:read', 'invoices:write');
  t.advance(1);
  expect((await t.post(url, draft(row, true), runner)).statusCode).toBe(403);
  for (const patch of [{ draft_checked: undefined }, { expected_total: '122.01' }, { state_sha256: 'f'.repeat(64) }, { occurrence_key: row.id + '/002' }]) {
    expect((await t.post(url, { ...draft(row), ...patch })).statusCode).toBe(409);
  }
  const [send, cancel] = await Promise.all([t.post(url, draft(row)), t.post(where(row.id) + '/actions', change(row, 'cancel'))]);
  expect([send.statusCode, cancel.statusCode].sort()).toEqual([200, 409]);
  const current = (await t.get(where(row.id))).json<RecordData>();
  expect(current.history).toHaveLength(send.statusCode === 200 ? 1 : 0);
  expect(current.status).toBe(send.statusCode === 200 ? 'active' : 'cancelled');
  expect((await t.get(sales)).json().data).toHaveLength(1 + current.history.length);
});

for (const target of ['buyer', 'profile'] as const) it('refuses generation after an equal-total ' + target + ' change', async () => {
  const t = await scheduleTeam();
  const row = await t.schedule();
  const edit = target === 'buyer'
    ? await t.call({ method: 'PATCH', url: '/v1/customers/' + t.customer, headers: t.as(), payload: { email: 'changed@example.invalid' } })
    : await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: { ...t.as(), 'if-match': '"1"' }, payload: { contacts: { email: 'updated@example.invalid' } } });
  expect(edit.statusCode, edit.body).toBe(200);
  t.advance(1);
  expect((await t.post(where(row.id) + '/drafts', draft(row))).statusCode).toBe(409);
  expect((await t.get(where(row.id))).json()).toEqual(row);
  expect((await t.get(sales)).json().data).toHaveLength(1);
});

it('re-derives a personal RF19 sale including stamp lines, leaving issuance to the ordinary lifecycle', async () => {
  const t = await scheduleTeam();
  const company = await t.create('owner', { profile: createPresetProfile('forfettario_professional') });
  const headers = t.as('owner', 'test', company.id);
  const buyer = await t.post('/v1/customers', EXAMPLE_INPUT.customer, headers);
  const write = await t.post(sales, { ...EXAMPLE_INPUT, customer: buyer.json().id }, headers);
  const id = write.json().id;
  expect((await t.post(t.doc(id) + '/send', { finalize: true }, headers)).statusCode).toBe(200);
  await t.drain();
  const original = (await t.get(t.doc(id), headers)).json();
  const input = { ...t.input, source: source(original) };
  const review = await t.post(path + '/preview', input, headers);
  expect(review.statusCode, review.body).toBe(200);
  const saved = await t.post(path, { ...input, review_sha256: review.json().review_sha256, terms_checked: true }, headers);
  expect(saved.statusCode, saved.body).toBe(201);
  const row = saved.json<RecordData>();
  t.advance(1);
  const result = await t.post(where(row.id) + '/drafts', draft(row), headers);
  expect(result.statusCode, result.body).toBe(200);
  const { invoice, draft_review_hash } = result.json().history[0];
  const sale = (await t.get(t.doc(invoice), headers)).json();
  expect(sale).toMatchObject({ number: null, status: 'draft', tax_regime: 'RF19', totals: original.totals,
    payment: { due_date: '2027-01-01' }, review_hash: draft_review_hash });
  expect((await t.post(t.doc(invoice) + '/send', { finalize: true, expected_review_hash: draft_review_hash }, headers)).statusCode).toBe(200);
  await t.drain();
  expect((await t.get(t.doc(invoice), headers)).json()).toMatchObject({ status: 'delivered', origin_recurrence: sale.origin_recurrence });
  expect((await t.post(path + '/preview', { ...input,
    source: source((await t.get(t.doc(invoice), headers)).json()) }, headers)).statusCode).toBe(422);
});

it('looks up the open schedule by source, including a replacement, without scanning historical pages', async () => {
  const t = await scheduleTeam();
  const list = async (status: string) => {
    const result = await t.get(path + '?source=' + t.invoice.id + '&status=' + status);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({ object: 'list', has_more: false, next_cursor: null });
    return result.json().data.map((r: { id: string }) => r.id);
  };
  const blank = await list('active');
  expect(blank).toEqual([]);
  const row = await t.schedule();
  const queries = vi.spyOn(t.kv, 'query');
  expect(await list('active')).toEqual([row.id]);
  expect(await list('paused')).toEqual([]);
  const paused = await t.apply(row, 'pause');
  expect(await list('active')).toEqual([]);
  expect(await list('paused')).toEqual([row.id]);
  await t.apply(paused, 'cancel');
  expect(await list('paused')).toEqual([]);
  const replacement = await t.schedule({ reference: 'replacement-02' });
  expect(await list('active')).toEqual([replacement.id]);
  expect(queries.mock.calls.some(([page]) => page.sk && 'prefix' in page.sk && page.sk.prefix === 'RCR#')).toBe(false);
  expect(await list('cancelled')).toEqual([row.id]);
});

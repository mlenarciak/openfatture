import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryKV } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { keys, stampOf } from '../src/repo/index.js';
import { books, line, open, payment, saleInput } from './support/books.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
const local = () => new DynamoKV({ table: ledger!.table, client: ledger!.client });
const buyer = { ...saleInput.customer, email: 'accounts@example.invalid', courtesy_copy: true };
const input = { ...saleInput, customer: buyer };
const root = (id: string) => '/v1/invoices/' + id + '/communications';
const mailbox = '/v1/test_mail?kind=courtesy';
const copy = { kind: 'courtesy', language: 'it' };
const reminder = { kind: 'reminder', language: 'en' };
const confirm = (review_token: string, selection = copy) => ({ ...selection, review_token, recipient_reviewed: true, content_reviewed: true });
const report = (version: number, status: string) => ({
  version, status, observed_on: '2026-12-07', evidence_reviewed: true, evidence_sha256: status === 'cancelled' ? null : 'd'.repeat(64),
});

for (const dynamo of endpoint ? [false, true] : [false]) describe(dynamo ? 'messages on DynamoDB Local' : 'messages in memory', () => {
  it('prepares once after two requests, captures only in test, records an outcome and suppresses this recipient', async () => {
    const t = await books(dynamo ? local() : new MemoryKV());
    const id = await t.draft(input);
    const path = root(id);
    const preview = path + '/preview';
    expect((await t.post(preview, copy)).json()).toMatchObject({ blocked: 'not_issued', content: null });
    await t.deliver(id);
    const checked = await t.post(preview, copy);
    expect(checked.statusCode, checked.body).toBe(200);
    expect(checked.json()).toMatchObject({ blocked: null, automatic_delivery: false, content: {
      recipient: expect.stringMatching(/^customer\+[0-9a-f]{24}@example.invalid$/), subject: expect.stringMatching(/^\[TEST\] Fattura n. 1/), attach_pdf: true } });
    expect(checked.body).not.toContain(buyer.email);
    expect(checked.headers['cache-control']).toContain('no-store');
    const payload = confirm(checked.json().review_token);
    expect((await t.post(path, { ...payload, language: 'en' })).statusCode).toBe(409);
    expect((await t.post(path, { ...payload, recipient: buyer.email })).statusCode).toBe(422);
    const race = await Promise.all([t.post(path, payload), t.post(path, payload)]);
    expect(race.map(r => r.statusCode).sort(), race.map(r => r.body).join()).toEqual([200, 201]);
    const row = race[0]!.json();
    expect(row).toMatchObject({ status: 'captured', version: 1, livemode: false, actor: { type: 'user', id: 'owner' }, observations: [] });
    expect(race[1]!.json()).toEqual(row);
    expect((await t.get(mailbox)).json().data).toEqual([row]);
    expect((await t.get(path + '?kind=courtesy')).json().data).toEqual([row]);
    expect((await t.get(path + '/' + row.id + '/draft')).statusCode).toBe(404);
    expect((await t.post(preview, copy)).json()).toMatchObject({ blocked: 'already_prepared', review_token: null });
    const observe = path + '/' + row.id + '/observations';
    expect((await t.post(observe, report(1, 'delivered'))).statusCode).toBe(409);
    expect((await t.post(observe, { ...report(1, 'sent'), evidence_sha256: null })).statusCode).toBe(422);
    const attempts = await Promise.all([t.post(observe, report(1, 'sent')), t.post(observe, report(1, 'sent'))]);
    expect(attempts.map(r => r.statusCode).sort()).toEqual([200, 201]);
    expect((await t.post(observe, report(2, 'delivered'))).statusCode).toBe(201);
    const final = await t.post(observe, report(3, 'complaint'));
    expect(final.statusCode).toBe(201);
    expect(final.json()).toMatchObject({ status: 'complaint', version: 4, delivery_verified: false });
    expect(final.json().observations.map((v: { status: string }) => v.status)).toEqual(['sent', 'delivered', 'complaint']);
    expect((await t.post(path, payload)).json()).toEqual(final.json());
    expect((await t.post(observe, report(1, 'sent'))).json()).toEqual(final.json());
    expect((await t.post(observe, report(4, 'cancelled'))).statusCode).toBe(409);
    const second = await t.issue({ ...input, customer: { ...buyer, email: buyer.email.toUpperCase() } });
    expect((await t.post(root(second.id) + '/preview', copy)).json().blocked).toBe('suppressed');
    const third = await t.issue({ ...input, customer: { ...buyer, email: 'new@example.invalid' } });
    expect((await t.post(root(third.id) + '/preview', copy)).json().blocked).toBeNull();
    expect((await t.balance(id)).remaining).toBe('122.00');
    expect((await t.get(t.doc(id))).json().status).toBe('delivered');
    expect(t.queue).toHaveLength(0);
  });

  it('recomputes balances before preparation, excludes pending credits, holds and paid invoices, including stale reviews', async () => {
    const t = await books(dynamo ? local() : new MemoryKV());
    const { id } = await t.issue(input);
    const path = root(id);
    const preview = async () => (await t.post(path + '/preview', reminder)).json();
    expect((await preview()).blocked).toBe('not_due');
    t.advance(4);
    const initial = await preview();
    expect(initial.content).toMatchObject({ remaining: '122.00', due_date: '2026-12-10', attach_pdf: false });
    const pay = async (value: string, ref: string) => t.post(t.doc(id) + '/payments', payment(ref, value, (await t.balance(id)).balance_token));
    expect((await pay('61.00', 'first')).statusCode).toBe(201);
    expect((await t.post(path, confirm(initial.review_token, reminder))).statusCode).toBe(409);
    const partial = await preview();
    expect(partial.content.body).toContain('EUR 61.00');
    const hold = async (reason: string | null) => t.post(open + '/' + id + '/holds', { balance_token: (await t.balance(id)).balance_token, reason });
    expect((await hold('dispute')).statusCode).toBe(200);
    expect((await preview()).blocked).toBe('on_hold');
    expect((await hold(null)).statusCode).toBe(200);
    expect((await t.post(path, confirm(partial.review_token, reminder))).statusCode).toBe(409);
    const credit = (await t.post(t.doc(id) + '/credit_note', { lines: [line('10.00')], origin_lines: [1] })).json();
    expect((await t.post(t.doc(credit.id) + '/finalize', {})).statusCode).toBe(200);
    expect((await preview()).blocked).toBe('credit_review');
    expect((await t.post(t.doc(credit.id) + '/void', {})).statusCode).toBe(200);
    const reviewed = await preview();
    expect((await pay('61.00', 'final')).statusCode).toBe(201);
    expect((await preview()).blocked).toBe('settled');
    expect((await t.post(path, confirm(reviewed.review_token, reminder))).statusCode).toBe(409);
    expect((await t.get('/v1/test_mail?kind=reminder')).json().data).toEqual([]);
  });
});

it('requires both scopes and another for reminders, isolates tenants and keeps previews bound to one principal', async () => {
  const t = await books();
  const { id } = await t.issue(input);
  const path = root(id);
  const grant = { account: t.company.account, company: t.company.id };
  const writer = t.keyFor('invoices:read', 'communications:write');
  const read = t.keyFor('invoices:read', 'communications:read');
  const full = t.keyFor('invoices:read', 'communications:write', 'collections:read');
  const preview = path + '/preview';
  const review = (await t.post(preview, copy, writer)).json();
  const payload = confirm(review.review_token);
  t.advance(4);
  expect((await t.post(path, payload, writer)).statusCode).toBe(409);
  expect((await t.get(mailbox, t.as('stranger'))).statusCode).toBe(404);
  expect((await t.get(path + '?kind=courtesy', t.as('owner', 'live'))).statusCode).toBe(404);
  for (const auth of [t.keyFor('invoices:read'), t.keyFor('communications:write'), t.as(t.key(grant, 'test')),
    t.as(t.key(grant, 'test', ['communications:write', 'invoices:read'], true))]) {
    expect((await t.post(preview, copy, auth)).statusCode).toBe(403);
    expect((await t.get(mailbox, auth)).statusCode).toBe(403);
  }
  expect((await t.get(mailbox, read)).statusCode).toBe(200);
  expect((await t.post(preview, copy, read)).statusCode).toBe(403);
  expect((await t.post(preview, reminder, writer)).statusCode).toBe(403);
  expect((await t.get('/v1/test_mail?kind=reminder', read)).statusCode).toBe(403);
  const next = confirm((await t.post(preview, reminder, full)).json().review_token, reminder);
  expect((await t.post(path, next)).statusCode).toBe(409);
  const result = await t.post(path, next, full);
  expect(result.statusCode, result.body).toBe(201);
  expect((await t.get(path + '?kind=reminder', writer)).statusCode).toBe(403);
  expect((await t.post(path + '/' + result.json().id + '/observations', report(1, 'sent'), writer)).statusCode).toBe(403);
  expect((await t.get('/v1/test_mail?kind=reminder', full)).json().data).toEqual([result.json()]);
});

it('declines missing email and opt-outs, invalidates a reviewed saved contact after an edit and never accepts a replacement via API', async () => {
  const t = await books();
  for (const [value, reason] of [[saleInput.customer, 'missing_address'], [{ ...buyer, courtesy_copy: false }, 'opted_out']] as const) {
    const { id } = await t.issue({ ...input, customer: value });
    expect((await t.post(root(id) + '/preview', copy)).json()).toMatchObject({ blocked: reason, review_token: null, content: null });
  }
  const customer = (await t.post('/v1/customers', buyer)).json().id;
  const { id } = await t.issue({ ...input, customer });
  const path = root(id);
  const preview = path + '/preview';
  const before = (await t.post(preview, copy)).json();
  expect(before.blocked).toBeNull();
  const edit = await t.call({ method: 'PATCH', url: '/v1/customers/' + customer, headers: t.as(), payload: { email: 'changed@example.invalid' } });
  expect(edit.statusCode).toBe(200);
  expect((await t.post(path, confirm(before.review_token))).statusCode).toBe(409);
  expect((await t.post(preview, copy)).json()).toMatchObject({ blocked: 'customer_changed', content: null });
  expect((await t.post(preview, { ...copy, subject: 'Injected header' })).statusCode).toBe(422);
  expect((await t.get(mailbox)).json().data).toEqual([]);
});

it('binds mailbox cursors and counts only unique preparations against the per-mode daily quota', async () => {
  const t = await books();
  const { id } = await t.issue(input);
  const path = root(id);
  for (let day = 0; day < 2; day++) {
    const check = (await t.post(path + '/preview', copy)).json();
    const response = await t.post(path, confirm(check.review_token));
    expect(response.statusCode).toBe(201);
    t.advance(1);
  }
  const counter = keys.communicationQuota(t.scope, '2026-12-09');
  await t.kv.put({ ...counter, tenant: stampOf(t.scope), count: 49 });
  const second = await t.issue(input);
  const two = root(second.id);
  const ready = await Promise.all([path, two].map(async url => confirm((await t.post(url + '/preview', copy)).json().review_token)));
  const race = await Promise.all([t.post(path, ready[0]!), t.post(two, ready[1]!)]);
  expect(race.map(r => r.statusCode).sort()).toEqual([201, 409]);
  const accepted = race.findIndex(r => r.statusCode === 201);
  expect((await t.post(accepted ? two : path, ready[accepted]!)).statusCode).toBe(200);
  expect((await t.post((accepted ? path : two) + '/preview', copy)).json().blocked).toBe('daily_limit');
  expect((await t.kv.get(counter))!.count).toBe(50);
  const first = await t.get(mailbox + '&limit=2');
  expect(first.headers.link).toContain('rel="next"');
  const q = '&limit=2&cursor=' + first.json().next_cursor;
  const next = await t.get(mailbox + q);
  expect(next.json().has_more).toBe(false);
  expect(next.json().data[0].day).toBe('2026-12-07');
  for (const other of [path + '?kind=courtesy', '/v1/test_mail?kind=reminder']) {
    expect((await t.get(other + q)).statusCode).toBeGreaterThanOrEqual(400);
  }
});

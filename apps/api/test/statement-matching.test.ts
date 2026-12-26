import { expect, it } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { keys } from '../src/repo/index.js';
import { canonical } from '../src/v1/canonical.js';
import { sha256 } from '../src/v1/invoice-files.js';
import type { Adjustment } from '../src/v1/statement-matching-schema.js';
import { NOW } from './support/companies.js';
import { cash, journal, path, payments, read, reconciliation, review, write } from './support/statements.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
async function split(kv?: KeyValueStore) {
  const t = await reconciliation(kv);
  const a = await t.issue();
  const b = await t.issue();
  const p = await t.posting(a.id, 'first', '50.01');
  const q = await t.posting(b.id, 'second', '23.99');
  const m = await t.movement('combined', '54.00');
  const n = await t.movement('split', '20.00');
  const before = await Promise.all([t.balance(a.id), t.balance(b.id)]);
  const url = journal(m.id);
  const body = await t.draftMatch(m.id, p.id, '30.01');
  const same = await Promise.all([t.post(url, body), t.post(url, body)]);
  expect(same.map(x => x.statusCode).sort(), same.map(x => x.body).join()).toEqual([200, 201]);
  const first: Adjustment = same[0]!.json();
  const { record_sha256, ...unsigned } = first;
  expect(sha256(canonical(unsigned))).toBe(record_sha256);
  expect(first).toMatchObject({ version: 1, payment_version: 1, matched_after: '30.01', payment_matched_after: '30.01', document: a.id });
  expect(same[1]!.json()).toEqual(first);
  expect((await t.post(url, body, t.keyFor(...write))).statusCode).toBe(409);
  expect((await t.post(url, { ...body, amount: '30.00' })).statusCode).toBe(409);
  expect(await t.current(m.id)).toMatchObject({ matched: '30.01', remaining: '23.99', state: 'partial' });
  expect(await t.status(p.id)).toMatchObject({ matched: '30.01', remaining: '20.00', eligible: true, direction: 'credit' });
  // Each side has its own cap. Neither failure consumes a version.
  expect((await t.match(m.id, p.id, '20.01')).statusCode).toBe(409);
  expect((await t.match(n.id, q.id, '20.01')).statusCode).toBe(409);
  expect((await t.match(m.id, q.id, '23.99')).statusCode).toBe(201);
  expect((await t.match(n.id, p.id, '20.00')).statusCode).toBe(201);
  expect((await t.get(path + '?state=matched')).json().data).toHaveLength(2);
  expect((await t.post(url, body)).json()).toEqual(first);
  for (const root of [url, cash(p.id)]) {
    const one = await t.get(root + '?limit=1', t.keyFor(...read));
    expect(one.statusCode, one.body).toBe(200);
    expect(one.headers.link).toContain('cursor=');
    const latest = one.json().data[0];
    expect(root === url ? latest.previous_sha256 : latest.payment_previous_sha256).toBe(first.record_sha256);
    const two = await t.get(root + '?limit=1&cursor=' + encodeURIComponent(one.json().next_cursor));
    expect(two.json().data).toEqual([first]);
    expect(two.json().has_more).toBe(false);
  }
  const cursor = (await t.get(url + '?limit=1')).json().next_cursor;
  expect((await t.match(m.id, q.id, 1)).statusCode).toBe(409);
  const released = await t.match(m.id, p.id, 1);
  expect(released.statusCode, released.body).toBe(201);
  expect(released.json()).toMatchObject({ amount: '30.01', version: 3, payment_version: 3 });
  expect((await t.get(url + '?limit=1&cursor=' + encodeURIComponent(cursor))).statusCode).toBe(400);
  expect((await t.match(m.id, p.id, 1)).statusCode).toBe(409);
  expect(await t.current(m.id)).toMatchObject({ matched: '23.99', remaining: '30.01', state: 'partial' });
  expect(await t.status(p.id)).toMatchObject({ matched: '20.00', remaining: '30.01' });
  expect(await Promise.all([t.balance(a.id), t.balance(b.id)])).toEqual(before);
  expect((await t.get(payments(a.id))).json().data).toEqual([p]);
  expect(t.queue).toHaveLength(0);
}
it('allocates across payments and movements, traces both journals, releases only a valid slice and preserves balances', () => split());
it.runIf(endpoint)('fences both sides, replay and release atomically on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await split(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('matches a supplier debit and a real return in opposite directions and keeps the original allocation', async () => {
  const t = await reconciliation();
  const purchase = await t.incoming('12391');
  const p = await t.posting(purchase.id, 'transfer', '50.00');
  const a = await t.movement('supplier', '50.00', 'debit');
  const b = await t.movement('return', '50.00', 'credit');
  expect((await t.match(b.id, p.id, '1.00')).statusCode).toBe(409);
  expect((await t.match(a.id, p.id, '50.00')).statusCode).toBe(201);
  const old = await t.draftMatch(a.id, p.id, 1);
  const reversal = await t.reverse(p, 'returned');
  expect(reversal.statusCode, reversal.body).toBe(201);
  const reverse = reversal.json();
  expect(await t.status(p.id)).toMatchObject({ eligible: true, payment: { reversed_by: reverse.id }, matched: '50.00' });
  expect(await t.status(reverse.id)).toMatchObject({ eligible: true, direction: 'credit', remaining: '50.00' });
  expect((await t.post(journal(a.id), old)).statusCode).toBe(409);
  expect((await t.match(b.id, reverse.id, '50.00')).statusCode).toBe(201);
  expect(await t.balance(purchase.id)).toMatchObject({ paid: '0.00', remaining: '122.00' });
  expect((await t.get(path + '?state=matched')).json().data).toHaveLength(2);
});

it('requires releasing allocations before clerical corrections and then blocks matching both cancelled postings', async () => {
  const t = await reconciliation();
  const p = await t.posting((await t.issue()).id, 'typo', '50.00');
  const a = await t.movement('bank', '50.00');
  expect((await t.match(a.id, p.id, '0.01')).statusCode).toBe(201);
  for (const reason of ['duplicate', 'correction', 'wrong_document']) expect((await t.reverse(p, reason)).statusCode).toBe(409);
  expect((await t.match(a.id, p.id, 1)).statusCode).toBe(201);
  const old = await t.draftMatch(a.id, p.id, '0.01');
  const result = await t.reverse(p, 'wrong_document');
  expect(result.statusCode, result.body).toBe(201);
  expect((await t.post(journal(a.id), old)).statusCode).toBe(409);
  for (const row of [p, result.json()]) {
    expect(await t.status(row.id)).toMatchObject({ eligible: false, matched: '0.00' });
    expect((await t.match(a.id, row.id, '1.00')).statusCode).toBe(409);
  }
  expect(await t.current(a.id)).toMatchObject({ matched: '0.00', state: 'unmatched' });
});

it('excludes only unmatched entries, requires a reason to reopen and checks each action shape', async () => {
  const t = await reconciliation();
  const a = await t.movement('fee', '20.00', 'debit');
  const url = journal(a.id);
  const decision = { ...review(a), action: 'exclude', reason: 'outside_books' };
  const b = await t.posting((await t.incoming('12392')).id, 'bank', '20.00');
  const draft = await t.draftMatch(a.id, b.id, '5.00');
  for (const invalid of [{ ...decision, reason: 'wrong_payment' }, { ...decision, payment: b.id }, { ...decision, amount: '20.00' },
    { ...draft, amount: '0.00' }, { ...draft, payment_review_sha256: undefined }, { ...draft, action: 'release' },
    { ...draft, action: 'reopen', reason: 'review' }, { ...draft, note: 'unstructured' }]) {
    expect((await t.post(url, invalid)).statusCode).toBe(422);
  }
  expect((await t.post(url, { ...review(a), action: 'reopen', reason: 'review' })).statusCode).toBe(409);
  const recorded = await t.post(url, decision);
  expect(recorded.statusCode, recorded.body).toBe(201);
  const excluded = await t.current(a.id);
  expect(excluded).toMatchObject({ state: 'excluded', matched: '0.00', remaining: '20.00' });
  expect((await t.match(a.id, b.id, '5.00')).statusCode).toBe(409);
  expect((await t.post(url, { ...review(excluded), action: 'reopen', reason: 'review' })).statusCode).toBe(201);
  expect((await t.match(a.id, b.id, '5.00')).statusCode).toBe(201);
  expect((await t.post(url, { ...decision, ...review(await t.current(a.id)) })).statusCode).toBe(409);
  expect((await t.get(url)).json().data.map((x: Adjustment) => x.request.action)).toEqual(['allocate', 'reopen', 'exclude']);
});

async function competing(kv?: KeyValueStore) {
  const t = await reconciliation(kv);
  const id = (await t.issue()).id;
  const p = await t.posting(id, 'left', '25.00');
  const q = await t.posting(id, 'right', '25.00');
  const a = await t.movement('left', '25.00');
  const b = await t.movement('right', '25.00');
  const c = await t.movement('third', '25.00');
  const conflicting = await Promise.all([a, b].map(row => t.draftMatch(row.id, p.id, '20.00')));
  const result = await Promise.all([a, b].map((row, i) => t.post(journal(row.id), conflicting[i]!)));
  expect(result.map(r => r.statusCode).sort()).toEqual([201, 409]);
  expect((await t.status(p.id)).remaining).toBe('5.00');
  const same = await Promise.all([p, q].map(pay => t.draftMatch(c.id, pay.id, '5.00')));
  const two = await Promise.all(same.map(body => t.post(journal(c.id), body)));
  expect(two.map(r => r.statusCode).sort()).toEqual([201, 409]);
  expect((await t.current(c.id)).remaining).toBe('20.00');
  const fresh = await t.posting(id, 'race', '12.00');
  const match = await t.draftMatch(c.id, fresh.id, '6.00');
  const rev = { action: 'reverse', reason: 'duplicate', date: fresh.date, reference: 'race-reverse', reverses: fresh.id,
    balance_token: (await t.balance(id)).balance_token };
  const race = await Promise.all([t.post(journal(c.id), match), t.post(payments(id), rev)]);
  expect(race.map(r => r.statusCode).sort()).toEqual([201, 409]);
  expect(await t.status(fresh.id)).toMatchObject(race[0]!.statusCode === 201
    ? { matched: '6.00', eligible: true } : { matched: '0.00', eligible: false });
}
it('serializes competing matches and a simultaneous clerical reversal', () => competing());
it.runIf(endpoint)('serializes allocations racing on either side or against cancellation in DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await competing(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('requires both write grants and both document reads for every adjustment, keeping accounts and modes isolated', async () => {
  const t = await reconciliation();
  const p = await t.posting((await t.issue()).id, 'owner', '100.00');
  const a = await t.movement('owner', '100.00');
  const url = journal(a.id);
  const draft = await t.draftMatch(a.id, p.id, '50.00');
  const other = await t.create('owner');
  await t.join(t.company, 'advisor', 'accountant');
  for (const identity of [t.as('owner', 'live'), t.as('owner', 'test', other.id), t.as('intruder')]) {
    expect((await t.get(cash(p.id), identity)).statusCode).toBe(404);
    expect((await t.get(url, identity)).statusCode).toBe(404);
    expect((await t.post(url, draft, identity)).statusCode).toBe(404);
  }
  for (const scope of read) {
    const key = t.keyFor(...read.filter(x => x !== scope));
    expect((await t.get(cash(p.id), key)).statusCode).toBe(403);
    expect((await t.get(url, key)).statusCode).toBe(403);
  }
  for (const headers of [t.as('advisor'), t.keyFor(...read), t.keyFor('statements:write', ...read.slice(1)),
    ...write.map(scope => t.keyFor(...write.filter(x => x !== scope)))]) {
    expect((await t.post(url, draft, headers)).statusCode).toBe(403);
  }
  expect((await t.post(url, draft, t.keyFor(...write))).statusCode).toBe(201);
  for (const route of [url, cash(p.id)]) {
    const result = await t.get(route, t.as('advisor'));
    expect(result.statusCode).toBe(200);
    expect(result.headers['cache-control']).toBe('private, no-store');
    expect(result.json().data[0].actor.type).toBe('api_key');
  }
});

it('refuses a second release even after new money is matched, and fails closed on damaged cross-index evidence', async () => {
  const t = await reconciliation();
  const p = await t.posting((await t.issue()).id, 'evidence', '50.00');
  const a = await t.movement('bank', '50.00');
  for (const value of ['10.00', 1, '10.00']) expect((await t.match(a.id, p.id, value)).statusCode).toBe(201);
  expect((await t.match(a.id, p.id, 1)).statusCode).toBe(409);
  expect(await t.current(a.id)).toMatchObject({ version: 3, remaining: '40.00' });
  const draft = await t.draftMatch(a.id, p.id, '20.00');
  const index = keys.statementByPayment(t.scope, p.id, 3);
  const saved = await t.kv.get(index);
  await t.kv.put({ ...saved!, record_sha256: '6'.repeat(64) });
  expect((await t.get(cash(p.id))).statusCode).toBe(503);
  expect((await t.post(journal(a.id), draft)).statusCode).toBe(503);
  await t.kv.put(saved!);
  const raw = await t.kv.get(keys.statementEntry(t.scope, a.id, 3));
  await t.kv.put({ ...raw!, matched_after: '9.99' });
  expect((await t.get(journal(a.id))).statusCode).toBe(503);
  expect((await t.get(cash(p.id))).statusCode).toBe(503);
  expect((await t.post(journal(a.id), draft)).statusCode).toBe(503);
});

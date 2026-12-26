import { expect, it } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { keys } from '../src/repo/index.js';
import { canonical } from '../src/v1/canonical.js';
import { sha256 } from '../src/v1/invoice-files.js';
import type { Classification, ClassificationInput } from '../src/v1/purchase-classification-schema.js';
import type { Purchase } from '../src/v1/purchases-schema.js';
import { books, payment, purchasePath } from './support/books.js';
import { NOW } from './support/companies.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
const read = 'received_invoices:read';
const write = 'received_invoices:review';
const path = (id: string) => purchasePath + '/' + id + '/classifications';
const period = '/v1/period_exports';
type Book = Awaited<ReturnType<typeof books>>;
function assign(p: Purchase): ClassificationInput {
  return { review: p.review, source_sha256: p.sha256, body_index: p.body_index, previous_sha256: null, version: 0,
    reason: 'initial', category: 'transport', action: 'assign' };
}
function after(prior: Classification) {
  return { previous_sha256: prior.record_sha256, version: prior.version };
}
async function close(t: Book) {
  const snapshot = await t.post(period, { period: '2026-12' });
  expect(snapshot.statusCode, snapshot.body).toBe(201);
  const loaded = await t.get(period + '/' + snapshot.json().id);
  expect(loaded.statusCode).toBe(200);
  expect(sha256(canonical(loaded.json().report))).toBe(snapshot.json().sha256);
  return loaded.json();
}

async function cycle(store?: KeyValueStore) {
  const t = await books(store);
  const p: Purchase = await t.incoming('2819');
  const first = assign(p);
  const url = path(p.id);
  const prior = await t.get(url);
  expect(prior.json()).toMatchObject({ data: [], has_more: false, next_cursor: null });
  const a = await t.post(url, first);
  expect(a.statusCode, a.body).toBe(201);
  expect(a.headers['cache-control']).toContain('no-store');
  const { record_sha256, ...entry } = a.json();
  expect(record_sha256).toBe(sha256(canonical(entry)));
  expect(entry).toMatchObject({ version: 1, purchase: p.id, body_index: 1, previous_sha256: null, actor: { type: 'user', id: 'owner' } });
  const saved = await close(t);
  expect(saved.report.classifications).toEqual([a.json()]);
  const before = await t.balance(p.id);
  const change = { ...first, ...after(a.json()), category: 'services', reason: 'correction' };
  const b = await t.post(url, change);
  expect(b.statusCode, b.body).toBe(201);
  const again = await t.post(url, first);
  expect(again.statusCode).toBe(200);
  expect(again.json()).toEqual(a.json());
  const reopen = { ...first, ...after(b.json()), action: 'reopen', category: null, reason: 'missing_evidence' };
  const c = await t.post(url, reopen);
  expect(c.statusCode, c.body).toBe(201);
  const check = await close(t);
  expect(check.report.classifications).toEqual([a.json(), b.json(), c.json()]);
  expect(check.report.exceptions).toContainEqual(expect.objectContaining({ code: 'supplier_classification', id: p.id,
    status: 'missing_evidence', version: 3, body_index: 1 }));
  expect(check.totals.payable).toEqual(saved.totals.payable);
  expect(await t.balance(p.id)).toEqual(before);
  const restored = await t.post(url, { ...first, ...after(c.json()), category: 'services', reason: 'reviewed' });
  expect(restored.statusCode).toBe(201);
  expect((await t.get(period + '/' + saved.id)).json()).toEqual(saved);
  expect((await t.get(purchasePath + '/' + p.id)).json()).toEqual(p);
  expect((await t.post(purchasePath + '/' + p.id + '/payments', payment('one', '61.00', before.balance_token))).statusCode).toBe(201);
  const last = await close(t);
  expect(last.report.classifications).toHaveLength(4);
  expect(last.totals.payable).toMatchObject({ posted: '61.00', closing_net: '61.00' });
  expect(last.report.exceptions.filter((row: { code: string }) => row.code === 'supplier_classification')).toEqual([]);
  const page = await t.get(url + '?limit=2');
  expect(page.json().data).toEqual([restored.json(), c.json()]);
  expect(page.headers.link).toContain('rel="next"');
  const cursor = page.json().next_cursor;
  expect((await t.get(url + '?cursor=' + cursor)).json().data).toEqual([b.json(), a.json()]);
  const other = await t.incoming('2820');
  expect((await t.get(path(other.id) + '?cursor=' + cursor)).json().code).toBe('invalid_cursor');
  expect(t.queue).toEqual([]);
}

it('restates a category after export, keeping original decisions, approvals, balances and cash', () => cycle());

async function concurrent(store?: KeyValueStore) {
  const t = await books(store);
  const p = await t.incoming('1219');
  const url = path(p.id);
  const first = assign(p);
  const results = await Promise.all([t.post(url, first), t.post(url, first)]);
  expect(results.map(a => a.statusCode).sort()).toEqual([200, 201]);
  const slot = results[0]!.json();
  expect(slot).toEqual(results[1]!.json());
  const payload = { ...first, ...after(slot), reason: 'reallocation' };
  const race = await Promise.all([t.post(url, { ...payload, category: 'software' }), t.post(url, { ...payload, category: 'travel' })]);
  expect(race.map(a => a.statusCode).sort()).toEqual([201, 409]);
  expect((await t.get(url)).json().data).toEqual([race.find(entry => entry.statusCode === 201)!.json(), slot]);
}
it('serializes competing categories and replays lost replies in memory', () => concurrent());

for (const run of [cycle, concurrent]) it.runIf(endpoint)('enforces ' + run.name + ' on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await run(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('limits classification, evidence and events to the correct company, mode, principal and grants', async () => {
  const t = await books();
  const p = await t.incoming('312');
  const url = path(p.id);
  const input = assign(p);
  const other = await t.create('owner');
  await t.join(t.company, 'reviewer', 'accountant');
  expect((await t.get(url, t.as('reviewer'))).statusCode).toBe(200);
  expect((await t.post(url, input, t.as('reviewer'))).statusCode).toBe(403);
  for (const foreign of [t.as('nobody'), t.as('owner', 'test', other.id), t.as('owner', 'live')]) {
    expect((await t.get(url, foreign)).statusCode).toBe(404);
    expect((await t.post(url, input, foreign)).statusCode).toBe(404);
  }
  expect((await t.get(url, t.keyFor('invoices:read'))).statusCode).toBe(403);
  expect((await t.get(url, t.keyFor(read))).statusCode).toBe(200);
  for (const [scopes, agent] of [[[read], false], [[write], false], [[read, write], true], [null, false]] as const) {
    const headers = t.as(t.key({ company: p.company, account: t.company.account }, 'test', scopes, agent));
    expect((await t.post(url, input, headers)).statusCode).toBe(403);
  }
  const key = t.keyFor(read, write);
  const result = await t.post(url, input, key);
  expect(result.statusCode, result.body).toBe(201);
  expect(result.json().actor.type).toBe('api_key');
  expect((await t.post(url, input)).statusCode).toBe(409);
  expect((await t.post(url, input, key)).statusCode).toBe(200);
  for (const grant of [read, 'invoices:read']) {
    const feed = await t.get('/v1/events', t.keyFor('events:read', grant));
    expect(feed.statusCode, feed.body).toBe(200);
    const entries = feed.json().data.filter((row: { type: string }) => row.type === 'purchase.classified');
    expect(entries.map((row: { data: unknown }) => row.data)).toEqual(grant === read ? [{ id: p.id, version: 1, body_index: 1 }] : []);
  }
});

it('refuses mismatched bodies, stale hashes, duplicate categories, invalid transitions and extra fields', async () => {
  const t = await books();
  const p = await t.incoming('98');
  const url = path(p.id);
  const input = assign(p);
  for (const invalid of [{ category: 'made_up' }, { category: null }, { notes: 'extra' }, { action: 'reopen' }, { reason: 'reviewed' }]) {
    expect((await t.post(url, { ...input, ...invalid })).statusCode).toBe(422);
  }
  for (const change of [{ body_index: 2 }, { source_sha256: 'a'.repeat(64) }, { review: (await t.incoming('99')).review }]) {
    expect((await t.post(url, { ...input, ...change })).json().code).toBe('purchase_review_conflict');
  }
  const entry = (await t.post(url, input)).json();
  const next = { ...input, ...after(entry), category: 'software', reason: 'correction' };
  for (const invalid of [{ version: 5 }, { previous_sha256: 'c'.repeat(64) }, { category: 'transport' }, { reason: 'reviewed' }]) {
    expect((await t.post(url, { ...next, ...invalid })).statusCode).toBe(409);
  }
  expect((await t.get(url)).json().data).toEqual([entry]);
});

it('fails closed on a broken classification chain in a page or a period report and on missing approval', async () => {
  const t = await books();
  const p = await t.incoming('86');
  const url = path(p.id);
  const input = assign(p);
  const entry = (await t.post(url, input)).json();
  const next = { ...input, ...after(entry), category: 'software', reason: 'correction' };
  expect((await t.post(url, next)).statusCode).toBe(201);
  const key = keys.purchaseClassification(t.scope, p.id, 1);
  const first = (await t.kv.get(key))!;
  await t.kv.put({ ...first, category: 'goods' });
  expect((await t.get(url + '?limit=1')).statusCode).toBe(503);
  expect((await t.post(period, { period: '2026-12' })).statusCode).toBe(503);
  await t.kv.delete(key);
  expect((await t.get(url)).statusCode).toBe(503);
  expect((await t.post(period, { period: '2026-12' })).statusCode).toBe(503);
  await t.kv.put(first);
  await t.kv.delete(keys.purchaseReview(t.scope, p.received_invoice, 1));
  expect((await t.post(url, next)).statusCode).toBe(503);
});

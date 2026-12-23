import { expect, it } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { keys } from '../src/repo/index.js';
import type { PaymentReview } from '../src/v1/statement-matching-schema.js';
import { NOW } from './support/companies.js';
import { cash, read, reconciliation } from './support/statements.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
const path = '/v1/payment_reconciliations';
async function query(kv?: KeyValueStore) {
  const t = await reconciliation(kv);
  const a = (await t.issue()).id;
  const b = (await t.incoming('12385')).id;
  const one = await t.posting(a, 'first', '30.00');
  const two = await t.posting(a, 'second', '30.00');
  const three = await t.posting(b, 'third', '16.50');
  const four = await t.posting(b, 'fourth', '16.50');
  const cancelled = (await t.reverse(four, 'duplicate')).json();
  const returned = (await t.reverse(three, 'returned')).json();
  const movement = await t.movement('batch', '38.00', 'credit', '2026-11-30');
  expect((await t.match(movement.id, one.id, '30.00')).statusCode).toBe(201);
  expect((await t.match(movement.id, two.id, '8.00')).statusCode).toBe(201);
  const select = async (filters: string) => {
    const response = await t.get(path + filters, t.keyFor(...read));
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    return (response.json().data as PaymentReview[]).map(item => item.payment.id).sort();
  };
  expect(await select('')).toEqual([two.id, three.id, returned.id].sort());
  expect(await select('?direction=credit&side=payable')).toEqual([returned.id]);
  expect(await select('?direction=debit')).toEqual([three.id]);
  expect(await select('?state=matched&document=' + a)).toEqual([one.id]);
  expect(await select('?period=2026-12&state=partial')).toEqual([two.id]);
  expect(await select('?period=2026-11&state=all')).toEqual([]);
  expect(await select('?state=cancelled')).toEqual([four.id, cancelled.id].sort());
  expect(await select('?state=unmatched')).toEqual([three.id, returned.id].sort());
  expect(await select('?state=all')).toHaveLength(6);
  const partial = (await t.get(path + '?state=partial')).json().data[0];
  const detail = (await t.get(cash(two.id))).json();
  expect(partial).toMatchObject({ remaining: '22.00', payment: { document: a }, review_sha256: detail.review_sha256 });
  expect(partial).not.toHaveProperty('data');
  expect(partial).not.toHaveProperty('account');
  expect(partial).not.toHaveProperty('evidence_sha256');
  expect((await t.balance(a)).remaining).toBe('62.00');
  expect((await t.balance(b)).remaining).toBe('122.00');
}
it('finds available cash by payment month, direction and document without suggesting a match from equal amounts', () => query());
it.runIf(endpoint)('keeps book corrections distinct from actual returns on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await query(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});
it('returns a bounded page, follows an empty cursor and isolates new and existing companies', async () => {
  const t = await reconciliation();
  const a = (await t.issue()).id;
  const first = await t.posting(a, 'first', '30.00');
  const b = (await t.incoming('12386')).id;
  for (let n = 0; n < 10; n++) await t.posting(b, 'small-' + n, '0.01');
  const page = await t.get(path + '?limit=100');
  expect(page.json().data).toHaveLength(10);
  expect(page.json().has_more).toBe(true);
  const all = page.json().data.map((r: PaymentReview) => r.payment.id);
  expect(all).toEqual([...all].sort().reverse());
  const last = page.json().next_cursor;
  const final = (await t.get(path + '?limit=100&cursor=' + encodeURIComponent(last))).json().data;
  expect(final).toHaveLength(1);
  const firstInList = page.json().data[0].payment.document;
  const selected = firstInList === a ? b : a;
  const filtered = path + '?limit=1&document=' + selected;
  const empty = await t.get(filtered);
  expect(empty.json().data).toEqual([]);
  expect(empty.headers.link).toContain('document=' + selected);
  const cursor = empty.json().next_cursor;
  expect((await t.get(path + '?cursor=' + encodeURIComponent(cursor))).statusCode).toBe(400);
  const other = await t.create('owner');
  expect((await t.get(path, t.as('owner', 'test', other.id))).json().data).toEqual([]);
  expect((await t.get(path + '?document=' + a, t.as('owner', 'live'))).json().data).toEqual([]);
  expect((await t.get(path, t.as('stranger'))).statusCode).toBe(404);
  for (const scope of read) {
    expect((await t.get(path, t.keyFor(...read.filter(x => x !== scope)))).statusCode).toBe(403);
  }
  expect((await t.get(path + '?state=unknown')).statusCode).toBe(400);
  const m = await t.movement('partial', '5.00');
  expect((await t.match(m.id, first.id, '1.00')).statusCode).toBe(201);
  const index = await t.kv.get(keys.statementByPayment(t.scope, first.id, 1));
  await t.kv.put({ ...index!, record_sha256: '6'.repeat(64) });
  const result = await t.get(path + '?document=' + a);
  if (result.json().has_more && !result.json().data.length) {
    expect((await t.get(path + '?document=' + a + '&cursor=' + encodeURIComponent(result.json().next_cursor))).statusCode).toBe(503);
  } else expect(result.statusCode).toBe(503);
});

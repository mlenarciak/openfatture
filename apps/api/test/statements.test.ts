import { expect, it } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { keys } from '../src/repo/index.js';
import { canonical } from '../src/v1/canonical.js';
import { sha256 } from '../src/v1/invoice-files.js';
import { exampleInput as booking, type Movement } from '../src/v1/statements-schema.js';
import { books } from './support/books.js';
import { NOW } from './support/companies.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
const path = '/v1/statement_movements';
const read = ['statements:read', 'collections:read', 'invoices:read', 'received_invoices:read'];
const write = ['statements:write', ...read.slice(1)];
async function imports(kv?: KeyValueStore) {
  const t = await books(kv);
  const key = t.keyFor(...write);
  const issued = await t.issue();
  const open = await t.balance(issued.id);
  const attempts = await Promise.all([t.post(path, booking), t.post(path, booking, key)]);
  expect(attempts.map(row => row.statusCode).sort(), attempts.map(item => item.body).join()).toEqual([200, 201]);
  const first: Movement = attempts[0]!.json();
  expect(attempts[1]!.json()).toEqual(first);
  expect(first).toMatchObject({ ...booking, company: t.company.id, livemode: false, state: 'unmatched', remaining: '40.00', matched: '0.00', version: 0 });
  const { review_sha256, ...unsigned } = first;
  expect(review_sha256).toBe(sha256(canonical(unsigned)));
  const url = path + '/' + first.id;
  const again = await t.post(path, { ...booking, evidence_sha256: 'c'.repeat(64) });
  expect(again.statusCode, again.body).toBe(200);
  expect(again.json()).toEqual(first);
  expect((await t.get(url, t.keyFor(...read))).json()).toEqual(first);
  for (const change of [{ direction: 'debit' }, { amount: '40.01' }, { date: '2026-12-02' }]) {
    const conflict = await t.post(path, { ...booking, ...change });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().code).toBe('statement_conflict');
  }
  expect((await t.get(path)).json().data).toEqual([first]);
  expect((await t.get(url)).headers['cache-control']).toBe('private, no-store');
  // Another real entry with the same amount, or the same reference on a different account, stays distinct.
  for (const variant of [{ reference_sha256: 'c'.repeat(64) }, { account: 'second' }]) {
    expect((await t.post(path, { ...booking, ...variant }, key)).statusCode).toBe(201);
  }
  expect((await t.get(path + '?direction=credit&period=2026-12')).json().data).toHaveLength(3);
  expect(await t.balance(issued.id)).toEqual(open);
  expect((await t.get(t.doc(issued.id) + '/payments')).json().data).toEqual([]);
  expect(t.queue).toHaveLength(0);
}
it('imports a booking once across actors and overlapping files, retains its proof and never records a payment', () => imports());
it.runIf(endpoint)('fences the statement reference on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await imports(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('rejects raw data, non-EUR amounts, invalid days and incomplete references', async () => {
  const t = await books();
  for (const invalid of [{ currency: 'USD' }, { amount: '0.00' }, { amount: '40.0' }, { amount: '-5.00' }, { amount: '0.005' }, { date: '2026-02-29' },
    { date: 'bad' }, { reference_sha256: 'short' }, { direction: 'deposit' }, { account: 'IT00X0000000000000000000000' },
    { iban: 'bank-data' }, { description: 'private' }, { reference: 'secret' }, { evidence_sha256: undefined }]) {
    const out = await t.post(path, { ...booking, ...invalid });
    expect(out.statusCode, JSON.stringify(invalid) + out.body).toBe(422);
  }
  for (const invalid of [{ date: '2026-12-08' }, { evidence_sha256: booking.reference_sha256 }]) {
    expect((await t.post(path, { ...booking, ...invalid })).statusCode).toBe(409);
  }
  expect((await t.get(path)).json().data).toEqual([]);
});

it('isolates companies, modes and unrelated grants, including old full keys and third-party account credentials', async () => {
  const t = await books();
  const other = await t.create('owner');
  const first = (await t.post(path, booking)).json();
  const url = path + '/' + first.id;
  for (const headers of [t.as('owner', 'test', other.id), t.as('unauthorized'), t.as('owner', 'live')]) {
    expect((await t.get(url, headers)).statusCode).toBe(404);
  }
  for (const headers of [t.as('owner', 'test', other.id), t.as('owner', 'live')]) {
    const created = await t.post(path, booking, headers);
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json().id).not.toBe(first.id);
  }
  for (const scope of read) {
    const headers = t.keyFor(...read.filter(x => x !== scope));
    expect((await t.get(path, headers)).statusCode).toBe(403);
    expect((await t.get(url, headers)).statusCode).toBe(403);
  }
  for (const scope of write) {
    expect((await t.post(path, booking, t.keyFor(...write.filter(x => x !== scope)))).statusCode).toBe(403);
  }
  const owner = { account: t.company.account, company: t.company.id };
  for (const headers of [t.keyFor(...read), t.as(t.key(owner, 'test')), t.as(t.key(owner, 'test', write, true)),
    { ...t.as(t.key({ account: owner.account }, 'test', write)), 'openfatture-company': owner.company }]) {
    expect((await t.post(path, booking, headers)).statusCode).toBe(403);
  }
});

it('requires a new staff grant and leaves an accountant read-only', async () => {
  const t = await books();
  for (const role of ['viewer', 'approver', 'member', 'accountant'] as const) {
    await t.join(t.company, role, role);
    expect((await t.get(path, t.as(role))).statusCode).toBe(role === 'accountant' ? 200 : 403);
    expect((await t.post(path, booking, t.as(role))).statusCode).toBe(403);
  }
  const member = '/v1/companies/' + t.company.id + '/members/member';
  const updated = await t.call({ method: 'PATCH', url: member, headers: { ...t.as(), 'if-match': '"1"' },
    payload: { role: 'member', scopes: write } });
  expect(updated.statusCode, updated.body).toBe(200);
  expect((await t.post(path, booking, t.as('member'))).statusCode).toBe(201);
  expect((await t.get(path, t.as('accountant'))).json().data).toHaveLength(1);
});

it('binds filtered cursors even across an empty page and checks the stored review digest', async () => {
  const t = await books();
  const first = (await t.post(path, booking)).json();
  t.advance(1);
  await t.post(path, { ...booking, account: 'secondary', direction: 'debit', date: '2026-11-30' });
  const base = path + '?direction=credit&period=2026-12&account=main&state=unmatched&limit=1';
  const page = await t.get(base);
  expect(page.json().data).toEqual([]);
  expect(page.json().has_more).toBe(true);
  expect(page.headers.link).toContain('period=2026-12');
  const suffix = '&cursor=' + encodeURIComponent(page.json().next_cursor);
  expect((await t.get(base + suffix)).json().data).toEqual([first]);
  for (const replacement of ['2026-11', 'other', 'credit']) {
    const changed = replacement === '2026-11' ? base.replace('2026-12', replacement) : base.replace('main', replacement);
    expect((await t.get(changed + suffix)).statusCode).toBeGreaterThanOrEqual(400);
  }
  const raw = await t.kv.get(keys.entity(t.scope, 'STM', first.id));
  await t.kv.put({ ...raw!, date: '2026-11-28' });
  expect((await t.get(path + '/' + first.id)).statusCode).toBe(503);
  expect((await t.get(path)).statusCode).toBe(503);
});

it('provisions and revokes an explicit company key but never delegates statements to an agent or account-wide operator', async () => {
  const t = await books();
  const issue = { name: 'Fictional statement connector', mode: 'test', scopes: write, expires_at: null };
  const make = await t.post('/v1/api_keys', issue);
  expect(make.statusCode, make.statusCode === 201 ? '' : make.body).toBe(201);
  const { secret, key } = make.json();
  expect(key.scopes).toEqual(expect.arrayContaining(write));
  const bearer = { authorization: 'Bearer ' + secret };
  const created = await t.post(path, booking, bearer);
  expect(created.statusCode, created.body).toBe(201);
  expect(created.json().actor).toEqual({ type: 'api_key', id: key.id });
  expect((await t.post('/v1/api_keys', { ...issue, agent: true })).statusCode).toBe(422);
  expect((await t.post('/v1/api_keys?owner=account', issue)).statusCode).toBe(422);
  const revoked = await t.call({ method: 'DELETE', url: '/v1/api_keys/' + key.id, headers: t.as() });
  expect(revoked.statusCode).toBe(204);
  expect((await t.get(path, bearer)).statusCode).toBe(401);
  expect((await t.get(path)).json().data).toEqual([created.json()]);
});

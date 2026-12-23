import { expect, it } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { keys } from '../src/repo/index.js';
import { canonical } from '../src/v1/canonical.js';
import { sha256 } from '../src/v1/invoice-files.js';
import type { Header } from '../src/v1/customer-notices-schema.js';
import { books } from './support/books.js';
import { NOW } from './support/companies.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
const cases = '/v1/transmission_exceptions';
const sent = cases + '/summary';
const read = ['invoices:read', 'communications:read'];
const write = ['invoices:read', 'communications:write', 'transmissions:write'];
const at = ({ version, previous_sha256, review_sha256 }: Header) => ({ version, previous_sha256, review_sha256 });
const note = (row: Header) => ({ ...at(row), action: 'record', method: 'email', notified_on: row.available_at,
  reason: null, availability_explained: true, evidence_sha256: 'c'.repeat(64) });
const withdraw = (row: Header) => ({ ...at(row), action: 'withdraw', method: null, notified_on: null,
  reason: 'wrong_recipient', availability_explained: false, evidence_sha256: null });
const mc = { test_scenario: { outcome: 'MC' } };

async function setup(kv?: KeyValueStore) {
  const t = await books(kv);
  const id = await t.draft();
  const issued = await t.deliver(id, mc);
  const path = t.doc(id) + '/transmissions/1/customer_notices';
  expect(issued).toMatchObject({ status: 'not_delivered', fiscal_issuance: 'issued' });
  return { ...t, id, issued, path };
}

async function cycle(kv?: KeyValueStore) {
  const t = await setup(kv);
  const balance = await t.balance(t.id);
  const raw = await t.get(t.path, t.keyFor(...read));
  expect(raw.statusCode, raw.body).toBe(200);
  expect(raw.headers['cache-control']).toContain('no-store');
  const current = raw.json();
  expect(current).toMatchObject({ invoice: t.id, status: 'needed', version: 0, data: [], livemode: false, company: t.company.id,
    sdi_id: t.issued.sdi.sdi_id, available_at: t.issued.sdi.available_at, review_sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
  const list = (await t.get(cases + '?reason=customer_notice')).json();
  const row = list.data[0];
  expect(row).toMatchObject({ state: 'open', invoice: t.id, reason: 'customer_notice', customer_notice_version: 0 });
  const item = cases + '/' + row.id;
  const snapshot = { invoice_version: row.invoice_version, attempt_version: row.attempt_version };
  const ack = await t.post(item + '/acknowledge', snapshot);
  expect(ack.statusCode).toBe(200);
  expect((await t.get(sent)).json().page).toMatchObject({ acknowledged: 1, open: 0, customer_notice: 1 });
  expect((await t.get(t.path)).json()).toEqual(current);

  const report = note(current);
  const [one, two] = await Promise.all([t.post(t.path, report), t.post(t.path, report)]);
  expect([one.statusCode, two.statusCode].sort(), one.body + two.body).toEqual([200, 201]);
  expect(one.json()).toEqual(two.json());
  const { record_sha256, ...unsigned } = one.json();
  expect(record_sha256).toBe(sha256(canonical(unsigned)));
  expect((await t.get(cases)).json().data).toEqual([]);
  expect((await t.get(sent)).json().page).toMatchObject({ invoices_examined: 1, acknowledged: 0, open: 0, customer_notice: 0 });
  expect((await t.get(item)).json()).toMatchObject({ state: 'clear', customer_notice_version: 1, reason: null });
  expect((await t.post(item + '/acknowledge', snapshot)).statusCode).toBe(409);
  expect((await t.post(t.path, { ...report, method: 'pec' })).statusCode).toBe(409);
  expect((await t.post(t.path, report, t.keyFor(...write))).statusCode).toBe(409);
  const before = (await t.get(t.path)).json();
  expect(before).toMatchObject({ status: 'reported', version: 1, previous_sha256: record_sha256, data: [one.json()] });
  expect((await t.post(t.path, note(before))).statusCode).toBe(409);

  const undo = await t.post(t.path, withdraw(before));
  expect(undo.statusCode, undo.body).toBe(201);
  expect((await t.get(item)).json()).toMatchObject({ state: 'acknowledged', customer_notice_version: 2, reason: 'customer_notice' });
  expect((await t.post(t.path, report)).json()).toEqual(one.json());
  const page = await t.get(t.path + '?limit=1');
  expect(page.json()).toMatchObject({ status: 'needed', version: 2, data: [undo.json()], has_more: true });
  const cursor = t.path + '?cursor=' + page.json().next_cursor;
  expect(page.headers.link).toContain(page.json().next_cursor);
  expect((await t.get(cursor)).json().data).toEqual([one.json()]);
  const key = t.keyFor(...write);
  const rereport = await t.post(t.path, { ...note(page.json()), method: 'pec', evidence_sha256: 'b'.repeat(64) }, key);
  expect(rereport.statusCode, rereport.body).toBe(201);
  expect(rereport.json()).toMatchObject({ actor: { type: 'api_key' }, version: 3 });
  expect((await t.get(cursor)).json().code).toBe('invalid_cursor');
  expect((await t.get(t.path)).json().data).toEqual([rereport.json(), undo.json(), one.json()]);
  expect((await t.get(t.doc(t.id))).json()).toEqual(t.issued);
  expect(await t.balance(t.id)).toEqual(balance);
  expect(t.queue).toHaveLength(0);
}

it('opens a separate MC follow-up, records once, withdraws and corrects without changing the sale or cash', () => cycle());
it.runIf(endpoint)('fences concurrent reports on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await cycle(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('refuses another company, mode, attempt or missing scope, a different invoice or a non-MC outcome', async () => {
  const t = await setup();
  const report = note((await t.get(t.path)).json());
  const other = await t.create('owner');
  for (const headers of [t.as('owner', 'test', other.id), t.as('unauthorized'), t.as('owner', 'live')]) {
    expect((await t.get(t.path, headers)).statusCode).toBe(404);
    expect((await t.post(t.path, report, headers)).statusCode).toBe(404);
  }
  for (const scope of read) expect((await t.get(t.path, t.keyFor(scope))).statusCode).toBe(403);
  for (const scope of write) {
    expect((await t.post(t.path, report, t.keyFor(...write.filter(value => value !== scope)))).statusCode).toBe(403);
  }
  const clean = t.doc((await t.issue()).id) + '/transmissions/1/customer_notices';
  const peer = t.doc((await t.deliver(await t.draft(), mc)).id) + '/transmissions/1/customer_notices';
  expect((await t.get(clean)).statusCode).toBe(404);
  expect((await t.post(clean, report)).statusCode).toBe(404);
  expect((await t.post(peer, report)).statusCode).toBe(409);
  expect((await t.post(t.path.replace('/1/', '/2/'), report)).statusCode).toBe(404);
});

it('requires separate contact evidence, an explicit declaration and a valid Rome date', async () => {
  const t = await setup();
  const report = note((await t.get(t.path)).json());
  const tx = await t.kv.get(keys.transmission(t.scope, t.id, 1));
  const attempt = tx!.attempt as { notifications: { xml: { sha256: string } }[] };
  for (const bad of [{ method: null }, { email: 'accounts@example.invalid' }, { availability_explained: false },
    { evidence_sha256: null }, { evidence_sha256: attempt.notifications[0]!.xml.sha256 }, { reason: 'wrong_recipient' },
    { notified_on: '2024-01-01' }, { notified_on: '2027-01-01' }]) {
    expect((await t.post(t.path, { ...report, ...bad })).statusCode, JSON.stringify(bad)).toBe(422);
  }
  expect((await t.get(t.path)).json().data).toEqual([]);
  expect((await t.get(sent)).json().page.customer_notice).toBe(1);
});

it('refuses to conceal an MC under a corrupted report', async () => {
  const t = await setup();
  const report = note((await t.get(t.path)).json());
  expect((await t.post(t.path, report)).statusCode).toBe(201);
  const key = keys.customerNotice(t.scope, t.id, 1, 1);
  await t.kv.put({ ...(await t.kv.get(key))!, method: 'other' });
  for (const route of [t.path, sent, cases]) expect((await t.get(route)).statusCode).toBe(503);
});

it('refuses a stale declaration while evidence needs operator attention and reopens work on a changed revision', async () => {
  const t = await setup();
  const report = note((await t.get(t.path)).json());
  const key = keys.entity(t.scope, 'INV', t.id);
  const old = (await t.kv.get(key))!;
  const sdi = old.sdi as Record<string, string>;
  await t.kv.put({ ...old, version: t.issued.version + 1, sdi: { ...sdi, operator_alarm: true } });
  expect((await t.get(t.path)).json()).toMatchObject({ status: 'unavailable', review_sha256: null });
  expect((await t.get(sent)).json().page).toMatchObject({ open: 1, evidence_conflict: 1, customer_notice: 0 });
  expect((await t.post(t.path, report)).statusCode).toBe(409);
  await t.kv.put({ ...old, version: t.issued.version + 2 });
  expect((await t.post(t.path, report)).statusCode).toBe(409);
  const first = await t.post(t.path, note((await t.get(t.path)).json()));
  expect(first.statusCode).toBe(201);
  expect((await t.get(sent)).json().page.open).toBe(0);
  await t.kv.put({ ...old, version: t.issued.version + 3 });
  const changed = (await t.get(t.path)).json();
  expect(changed).toMatchObject({ status: 'needed', version: 1, data: [first.json()] });
  expect((await t.get(sent)).json().page).toMatchObject({ open: 1, customer_notice: 1 });
  expect((await t.post(t.path, note(changed))).statusCode).toBe(201);
  expect((await t.get(t.path)).json().version).toBe(2);
});

it('allows exactly one report from two different callers racing to document one contact', async () => {
  const t = await setup();
  const report = note((await t.get(t.path)).json());
  const results = await Promise.all([t.post(t.path, report), t.post(t.path, report, t.keyFor(...write))]);
  expect(results.map(response => response.statusCode).sort()).toEqual([201, 409]);
  expect((await t.get(t.path)).json().data).toEqual([results.find(response => response.statusCode === 201)!.json()]);
  expect((await t.get(sent)).json().page.open).toBe(0);
});

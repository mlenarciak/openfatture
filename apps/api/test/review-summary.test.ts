import { expect, it, vi } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { keys } from '../src/repo/index.js';
import { books, purchasePath } from './support/books.js';
import { NOW } from './support/companies.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
const incoming = '/v1/purchase_inbox/summary';
const search = '/v1/purchase_inbox/search';
const cases = '/v1/transmission_exceptions';
const sent = cases + '/summary';
const read = 'received_invoices:read';
const invoices = 'invoices:read';
const rejection = { test_scenario: { outcome: 'NS', errors: ['00423'] } };

async function pages(store?: KeyValueStore) {
  const t = await books(store);
  const a = await t.incoming('6001', 'missing', false);
  const b = await t.incoming('6002');
  const held = await t.post('/v1/received_invoices/' + a.id + '/reviews', {
    body_index: 1, version: 0, sha256: a.sha256, reason: 'missing_evidence', action: 'hold',
  });
  expect(held.statusCode).toBe(200);
  const [file, detail] = await Promise.all([t.get(incoming, t.keyFor(read)), t.post(search, {})]);
  expect(file.statusCode, file.body).toBe(200);
  expect(file.headers['cache-control']).toContain('no-store');
  expect(file.json()).toEqual({ object: 'purchase_inbox_summary', company: t.company.id, livemode: false,
    observed_at: NOW.toISOString(), has_more: false, next_cursor: null, page: detail.json().page });
  expect(file.json().page).toMatchObject({ files_examined: 2, held: 1, missing_metadata: 1, approved: 1, unclassified: 1 });
  const path = purchasePath + '/' + b.id + '/classifications';
  const base = { source_sha256: b.sha256, review: b.review, body_index: 1 };
  const entry = await t.post(path, { ...base, previous_sha256: null, version: 0, reason: 'initial', category: 'goods', action: 'assign' });
  expect(entry.statusCode).toBe(201);
  expect((await t.post(path, { ...base, previous_sha256: entry.json().record_sha256, version: 1,
    reason: 'needs_review', category: null, action: 'reopen' })).statusCode).toBe(201);
  expect((await t.get(incoming)).json().page).toMatchObject({ approved: 1, unclassified: 0, reopened: 1 });
  const id = await t.draft();
  await t.deliver(id, rejection);
  await t.issue();
  await t.draft();
  const sales = await t.get(sent, t.keyFor(invoices));
  expect(sales.statusCode, sales.body).toBe(200);
  expect(sales.headers['cache-control']).toContain('no-store');
  expect(sales.json()).toEqual({ object: 'transmission_exception_summary', company: t.company.id, livemode: false,
    observed_at: expect.any(String), has_more: false, next_cursor: null,
    page: { invoices_examined: 2, open: 1, acknowledged: 0, rejected: 1, provider_refused: 0, submission_overdue: 0,
      outcome_overdue: 0, evidence_conflict: 0, unknown_outcome: 0, customer_notice: 0 } });
  const [active] = (await t.get(cases)).json().data;
  expect(active.invoice).toBe(id);
  expect((await t.post(cases + '/' + active.id + '/acknowledge',
    { invoice_version: active.invoice_version, attempt_version: active.attempt_version })).statusCode).toBe(200);
  const assigned = await t.get(sent);
  expect(assigned.json().page).toMatchObject({ open: 0, acknowledged: 1, rejected: 1 });
  expect(assigned.body).not.toContain('owner');
  expect(assigned.body).not.toContain(id);

  for (const [url, expected] of [[sent, assigned.json().page], [incoming, (await t.get(incoming)).json().page]] as const) {
    const first = await t.get(url + '?limit=1');
    const before = first.json();
    expect(before.has_more).toBe(true);
    expect(first.headers.link).toBe('<' + url + '?limit=1&cursor=' + before.next_cursor + '>; rel="next"');
    const second = await t.get(url + '?cursor=' + before.next_cursor);
    expect(second.headers.link).toBeUndefined();
    const after = second.json();
    expect(after.has_more).toBe(false);
    for (const [key, total] of Object.entries(expected)) expect(before.page[key] + after.page[key], key).toBe(total);
  }
}

it('counts posted and reopened purchases, assignments and unresolved cases once over all source pages', () => pages());
it.runIf(endpoint)('keeps company counts consistent on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await pages(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('binds cursor to company, mode and exact summary and limits the response to permitted counts', async () => {
  const t = await books();
  const other = await t.create('owner');
  await t.incoming('6011', 'generate', false);
  await t.incoming('6012', 'generate', false);
  await t.issue();
  await t.issue();
  for (const [url, denied, field] of [[incoming, invoices, 'files_examined'], [sent, read, 'invoices_examined']] as const) {
    expect((await t.get(url, t.keyFor(denied))).statusCode).toBe(403);
    expect((await t.get(url, t.as('outlier'))).statusCode).toBe(404);
    expect((await t.get(url + '?limit=51')).statusCode).toBe(400);
    const token = (await t.get(url + '?limit=1')).json().next_cursor;
    expect(token).toBeTruthy();
    const next = '?cursor=' + token;
    for (const headers of [t.as('owner', 'test', other.id), t.as('owner', 'live')]) {
      const blank = (await t.get(url, headers)).json();
      expect(blank.page[field]).toBe(0);
      expect((await t.get(url + next, headers)).json().code).toBe('invalid_cursor');
    }
    expect((await t.get((url === sent ? incoming : sent) + next)).json().code).toBe('invalid_cursor');
    const result = url === sent ? await t.get(cases + next) : await t.post(search + next, {});
    expect(result.json().code).toBe('invalid_cursor');
  }
});

it('reports older documents as incomplete without opening archived files or invoking a worker', async () => {
  const worker = vi.fn(handle);
  const t = await books(undefined, worker);
  const legacy = await t.incoming('6022', 'generate', false);
  const name = keys.entity(t.scope, 'RIN', legacy.id);
  const row = { ...(await t.kv.get(name))! };
  delete row.lookup;
  await t.kv.put(row);
  worker.mockClear();
  const readFile = vi.spyOn(t.artifacts, 'readEvidence');
  const counts = await t.get(incoming);
  expect(counts.json().page).toMatchObject({ files_examined: 1, incomplete_files: 1, pending: 1 });
  expect(counts.body).not.toContain(legacy.id);
  expect(counts.body).not.toContain(legacy.sha256);
  expect(readFile).not.toHaveBeenCalled();
  expect(worker).not.toHaveBeenCalled();
});

it('observes an overdue attempt after the operational threshold without changing it', async () => {
  const t = await books();
  const id = await t.draft();
  expect((await t.post(t.doc(id) + '/send', { finalize: true })).statusCode).toBe(200);
  const before = (await t.get(t.doc(id))).json();
  expect((await t.get(sent)).json().page.open).toBe(0);
  t.advance(1);
  expect((await t.get(sent)).json().page).toMatchObject({ open: 1, submission_overdue: 1 });
  expect((await t.get(t.doc(id))).json()).toEqual(before);
  expect(t.queue).toHaveLength(1);
});

import { expect, it, vi } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { keys } from '../src/repo/index.js';
import { books, purchasePath } from './support/books.js';
import { NOW } from './support/companies.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
const path = '/v1/purchase_inbox/search';
const read = 'received_invoices:read';
const write = 'received_invoices:review';
const unindexed = async (t: Awaited<ReturnType<typeof books>>, id: string) => {
  const name = keys.entity(t.scope, 'RIN', id);
  const item = (await t.kv.get(name))!;
  const copy = { ...item };
  delete copy.lookup;
  await t.kv.put(copy);
  return copy;
};

async function queue(store?: KeyValueStore) {
  const t = await books(store);
  const pending = await t.incoming('123', 'generate', false);
  const held = await t.incoming('124', 'missing', false);
  const approved = await t.incoming('125');
  const excluded = await t.incoming('126', 'generate', false);
  const decision = (row: typeof held, action: string) => t.post('/v1/received_invoices/' + row.id + '/reviews', {
    body_index: 1, version: 0, sha256: row.sha256, reason: 'missing_evidence', action,
  });
  expect((await decision(held, 'hold')).statusCode).toBe(200);
  expect((await decision(excluded, 'exclude')).statusCode).toBe(200);
  const all = await t.post(path, {}, t.keyFor(read));
  expect(all.statusCode, all.body).toBe(200);
  expect(all.headers['cache-control']).toContain('no-store');
  expect(all.json()).toMatchObject({ object: 'purchase_inbox', company: t.company.id, livemode: false, page: {
    files_examined: 4, missing_metadata: 1, incomplete_files: 0, pending: 1, held: 1, approved: 1, excluded: 1,
    unclassified: 1, reopened: 0,
  }, has_more: false, next_cursor: null });
  const source = (await t.kv.get(keys.entity(t.scope, 'RIN', approved.received_invoice)))!;
  expect(Object.keys(source.lookup as object).sort()).toEqual(['body_count', 'documents', 'source_sha256', 'supplier']);
  const supplier = approved.supplier;
  const found = await t.post(path, { supplier: ' it' + supplier.vat_number + ' ', number: 'test-125',
    state: 'approved', category: 'unclassified', from: '2026-12-01', through: '2026-12-01', purchase: approved.id });
  expect(found.json().data).toMatchObject([{ received_invoice: approved.received_invoice, sha256: approved.sha256,
    body_count: 1, metadata_present: true, incomplete: false, documents: [{ body_index: 1, review: approved.review,
      purchase: approved.id, document_total: '122.00', category: null, classification_version: 0 }] }]);
  expect(found.body).not.toMatch(/tax_code|Cliente di prova|TEST000|file\.key|sdi\/metadata|contacts|attachment|content_base64|buyer_vat|owner|\bsubject\b/);
  const exact = await t.post(path, { received_invoice: pending.id, supplier: 'DI PROVA', state: 'pending', sdi_id: '123' });
  expect(exact.json().page.files_examined).toBe(1);
  expect(exact.json().data[0].received_invoice).toBe(pending.id);
  for (const search of [{ received_invoice: held.id, sha256: pending.sha256 }, { sdi_id: '91233' }, { supplier: 'Nobody' },
    { from: '2026-12-02' }, { through: '2026-11-30' }, { missing_metadata: true, state: 'approved' }]) {
    expect((await t.post(path, search)).json().data).toEqual([]);
  }
  expect((await t.post(path, { sha256: held.sha256, missing_metadata: true, state: 'held' })).json().data)
    .toMatchObject([{ documents: [{ reason: 'missing_evidence', review_version: 1 }] }]);
  const category = purchasePath + '/' + approved.id + '/classifications';
  const base = { source_sha256: approved.sha256, review: approved.review, body_index: 1 };
  const entry = await t.post(category, { ...base, previous_sha256: null, version: 0, reason: 'initial', category: 'travel', action: 'assign' });
  expect(entry.statusCode).toBe(201);
  expect((await t.post(path, { category: 'travel' })).json().data).toMatchObject([{ documents: [{ category: 'travel', classification_version: 1 }] }]);
  expect((await t.post(category, { ...base, previous_sha256: entry.json().record_sha256, version: 1,
    reason: 'needs_review', category: null, action: 'reopen' })).statusCode).toBe(201);
  const reopened = await t.post(path, { category: 'reopened' });
  expect(reopened.json()).toMatchObject({ page: { reopened: 1, unclassified: 0 }, data: [
    { received_invoice: approved.received_invoice, documents: [{ state: 'approved', classification_reopened: true, classification_version: 2 }] },
  ] });
  expect(t.queue).toEqual([]);
}
it('joins pending, held, excluded, approved, classified and reopened documents in the right scope', () => queue());
it.runIf(endpoint)('finds supplier work through consistent primary reads in DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await queue(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('binds filter and pagination to a company and mode even when the first body filter returns an empty page', async () => {
  const t = await books();
  const files = await Promise.all(['311', '312', '313'].map(id => t.incoming(id, 'generate', false)));
  const last = files.sort((a, b) => a.id < b.id ? -1 : 1).at(-1)!;
  const search = { number: 'TEST-' + last.sdi_id };
  const first = await t.post(path + '?limit=1', search);
  expect(first.json()).toMatchObject({ has_more: true, data: [], page: { files_examined: 1, pending: 1 } });
  const next = path + '?cursor=' + first.json().next_cursor;
  const other = await t.create('owner');
  for (const response of [
    await t.post(next, { ...search, inspect_unindexed: true }), await t.post(next, {}),
    await t.post(next, search, t.as('owner', 'test', other.id)), await t.post(next, search, t.as('owner', 'live')),
  ]) expect(response.json().code).toBe('invalid_cursor');
  const found = await t.post(next, search);
  expect(found.json()).toMatchObject({ has_more: false, page: { files_examined: 2 }, data: [{ received_invoice: last.id }] });
  expect((await t.post(path, {}, t.keyFor('invoices:read'))).statusCode).toBe(403);
  expect((await t.post(path, {}, t.keyFor(write))).statusCode).toBe(403);
  expect((await t.post(path, {}, t.as('outlier'))).statusCode).toBe(404);
  expect((await t.post(path, { received_invoice: last.id }, t.as('owner', 'test', other.id))).json().data).toEqual([]);
  expect((await t.post(path, {}, t.as('owner', 'live'))).json().data).toEqual([]);
  for (const invalid of [{ state: 'paid' }, { number: ' ' }, { category: 'not_real' }, { from: '2026-02-29' },
    { from: '2026-12-01', through: '2026-11-30' }, { other: true }]) expect((await t.post(path, invalid)).statusCode).toBe(422);
  // Query errors are 400. Invalid filter bodies above are 422.
  expect((await t.post(path + '?limit=21', {})).statusCode).toBe(400);
});

it('bounds optional older-file inspection, reports search gaps and never mutates evidence on a search', async () => {
  const worker = vi.fn(handle);
  const t = await books(undefined, worker);
  const files = [];
  for (const id of ['111', '112', '113']) {
    const row = await t.incoming(id, 'generate', false);
    files.push(await unindexed(t, row.id));
  }
  worker.mockClear();
  const readEvidence = vi.spyOn(t.artifacts, 'readEvidence');
  const result = await t.post(path, { supplier: 'fornitore' });
  expect(result.json()).toMatchObject({ data: [], has_more: true, page: { incomplete_files: 2, files_examined: 2, pending: 2 } });
  expect(worker).not.toHaveBeenCalled();
  expect(readEvidence).not.toHaveBeenCalled();
  const search = { supplier: 'fornitore', inspect_unindexed: true };
  const complete = await t.post(path, search, t.keyFor(read));
  expect(complete.json()).toMatchObject({ has_more: true, page: { incomplete_files: 0, pending: 2 } });
  expect(worker).toHaveBeenCalledTimes(2);
  expect(readEvidence).toHaveBeenCalledTimes(2);
  const more = await t.post(path + '?cursor=' + complete.json().next_cursor, search);
  expect(more.json()).toMatchObject({ has_more: false, page: { incomplete_files: 0, pending: 1 } });
  expect([...complete.json().data, ...more.json().data].map(row => row.received_invoice)).toEqual(files.map(item => item.id).sort());
  for (const item of files) expect(await t.kv.get(item)).toEqual(item);
  const p = await t.incoming('114');
  await unindexed(t, p.received_invoice);
  const fallback = await t.post(path, { received_invoice: p.received_invoice, supplier: p.supplier.vat_number });
  expect(fallback.json().data).toMatchObject([{ incomplete: false, documents: [{ number: p.number, purchase: p.id }] }]);
});

it('keeps opaque held files discoverable and rejects a lookup copied onto another source', async () => {
  const t = await books();
  const file = (await t.post('/v1/test_helpers/received_invoices', { sdi_id: '873', file_name: 'opaque.p7m', content_base64: 'MIIA' })).json();
  const decision = await t.post('/v1/received_invoices/' + file.id + '/reviews',
    { version: 0, body_index: 0, sha256: file.sha256, action: 'hold', reason: 'unsupported' });
  expect(decision.statusCode).toBe(200);
  const result = await t.post(path, { state: 'held', inspect_unindexed: true });
  expect(result.json()).toMatchObject({ page: { held: 1, incomplete_files: 1 }, data: [{ supplier: null, incomplete: true,
    documents: [{ body_index: 0, state: 'held', reason: 'unsupported' }] }] });
  const first = await t.incoming('874', 'generate', false);
  const other = (await t.kv.get(keys.entity(t.scope, 'RIN', first.id)))!;
  const opaque = (await t.kv.get(keys.entity(t.scope, 'RIN', file.id)))!;
  await t.kv.put({ ...opaque, lookup: other.lookup });
  expect((await t.post(path, { received_invoice: file.id })).statusCode).toBe(503);
});

it('refuses to show approved costs under a conflicting supplier and uses approval evidence as an independent check', async () => {
  const t = await books();
  const p = await t.incoming('563');
  const raw = (await t.kv.get(keys.entity(t.scope, 'RIN', p.received_invoice)))!;
  const lookup = raw.lookup as { supplier: { name: string } };
  await t.kv.put({ ...raw, lookup: { ...lookup, supplier: { ...lookup.supplier, name: 'Wrong seller' } } });
  expect((await t.post(path, { purchase: p.id })).statusCode).toBe(503);
  await t.kv.put(raw);
  expect((await t.post(path, { purchase: p.id })).statusCode).toBe(200);
});

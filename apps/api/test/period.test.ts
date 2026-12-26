import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryKV, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { evidenceKey } from '../src/artifacts.js';
import { booksQuery, keys } from '../src/repo/index.js';
import { canonical } from '../src/v1/canonical.js';
import { sha256 } from '../src/v1/invoice-files.js';
import { amount } from '../src/v1/period-cash.js';
import { download } from '../src/v1/period-schema.js';
import { dates, limits } from '../src/v1/period-sources.js';
import { books, line, open, payment, purchasePath } from './support/books.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
const local = (): KeyValueStore => new DynamoKV({ table: ledger!.table, client: ledger!.client });
const path = '/v1/period_exports';
const december = { period: '2026-12' };
const rights = ['exports:read', 'invoices:read', 'received_invoices:read', 'collections:read'];
type Books = Awaited<ReturnType<typeof books>>;
async function close(t: Books, request = december, headers = t.as()) {
  const response = await t.post(path, request, headers);
  expect(response.statusCode, response.body).toBe(201);
  expect(response.headers['cache-control']).toContain('no-store');
  const stored = response.json();
  const next = await t.get(path + '/' + stored.id, headers);
  expect(next.statusCode, next.statusCode === 200 ? '' : next.body).toBe(200);
  const parsed = download.parse(next.json());
  const { report, ...item } = parsed;
  expect(item).toEqual(stored);
  expect(item.sha256).toBe(sha256(canonical(report)));
  expect(item.bytes).toBe(Buffer.byteLength(canonical(report)));
  expect(report.totals).toEqual(stored.totals);
  return parsed;
}

for (const dynamo of endpoint ? [false, true] : [false]) describe(dynamo ? 'books on DynamoDB Local' : 'books in memory', () => {
  it('reproduces sales, approved purchases, credits, cash, holds, missing proof and a later restatement', async () => {
    const t = await books(dynamo ? local() : new MemoryKV());
    const sale = await t.issue();
    const id = sale.id;
    const incoming = await t.incoming('123456');
    const unresolved = await t.incoming('123457', 'missing', false);
    const purchase = purchasePath + '/' + incoming.id;
    const receipt = await t.post(t.doc(id) + '/payments', payment('partial', '61.00', (await t.balance(id)).balance_token));
    expect(receipt.statusCode, receipt.body).toBe(201);
    const refund = await t.post(t.doc(id) + '/credit_note', { lines: [line('50.00')], origin_lines: [1] });
    expect(refund.statusCode, refund.body).toBe(201);
    const note = await t.deliver(refund.json().id);
    const paid = await t.post(purchase + '/payments', payment('vendor', '40.50', (await t.balance(incoming.id)).balance_token));
    expect(paid.statusCode, paid.body).toBe(201);
    expect((await t.post(open + '/' + incoming.id + '/holds', {
      balance_token: (await t.balance(incoming.id)).balance_token, reason: 'dispute',
    })).statusCode).toBe(200);
    t.advance(4);
    await t.join(t.company, 'books', 'accountant');
    const first = await close(t, december, t.as('books'));
    expect(first.through).toBe('2026-12-11');
    expect(first.totals).toMatchObject({
      invoice: { count: 1, taxable: '100.00', tax: '22.00', document_total: '122.00' },
      credit_note: { count: 1, taxable: '50.00', tax: '11.00', document_total: '61.00' },
      purchase: { count: 1, taxable: '100.00', tax: '22.00', document_total: '122.00' },
      receivable: { charges: '122.00', posted: '61.00', credit_applied: '61.00', closing_net: '0.00' },
      payable: { charges: '122.00', posted: '40.50', closing_net: '81.50', on_hold: '81.50' },
    });
    expect(first.report.documents.find(row => row.id === note.id)).toMatchObject({ origin_invoice: id, origin_lines: [1], applied_to_balance: true });
    expect(first.report.balances.find(row => row.id === id)).toMatchObject({ status: 'settled', credited: '61.00', paid: '61.00' });
    expect(first.report.received.find(row => row.id === incoming.received_invoice)).toMatchObject({
      document_count: 1, reviews: [{ id: incoming.review, purchase: incoming.id, state: 'approved' }],
    });
    expect(first.report.attempts).toHaveLength(2);
    expect(first.report.attempts[0]?.prepared_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(first.report.attempts[0]?.notifications[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(first.report.exceptions.filter(row => row.id === unresolved.id).map(row => row.code)).toEqual(['supplier_evidence', 'supplier_review']);
    expect(first.report.exceptions.find(row => row.code === 'hold')).toMatchObject({ id: incoming.id });
    expect(JSON.stringify(first)).not.toMatch(/(idempotency_key|artifacts\/|s3:|\/renders\/|of_test_|test_scenario)/);
    const replay = await t.post(path, december, t.keyFor(...rights));
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json().id).toBe(first.id);
    const correction = { action: 'reverse', reason: 'duplicate', reverses: paid.json().id, date: '2026-12-11',
      balance_token: (await t.balance(incoming.id)).balance_token, reference: 'return' };
    expect((await t.post(purchase + '/payments', correction, t.as('books'))).statusCode).toBe(403);
    expect((await t.post(t.doc(id) + '/credit_note', {}, t.as('books'))).statusCode).toBe(403);
    expect((await t.post(purchase + '/payments', correction)).statusCode).toBe(201);
    const second = await close(t, december, t.keyFor(...rights));
    expect(second.sha256).not.toBe(first.sha256);
    expect(second.totals.payable).toMatchObject({ posted: '40.50', reversed: '40.50', on_hold: '122.00', closing_net: '122.00' });
    expect((await t.get(path + '/' + first.id)).json()).toEqual(first);
    const page = await t.get(path + '?period=2026-12&limit=1');
    expect(page.statusCode).toBe(200);
    expect(page.headers.link).toContain('rel="next"');
    const cursor = encodeURIComponent(page.json().next_cursor);
    expect((await t.get(path + '?period=2026-11&cursor=' + cursor)).statusCode).toBe(400);
    const other = await t.get(path + '?period=2026-12&cursor=' + cursor);
    expect(other.statusCode).toBe(200);
    expect(new Set([page.json().data[0].id, other.json().data[0].id])).toEqual(new Set([first.id, second.id]));
    expect((await t.get(t.doc(id))).json()).toEqual(sale);
    expect(t.queue).toHaveLength(0);
  }, 30000);

  it('carries forward an older sale, aging, installments, reversals, and excludes later payments at the boundary', async () => {
    const t = await books(dynamo ? local() : new MemoryKV());
    const id = (await t.issue()).id;
    const cash = t.doc(id) + '/payments';
    const receipt = await t.post(cash, payment('cash', '20.00', (await t.balance(id)).balance_token));
    expect(receipt.statusCode).toBe(201);
    t.advance(30);
    const first = await close(t);
    expect(first.through).toEqual('2026-12-31');
    expect(first.totals.receivable).toMatchObject({ opening_net: '0.00', charges: '122.00', posted: '20.00', overdue: '102.00', days_1_30: '102.00' });
    expect((await t.post(cash, { action: 'reverse', reason: 'returned', reverses: receipt.json().id, date: '2027-01-03',
      reference: 'return', balance_token: (await t.balance(id)).balance_token })).statusCode).toBe(201);
    expect((await t.post(cash, payment('next', '12.34', (await t.balance(id)).balance_token, '2027-01-06'))).statusCode).toBe(201);
    expect((await t.post(path, december)).json().sha256).toBe(first.sha256);
    const january = await close(t, { period: '2027-01' });
    expect(january.totals.receivable).toMatchObject({ opening_net: '102.00', charges: '0.00', posted: '12.34', reversed: '20.00', closing_net: '109.66' });
    expect(january.totals.invoice.count).toBe(0);
    t.advance(115);
    const later = await close(t, { period: '2027-03' });
    expect(later.totals.receivable).toMatchObject({ opening_net: '109.66', days_91_plus: '109.66', days_1_30: '0.00' });
  }, 30000);
});

it('requires every permission on list, create and download, and isolates periods by tenant and mode', async () => {
  const t = await books();
  const item = await close(t);
  const target = path + '/' + item.id;
  const owner = { company: t.company.id, account: t.company.account };
  await t.join(t.company, 'member', 'member');
  for (const headers of [t.as('member'), t.as(t.key(owner, 'test', rights, true)), t.as(t.key(owner, 'test', null)),
    ...rights.map(omit => t.keyFor(...rights.filter(value => value !== omit)))]) {
    expect((await t.post(path, december, headers)).statusCode).toBe(403);
    expect((await t.get(path, headers)).statusCode).toBe(403);
    expect((await t.get(target, headers)).statusCode).toBe(403);
  }
  const other = await t.create('other');
  const headers = t.as('other', 'test', other.id);
  expect((await t.get(target, headers)).statusCode).toBe(404);
  expect((await t.get(path, headers)).json().data).toEqual([]);
  expect([403, 404]).toContain((await t.get(target, t.as('owner', 'live'))).statusCode);
  expect((await t.get(target, t.as('other'))).statusCode).toBeGreaterThanOrEqual(403);
  expect((await t.post(path, { period: '2027-01' })).json().code).toBe('period_future');
  expect((await t.post(path, { period: '2026-13' })).statusCode).toBe(422);
  expect((await t.post(path, { period: '2026-12', company: other.id })).statusCode).toBe(422);
  expect((await t.get(path + '?period=2026-11')).json().data).toEqual([]);
});

it('does not silently treat NS, MC, pending credits, unknown bodies or excluded files as cash or an ordinary delivered sale', async () => {
  const t = await books();
  const ns = await t.deliver(await t.draft(), { test_scenario: { outcome: 'NS', errors: ['00423'] } });
  const mc = await t.deliver(await t.draft(), { test_scenario: { outcome: 'MC' } });
  const credit = (await t.post(t.doc(mc.id) + '/credit_note', { lines: [line('1.00')] })).json();
  expect((await t.post(t.doc(credit.id) + '/finalize', {})).statusCode).toBe(200);
  const incoming = await t.incoming('123495', 'generate', false);
  const pending = await t.incoming('123496', 'generate', false);
  const hold = await t.post('/v1/received_invoices/' + incoming.id + '/reviews', {
    action: 'hold', reason: 'duplicate', version: 0, sha256: incoming.sha256, body_index: 1,
  });
  expect(hold.statusCode).toBe(200);
  const hidden = await t.incoming('123497', 'generate', false);
  const excluded = await t.post('/v1/received_invoices/' + hidden.id + '/reviews', {
    action: 'exclude', reason: 'duplicate', version: 0, sha256: hidden.sha256, body_index: 1,
  });
  expect(excluded.statusCode).toBe(200);
  const { report } = await close(t);
  expect(report.exceptions).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: 'rejected', id: ns.id }),
    expect.objectContaining({ code: 'not_delivered', id: mc.id }),
    expect.objectContaining({ code: 'credit_review', id: mc.id }),
    expect.objectContaining({ code: 'awaiting_send', id: credit.id }),
    expect.objectContaining({ code: 'supplier_hold', id: incoming.id, body_index: 1 }),
    expect.objectContaining({ code: 'supplier_review', id: pending.id, body_index: 0 }),
  ]));
  expect(report.exceptions.some(row => row.id === hidden.id)).toBe(false);
  expect(report.documents).toHaveLength(1);
  expect(report.balances).toMatchObject([{ id: mc.id, credit_review: true, remaining: '122.00' }]);
  expect(report.attempts).toHaveLength(2);
  expect(report.totals.purchase.count).toBe(0);
});

it('discards a moving view, rejects an oversized report, and publishes nothing for a failed object write', async () => {
  const t = await books();
  const stored = t.repository.list.bind(t.repository);
  let passes = 0;
  const spy = vi.spyOn(t.repository, 'list').mockImplementation(async (codec, input) => {
    if (input.binding.list === 'period_source' && input.binding.filters?.prefix === 'INV' && ++passes === 2) await t.issue();
    return stored(codec, input);
  });
  const conflict = await t.post(path, december);
  expect(conflict.statusCode, conflict.body).toBe(409);
  expect(conflict.json().code).toEqual('period_changed');
  spy.mockRestore();
  const baseline = { ...limits };
  try {
    for (const field of ['reportBytes', 'rows', 'readBytes']) {
      Object.assign(limits, baseline, { [field]: 1 });
      expect((await t.post(path, december)).json().code).toBe('period_too_large');
    }
  } finally { Object.assign(limits, baseline); }
  vi.spyOn(t.artifacts, 'putEvidence').mockRejectedValueOnce(new Error('offline'));
  expect((await t.post(path, december)).statusCode).toBe(503);
  expect((await t.get(path)).json().data).toEqual([]);
  expect((await close(t)).totals.invoice.count).toBe(1);
});

it('concurrent retries converge, expired or corrupted bytes never pass verification, identical input can restore a missing copy', async () => {
  const t = await books();
  const both = await Promise.all([t.post(path, december), t.post(path, december)]);
  expect(both.map(r => r.statusCode).sort()).toEqual([200, 201]);
  const first = both[0]!.json();
  const url = path + '/' + first.id;
  expect(both[1]!.json().id).toBe(first.id);
  expect((await t.get(path)).json().data).toHaveLength(1);
  const key = evidenceKey(first);
  const bytes = t.artifacts.evidence.get(key)!;
  t.artifacts.evidence.set(key, Buffer.alloc(bytes.length));
  expect((await t.get(url)).statusCode).toBe(410);
  t.artifacts.evidence.delete(key);
  expect((await t.get(url)).statusCode).toBe(410);
  expect((await t.post(path, december)).json()).toEqual(first);
  expect(t.artifacts.evidence.get(key)).toEqual(bytes);
  expect((await t.get(url)).statusCode).toBe(200);
});

it('fails closed on a missing immutable payment or an altered approval link', async () => {
  const t = await books();
  const incoming = await t.incoming('12341');
  const result = await t.post(purchasePath + '/' + incoming.id + '/payments', payment('one', '12.34', (await t.balance(incoming.id)).balance_token));
  expect(result.statusCode).toBe(201);
  const key = keys.entity(t.scope, 'PAY', result.json().id);
  const row = await t.kv.get(key);
  await t.kv.delete(key);
  expect((await t.post(path, december)).statusCode).toBe(503);
  await t.kv.put(row!);
  await t.kv.delete(keys.purchaseReview(t.scope, incoming.received_invoice, 1));
  expect((await t.post(path, december)).statusCode).toBe(503);
  expect((await t.get(path)).json().data).toEqual([]);
});

it('paginates the primary journal during both passes, handles a leap year and bounds Rome midnight', async () => {
  expect(dates('2024-02', new Date('2024-03-01T10:00:00Z')).through).toBe('2024-02-29');
  expect(dates('2027-01', new Date('2026-12-31T23:00:00Z')).through).toBe('2027-01-01');
  expect(() => dates('2027-01', new Date('2026-12-31T22:59:59Z'))).toThrow();
  expect(amount(-100_000_000_000_000n)).toBe('-1000000000000.00');
  const t = await books();
  const original = t.kv.query.bind(t.kv);
  const source = booksQuery(t.scope, 'INV');
  let reads = 0;
  const a = await t.issue();
  const b = await t.issue();
  vi.spyOn(t.kv, 'query').mockImplementation(async input => {
    if (input.pk === source.pk && canonical(input.sk) === canonical(source.sk)) {
      expect(input.consistent).toBe(true);
      reads++;
      return original({ ...input, limit: 1 });
    }
    return original(input);
  });
  const result = await close(t);
  expect(reads).toBeGreaterThanOrEqual(4);
  expect(result.report.documents.map(row => row.id).sort()).toEqual([a.id, b.id].sort());
});

it('the published Node example independently checks cash, linked credits, aging and two export revisions from disk', async () => {
  const script = fileURLToPath(new URL('../../docs/public/examples/period-close.mjs', import.meta.url));
  const folder = await mkdtemp(join(tmpdir(), 'period-check-'));
  const invoke = (...args: string[]) => promisify(execFile)(process.execPath, [script, ...args], { env: {} });
  try {
    const t = await books();
    const sale = await t.issue();
    const id = sale.id;
    const credit = await t.post(t.doc(id) + '/credit_note', { lines: [line('50.00')], origin_lines: [1] });
    await t.deliver(credit.json().id);
    const vendor = await t.incoming('12344');
    await t.incoming('12345', 'missing', false);
    await t.post(open + '/' + vendor.id + '/holds', { balance_token: (await t.balance(vendor.id)).balance_token, reason: 'review' });
    t.advance(6);
    const previous = await close(t);
    const allocation = await t.post(purchasePath + '/' + vendor.id + '/classifications', {
      source_sha256: vendor.sha256, review: vendor.review, body_index: 1, previous_sha256: null, version: 0,
      category: 'services', action: 'assign', reason: 'initial',
    });
    expect(allocation.statusCode).toBe(201);
    const from = join(folder, 'first.json');
    await writeFile(from, JSON.stringify(previous));
    const paid = await t.post(t.doc(id) + '/payments', payment('one', '61.00', (await t.balance(id)).balance_token));
    expect(paid.statusCode).toBe(201);
    const current = await close(t);
    const file = join(folder, 'report.json');
    await writeFile(file, JSON.stringify(current, null, 2));
    const { stdout } = await invoke(file, current.sha256, from);
    expect(JSON.parse(stdout)).toMatchObject({ totals: current.totals,
      change: { from: previous.id, receivable: '-61.00', payable: '0.00' } });
    expect(JSON.parse(stdout)).toMatchObject({
      purchase_costs: { services: { count: 1, document_total: '122.00', tax: '22.00' } },
      change: { purchase_gross: { unclassified: '-122.00', services: '122.00' } },
    });
    const tampered = structuredClone(current);
    tampered.report.classifications![0]!.category = 'other';
    tampered.sha256 = sha256(canonical(tampered.report));
    tampered.bytes = Buffer.byteLength(canonical(tampered.report));
    const broken = join(folder, 'broken.json');
    await writeFile(broken, JSON.stringify(tampered));
    await expect(invoke(broken)).rejects.toThrow(/category digest/);
    expect(stdout).not.toContain('Fornitore');
    await expect(invoke(file, 'f'.repeat(64))).rejects.toThrow(/independently retained digest/);
    current.report.totals.payable.closing_net = '0.01';
    current.totals.payable.closing_net = '0.01';
    await writeFile(file, JSON.stringify(current));
    await expect(invoke(file)).rejects.toThrow(/file digest/);
    // Even a freshly recomputed checksum cannot make the arithmetic reconcile.
    current.sha256 = sha256(canonical(current.report));
    current.bytes = Buffer.byteLength(canonical(current.report));
    await writeFile(file, JSON.stringify(current));
    await expect(invoke(file)).rejects.toThrow(/report totals/);
  } finally { await rm(folder, { recursive: true, force: true }); }
}, 20000);

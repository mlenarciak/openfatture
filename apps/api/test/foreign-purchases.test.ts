import { expect, it, vi } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { digestOf } from '../src/v1/commercial.js';
import { preview as previewSchema, type Source } from '../src/v1/foreign-schemas.js';
import { changeDirectBinding, keys, tenantScope } from '../src/repo/index.js';
import { harness, NOW, pathF } from './support/companies.js';
import { confirm, drafts, foreignTeam, preview, purchase, seller, sources } from './support/foreign-purchases.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
const original = purchase.original;
const evidence = (number: string, char: string) => ({ ...original, number, sha256: char.repeat(64) });
const goods = { kind: 'intra_eu_goods', supplier: seller('DE'), original: evidence('G-123', 'b') };
const domesticGoods = { kind: 'goods_in_italy', supplier: seller('CH'), original: evidence('D-123', 'c') };
const external = (amount: string) => ({ kind: 'services_outside_italy', lines: [{ amount, vat_rate: '0.00', description: 'Hotel' }] });

async function record(kv?: KeyValueStore) {
  const t = await foreignTeam(kv);
  const check = await t.post(preview, { purchase });
  expect(check.statusCode, check.body).toBe(200);
  const { object, review_sha256, ...terms } = check.json();
  expect(object).toBe('foreign_purchase_preview');
  expect(digestOf(terms)).toBe(review_sha256);
  expect(terms).toMatchObject({
    company: t.company.id, livemode: false, purchase, profile_version: 1, buyer: { tax_regime: 'RF01' },
    assessment: { result: 'review_document', document_type: 'TD17', document_date: '2026-12-03', date_basis: 'received_on',
      reporting_target: '2027-01-15', supplier_amount: '49.00', tax: '10.78', revenue_effect: '0.00', document_total: '59.78' },
    example: { test_marker: true, number: 'TEST-AF/0', sha256: expect.stringMatching(/^[0-9a-f]{64}$/), schemas: ['fatturapa-1.2.3'] },
  });
  expect(terms.buyer).not.toHaveProperty('cockpit');
  expect((await t.get(sources)).json().data).toEqual([]);
  const body = confirm(purchase, review_sha256);
  const results = await Promise.all([t.post(sources, body), t.post(sources, body)]);
  expect(results.map(r => r.statusCode).sort(), results.map(r => r.body).join()).toEqual([200, 201]);
  const response = results.find(item => item.statusCode === 201)!;
  const row = response.json<Source>();
  expect(results[0]!.json()).toEqual(results[1]!.json());
  expect(row).toMatchObject({ object: 'foreign_purchase', review_sha256, self_invoice: expect.stringMatching(/^sinv_/), recorded: { actor: { type: 'user', id: 'owner' } } });
  expect(row).not.toHaveProperty('request_sha256');
  expect(response.headers.location).toBe(sources + '/' + row.id);
  const source = await t.get(sources + '/' + row.id);
  expect(source.json()).toEqual(row);
  expect(source.headers['cache-control']).toContain('no-store');
  const draft = await t.get(drafts + '/' + row.self_invoice);
  expect(draft.statusCode, draft.body).toBe(200);
  expect(draft.json()).toMatchObject({
    object: 'self_invoice', id: row.self_invoice, foreign_purchase: row.id, company: row.company, document_type: 'TD17',
    date: '2026-12-03', buyer: row.buyer, supplier_details: purchase.supplier, status: 'draft', number: null,
    review_sha256, revenue_effect: '0.00', original, lines: purchase.lines, example: row.example,
  });
  const register = await t.get(drafts);
  expect(register.statusCode, register.body).toBe(200);
  expect(register.json().data).toHaveLength(1);
  expect(register.json().data[0]).not.toHaveProperty('buyer');
  expect((await t.get(sources)).json().data).toHaveLength(1);
  for (const url of ['/v1/invoices', '/v1/purchases', '/v1/open_items']) {
    const current = await t.get(url);
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json().data).toEqual([]);
  }
  expect(t.queue).toHaveLength(0);
  const secondFile = await t.proposal({ original: evidence('s-487', 'd') });
  const renamed = await t.proposal({ original: evidence('S-488', 'a') });
  for (const body of [secondFile, renamed]) {
    const conflict = await t.post(sources, body);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().code).toBe('foreign_purchase_conflict');
  }
  t.advance(1);
  expect((await t.post(sources, body)).json()).toEqual(row);
  expect((await t.get(drafts)).json().data).toHaveLength(1);
}
it('commits one foreign original and one unnumbered document with no sales, payment or dispatch', () => record());

it.runIf(endpoint)('fences the file, supplier reference and both registers atomically in DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try {
    const kv = new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() });
    await record(kv);
    await conflict('file', kv);
    await conflict('reference', kv);
  }
  finally { await local.drop(); }
});

it.each(['file', 'reference'] as const)('resolves simultaneous conflicting submissions for the same %s', which => conflict(which));
async function conflict(which: 'file' | 'reference', kv?: KeyValueStore) {
  const t = await foreignTeam(kv);
  const first = await t.proposal();
  const second = await t.proposal({ original: which === 'file' ? evidence('S-488', 'a') : evidence('s-487', 'c') });
  const responses = await Promise.all([t.post(sources, first), t.post(sources, second)]);
  expect(responses.map(item => item.statusCode).sort()).toEqual([201, 409]);
  expect((await t.get(drafts)).json().data).toHaveLength(1);
  expect((await t.get(sources)).json().data).toHaveLength(1);
}

it('separates all three types, dates, filters, empty pages and cross-list cursor bindings', async () => {
  const t = await foreignTeam();
  const eu = await t.save(goods);
  expect(eu.assessment).toMatchObject({ document_type: 'TD18', date_basis: 'received_on', document_date: '2026-12-03' });
  const ch = await t.save(domesticGoods);
  expect(ch.assessment).toMatchObject({ document_type: 'TD19', date_basis: 'operation_on', document_date: '2026-11-29' });
  const page = await t.get(drafts + '?limit=1&document_type=TD19');
  expect(page.statusCode, page.body).toBe(200);
  expect(page.json()).toMatchObject({ object: 'list', has_more: true, data: [] });
  expect(page.headers.link).toContain('rel="next"');
  const token = encodeURIComponent(page.json().next_cursor);
  const second = await t.get(drafts + '?limit=1&document_type=TD19&cursor=' + token);
  expect(second.json()).toMatchObject({ has_more: false, data: [{ id: ch.self_invoice }] });
  for (const url of [drafts + '?document_type=TD18&cursor=', sources + '?cursor=']) {
    expect((await t.get(url + token)).statusCode).toBe(400);
  }
  const dec = await t.get(drafts + '?date_from=2026-12-03&date_to=2026-12-03');
  expect(dec.json().data.map((item: Source) => item.id)).toEqual([eu.self_invoice]);
  expect((await t.get(drafts + '?date_from=2026-12-02&date_to=2026-11-01')).statusCode).toBe(422);
  const pageSource = await t.get(sources + '?kind=intra_eu_goods');
  expect(pageSource.json().data.map((item: Source) => item.id)).toEqual([eu.id]);
});

it('retains the declared non-territorial purchase without creating a draft up to the exact limit', async () => {
  const worker = vi.fn(handle);
  const t = await foreignTeam(undefined, worker);
  const small = await t.save(external('5000.00'));
  expect(small).toMatchObject({ self_invoice: null, example: null, assessment: { document_type: null, result: 'outside_reporting', reporting_target: null } });
  expect(worker).not.toHaveBeenCalled();
  expect((await t.get(drafts)).json().data).toEqual([]);
  const big = await t.save({ ...external('5000.01'), original: evidence('HTL-123', 'c') });
  expect(big.assessment).toMatchObject({ document_type: 'TD17', summaries: [{ nature: 'N2.2', amount: '5000.01' }] });
  expect(worker).toHaveBeenCalledTimes(2);
  expect((await t.get(drafts)).json().data).toHaveLength(1);
});

it('requires both explicit purchase scope and company read, including for direct app keys', async () => {
  const t = await foreignTeam();
  const who = { company: t.company.id, account: t.company.account };
  const full = ['self_invoices:write', 'company:read'];
  const write = t.keyFor(...full);
  await t.join(t.company, 'operator', 'member');
  await t.join(t.company, 'studio', 'accountant');
  const body = await t.proposal({}, write);
  const created = await t.post(sources, body, write);
  expect(created.statusCode, created.body).toBe(201);
  const row = created.json<Source>();
  const get = [drafts, sources, sources + '/' + row.id, drafts + '/' + row.self_invoice];
  const replay = await t.post(sources, body, write);
  expect(replay.statusCode).toBe(200);
  expect(replay.json()).toEqual(row);
  expect((await t.post(sources, body)).statusCode).toBe(409);
  expect((await t.post(sources, body, t.keyFor(...full))).statusCode).toBe(409);
  for (const grant of [t.keyFor('self_invoices:read', 'company:read'), t.as('studio')]) {
    for (const url of get) expect((await t.get(url, grant)).statusCode).toBe(200);
    expect((await t.post(preview, { purchase }, grant)).statusCode).toBe(200);
    expect((await t.post(sources, body, grant)).statusCode).toBe(403);
  }
  for (const grant of [t.as('operator'), t.keyFor('company:read', 'invoices:read', 'received_invoices:review'),
    t.keyFor('self_invoices:write'), t.keyFor('self_invoices:read'), t.as(t.key(who, 'test')), t.as(t.key(who, 'test', full, true))]) {
    for (const url of get) expect((await t.get(url, grant)).statusCode).toBe(403);
    expect((await t.post(preview, { purchase }, grant)).statusCode).toBe(403);
    expect((await t.post(sources, body, grant)).statusCode).toBe(403);
  }
  const other = await t.create('owner', { profile: createPresetProfile('srl', { seed: 32 }) });
  for (const grant of [t.as('unknown'), t.as('owner', 'test', other.id), t.as('owner', 'live')]) {
    for (const url of get.slice(2)) expect((await t.get(url, grant)).statusCode).toBe(404);
  }
  const independent = await t.save({}, t.as('owner', 'test', other.id));
  expect(independent.self_invoice).not.toBe(row.self_invoice);
});

it('fails closed on an edited review, a stale profile, the next day and missing confirmations', async () => {
  const t = await foreignTeam();
  const body = await t.proposal();
  expect((await t.post(sources, { ...body, review_sha256: '0'.repeat(64) })).statusCode).toBe(409);
  expect((await t.post(sources, { ...body, purchase: { ...body.purchase, ...goods } })).statusCode).toBe(409);
  for (const field of ['prior_filing_checked', 'classification_checked']) {
    expect((await t.post(sources, { ...body, [field]: false })).statusCode).toBe(422);
  }
  const updated = await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: { ...t.as(), 'if-match': '"1"' },
    payload: { contacts: { email: 'updated@example.invalid' } } });
  expect(updated.statusCode).toBe(200);
  expect((await t.post(sources, body)).statusCode).toBe(409);
  const fresh = await t.proposal();
  t.advance(1);
  expect((await t.post(sources, fresh)).statusCode).toBe(409);
  expect((await t.get(sources)).json().data).toEqual([]);
  expect((await t.get(drafts)).json().data).toEqual([]);
});

it('keeps domestic commissions and unsupported cases outside the register and explains errors at the field', async () => {
  const worker = vi.fn(handle);
  const t = await foreignTeam(undefined, worker);
  for (const change of [
    { ...goods, supplier: seller('US') }, { ...external('50.00'), kind: 'services' }, { ...goods, supplier: seller('SM') },
    { supplier: seller('IT') }, { origin: 'customer_commission' }, { origin: 'customs' }, { currency: 'USD' },
    { document_type: 'TD17' }, { number: '1' }, { send: true }, { original: { ...original, sha256: 'missing' } },
    { original: { ...original, received_on: '2026-11-15' } }, { operation_on: '2026-12-08' }, { operation_on: '2025-11-05' },
  ]) {
    const response = await t.post(preview, { purchase: { ...purchase, ...change } });
    expect(response.statusCode, response.body).toBe(422);
  }
  const headers = { ...t.as(), 'accept-language': 'it' };
  const invalid = await t.post(preview, { purchase: { ...purchase, ...goods, supplier: seller('US') } }, headers);
  expect(invalid.json().errors[0]).toMatchObject({ pointer: '/purchase/kind', code: 'foreign_purchase.not_intra_eu', detail: expect.stringContaining('fornitore UE') });
  expect(worker).not.toHaveBeenCalled();
  expect((await t.get(sources)).json().data).toEqual([]);
});

it('requires the XML worker to check the correct marked example before saving a purchase', async () => {
  let altered = false;
  const t = await foreignTeam(undefined, async input => {
    const result = await handle(input);
    if (!altered || !result.ok || result.op !== 'self_invoice_example') return result;
    return { ...result, xml: result.xml.replace('TEST-AF/0', 'NOT-AF/0') };
  });
  const body = await t.proposal();
  altered = true;
  expect((await t.post(sources, body)).statusCode).toBe(503);
  expect((await t.get(sources)).json().data).toEqual([]);
  expect((await t.get(drafts)).json().data).toEqual([]);
});

it('does not trust damaged ownership, source or index data when reading a saved draft', async () => {
  const t = await foreignTeam();
  const row = await t.save();
  const source = keys.entity(t.scope, 'FPUR', row.id);
  const entry = keys.entity(t.scope, 'SINV', row.self_invoice!);
  const saved = (await t.kv.get(source))!;
  const listed = (await t.kv.get(entry))!;
  await t.kv.put({ ...saved, recorded: { at: '2026-12-07T10:00:00.000Z' } });
  expect((await t.get(sources + '/' + row.id)).statusCode).toBe(503);
  expect((await t.get(drafts + '/' + row.self_invoice)).statusCode).toBe(503);
  await t.kv.put(saved);
  await t.kv.put({ ...listed, document_total: '0.00' });
  expect((await t.get(drafts + '/' + row.self_invoice)).statusCode).toBe(503);
  expect((await t.get(drafts)).statusCode).toBe(503);
});

it('rechecks direct activation and fences a suspension during a live RF19 review', async () => {
  let suspend = false;
  let now = NOW;
  const dispatched = vi.fn();
  const h = harness(undefined, {
    directSdi: true, now: () => now, dispatchJob: dispatched,
    worker: async request => {
      const result = await handle(request);
      if (suspend && request.op === 'self_invoice_example') {
        suspend = false;
        await bind('suspend');
      }
      return result;
    },
  });
  const vat = '12345678903';
  const taxCode = 'RSSMRA85T10A562S';
  const c = await h.create('owner', pathF({ profile: { identity: { ...pathF().profile.identity, vat_number: vat, tax_code: taxCode } } }));
  const scope = tenantScope({ account: c.account, company: c.id, mode: 'live' });
  const headers = h.as('owner', { 'openfatture-company': c.id, 'openfatture-mode': 'live' });
  const bind = async (action: 'activate' | 'suspend' | 'resume') => {
    now = new Date(now.getTime() + 1000);
    await changeDirectBinding(h.repository, scope, { action, vat, taxCode, evidenceSha256: 'b'.repeat(64),
      companyVersion: (await h.repository.company(scope))!.version, profileVersion: (await h.repository.profile(scope))!.version }, now);
  };
  const post = (url: string, payload: object) => h.call({ headers, method: 'POST', url, payload });
  try {
    expect((await post(preview, { purchase })).statusCode).toBe(403);
    await bind('activate');
    const proposed = await post(preview, { purchase });
    expect(proposed.statusCode, proposed.body).toBe(200);
    expect(proposed.json()).toMatchObject({ livemode: true, buyer: { tax_regime: 'RF19' }, example: { test_marker: true } });
    const body = confirm(purchase, proposed.json().review_sha256);
    suspend = true;
    expect((await post(sources, body)).statusCode).toBe(409);
    expect((await post(preview, { purchase })).statusCode).toBe(403);
    await bind('resume');
    const ready = await post(preview, { purchase });
    const saved = await post(sources, confirm(purchase, ready.json().review_sha256));
    expect(saved.statusCode, saved.body).toBe(201);
    const draft = await h.call({ headers, url: drafts + '/' + saved.json().self_invoice });
    expect(draft.json()).toMatchObject({ status: 'draft', number: null, document_type: 'TD17', livemode: true });
    expect(dispatched).not.toHaveBeenCalled();
  } finally { await h.app.close(); }
});

it('the published example uses the same worker digest and actual buyer identity as its preview', async () => {
  const examples = previewSchema.meta()?.examples;
  if (!Array.isArray(examples)) throw new Error('Missing foreign purchase preview');
  const example = previewSchema.parse(examples[0]);
  const result = await handle({ op: 'self_invoice_example', buyer: createPresetProfile('srl', { seed: 13 }),
    purchase: example.purchase, schemas: example.example!.schemas, reception_date: example.reviewed_on });
  expect(result).toMatchObject({ ok: true, op: 'self_invoice_example', report: { valid: true } });
  if (result.ok && result.op === 'self_invoice_example') {
    const { sha256 } = await import('../src/v1/invoice-files.js');
    expect(sha256(result.xml)).toBe(example.example!.sha256);
    expect(Buffer.byteLength(result.xml)).toBe(example.example!.bytes);
  }
});

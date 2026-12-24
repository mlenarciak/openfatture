import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryKV, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { createPresetProfile } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { harness, NOW } from './support/companies.js';
import { evidenceKey, MemoryArtifacts, s3Artifacts } from '../src/artifacts.js';
import { canonical } from '../src/v1/canonical.js';
import type { HistoryEntry } from '../src/v1/history-schema.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const profile = createPresetProfile('srl');
const vat = profile.identity.vat_number;
const xml = readFileSync(new URL('../../../packages/fatturapa/test/fixtures/golden/srl-22.xml', import.meta.url), 'utf8')
  .replaceAll('20150261996', vat);
const base64 = (bytes: string) => Buffer.from(bytes).toString('base64');
const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
const original = {
  source: 'aruba', reference: 'sale:1', direction: 'outbound', company_vat_number: vat,
  file_name: 'file.xml', content_base64: base64(xml), sha256: hash(xml), sdi_id: '18200',
  attempts: [{ reference: 'attempt:1', sdi_id: '18200', file_sha256: hash(xml), status: 'delivered' }],
  evidence: [{ kind: 'notice', file_name: 'notice.xml', attempt: 'attempt:1', content_base64: base64('<example/>') }],
  expected: [{ body_index: 1, number: 'FV-12/2026', date: '2026-12-01', document_total: '1878.80', supplier_vat: vat }],
};
const purchase = (reference: string, seller: string) => ({
  source: 'aruba', reference, direction: 'inbound', company_vat_number: vat,
  file_name: 'supplier.xml', content_base64: base64(xml.replaceAll(vat, seller).replace('73635221994', vat)),
  evidence: [{ kind: 'metadata', file_name: 'MT.xml', content_base64: base64('<mt/>') }],
});
const imports = '/v1/invoice_imports';
const exportsUrl = '/v1/exports';
const freeze = { kind: 'invoice_imports' };
async function setup(dynamo = false) {
  const clock = () => NOW.getTime();
  const store: KeyValueStore = dynamo ? new DynamoKV({ table: ledger!.table, client: ledger!.client, clock }) : new MemoryKV({ clock });
  const artifacts = new MemoryArtifacts();
  const dispatchJob = vi.fn();
  const h = harness(store, { worker: handle, artifacts, dispatchJob });
  apps.push(h.app);
  const c = await h.create('owner', { profile });
  const as = (who = 'owner', mode = 'test', company = c.id) => h.as(who, { 'openfatture-company': company, 'openfatture-mode': mode });
  const auth = (scopes: string[] | null, agent = false) => h.as(h.key({ account: c.account, company: c.id }, 'test', scopes, agent));
  const get = (url: string, headers = as()) => h.call({ method: 'GET', url, headers });
  const post = (url: string, payload: object, headers = as()) => h.call({ method: 'POST', url, payload, headers });
  const load = async (payload: object = original, status = 201, headers = as()) => {
    const response = await post(imports, payload, headers);
    expect(response.statusCode, response.body).toBe(status);
    expect(response.headers['cache-control']).toContain('no-store');
    return response.json() as HistoryEntry;
  };
  return { ...h, as, c, auth, get, post, load, dispatchJob, artifacts };
}

for (const dynamo of endpoint ? [false, true] : [false]) describe(dynamo ? 'history on DynamoDB Local' : 'history in memory', () => {
  it('deduplicates concurrent and later retries without numbering, dispatch or any invoice eligible for correction', async () => {
    const h = await setup(dynamo);
    const before = (await h.get('/v1/numbering_series')).json();
    const results = await Promise.all([h.post(imports, original), h.post(imports, original)]);
    expect(results.map(r => r.statusCode).sort(), results.map(r => r.body).join()).toEqual([200, 201]);
    const record = results[0]!.json() as HistoryEntry;
    expect(record).toEqual(results[1]!.json());
    expect(record).toMatchObject({ object: 'invoice_import', direction: 'outbound', sequence: 1, revision: 1,
      dispatch_allowed: false, outcome_verified: false, credit_allowed: false, preservation_verified: false, findings: [],
      documents: [{ index: 1, number: 'FV-12/2026', document_total: '1878.80', taxable: '1540.00', tax: '338.80' }] });
    expect(await h.load(original, 200)).toEqual(record);
    expect((await h.get(imports + '/' + record.id)).json()).toEqual(record);
    expect((await h.get(imports)).json().data).toEqual([record]);
    expect((await h.get('/v1/invoices')).json().data).toEqual([]);
    expect((await h.get('/v1/numbering_series')).json()).toEqual(before);
    for (const action of ['send', 'finalize', 'credit_note']) {
      expect((await h.post('/v1/invoices/' + record.id + '/' + action, {})).statusCode).toBeGreaterThanOrEqual(400);
    }
    const duplicate = await h.post(imports, { ...original, reference: 'different' });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().code).toBe('history_conflict');
    expect((await h.post(imports, { ...original, reference: 'different', content_base64: base64(xml + ' '), sha256: hash(xml + ' ') })).statusCode).toBe(409);
    expect(h.dispatchJob).not.toHaveBeenCalled();
    expect(h.artifacts.objects.size).toBe(0);
    expect(h.artifacts.evidence.size).toBe(2);
  });

  it('appends evidence as a revision, preserves the old export and separates equal numbers from unrelated suppliers', async () => {
    const h = await setup(dynamo);
    const partial = { ...original, evidence: [], expected: [{ ...original.expected[0], document_total: '1878.81' }] };
    const previous = await h.load(partial);
    expect(previous.findings).toEqual(expect.arrayContaining(['missing_notice', 'register_difference']));
    const checkpoint = await h.post(exportsUrl, freeze);
    expect(checkpoint.statusCode, checkpoint.body).toBe(201);
    const revision = await h.load({ ...original, revises: previous.id });
    expect(revision).toMatchObject({ revision: 2, sequence: 2, findings: [], previous_sha256: previous.record_sha256 });
    expect(await h.load(partial, 200)).toEqual(previous);
    expect((await h.post(imports, { ...partial, revises: revision.id })).statusCode).toBe(409);
    expect((await h.post(imports, { ...partial, revises: previous.id })).statusCode).toBe(409);
    const first = await h.load(purchase('supplier:1', '12345678903'));
    const other = await h.load(purchase('supplier:2', '20150261996'));
    expect(first.findings).not.toContain('possible_duplicate');
    expect(other.findings).not.toContain('possible_duplicate');
    const changed = purchase('supplier:3', '12345678903');
    const duplicate = await h.load({ ...changed, content_base64: base64(Buffer.from(changed.content_base64, 'base64').toString() + ' ') });
    expect(duplicate.findings).toContain('possible_duplicate');
    expect(duplicate.documents[0]!.duplicate_of).toBe(first.id);
    const frozen = await h.get(exportsUrl + '/' + checkpoint.json().id);
    expect(frozen.json()).toMatchObject({ snapshot: { entries: 1, root_sha256: previous.record_sha256 }, data: [previous], has_more: false, unavailable: [] });
    const recent = (await h.get(imports + '?limit=2')).json();
    expect(recent.data).toEqual([duplicate, other]);
    expect((await h.get(imports + '?before=' + recent.next_before)).json().data).toEqual([first, revision, previous]);
    expect(h.dispatchJob).not.toHaveBeenCalled();
  });
});

function annualSales() {
  return Array.from({ length: 12 }, (_, i) => {
    const date = '2026-' + String(i + 1).padStart(2, '0') + '-01';
    const contents = xml.replace('2026-12-01', date).replace('FV-12/2026', 'FV-' + (i + 1) + '/2026');
    return { ...original, sdi_id: String(18000 + i), reference: 'row:' + i, sha256: hash(contents), content_base64: base64(contents),
      expected: [{ ...original.expected[0], date, number: 'FV-' + (i + 1) + '/2026' }],
      attempts: [{ ...original.attempts[0], sdi_id: String(18000 + i), file_sha256: hash(contents) }] };
  });
}

it('imports one synthetic year twice and reproduces every file and checked revision from the frozen pages', async () => {
  const h = await setup();
  const year = annualSales();
  const expected = [];
  for (const payload of year) expected.push(await h.load(payload));
  for (const [i, payload] of year.entries()) expect(await h.load(payload, 200)).toEqual(expected[i]);
  const frozen = (await h.post(exportsUrl, freeze)).json();
  expect(frozen.entries).toBe(12);
  let after = 0;
  let previous = '0'.repeat(64);
  let total = 0n;
  do {
    const page = (await h.get(exportsUrl + '/' + frozen.id + '?limit=5&after=' + after)).json();
    expect(page.unavailable).toHaveLength(0);
    for (const row of page.data as HistoryEntry[]) {
      const { record_sha256, ...rest } = row;
      expect(rest.previous_sha256).toBe(previous);
      expect(hash(canonical(rest))).toBe(record_sha256);
      previous = record_sha256;
      expect(row.findings).toEqual([]);
      for (const file of row.files) {
        const response = await h.get(imports + '/' + row.id + '/files/' + file.index);
        expect(response.statusCode).toBe(200);
        const bytes = Buffer.from(response.json().content_base64, 'base64');
        expect(bytes.length).toBe(file.bytes);
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(file.sha256);
      }
      total += BigInt(row.documents[0]!.document_total!.replace('.', ''));
    }
    after = page.next_after;
  } while (after);
  expect(total).toBe(2254560n);
  expect(previous).toBe(frozen.root_sha256);
  expect(h.dispatchJob).not.toHaveBeenCalled();
});

it('flags missing working copies, restores from identical bytes, rejects a bad digest and refuses corrupt storage', async () => {
  const h = await setup();
  const row = await h.load();
  const key = evidenceKey({ company: h.c.id, livemode: false, sha256: original.sha256 });
  const file = imports + '/' + row.id + '/files/0';
  const manifest = exportsUrl + '/' + (await h.post(exportsUrl, freeze)).json().id;
  h.artifacts.evidence.delete(key);
  expect((await h.get(file)).statusCode).toBe(410);
  expect((await h.get(manifest)).json().unavailable).toEqual([{ id: row.id, index: 0, sha256: original.sha256 }]);
  expect((await h.post(imports, { ...original, sha256: '1'.repeat(64) })).statusCode).toBe(422);
  expect(await h.load(original, 200)).toEqual(row);
  expect((await h.get(file)).json().content_base64).toBe(original.content_base64);
  expect((await h.get(manifest)).json().unavailable).toEqual([]);
  h.artifacts.evidence.set(key, Buffer.from('altered'));
  expect((await h.get(file)).statusCode).toBe(410);
  expect((await h.post(imports, original)).statusCode).toBe(503);
  expect(h.artifacts.evidence.get(key)!.toString()).toBe('altered');
});

it('preserves opaque originals and unverified extracted XML, multiple bodies, credit links and failed attempts', async () => {
  const h = await setup();
  const body = xml.match(/<FatturaElettronicaBody>[\s\S]+?<\/FatturaElettronicaBody>/)![0]!;
  const credit = body.replace('TD01', 'TD04').replace('FV-12/2026', 'NC-1/2026').replace('</DatiGeneraliDocumento>',
    '</DatiGeneraliDocumento><DatiFattureCollegate><IdDocumento>FV-12/2026</IdDocumento><Data>2026-12-01</Data></DatiFattureCollegate>');
  const contents = xml.replace(body, body + credit);
  const wrapped = { source: 'aruba', reference: 'historic', direction: 'outbound', company_vat_number: vat,
    file_name: 'example.p7m', content_base64: 'MIIA', attempts: [{ reference: 'a', status: 'rejected' }],
    evidence: [{ kind: 'extracted_xml', file_name: 'copy.xml', content_base64: base64(contents) }] };
  expect((await h.post(imports, wrapped)).statusCode).toBe(422);
  const row = await h.load({ ...wrapped, allow_unreadable: true });
  expect(row.findings).toEqual(expect.arrayContaining(['multiple_bodies', 'signed_envelope', 'unverified_identity',
    'extracted_copy', 'credit_requires_reconciliation', 'rejected_attempt', 'missing_attempt_original']));
  expect(row.documents[1]?.referenced_invoices).toEqual([{ number: 'FV-12/2026', date: '2026-12-01' }]);
  expect(row.files).toHaveLength(2);
  expect((await h.get(imports + '/' + row.id + '/files/0')).json().content_base64).toBe('MIIA');
  expect(row.credit_allowed).toBe(false);
  expect(row.outcome_verified).toBe(false);
  const zip = await h.load({ ...wrapped, reference: 'zip', content_base64: 'UEsDBA==', evidence: [], allow_unreadable: true });
  expect(zip.findings).toContain('zip');
  expect(zip.documents).toEqual([]);
});

it('rejects wrong parties and invalid claims before storing any files or interpreting provider strings', async () => {
  const h = await setup();
  for (const bad of [
    { ...original, company_vat_number: '12345678903' }, { ...original, direction: 'inbound', allow_unreadable: true },
    { ...original, attempts: [] }, { ...original, attempts: [...original.attempts, ...original.attempts] },
    { ...original, expected: [...original.expected, ...original.expected] },
    { ...original, file_name: '../file.xml' }, { ...original, send: true }, { ...original, issued: true },
    { ...original, content_base64: 'YQ=' }, { ...original, content_base64: base64(xml.replaceAll(vat, '12345678903')), sha256: undefined },
  ]) expect((await h.post(imports, bad)).statusCode).toBe(422);
  expect(h.artifacts.evidence.size).toBe(0);
  expect((await h.get(imports)).json().data).toEqual([]);
  expect(h.dispatchJob).not.toHaveBeenCalled();
});

it('isolates the journal, files and snapshots by company, mode, role and explicit company key', async () => {
  const h = await setup();
  const k = h.auth(['exports:read', 'invoice_imports:write']);
  const row = await h.load(original, 201, k);
  const other = await h.create('other', { profile });
  const snapshot = (await h.post(exportsUrl, freeze)).json();
  await h.join(h.c, 'reader', 'viewer');
  await h.join(h.c, 'books', 'accountant');
  const get = imports + '/' + row.id;
  const manifest = exportsUrl + '/' + snapshot.id;
  for (const path of [get, get + '/files/0', manifest]) {
    expect((await h.get(path, h.as('other', 'test', other.id))).statusCode).toBe(404);
    expect((await h.get(path, h.as('owner', 'live'))).statusCode).toBe(404);
    expect((await h.get(path, h.as('books'))).statusCode).toBe(200);
    expect((await h.get(path, h.auth(['exports:read']))).statusCode).toBe(200);
    for (const denied of [h.as('reader'), h.auth(null), h.auth(['invoices:read']), h.auth(['exports:read'], true)]) {
      expect((await h.get(path, denied)).statusCode).toBe(403);
    }
  }
  expect((await h.get(imports, h.as('reader'))).statusCode).toBe(403);
  expect((await h.post(exportsUrl, freeze, h.as('reader'))).statusCode).toBe(403);
  for (const role of [h.as('books'), h.auth(['exports:read']), h.auth(['invoice_imports:write']), h.auth(null)]) {
    expect((await h.post(imports, original, role)).statusCode).toBe(403);
  }
  expect((await h.get(manifest + '?after=2')).statusCode).toBe(400);
  expect((await h.get(get + '/files/8')).statusCode).toBe(404);
  expect(h.dispatchJob).not.toHaveBeenCalled();
});

it('runs the downloadable client with a real local key, exports private bytes, checks totals offline and detects damage', async () => {
  const h = await setup();
  const origin = await h.app.listen({ host: '127.0.0.1', port: 0 });
  const dir = await mkdtemp(join(tmpdir(), 'openfatture-history-'));
  const archive = join(dir, 'archive');
  const path = fileURLToPath(new URL('../../docs/public/examples/history.mjs', import.meta.url));
  const key = h.key({ account: h.c.account, company: h.c.id }, 'test', ['invoice_imports:write', 'exports:read']);
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [path, ...args], { env: args[0] === 'verify' ? {} : {
    OF_ORIGIN: origin, OF_MODE: 'test', OF_API_KEY: key, OF_COMPANY: h.c.id,
  } });
  try {
    const input = join(dir, 'input.ndjson');
    await writeFile(input, [original, original].map(data => JSON.stringify(data)).join('\n'));
    const output = (await run('import', input)).stdout;
    expect(output).toContain('"processed":2');
    expect(output).not.toContain(key);
    const messages = (await run('export', archive)).stdout.trim().split('\n').map(line => JSON.parse(line));
    expect(messages[1]).toMatchObject({ verified_files: 2, current_records: 1, with_findings: 0 });
    const check = () => run('verify', archive, messages[0].pinned_root);
    expect(JSON.parse((await check()).stdout)).toMatchObject({ entries: 1, totals: [{ document_total: '187880', taxable: '154000', tax: '33880' }] });
    await expect(run('verify', archive, 'f'.repeat(64))).rejects.toThrow();
    await writeFile(join(archive, 'files', original.sha256 + '.bin'), 'changed');
    await expect(check()).rejects.toThrow();
    expect(h.dispatchJob).not.toHaveBeenCalled();
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 15000);

const registerSale = {
  direction: 'outbound', reference: 'sale:1', body_index: 1, date: '2026-12-01', number: 'FV-12/2026',
  supplier_id: 'VAT:IT:' + vat, buyer_id: 'VAT:IT:73635221994', document_type: 'TD01', currency: 'EUR',
  document_total: '1878.80', taxable: '1540.00', tax: '338.80',
};
function purchaseBundle(reference: string, seller: string, sdi_id: string) {
  const bundle = purchase(reference, seller);
  const bytes = Buffer.from(bundle.content_base64, 'base64').toString();
  return {
    payload: { ...bundle, sha256: hash(bytes), sdi_id, expected: [{ ...original.expected[0], supplier_vat: seller }] },
    control: { ...registerSale, reference, direction: 'inbound', supplier_id: 'VAT:IT:' + seller, buyer_id: 'VAT:IT:' + vat },
  };
}

async function restoredHistory(h: Awaited<ReturnType<typeof setup>>) {
  const origin = await h.app.listen({ host: '127.0.0.1', port: 0 });
  const dir = await mkdtemp(join(tmpdir(), 'openfatture-check-'));
  const archive = join(dir, 'archive');
  const source = join(dir, 'source.ndjson');
  const register = join(dir, 'register.ndjson');
  const path = fileURLToPath(new URL('../../docs/public/examples/history.mjs', import.meta.url));
  const key = h.key({ account: h.c.account, company: h.c.id }, 'test', ['exports:read']);
  const run = promisify(execFile);
  const cleanup = () => rm(dir, { recursive: true, force: true });
  const { stdout } = await run(process.execPath, [path, 'export', archive], { env: {
    OF_ORIGIN: origin, OF_MODE: 'test', OF_API_KEY: key, OF_COMPANY: h.c.id,
  } }).catch(async error => { await cleanup(); throw error; });
  const root = JSON.parse(stdout.split('\n')[0]!).pinned_root as string;
  const header = { object: 'history_register.v1', company: h.c.id, company_vat_number: vat, livemode: false, source: 'aruba',
    from_month: '2026-12', through_month: '2026-12', records: 1, bodies: 1, attempts: 1, files: 2 };
  const ndjson = (rows: object[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  async function check(provider: object[], book: object[], control: object, exit = 0, pin = root) {
    await writeFile(source, ndjson(provider));
    await writeFile(register, ndjson([{ ...header, ...control }, ...book]));
    const command = [path, 'reconcile', archive, pin, source, register];
    const res = await run(process.execPath, command, { env: {} })
      .then(data => ({ ...data, code: 0 }), (err: { code: number; stdout: string; stderr: string }) => err);
    expect(res.code, res.stdout + res.stderr).toBe(exit);
    for (const secret of [key, vat, '73635221994', 'FV-12/2026', 'sale:1', 'attempt:1', '<example/>', 'supplier.xml']) {
      expect(res.stdout + res.stderr).not.toContain(secret);
    }
    if (exit === 1) {
      expect(res.stdout).toBe('');
      expect(res.stderr.length).toBeGreaterThan(0);
      return;
    }
    expect(res.stderr).toBe('');
    const report = JSON.parse(res.stdout);
    expect(report.provider_sha256).toBe(hash(ndjson(provider)));
    expect(report.register_sha256).toBe(hash(ndjson([{ ...header, ...control }, ...book])));
    expect(report).toMatchObject({ root_sha256: root, status: exit === 0 ? 'matched' : 'needs_review',
      dispatch_allowed: false, credit_allowed: false, outcome_verified: false, preservation_verified: false });
    return report;
  }
  return { archive, check, cleanup };
}

it('reconciles an independently controlled closed month after two imports and detects missing or substituted items offline', async () => {
  const h = await setup();
  const before = (await h.get('/v1/numbering_series')).json();
  const incomplete = { ...original, evidence: [] };
  const sale = { ...original, revises: (await h.load(incomplete)).id };
  const a = purchaseBundle('supplier:1', '12345678903', '18211');
  const b = purchaseBundle('supplier:2', '20150261996', '18212');
  const source = [sale, a.payload, b.payload];
  const book = [b.control, a.control, registerSale];
  const control = { records: 3, bodies: 3, attempts: 1, files: 6 };
  const november = xml.replace('2026-12-01', '2026-11-03').replace('FV-12/2026', 'FV-11/2026');
  const earlier = { ...original, reference: 'november', sdi_id: '18213', attempts: [], evidence: [], expected: [],
    content_base64: base64(november), sha256: hash(november) };
  for (const status of [201, 200]) {
    if (status === 200) expect((await h.load(incomplete, status)).id).toBe(sale.revises);
    for (const row of source) expect((await h.load(row, status)).findings).toEqual([]);
    expect((await h.load(earlier, status)).findings).toContain('missing_attempts');
  }
  expect((await h.get('/v1/numbering_series')).json()).toEqual(before);
  const { archive, check, cleanup } = await restoredHistory(h);
  try {
    const report = await check(source, book, control);
    expect(report).toMatchObject({ observed: control, matched: control, differences: 0, issues: [], omitted: 0, verified_entries: 5 });
    const sales = { group: ['outbound', '2026-12', 'TD01', 'EUR'], bodies: 1, document_total: '187880', taxable: '154000', tax: '33880' };
    const purchases = { group: ['inbound', '2026-12', 'TD01', 'EUR'], bodies: 2, document_total: '375760', taxable: '308000', tax: '67760' };
    expect(report.journal_totals).toEqual(report.register_totals);
    for (const list of [report.journal_totals, report.register_totals]) {
      expect(list).toHaveLength(2);
      expect(list).toEqual(expect.arrayContaining([expect.objectContaining(sales), expect.objectContaining(purchases)]));
    }
    // A one-cent difference and a supplier swap cannot cancel through control totals.
    const swapped = [{ ...b.control, supplier_id: a.control.supplier_id, tax: '338.79' },
      { ...a.control, supplier_id: b.control.supplier_id, tax: '338.81' }, registerSale];
    const mismatch = await check(source, swapped, control, 2);
    expect(mismatch.differences).toBe(2);
    expect(mismatch.issues[0]).toMatchObject({ code: 'register_difference', fields: ['tax', 'supplier_id'] });
    const changed = { ...sale, attempts: [{ ...sale.attempts[0], status: 'not_delivered' }],
      evidence: [{ ...sale.evidence[0], content_base64: base64('<changed/>') }] };
    const errors = await check([changed, a.payload, a.payload], [b.control, b.control, registerSale], { ...control, attempts: 2 }, 2);
    for (const code of ['duplicate_register_body', 'missing_register_body', 'attempt_difference', 'file_difference',
      'control_count', 'duplicate_provider_record', 'missing_provider_record']) expect(errors.issues).toContainEqual(expect.objectContaining({ code }));
    expect(errors.matched.attempts).toBe(0);
    const wrong = await check([original, ...source.slice(1)], book, control, 2);
    expect(wrong.issues).toEqual([{ code: 'provider_difference', sequence: 2, provider_line: 1 }]);
    const overflow = await check(source, [...book, ...Array(52).fill(a.control)], control, 2);
    expect(overflow.issues).toHaveLength(50);
    expect(overflow.omitted).toBe(2);
    await check(source, book, { ...control, livemode: true }, 1);
    await check(source, book, { ...control, company_vat_number: '12345678903' }, 1);
    await check(source, book, { ...control, records: 0 }, 1);
    await check(source, book, { ...control, through_month: '2026-13' }, 1);
    await check(source, [{ ...registerSale, date: '2026-11-31' }], control, 1);
    await check(source, book, control, 1, 'f'.repeat(64));
    await check([{ ...sale, sha256: 'f'.repeat(64) }], book, control, 1);
    // An unselected month still has to pass the complete archive check.
    await writeFile(join(archive, 'files', earlier.sha256 + '.bin'), 'changed');
    await check(source, book, control, 1);
    expect(h.dispatchJob).not.toHaveBeenCalled();
  } finally { await cleanup(); }
}, 15000);

it('restores a year with a rejected predecessor, a linked credit, equal supplier numbers and a split purchase twice', async () => {
  const h = await setup();
  const sales = annualSales();
  const attempt = { reference: 'first', status: 'rejected', sdi_id: '18225', file_sha256: hash(xml + ' ') };
  const last = sales.at(-1)!;
  const retry = { ...last, attempts: [attempt, ...last.attempts],
    evidence: [{ kind: 'attempt_original', file_name: 'prior.xml', content_base64: base64(xml + ' '), attempt: 'first' },
      { kind: 'notice', file_name: 'NS.xml', content_base64: base64('<notice/>'), attempt: 'first' }, ...last.evidence] };
  const creditXml = xml.replace('TD01', 'TD04').replace('FV-12/2026', 'NC-1/2026').replace('</DatiGeneraliDocumento>',
    '</DatiGeneraliDocumento><DatiFattureCollegate><IdDocumento>FV-1/2026</IdDocumento><Data>2026-01-01</Data></DatiFattureCollegate>');
  const credit = { ...original, reference: 'credit:1', sdi_id: '18226', sha256: hash(creditXml), content_base64: base64(creditXml),
    expected: [{ ...original.expected[0], number: 'NC-1/2026', document_type: 'TD04' }],
    attempts: [{ ...original.attempts[0], sdi_id: '18226', file_sha256: hash(creditXml) }] };
  const a = purchaseBundle('supplier:1', '12345678903', '18211');
  const b = purchaseBundle('supplier:2', '20150261996', '18212');
  const first = Buffer.from(a.payload.content_base64, 'base64').toString();
  const body = first.match(/<FatturaElettronicaBody>[\s\S]+?<\/FatturaElettronicaBody>/)![0]!;
  const extra = body.replace('FV-12/2026', 'FV-13/2026').replace('2026-12-01', '2026-11-30');
  const contents = first.replace(body, extra + body);
  const split = { ...a.payload, content_base64: base64(contents), sha256: hash(contents), expected: [
    { ...a.payload.expected[0], number: 'FV-13/2026', date: '2026-11-30' }, { ...a.payload.expected[0], body_index: 2 },
  ] };
  const sources = [...sales.slice(0, -1), retry, credit, split, b.payload];
  const initial = (await h.get('/v1/numbering_series')).json();
  for (const status of [201, 200]) for (const [i, row] of sources.entries()) {
    const record = await h.load(row, status);
    expect(record.sequence).toBe(i + 1);
    if (row === credit) expect(record.documents[0]!.referenced_invoices).toEqual([{ number: 'FV-1/2026', date: '2026-01-01' }]);
  }
  expect((await h.get('/v1/numbering_series')).json()).toEqual(initial);
  expect(h.dispatchJob).not.toHaveBeenCalled();
  const book = sales.map(({ reference }, i) => ({ ...registerSale, reference,
    date: '2026-' + String(i + 1).padStart(2, '0') + '-01', number: 'FV-' + (i + 1) + '/2026' }));
  const correction = { ...registerSale, reference: 'credit:1', number: 'NC-1/2026', document_type: 'TD04' };
  const second = { ...a.control, body_index: 2 };
  const november = { ...a.control, number: 'FV-13/2026', date: '2026-11-30' };
  const control = { records: 15, bodies: 16, attempts: 14, files: 32 };
  const { check, cleanup } = await restoredHistory(h);
  try {
    const year = await check(sources, [...book, correction, november, second, b.control], { ...control, from_month: '2026-01' }, 2);
    expect(year).toMatchObject({ verified_entries: 15, observed: control, matched: control, differences: 3 });
    expect(year.issues).toEqual([
      { code: 'review_rejected_attempt', sequence: 12 }, { code: 'review_credit_requires_reconciliation', sequence: 13 },
      { code: 'review_multiple_bodies', sequence: 14 },
    ]);
    const december = { records: 4, bodies: 4, attempts: 3, files: 10 };
    const close = await check([retry, credit, split, b.payload], [book.at(-1)!, correction, second, b.control], december, 2);
    expect(close).toMatchObject({ verified_entries: 15, observed: december, matched: december, differences: 3 });
    expect(close.journal_totals).toEqual(close.register_totals);
    expect(close.journal_totals).toHaveLength(3);
    expect(close.journal_totals[2]).toMatchObject({ group: ['outbound', '2026-12', 'TD04', 'EUR'], document_total: '187880' });
    // Dropping the pre-rejection bytes and attempt is visible even though the last original still matches.
    const short = await check([last, credit, split, b.payload], [book.at(-1)!, correction, second, b.control], december, 2);
    expect(short.matched).toEqual({ records: 3, bodies: 4, attempts: 1, files: 6 });
    expect(short.issues).toContainEqual({ code: 'attempt_difference', provider_line: 1, sequence: 12 });
    expect(short.issues).toContainEqual({ code: 'file_difference', provider_line: 1, sequence: 12 });
  } finally { await cleanup(); }
}, 15000);

it('keeps undated evidence in review and counts unpaired controls with no inferred filing outcome', async () => {
  const h = await setup();
  await h.load();
  const bytes = 'unclassified';
  const uncertain = { source: 'aruba', reference: 'unreadable', direction: 'inbound', company_vat_number: vat,
    file_name: 'file.xml', content_base64: base64(bytes), sha256: hash(bytes), allow_unreadable: true };
  await h.load(uncertain);
  const { check, cleanup } = await restoredHistory(h);
  try {
    const report = await check([original, { ...original, reference: 'other' }], [registerSale, { ...registerSale, reference: 'other' }], {}, 2);
    expect(report.issues).toEqual(expect.arrayContaining([
      { code: 'unknown_period', sequence: 2 }, { code: 'missing_provider_record', sequence: 2 },
      { code: 'extra_register_body', register_line: 3 }, { code: 'extra_provider_record', provider_line: 2 },
    ]));
    expect(report.matched).toEqual({ records: 1, bodies: 1, attempts: 1, files: 2 });
  } finally { await cleanup(); }
});

it('writes binary evidence once under the mode and company, checks collisions and keeps it outside PDF sources', async () => {
  const bytes = Buffer.from([0x30, 0x82, 0, 0xff, 0x80]);
  const address = { company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCF', livemode: false, sha256: createHash('sha256').update(bytes).digest('hex') };
  const existing = { Body: { transformToByteArray: async () => Uint8Array.from(bytes) }, ContentLength: bytes.length };
  const send = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce({ $metadata: { httpStatusCode: 412 } })
    .mockResolvedValueOnce(existing).mockResolvedValueOnce(existing).mockRejectedValueOnce({ $metadata: { httpStatusCode: 403 } });
  const store = s3Artifacts('synthetic', { send } as never);
  const input = { Bucket: 'synthetic', Key: 'test/renders/evidence/' + address.company + '/' + address.sha256 + '.bin',
    IfNoneMatch: '*', ContentType: 'application/octet-stream', ContentDisposition: 'attachment', CacheControl: 'private, no-store',
    Body: bytes, ChecksumSHA256: Buffer.from(address.sha256, 'hex').toString('base64') };
  await store.putEvidence!(address, bytes);
  expect(send.mock.calls[0]![0].input).toEqual(input);
  await store.putEvidence!(address, bytes);
  expect(send.mock.calls[1]![0].input).toEqual(input);
  expect(send.mock.calls[2]![0].input).toEqual({ Bucket: input.Bucket, Key: input.Key });
  expect(await store.readEvidence!(address)).toEqual(bytes);
  expect(await store.readEvidence!(address)).toBeUndefined();
  expect(evidenceKey({ ...address, livemode: true })).toBe(input.Key.slice(5));
  await expect(store.read(input.Key)).rejects.toThrow(RangeError);
  await expect(store.readEvidence!({ ...address, company: '../other' })).rejects.toThrow(RangeError);
  await expect(store.putEvidence!(address, Buffer.from('altered'))).rejects.toThrow(RangeError);
  expect(send).toHaveBeenCalledTimes(5);
});

it('issues only explicit company migration keys with the export prerequisite', async () => {
  const h = await setup();
  const issue = (scopes: string[], agent = false, account = false) => h.post('/v1/api_keys' + (account ? '?owner=account' : ''),
    { name: 'Historic records', mode: 'test', scopes, agent, expires_at: null }, h.as());
  const scopes = ['exports:read', 'invoice_imports:write'];
  expect((await issue(['invoice_imports:write'])).statusCode).toBe(422);
  expect((await issue(scopes, true)).statusCode).toBe(422);
  expect((await issue(scopes, false, true)).statusCode).toBe(422);
  const created = await issue(scopes);
  expect(created.statusCode, created.body).toBe(201);
  const client = h.as(created.json().secret);
  expect((await h.load(original, 201, client)).dispatch_allowed).toBe(false);
  expect((await h.get(imports, client)).json().data).toHaveLength(1);
  expect((await h.get('/v1/invoices', client)).statusCode).toBe(403);
});

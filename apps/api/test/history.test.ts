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

it('imports one synthetic year twice and reproduces every file and checked revision from the frozen pages', async () => {
  const h = await setup();
  const year = Array.from({ length: 12 }, (_, i) => {
    const date = '2026-' + String(i + 1).padStart(2, '0') + '-01';
    const contents = xml.replace('2026-12-01', date).replace('FV-12/2026', 'FV-' + (i + 1) + '/2026');
    return { ...original, sdi_id: String(18000 + i), reference: 'row:' + i, sha256: hash(contents), content_base64: base64(contents),
      expected: [{ ...original.expected[0], date, number: 'FV-' + (i + 1) + '/2026' }],
      attempts: [{ ...original.attempts[0], sdi_id: String(18000 + i), file_sha256: hash(contents) }] };
  });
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

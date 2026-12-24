import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { keys } from '../src/repo/index.js';
import { sha256 } from '../src/v1/invoice-files.js';
import type { Simulation } from '../src/v1/submission-schemas.js';
import { NOW } from './support/companies.js';
import { preview, profile, registers, root, setup, xml } from './support/submission.js';

async function exercise(kv?: KeyValueStore) {
  const t = await setup(kv);
  const input = await t.prepare(xml(), undefined, 'NS');
  const results = await Promise.all([t.post(root, input), t.post(root, input)]);
  expect(results.map(x => x.statusCode).sort(), results.map(x => x.body).join()).toEqual([200, 201]);
  const first = results.find(x => x.statusCode === 201)!;
  const trial = first.json<Simulation>();
  expect(first.headers.location).toBe(root + '/' + trial.id);
  expect(trial).toMatchObject({ first_attempt: trial.id, corrects: null, test_marker: true, dispatch_allowed: false,
    attempt: 1, outcome: 'NS', number: '7/ERP', sequence: 7, simulated_file_sha256: sha256(xml()),
    source_sha256: sha256(xml()), transformation: 'none', supplier_vat_number: profile.identity.vat_number });
  expect(results[0]!.json()).toEqual(results[1]!.json());
  expect(await t.next()).toBe('8/ERP');
  const id = root + '/' + trial.id;
  const saved = await t.get(id);
  expect(saved.json()).toEqual(trial);
  expect(saved.headers['cache-control']).toContain('no-store');
  const file = (await t.get(id + '/file')).json();
  expect(Buffer.from(file.content_base64, 'base64')).toEqual(Buffer.from(xml()));
  expect(file.source_sha256).toBe(file.simulated_file_sha256);
  const repeat = await t.post(root, { ...input, xml: undefined, xml_base64: file.content_base64 });
  expect(repeat.statusCode, repeat.body).toBe(200);
  expect((await t.post(root, { ...input, outcome: 'MC' })).statusCode).toBe(409);

  const next = await t.prepare(xml(8, 'B', '2026-12-02'), undefined, 'MC', 'erp-8');
  expect((await t.post(root, { ...next, client_reference_id: input.client_reference_id })).statusCode).toBe(409);
  expect((await t.post(root, next)).statusCode).toBe(201);
  const a = await t.prepare(xml(7, 'Fixed A'), trial.id);
  const b = await t.prepare(xml(7, 'Fixed B'), trial.id);
  const race = await Promise.all([t.post(root, a), t.post(root, b)]);
  expect(race.map(r => r.statusCode).sort(), race.map(r => r.body).join()).toEqual([201, 409]);
  const winner = race.findIndex(r => r.statusCode === 201);
  const correction = race[winner]!.json<Simulation>();
  expect(correction).toMatchObject({ attempt: 2, number: '7/ERP', outcome: 'RC', corrects: trial.id, first_attempt: trial.id });
  expect(await t.next()).toBe('9/ERP');
  expect((await t.post(root, winner === 0 ? a : b)).json()).toEqual(correction);
  expect((await t.post(root, input)).json()).toEqual(trial);
  for (const corrects of [trial.id, correction.id]) {
    expect((await t.post(preview, { corrects, series: 'ERP', xml: xml(7, 'next') })).statusCode).toBe(409);
  }
  expect((await t.get(root + '?client_reference_id=erp-7')).json().data).toHaveLength(2);
  expect((await t.get(root + '?series=ERP')).json().data).toHaveLength(3);
  const empty = await t.get(root + '?limit=1&series=ABC');
  expect(empty.json()).toMatchObject({ data: [], has_more: true });
  expect(empty.headers.link).toContain('cursor=');
  expect((await t.get(root + '?limit=1&series=ERP&cursor=' + empty.json().next_cursor)).statusCode).toBe(400);
  expect((await t.get('/v1/invoices')).json().data).toEqual([]);
  expect(t.jobs).not.toHaveBeenCalled();
}
it('commits marked bytes once and holds the original number through a later correction', () => exercise());
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(endpoint)('fences ERP replay, correction and series advancement on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await exercise(new DynamoKV({ client: local.client, table: local.table, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('requires the current review, independent ERP terms, a test marker and a dedicated register', async () => {
  const t = await setup();
  const body = await t.prepare();
  for (const change of [
    { review_sha256: '8'.repeat(64) }, { source_sha256: '9'.repeat(64) }, { date: '2026-12-03' },
    { number: '8/ERP' }, { document_total: '1878.79' }, { buyer_vat_number: '12345678903' },
  ]) {
    const result = await t.post(root, { ...body, expected: { ...body.expected, ...change } });
    expect(result.statusCode, result.body).toBe(409);
  }
  expect((await t.post(root, { ...body, xml: xml(7, 'Changed') })).statusCode).toBe(409);
  expect((await t.post(root, { ...body, filing_status: 'submitted' })).statusCode).toBe(422);
  expect((await t.post(root, { ...body, xml_base64: Buffer.from(xml()).toString('base64') })).statusCode).toBe(422);
  const plain = await t.prepare(xml().replace(/<Causale>[^<]+<\/Causale>/g, ''));
  const missing = await t.post(root, plain);
  expect(missing.statusCode, missing.body).toBe(422);
  expect(missing.json().errors[0].code).toBe('invoice_submission.test_marker_required');
  const normal = await t.post(registers, { code: 'A', year: 2026, next_invoice_number: 7 });
  expect(normal.statusCode).toBe(201);
  const internal = await t.prepare(xml(7, 'A', '2026-12-01', 'A'), undefined, 'MC', 'a', 'A');
  expect((await t.post(root, internal)).statusCode).toBe(409);
  const other = await t.prepare(xml(7, 'NEW'));
  t.tick(new Date('2026-12-08T10:00:00Z'));
  expect((await t.post(root, other)).statusCode).toBe(409);
  expect(t.artifacts.evidence.size).toBe(0);
  expect(await t.next()).toBe('7/ERP');
  expect(t.jobs).not.toHaveBeenCalled();
});

it('limits simulation, file retrieval and exact replay to current test permissions', async () => {
  const t = await setup();
  const body = await t.prepare();
  const grant = ['invoice_submissions:read', 'invoices:read', 'invoices:issue'];
  const company = { account: t.company.account, company: t.company.id };
  const writer = t.as(t.key(company, 'test', grant));
  const reader = t.as(t.key(company, 'test', grant.slice(0, 2)));
  const other = await t.create('other', { profile });
  const denied = [t.as(t.key(company, 'test')), t.as(t.key(company, 'test', grant, true)),
    t.as(t.key(company, 'test', ['invoices:issue'])), t.as(t.key({ account: company.account }, 'test', grant), { 'openfatture-company': company.company })];
  const response = await t.post(root, body, writer);
  expect(response.statusCode, response.body).toBe(201);
  const url = root + '/' + response.json().id;
  expect(response.json().actor.type).toBe('api_key');
  expect((await t.post(root, body, writer)).statusCode).toBe(200);
  expect((await t.post(root, body, reader)).statusCode).toBe(403);
  expect((await t.post(root, body)).statusCode).toBe(409);
  for (const invalid of denied) {
    expect((await t.post(root, body, invalid)).statusCode).toBe(403);
    expect((await t.get(url + '/file', invalid)).statusCode).toBe(403);
  }
  for (const path of [root, url, url + '/file']) {
    expect((await t.get(path, reader)).statusCode).toBe(200);
    expect((await t.get(path, t.actor('owner', 'live'))).statusCode).toBe(404);
  }
  const different = t.actor('other', 'test', other.id);
  expect((await t.get(root, different)).json().data).toEqual([]);
  expect((await t.get(url, different)).statusCode).toBe(404);
  expect((await t.get(url + '/file', different)).statusCode).toBe(404);
  expect((await t.post(root, body, t.actor('owner', 'live'))).statusCode).toBe(404);
  expect((await t.post(preview, { xml: xml(), corrects: response.json().id }, different)).statusCode).toBe(404);
  expect(t.jobs).not.toHaveBeenCalled();
});

it('refuses changed buyers, dates and references, including after a later historical import', async () => {
  const t = await setup();
  const first = await t.post(root, await t.prepare(xml(), undefined, 'NS'));
  const corrects = first.json().id;
  for (const changed of [xml(7, 'B', '2026-12-02'), xml().replaceAll('73635221994', '12345678903')]) {
    const result = await t.post(preview, { series: 'ERP', corrects, xml: changed });
    expect(result.statusCode, result.body).toBe(409);
  }
  const second = await t.prepare(xml(7, 'Changed'), corrects);
  expect((await t.post(root, { ...second, client_reference_id: 'changed' })).statusCode).toBe(409);
  const next = await t.prepare(xml(8, 'B'), undefined, 'RC', 'erp-8');
  const put = t.artifacts.putEvidence.bind(t.artifacts);
  vi.spyOn(t.artifacts, 'putEvidence').mockImplementationOnce(async (input, content) => {
    await put(input, content);
    const file = xml(8, 'From prior operator');
    const digest = sha256(file);
    const imported = await t.post('/v1/invoice_imports', {
      source: 'aruba', reference: 'history-8', direction: 'outbound', company_vat_number: profile.identity.vat_number,
      file_name: 'example.xml', content_base64: Buffer.from(file).toString('base64'), sha256: digest, sdi_id: '18200',
      attempts: [{ reference: 'attempt:1', sdi_id: '18200', file_sha256: digest, status: 'delivered' }],
      evidence: [{ kind: 'notice', file_name: 'notice.xml', attempt: 'attempt:1', content_base64: Buffer.from('<notice/>').toString('base64') }],
      expected: [{ body_index: 1, number: '8/ERP', date: '2026-12-01', document_total: '1878.80', supplier_vat: profile.identity.vat_number }],
    });
    expect(imported.statusCode, imported.body).toBe(201);
  });
  const blocked = await t.post(root, next);
  expect(blocked.statusCode, blocked.body).toBe(409);
  expect((await t.post(root, next)).statusCode).toBe(409);
  expect((await t.get(root)).json().data).toHaveLength(1);
  expect(await t.next()).toBe('8/ERP');
});

it('never advances a counter on missing or substituted bytes and never returns changed evidence', async () => {
  const t = await setup();
  const body = await t.prepare();
  vi.spyOn(t.artifacts, 'readEvidence').mockResolvedValueOnce(Buffer.from(xml(7, 'Z')));
  expect((await t.post(root, body)).statusCode).toBe(410);
  expect(await t.next()).toBe('7/ERP');
  expect((await t.get(root)).json().data).toEqual([]);
  const result = await t.post(root, body);
  expect(result.statusCode, result.body).toBe(201);
  const id = result.json().id;
  const url = root + '/' + id;
  t.artifacts.evidence.clear();
  expect((await t.get(url + '/file')).statusCode).toBe(410);
  expect((await t.get(url)).json()).toEqual(result.json());
  await t.kv.update(keys.entity(t.scope, 'ERP', id), { set: { outcome: 'NS' } });
  expect((await t.get(url)).statusCode).toBe(503);
  expect((await t.get(url + '/file')).statusCode).toBe(503);
  expect((await t.get(root)).statusCode).toBe(503);
  expect((await t.post(root, body)).statusCode).toBe(503);
  expect(t.jobs).not.toHaveBeenCalled();
});

it('restarts the sandbox sequence at the year boundary while retaining the prior NS for an exact correction', async () => {
  const t = await setup();
  const old = await t.post(root, await t.prepare(xml(), undefined, 'NS'));
  const corrects = old.json().id;
  expect(old.statusCode).toBe(201);
  expect(await t.next(2027)).toBe('1/ERP');
  t.tick(new Date('2026-12-31T23:01:00Z'));
  const next = await t.prepare(xml(1, 'Year', '2027-01-01'), undefined, 'MC', 'new-year');
  const current = await t.post(root, next);
  expect(current.statusCode, current.body).toBe(201);
  expect(current.json()).toMatchObject({ sequence: 1, year: 2027, number: '1/ERP' });
  const corrected = await t.post(root, await t.prepare(xml(7, 'Retried'), corrects));
  expect(corrected.statusCode, corrected.body).toBe(201);
  expect(corrected.json()).toMatchObject({ year: 2026, number: '7/ERP', corrects });
  expect(await t.next()).toBe('8/ERP');
  expect(await t.next(2027)).toBe('2/ERP');
  expect(t.jobs).not.toHaveBeenCalled();
});

it('stops at the write boundary after a missing object store, a profile change or Rome midnight', async () => {
  const t = await setup();
  const input = await t.prepare();
  const put = t.artifacts.putEvidence.bind(t.artifacts);
  const write = vi.spyOn(t.artifacts, 'putEvidence');
  write.mockRejectedValueOnce(new Error('offline'));
  expect((await t.post(root, input)).statusCode).toBe(503);
  write.mockImplementationOnce(async (target, bytes) => {
    await put(target, bytes);
    t.tick(new Date('2026-12-07T23:01:10Z'));
  });
  expect((await t.post(root, input)).statusCode).toBe(409);
  t.tick(NOW);
  write.mockImplementationOnce(async (target, bytes) => {
    await put(target, bytes);
    await t.kv.update(keys.profile(t.scope), { add: { version: 1 } });
  });
  expect((await t.post(root, input)).statusCode).toBe(409);
  expect(await t.next()).toBe('7/ERP');
  expect((await t.get(root)).json().data).toEqual([]);
  expect(t.jobs).not.toHaveBeenCalled();
});

it('runs the published CLI with only a local test key, binds the whole decision and compares the downloaded bytes', async () => {
  const t = await setup();
  const origin = await t.app.listen({ host: '127.0.0.1', port: 0 });
  const dir = await mkdtemp(join(tmpdir(), 'openfatture-erp-'));
  const apiKey = t.key({ account: t.company.account, company: t.company.id }, 'test', ['invoice_submissions:read', 'invoices:read', 'invoices:issue']);
  const path = fileURLToPath(new URL('../../docs/public/examples/erp-submission.mjs', import.meta.url));
  const run = (action: string, ...args: string[]) => promisify(execFile)(process.execPath, [path, action, 'invoice.xml', 'review.json', ...args], {
    cwd: dir, env: { OF_ORIGIN: origin, OF_API_KEY: apiKey, OF_COMPANY: t.company.id },
  });
  const body = { company: t.company.id, synthetic: true, not_submitted: true, number: '7/ERP', series: 'ERP', buyer_vat_number: '73635221994',
    date: '2026-12-01', document_total: '1878.80', client_reference_id: 'sample-7', outcome: 'NS' };
  const write = (change: object = {}) => writeFile(join(dir, 'review.json'), JSON.stringify({ ...body, ...change }));
  try {
    await writeFile(join(dir, 'invoice.xml'), xml());
    await write();
    const compared = await run('compare');
    expect(compared.stdout).not.toContain(apiKey);
    const { confirmation } = JSON.parse(compared.stdout);
    expect(confirmation).toMatch(/^[a-f0-9]{64}\.[a-f0-9]{64}$/);
    await write({ outcome: 'MC' });
    await expect(run('rehearse', confirmation)).rejects.toMatchObject({ stderr: expect.stringContaining('terms changed') });
    await write({ synthetic: false });
    await expect(run('compare')).rejects.toMatchObject({ stderr: expect.stringContaining('synthetic ERP terms') });
    await write();
    const saved = await run('rehearse', confirmation);
    expect(JSON.parse(saved.stdout)).toMatchObject({ outcome: 'NS', verified: true, attempt: 1, source_sha256: sha256(xml()) });
    expect(saved.stdout).not.toContain(apiKey);
    expect(saved.stdout).not.toContain('73635221994');
    expect(await run('rehearse', confirmation)).toEqual(saved);
    expect(await t.next()).toBe('8/ERP');
    expect(t.jobs).not.toHaveBeenCalled();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

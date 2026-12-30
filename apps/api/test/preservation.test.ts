import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { keys } from '../src/repo/index.js';
import { checksum } from '../src/v1/numbering-report.js';
import { sha256 } from '../src/v1/invoice-files.js';
import { handoffSchemas, item, record, summary, type ItemView, type Step } from '../src/v1/preservation-schema.js';
import { books } from './support/books.js';

type Fixture = Awaited<ReturnType<typeof books>>;
const root = '/v1/preservation';
const policy = root + '/policies';
const log = root + '/records';
const one = (id: string) => root + '/items/' + id;
const planPath = (id: string) => one(id) + '/handoff';
const planFor = async (t: Fixture, id: string) => {
  const result = await t.get(planPath(id), t.keyFor('exports:read', 'invoices:read', 'received_invoices:read'));
  expect(result.statusCode, result.body).toBe(200);
  expect(result.headers['cache-control']).toBe('private, no-store');
  expect(result.body).not.toMatch(/https?:|content_base64|recorded_by|evidence_sha256|issuer_sha256|policy_token/);
  return handoffSchemas().handoff.parse(result.json());
};
const observe = (id: string) => one(id) + '/observations';
const day = '2026-12-07';
const config = {
  direction: 'both', coverage_from: '2026-12-08', coverage_through: null, backfill_from: '2026-01-01',
  responsibility_reviewed: true, agreement_sha256: '1'.repeat(64), provider: 'external', provider_reference: 'agency-1',
};
async function exerciseConnector(t: Fixture, id: string, original: string, invoiceName: string, sdiId: string, issued: boolean) {
  const origin = await t.app.listen({ host: '127.0.0.1', port: 0 });
  const dir = await mkdtemp(join(tmpdir(), 'openfatture-handoff-'));
  const cli = fileURLToPath(new URL('../../docs/public/examples/preservation-handoff.mjs', import.meta.url));
  const key = t.key({ account: t.company.account, company: t.company.id }, 'test', ['exports:read', 'invoices:read', 'received_invoices:read']);
  const run = (args: string[], overrides = {}) => promisify(execFile)(process.execPath, [cli, ...args], { env: {
    OF_ORIGIN: origin, OF_MODE: 'test', OF_API_KEY: key, OF_COMPANY: t.company.id,
    OF_PROVIDER_REFERENCE: config.provider_reference, OF_AGREEMENT_SHA256: config.agreement_sha256, ...overrides,
  } });
  const prepare = ['prepare', id, 'openapi-com', dir];
  try {
    expect(JSON.parse((await run(['inspect', id])).stdout)).toEqual({ next_action: 'prepare_external', livemode: false, preservation_verified: false });
    await expect(run(prepare, { OF_PROVIDER_REFERENCE: 'other' })).rejects.toThrow('OF_PROVIDER_REFERENCE');
    await expect(run(prepare, { OF_AGREEMENT_SHA256: '6'.repeat(64) })).rejects.toThrow('OF_AGREEMENT_SHA256');
    expect(await readdir(dir)).toEqual([]);
    const output = await run(prepare);
    expect(JSON.parse(output.stdout)).toMatchObject({ prepared: true, submitted: false, preservation_verified: false });
    expect(output.stdout + output.stderr).not.toContain(key);
    expect(output.stdout + output.stderr).not.toContain(original);
    const files = await readdir(dir);
    const plan = await planFor(t, id);
    expect(files).toEqual([plan.transfer!.deduplication_key + '.json']);
    const file = join(dir, files[0]!);
    expect((await stat(file)).mode & 0o077).toBe(0);
    const exported = await readFile(file, 'utf8');
    expect(exported).not.toContain(key);
    const bundle = JSON.parse(exported);
    expect(bundle).toMatchObject({
      object: 'preservation_export.v1', company: t.company.id, source: id, livemode: false, format: 'openapi-com',
      original_sha256: plan.original_sha256, deduplication_key: plan.transfer!.deduplication_key, preservation_verified: false,
    });
    expect(bundle.request).toEqual({
      method: 'POST', url: 'https://test.sdi.openapi.it/' + (issued ? 'customer' : 'supplier') + '_invoice_imports_legal_storage',
      content_type: issued ? 'application/json' : 'application/ld+json',
      body: { invoice: original, invoice_file_name: invoiceName, sdi_id: sdiId },
    });
    await expect(run(['prepare', id, 'generic', dir])).rejects.toThrow('Already prepared');
    expect(await readFile(file, 'utf8')).toBe(exported);
    expect((await inspect(t, id)).latest).toBeNull();
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const status = async (t: Fixture) => {
  const response = await t.get(root);
  expect(response.statusCode).toBe(200);
  expect(response.headers['cache-control']).toContain('no-store');
  return summary.parse(response.json());
};
const configure = async (t: Fixture, terms = {}) => {
  const body = { ...config, policy_token: (await status(t)).policy_token, ...terms };
  const saved = await t.post(policy, body);
  expect(saved.statusCode, saved.body).toBe(201);
  return { body, data: record.parse(saved.json()) };
};
const inspect = async (t: Fixture, id: string) => {
  const response = await t.get(one(id));
  expect(response.statusCode, response.body).toBe(200);
  return item.parse(response.json());
};
function evidence(view: ItemView, action: Step, reference = 'deposit-001') {
  return {
    action, deposit_reference: reference, item_token: view.item_token, observed_on: day, original_sha256: view.original_sha256,
    evidence_reviewed: true, evidence_sha256: checksum([action, view.item_token, reference]),
    retrieved_original_sha256: action === 'retrieved' ? view.original_sha256 : null,
  };
}

it('records submission, rejection, a corrected deposit, a provider report and distribution package without claiming verification', async () => {
  const t = await books();
  const sale = await t.issue();
  const id = sale.id;
  const before = await inspect(t, id);
  expect(before).toMatchObject({ direction: 'issued', source_date: day, coverage: 'no_policy', latest: null, allowed_actions: [] });
  expect((await t.post(observe(id), evidence(before, 'submitted'))).statusCode).toBe(409);
  const plan = await configure(t);
  expect((await t.post(policy, plan.body)).statusCode).toBe(200);
  const first = await inspect(t, id);
  expect(first).toMatchObject({ coverage: 'backfill', policy_sequence: 1, allowed_actions: ['submitted', 'receipt'] });
  const commands: [Step, string][] = [
    ['submitted', 'first'], ['rejected', 'first'], ['submitted', 'second'], ['receipt', 'second'],
    ['retrieval_failed', 'second'], ['retrieved', 'second'],
  ];
  for (const [action, ref] of commands) {
    const current = await inspect(t, id);
    const input = evidence(current, action, ref);
    if (action === 'retrieved') {
      expect((await t.post(observe(id), { ...input, retrieved_original_sha256: '0'.repeat(64) })).statusCode).toBe(422);
      expect((await t.post(observe(id), { ...input, deposit_reference: 'first' })).statusCode).toBe(422);
    }
    const result = await t.post(observe(id), input);
    expect(result.statusCode, result.body).toBe(201);
    expect(result.json()).toMatchObject({
      kind: 'observation', preservation_verified: false, livemode: false,
      observation: { action, original_sha256: first.original_sha256, source: id, policy_sequence: 1, deposit_reference: ref },
    });
    expect((await t.post(observe(id), input)).json()).toEqual(result.json());
  }
  expect((await t.get(t.doc(id))).json()).toEqual(sale);
  expect(t.queue).toHaveLength(0);
  const state = await status(t);
  expect(state).toMatchObject({ sequence: 7, policy_matches_profile: true, preservation_verified: false });
  let expected = state.root_sha256;
  let index = 7;
  let cursor: string | null = null;
  do {
    const response = await t.get(log + '?limit=2' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    expect(response.statusCode).toBe(200);
    for (const row of response.json().data) {
      const { record_sha256, ...rest } = record.parse(row);
      expect(rest.sequence).toBe(index--);
      expect(record_sha256).toBe(expected);
      expect(checksum(rest)).toBe(expected);
      expected = rest.previous_sha256;
    }
    cursor = response.json().next_cursor;
  } while (cursor);
  expect([index, expected]).toEqual([0, '0'.repeat(64)]);
});

it('keeps observations tied to the original provider when coverage changes, without depending on purchase review', async () => {
  const t = await books();
  const { id } = await t.incoming('12345', 'generate', false);
  await configure(t, { direction: 'issued' });
  expect(await inspect(t, id)).toMatchObject({ direction: 'received', coverage: 'outside', allowed_actions: [] });
  await configure(t, { coverage_from: day, backfill_from: null });
  const first = await inspect(t, id);
  expect(first).toMatchObject({ coverage: 'included', date_basis: 'received' });
  expect((await t.post(observe(id), evidence(first, 'receipt'))).statusCode).toBe(201);
  const before = await inspect(t, id);
  await configure(t, { provider_reference: 'changed-provider', agreement_sha256: '8'.repeat(64) });
  expect((await t.post(observe(id), evidence(before, 'retrieved'))).statusCode).toBe(409);
  const view = await inspect(t, id);
  expect(view).toMatchObject({ policy_sequence: 4, latest: { observation: { policy_sequence: 2 } } });
  const result = await t.post(observe(id), evidence(view, 'retrieved'));
  expect(result.json().observation).toMatchObject({ policy_sequence: 2, prior_observation: 3 });
  expect((await t.post(observe(id), evidence(await inspect(t, id), 'disputed'))).statusCode).toBe(201);
  const corrected = await t.post(observe(id), evidence(await inspect(t, id), 'submitted', 'replacement'));
  expect(corrected.json().observation).toMatchObject({ policy_sequence: 4 });
  expect((await t.get('/v1/purchases')).json().data).toEqual([]);
});

it('recommends a separate portal check for AdE, never a second deposit even outside the declared window', async () => {
  const t = await books();
  const file = await t.incoming('12345677', 'generate', false);
  expect(await planFor(t, file.id)).toMatchObject({
    provider: null, next_action: 'review_agreement', coverage: 'no_policy', transfer: null, preservation_verified: false,
  });
  await configure(t, { provider: 'agenzia_entrate', backfill_from: null });
  expect(await planFor(t, file.id)).toMatchObject({
    provider: 'agenzia_entrate', next_action: 'check_ade', coverage: 'outside', transfer: null,
  });
  await configure(t, { provider: 'in_house' });
  expect(await planFor(t, file.id)).toMatchObject({ next_action: 'manage_in_house', transfer: null });
  await configure(t, { direction: 'issued', coverage_from: day });
  expect(await planFor(t, file.id)).toMatchObject({ next_action: 'review_coverage', coverage: 'outside', transfer: null });
  await configure(t);
  expect(await planFor(t, file.id)).toMatchObject({ next_action: 'review_coverage', coverage: 'backfill', transfer: null });
  await configure(t, { coverage_from: day, coverage_through: day });
  expect(await planFor(t, file.id)).toMatchObject({ next_action: 'prepare_external', coverage: 'included' });
  t.advance(1);
  expect(await planFor(t, file.id)).toMatchObject({ next_action: 'review_coverage', coverage: 'included', transfer: null });
});

it('records a first AdE package against the exact covered original, with no fabricated deposit or independent verification claim', async () => {
  const t = await books();
  await t.join(t.company, 'manager', 'admin');
  const { id } = await t.incoming('12345672', 'generate', false);
  const agreement = 'synthetic portal agreement';
  const bundle = 'synthetic sealed package';
  const bytes = Buffer.from((await t.get('/v1/received_invoices/' + id + '/files/original')).json().content_base64, 'base64');
  await configure(t, { provider: 'agenzia_entrate', agreement_sha256: sha256(agreement) });
  expect((await inspect(t, id)).allowed_actions).not.toContain('retrieved');
  t.advance(1);
  const view = await inspect(t, id);
  expect(view).toMatchObject({ latest: null, coverage: 'backfill', allowed_actions: ['submitted', 'receipt', 'retrieved', 'retrieval_failed'] });
  const result = { ...evidence(view, 'retrieved', 'exhibition-1'), observed_on: config.coverage_from, evidence_sha256: sha256(bundle) };
  const headers = { ...t.keyFor('exports:read', 'invoices:read', 'received_invoices:read'),
    'openfatture-company': t.company.id, 'openfatture-mode': 'test' };
  expect((await t.post(observe(id), result, headers)).statusCode).toBe(403);
  for (const invalid of [{ observed_on: day }, { evidence_sha256: sha256(agreement) }, { evidence_sha256: view.original_sha256 },
    { retrieved_original_sha256: null }, { retrieved_original_sha256: sha256('wrong file') }, { evidence_reviewed: false }]) {
    expect((await t.post(observe(id), { ...result, ...invalid })).statusCode).toBe(422);
  }
  const saved = await t.post(observe(id), result, t.as('manager'));
  expect(saved.statusCode, saved.body).toBe(201);
  expect(record.parse(saved.json())).toMatchObject({ sequence: 2, preservation_verified: false, observation: {
    prior_observation: null, policy_sequence: 1, action: 'retrieved', retrieved_original_sha256: sha256(bytes),
  } });
  expect((await t.post(observe(id), result, t.as('manager'))).statusCode).toBe(200);
  expect(await planFor(t, id)).toMatchObject({ next_action: 'review_existing', transfer: null, preservation_verified: false });
  const head = await status(t);
  const records = (await t.get(log)).json().data;
  expect(records).toHaveLength(2);
  const dir = await mkdtemp(join(tmpdir(), 'openfatture-agency-'));
  try {
    const journal = join(dir, 'journal.json');
    const cli = fileURLToPath(new URL('../../docs/public/examples/preservation.mjs', import.meta.url));
    const run = () => promisify(execFile)(process.execPath, [cli, 'verify', journal, head.root_sha256, dir], { env: {} });
    await writeFile(journal, JSON.stringify({ head, records }));
    for (const file of [agreement, bundle]) await writeFile(join(dir, sha256(file) + '.bin'), file);
    await writeFile(join(dir, '2.original'), bytes);
    expect(JSON.parse((await run()).stdout)).toMatchObject({ records: 2, checked_local_files: 3, preservation_verified: false });
    await writeFile(join(dir, '2.original'), 'different extracted original');
    await expect(run()).rejects.toThrow('digest differs');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('keeps the original AdE reference after an anomaly, blocks shortcuts after disputes and requires an eligible agreement', async () => {
  const t = await books();
  const { id } = await t.issue();
  const agency = { provider: 'agenzia_entrate', coverage_from: day };
  for (const policy of [{ provider: 'external' }, { provider: 'in_house' }, { ...agency, direction: 'received' },
    { provider: 'agenzia_entrate', backfill_from: null }]) {
    await configure(t, policy);
    const view = await inspect(t, id);
    for (const step of ['retrieval_failed', 'retrieved'] as const) {
      expect(view.allowed_actions).not.toContain(step);
      expect((await t.post(observe(id), evidence(view, step))).statusCode).toBe(409);
    }
  }
  const { data } = await configure(t, agency);
  const view = await inspect(t, id);
  const failed = evidence(view, 'retrieval_failed', 'case-4');
  expect((await t.post(observe(id), { ...failed, retrieved_original_sha256: view.original_sha256 })).statusCode).toBe(422);
  expect((await t.post(observe(id), failed)).statusCode).toBe(201);
  await configure(t, { coverage_from: day, provider_reference: 'another' });
  const after = await inspect(t, id);
  expect((await t.post(observe(id), evidence(after, 'retrieved', 'other'))).statusCode).toBe(422);
  const recovered = await t.post(observe(id), evidence(after, 'retrieved', 'case-4'));
  expect(recovered.statusCode).toBe(201);
  expect(recovered.json().observation).toMatchObject({ policy_sequence: data.sequence, deposit_reference: 'case-4' });
  expect((await t.post(observe(id), evidence(await inspect(t, id), 'disputed', 'case-4'))).statusCode).toBe(201);
  await configure(t, agency);
  const disputed = await inspect(t, id);
  expect(disputed.allowed_actions).toEqual(['submitted', 'receipt']);
  expect((await t.post(observe(id), evidence(disputed, 'retrieved'))).statusCode).toBe(409);
});

it('plans an exact external original with a stable identity but creates no deposit, dispatch, working XML or observation', async () => {
  const t = await books();
  const file = await t.incoming('12345676', 'generate', false);
  await configure(t, { coverage_from: day });
  const initial = await status(t);
  const view = await inspect(t, file.id);
  const plan = await planFor(t, file.id);
  const deduplication_key = checksum(['preservation_handoff.v1', t.company.id, false, 'received', file.sha256]);
  expect(plan).toMatchObject({
    object: 'preservation_handoff', company: t.company.id, livemode: false, preservation_verified: false,
    provider: 'external', policy_sequence: 1, next_action: 'prepare_external', source: file.id, original_sha256: file.sha256,
    item_token: view.item_token, direction: 'received', date_basis: 'received', coverage: 'included',
    transfer: { sdi_id: file.sdi_id, file_name: file.file_name, response: 'base64', deduplication_key,
      agreement_sha256: config.agreement_sha256, provider_reference: config.provider_reference,
      download_path: '/v1/received_invoices/' + file.id + '/files/original' },
  });
  const bytes = Buffer.from((await t.get(plan.transfer!.download_path)).json().content_base64, 'base64');
  expect(bytes.byteLength).toBe(plan.transfer!.bytes);
  expect(sha256(bytes)).toBe(plan.original_sha256);
  await exerciseConnector(t, file.id, bytes.toString('base64'), file.file_name, file.sdi_id, false);
  expect(await planFor(t, file.id)).toEqual(plan);
  expect(await status(t)).toEqual(initial);
  await configure(t, { coverage_from: day, provider_reference: 'replacement', agreement_sha256: '7'.repeat(64) });
  const changed = await planFor(t, file.id);
  expect(changed.item_token).not.toBe(plan.item_token);
  expect(changed.transfer).toMatchObject({ deduplication_key, provider_reference: 'replacement' });
  expect((await t.post(observe(file.id), evidence(view, 'submitted'))).statusCode).toBe(409);
  for (const action of ['submitted', 'rejected'] as const) {
    expect((await t.post(observe(file.id), evidence(await inspect(t, file.id), action))).statusCode).toBe(201);
    expect(await planFor(t, file.id)).toMatchObject({ next_action: 'review_existing', transfer: null });
  }
  await configure(t, { coverage_from: day, provider_reference: 'another' });
  expect(await planFor(t, file.id)).toMatchObject({ next_action: 'review_existing', transfer: null });
  expect(t.queue).toHaveLength(0);
});

it('does not prepare a simulated sale, unconfirmed file or incoming original with missing or inconsistent metadata', async () => {
  const t = await books();
  await configure(t, { coverage_from: day });
  expect((await t.get(planPath(await t.draft()))).statusCode).toBe(409);
  const sale = await t.issue();
  const noMetadata = await t.incoming('12345675', 'missing', false);
  const badMetadata = await t.incoming('12345674', 'wrong_hash', false);
  const opaque = await t.post('/v1/test_helpers/received_invoices', {
    sdi_id: '12345673', file_name: 'example.xml.p7m', content_base64: 'MIIA',
  });
  expect(opaque.statusCode).toBe(201);
  for (const id of [sale.id, noMetadata.id, badMetadata.id, opaque.json().id]) {
    expect(await planFor(t, id)).toMatchObject({ next_action: 'review_original', transfer: null });
  }
  expect((await t.get(t.doc(sale.id))).json()).toEqual(sale);
});

it('accepts only reconciled originals, including a historical import, and keeps drafts out', async () => {
  const t = await books();
  expect((await t.get(one(await t.draft()))).statusCode).toBe(409);
  const vat = createPresetProfile('srl').identity.vat_number;
  const xml = readFileSync(new URL('../../../packages/fatturapa/test/fixtures/golden/srl-22.xml', import.meta.url), 'utf8')
    .replaceAll('20150261996', vat);
  const request = {
    source: 'aruba', reference: 'sale:1', direction: 'outbound', company_vat_number: vat,
    file_name: 'file.xml', content_base64: Buffer.from(xml).toString('base64'), sha256: sha256(xml), sdi_id: '18200',
    attempts: [{ reference: 'attempt:1', sdi_id: '18200', file_sha256: sha256(xml), status: 'delivered' }],
    evidence: [{ kind: 'notice', file_name: 'notice.xml', attempt: 'attempt:1', content_base64: Buffer.from('<example/>').toString('base64') }],
    expected: [{ body_index: 1, number: 'FV-12/2026', date: '2026-12-01', document_total: '1878.80', supplier_vat: vat }],
  };
  const incomplete = await t.post('/v1/invoice_imports', { ...request, evidence: [] });
  expect((await t.get(one(incomplete.json().id))).statusCode).toBe(409);
  expect((await t.get(planPath(incomplete.json().id))).statusCode).toBe(409);
  const imported = await t.post('/v1/invoice_imports', { ...request, revises: incomplete.json().id });
  expect(imported.statusCode, imported.body).toBe(201);
  expect(await inspect(t, imported.json().id)).toMatchObject({
    source_date: '2026-12-01', original_sha256: sha256(xml), date_basis: 'imported_document', direction: 'issued',
  });
  await configure(t, { coverage_from: day });
  const plan = await planFor(t, imported.json().id);
  expect(plan).toMatchObject({ coverage: 'backfill', direction: 'issued', next_action: 'prepare_external', transfer: {
    file_name: 'file.xml', sdi_id: '18200', bytes: Buffer.byteLength(xml), response: 'base64',
    download_path: '/v1/invoice_imports/' + imported.json().id + '/files/0',
  } });
  expect((await t.get(plan.transfer!.download_path)).json().content_base64).toBe(request.content_base64);
  await exerciseConnector(t, imported.json().id, request.content_base64, request.file_name, request.sdi_id, true);
  expect(t.queue).toHaveLength(0);
});

it('requires explicit scopes and direct operator roles and isolates each credential, company and mode', async () => {
  const t = await books();
  const id = (await t.issue()).id;
  await t.join(t.company, 'manager', 'admin');
  await t.join(t.company, 'accountant', 'accountant');
  await t.join(t.company, 'viewer', 'viewer');
  const scopes = ['exports:read', 'invoices:read', 'received_invoices:read'];
  const key = t.keyFor(...scopes);
  const grant = { account: t.company.account, company: t.company.id };
  const agent = t.as(t.key(grant, 'test', scopes, true));
  const legacy = t.as(t.key(grant, 'test'));
  const current = await status(t);
  const request = { ...config, policy_token: current.policy_token };
  for (const auth of [t.as('manager'), t.as('accountant'), key, agent, legacy]) {
    const headers = { ...auth, 'openfatture-company': t.company.id, 'openfatture-mode': 'test' };
    expect((await t.post(policy, request, headers)).statusCode).toBe(403);
  }
  await configure(t);
  const payload = evidence(await inspect(t, id), 'submitted');
  for (const action of [root, log, one(id), planPath(id)]) {
    expect((await t.get(action, key)).statusCode).toBe(200);
    expect((await t.get(action, t.as('accountant'))).statusCode).toBe(200);
    expect((await t.get(action, t.as('stranger'))).statusCode).toBe(404);
    for (const auth of [t.as('viewer'), agent, legacy, ...scopes.map(s => t.keyFor(...scopes.filter(v => v !== s)))]) {
      expect((await t.get(action, auth)).statusCode).toBe(403);
    }
  }
  expect((await t.get(one(id), t.as('owner', 'live'))).statusCode).toBe(404);
  expect((await t.get(planPath(id), t.as('owner', 'live'))).statusCode).toBe(404);
  expect((await t.get(log, t.as('owner', 'live'))).json().data).toEqual([]);
  expect((await t.get(root, t.as('owner', 'live'))).json()).toMatchObject({ policy: null, sequence: 0 });
  for (const auth of [key, t.as('accountant'), t.as('viewer')]) {
    const headers = { ...auth, 'openfatture-company': t.company.id, 'openfatture-mode': 'test' };
    expect((await t.post(observe(id), payload, headers)).statusCode).toBe(403);
  }
  expect((await t.post(observe(id), payload, t.as('manager'))).statusCode).toBe(201);
});

it('refuses inconsistent coverage, premature retrieval, stale digests, raw files and modified journal entries', async () => {
  const t = await books();
  const current = await status(t);
  const plan = { ...config, policy_token: current.policy_token };
  for (const addition of [{ coverage_through: day }, { backfill_from: '2027-01-01' }, { responsibility_reviewed: false }, { path: '/private' }]) {
    expect((await t.post(policy, { ...plan, ...addition })).statusCode).toBe(422);
  }
  await configure(t);
  expect((await t.post(policy, { ...plan, direction: 'received' })).statusCode).toBe(409);
  const id = (await t.incoming('12345678', 'generate', false)).id;
  const view = await inspect(t, id);
  const body = evidence(view, 'submitted');
  expect((await t.post(observe(id), evidence(view, 'retrieved'))).statusCode).toBe(409);
  expect((await t.post(observe(id), { ...body, original_sha256: '1'.repeat(64) })).statusCode).toBe(409);
  for (const change of [{ observed_on: '2026-12-08' }, { observed_on: '2026-12-06' }, { evidence_sha256: body.original_sha256 },
    { evidence_reviewed: false }, { content: '<receipt/>' }, { retrieved_original_sha256: body.original_sha256 }]) {
    expect((await t.post(observe(id), { ...body, ...change })).statusCode).toBe(422);
  }
  expect((await t.post(observe(id), body)).statusCode).toBe(201);
  const raw = await t.kv.get(keys.preservationAt(t.scope, 2));
  await t.kv.put({ ...raw!, record: { ...(raw!.record as object), recorded_by: 'tampered' } });
  for (const action of [root, log, one(id)]) expect((await t.get(action)).statusCode).toBe(503);
  expect((await t.post(observe(id), body)).statusCode).toBe(503);
});

async function race(kv?: KeyValueStore) {
  const t = await books(kv);
  const input = { ...config, policy_token: (await status(t)).policy_token };
  const first = await Promise.all([t.post(policy, input), t.post(policy, input)]);
  expect(first.map(r => r.statusCode).sort()).toEqual([200, 201]);
  const id = (await t.incoming('81723', 'generate', false)).id;
  const view = await inspect(t, id);
  const submitted = evidence(view, 'submitted');
  const second = await Promise.all([t.post(observe(id), submitted), t.post(observe(id), submitted)]);
  expect(second.map(r => r.statusCode).sort()).toEqual([200, 201]);
  const pending = await inspect(t, id);
  const last = await Promise.all([t.post(observe(id), evidence(pending, 'receipt')), t.post(observe(id), evidence(pending, 'rejected'))]);
  expect(last.map(r => r.statusCode).sort()).toEqual([201, 409]);
  expect((await status(t)).sequence).toBe(3);
  expect((await t.get(log)).json().data).toHaveLength(3);
}

it('records each decision once across retries and competing outcomes', () => race());
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(endpoint)('fences the policy, document and journal on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await race(new DynamoKV({ client: local.client, table: local.table })); } finally { await local.drop(); }
});

it('exports through a restricted key, checks all private bytes offline, reconciles and detects a damaged package or missing entry', async () => {
  const t = await books();
  const { id } = await t.incoming('1782', 'generate', false);
  const bytes = Buffer.from((await t.get('/v1/received_invoices/' + id + '/files/original')).json().content_base64, 'base64');
  const sale = await t.issue();
  const proof = ['agreement', 'provider report', 'distribution package'];
  await configure(t, { agreement_sha256: sha256(proof[0]!) });
  for (const [i, step] of (['receipt', 'retrieved'] as const).entries()) {
    const reply = await t.post(observe(id), { ...evidence(await inspect(t, id), step), evidence_sha256: sha256(proof[1 + i]!) });
    expect(reply.statusCode).toBe(201);
  }
  expect((await t.post(observe(sale.id), { ...evidence(await inspect(t, sale.id), 'submitted'), evidence_sha256: sha256('submission proof') })).statusCode).toBe(201);
  const wrapper = (await t.post('/v1/period_exports', { period: '2026-12' })).json();
  const statement = (await t.get('/v1/period_exports/' + wrapper.id)).json();
  const { root_sha256 } = await status(t);
  const origin = await t.app.listen({ host: '127.0.0.1', port: 0 });
  const dir = await mkdtemp(join(tmpdir(), 'openfatture-preservation-'));
  const cli = fileURLToPath(new URL('../../docs/public/examples/preservation.mjs', import.meta.url));
  const key = t.key({ account: t.company.account, company: t.company.id }, 'test', ['exports:read', 'invoices:read', 'received_invoices:read']);
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [cli, ...args], { env: args[0] === 'export' ? {
    OF_ORIGIN: origin, OF_MODE: 'test', OF_API_KEY: key, OF_COMPANY: t.company.id,
  } : {} });
  try {
    const journal = join(dir, 'journal.json');
    const report = join(dir, 'period.json');
    await writeFile(report, JSON.stringify(statement));
    const result = await run('export', journal);
    expect(JSON.parse(result.stdout)).toMatchObject({ root_sha256, distinct_sources: 2, records: 4, preservation_verified: false });
    expect((await stat(journal)).mode & 0o077).toBe(0);
    await expect(run('export', journal)).rejects.toThrow();
    const recorded = JSON.parse(await readFile(journal, 'utf8'));
    for (const body of proof) await writeFile(join(dir, sha256(body) + '.bin'), body);
    await writeFile(join(dir, '3.original'), bytes);
    const submission = recorded.records[0].observation;
    const sourceFile = 'submission proof';
    expect(submission.source).toBe(sale.id);
    await writeFile(join(dir, submission.evidence_sha256 + '.bin'), sourceFile);
    const files = await run('verify', journal, root_sha256, dir);
    expect(JSON.parse(files.stdout)).toMatchObject({ checked_local_files: 5 });
    await writeFile(join(dir, '3.original'), 'altered extracted original');
    await expect(run('verify', journal, root_sha256, dir)).rejects.toThrow('digest differs');
    await writeFile(join(dir, '3.original'), bytes);
    await writeFile(join(dir, sha256(proof[2]!) + '.bin'), 'altered package');
    await expect(run('verify', journal, root_sha256, dir)).rejects.toThrow('digest differs');
    const check = await run('verify', journal, root_sha256);
    expect(JSON.parse(check.stdout)).toMatchObject({ records: 4 });
    const data = await run('reconcile', journal, root_sha256, report, wrapper.sha256);
    expect(JSON.parse(data.stdout)).toMatchObject({ operating_originals: { pending: 1, missing: 0, retrieved: 1 } });
    await expect(run('reconcile', journal, root_sha256, report, '3'.repeat(64))).rejects.toThrow();
    await expect(run('verify', journal, '1'.repeat(64))).rejects.toThrow();
    await writeFile(journal, JSON.stringify({ head: recorded.head, records: recorded.records.slice(1) }));
    await expect(run('verify', journal, root_sha256)).rejects.toThrow();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { createPresetProfile } from '@openfatture/domain';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { MemoryArtifacts } from '../src/artifacts.js';
import { EXAMPLE_INPUT } from '../src/v1/invoice-schemas.js';
import { checksum, issuerDigest } from '../src/v1/numbering-report.js';
import type { Opening } from '../src/v1/numbering-opening-schema.js';
import { harness, NOW } from './support/companies.js';

const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const url = '/v1/numbering_openings';
const profile = createPresetProfile('srl');
const vat = profile.identity.vat_number;
const xml = readFileSync(new URL('../../../packages/fatturapa/test/fixtures/golden/srl-22.xml', import.meta.url), 'utf8')
  .replaceAll('20150261996', vat);
function historical(number: string, reference = 'ledger:1') {
  const file = xml.replace('FV-12/2026', number);
  const digest = createHash('sha256').update(file).digest('hex');
  return {
    source: 'aruba', reference, direction: 'outbound', company_vat_number: vat,
    file_name: 'file.xml', content_base64: Buffer.from(file).toString('base64'), sha256: digest, sdi_id: '18200',
    attempts: [{ reference: 'attempt:1', sdi_id: '18200', file_sha256: digest, status: 'delivered' }],
    evidence: [{ kind: 'notice', file_name: 'notice.xml', attempt: 'attempt:1', content_base64: Buffer.from('<notice/>').toString('base64') }],
    expected: [{ body_index: 1, number, date: '2026-12-01', document_total: '1878.80', supplier_vat: vat }],
  };
}

function request(company: string, code = '01', next = 213, livemode = false) {
  const count = next - 1;
  const report = {
    object: 'register_handover.v1', company, livemode, source: 'aruba', numbering: 'annual', evidence: 'local_xml',
    counts: { register: count, aruba: count, delivered: count, received: 0, missed_delivery: 0, xml_verified: count, blockers: 0 },
    issuer_sha256: issuerDigest(company, livemode, vat), manifest_sha256: checksum([code, next]),
    numbering_series: [{ code, year: 2026, next_invoice_number: next, format: code === 'FV' ? '{seq}' : '{seq}/{code}', last_date: '2026-12-03' }],
  };
  return { report: { ...report, report_sha256: checksum(report) }, code, not_before: '2026-12-04', separate_reviewer: false };
}
const accept = (review: Opening) => ({
  review_sha256: review.review_sha256, expected_next_number: review.next_number, register_reconciled: true,
  previous_writer_stopped: true, exclusive_writer: 'openfatture',
});

async function setup(store?: KeyValueStore) {
  let now = NOW;
  const dispatchJob = vi.fn();
  const h = harness(store, { worker: handle, artifacts: new MemoryArtifacts(), now: () => now, dispatchJob });
  apps.push(h.app);
  const company = await h.create('owner', { profile });
  const headers = (actor = 'owner', mode = 'test', id = company.id) => h.as(actor, { 'openfatture-company': id, 'openfatture-mode': mode });
  const post = (path: string, payload: object, auth = headers()) => h.call({ method: 'POST', url: path, headers: auth, payload });
  const get = (path: string, auth = headers()) => h.call({ url: path, headers: auth });
  const propose = (input: object = request(company.id), actor = 'owner') => post(url, input, headers(actor));
  const open = async (input: object = request(company.id), actor = 'owner') => {
    const response = await propose(input, actor);
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as Opening;
  };
  const approve = (row: Opening, input: object = accept(row), actor = 'owner') => post(url + '/' + row.id + '/approve', input, headers(actor));
  const series = async (code = '01') => (await get('/v1/numbering_series')).json().data.find((item: { code: string }) => item.code === code);
  const draft = async (series: string, date?: string) => {
    const response = await post('/v1/invoices', { ...EXAMPLE_INPUT, series, payment: undefined, date });
    expect(response.statusCode, response.body).toBe(201);
    return response.json().id as string;
  };
  const act = (id: string, verb = 'finalize', body: object = {}) => post('/v1/invoices/' + id + '/' + verb, body);
  return { ...h, company, get, headers, post, propose, open, approve, series, draft, act, dispatchJob, tick: (date: string) => { now = new Date(date); } };
}

async function race(store?: KeyValueStore) {
  const t = await setup(store);
  const both = await Promise.all([t.propose(), t.propose()]);
  expect(both.map(row => row.statusCode).sort(), both.map(row => row.body).join()).toEqual([200, 201]);
  const pending = both[0]!.json() as Opening;
  expect(both[1]!.json()).toEqual(pending);
  expect(pending).toMatchObject({ next_number: '213/01', status: 'pending', authority: 'openfatture', created_by: 'owner' });
  expect(await t.series()).toMatchObject({ next_number: null, next_invoice_number: null, opening_state: 'pending', opening_id: pending.id });
  const first = await t.draft('01');
  expect((await t.act(first)).json()).toMatchObject({ code: 'numbering_review_pending' });
  expect((await t.act(first, 'send', { finalize: true })).statusCode).toBe(409);
  expect(t.dispatchJob).not.toHaveBeenCalled();
  const approvals = await Promise.all([t.approve(pending), t.approve(pending)]);
  for (const result of approvals) {
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({ id: pending.id, status: 'approved', approved_by: 'owner' });
  }
  expect((await t.propose()).json().status).toBe('approved');
  expect(await t.series()).toMatchObject({ next_number: '213/01', opening_state: 'approved', not_before: '2026-12-04' });
  const second = await t.draft('01');
  const batch = await Promise.all([t.act(first), t.act(second)]);
  expect(batch.map(row => row.json().number).sort(), batch.map(row => row.statusCode).join()).toEqual(['213/01', '214/01']);
  expect((await t.approve(pending)).statusCode).toBe(200);
  expect((await t.propose(request(t.company.id, '01', 215))).statusCode).toBe(409);
  expect(await t.series()).toMatchObject({ next_number: '215/01' });
  expect(t.dispatchJob).not.toHaveBeenCalled();
}

it('fences a test register, replays a proposal and owner decision, then allocates consecutive numbers', () => race());
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(endpoint)('fences the counter through competing proposals and approvals on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await race(new DynamoKV({ client: local.client, table: local.table })); } finally { await local.drop(); }
}, 30_000);

it('requires a scoped company session, binds the company and mode, and honours separate owner review', async () => {
  const t = await setup();
  const base = request(t.company.id);
  for (const role of ['owner', 'admin', 'accountant', 'member', 'viewer'] as const) {
    await t.join(t.company, 'second-' + role, role);
  }
  const bad = ['second-accountant', 'second-member', 'second-viewer', t.key({ company: t.company.id, account: t.company.account }, 'test', ['company:write'])];
  for (const actor of bad) {
    expect((await t.propose(base, actor)).statusCode).toBe(403);
    expect((await t.get(url, t.headers(actor))).statusCode).toBe(403);
  }
  expect((await t.post(url, base, t.as('owner', { 'openfatture-company': t.company.id }))).statusCode).toBeGreaterThanOrEqual(400);
  const pending = await t.open({ ...base, separate_reviewer: true });
  const detail = url + '/' + pending.id;
  const answer = await t.get(detail);
  expect(answer.headers['cache-control']).toContain('no-store');
  expect(answer.json()).toEqual(pending);
  expect((await t.get(detail, t.headers('owner', 'live'))).statusCode).toBe(404);
  const other = await t.create('owner', { profile });
  expect((await t.get(detail, t.headers('owner', 'test', other.id))).statusCode).toBe(404);
  expect((await t.post(url, base, t.headers('owner', 'test', other.id))).statusCode).toBe(422);
  expect((await t.post(url, base, t.headers('owner', 'live'))).statusCode).toBe(422);
  for (const actor of [...bad, 'owner', 'second-admin']) {
    expect((await t.approve(pending, accept(pending), actor)).statusCode).toBe(403);
  }
  expect((await t.propose({ ...base, supersedes: pending.id })).statusCode).toBe(409);
  expect((await t.approve(pending, accept(pending), 'second-owner')).json()).toMatchObject({ status: 'approved', approved_by: 'second-owner' });
  expect((await t.get(url, t.headers('owner', 'live'))).json().data).toEqual([]);
  const record = await t.open(request(t.company.id, '02'), 'second-admin');
  expect(record.created_by).toBe('second-admin');
  expect((await t.approve(record)).statusCode).toBe(200);
  const list = await t.get(url + '?limit=1');
  expect(list.headers.link).toContain('cursor=');
  const next = await t.get(url + '?limit=1&cursor=' + encodeURIComponent(list.json().next_cursor));
  expect(next.json().data[0].id).not.toBe(list.json().data[0].id);
  expect((await t.get(url + '?cursor=broken')).statusCode).toBe(400);
});

it('rejects altered reports, non-annual sources, incomplete totals and approvals for a different number', async () => {
  const t = await setup();
  const input = request(t.company.id);
  const { report } = input;
  const book = report.numbering_series[0]!;
  for (const data of [
    { ...input, code: 'different' }, { ...input, code: '02' }, { ...input, not_before: '2026-12-01' },
    { ...input, not_before: '2027-01-03' }, { ...input, report: { ...report, report_sha256: '0'.repeat(64) } },
  ]) expect((await t.propose(data)).statusCode).toBe(422);
  const { report_sha256: _, ...original } = report;
  for (const change of [
    { evidence: 'declared_hashes' }, { issuer_sha256: 'a'.repeat(64) }, { numbering: 'continuous' },
    { counts: { ...report.counts, xml_verified: 1 } }, { counts: { ...report.counts, delivered: 211 } },
    { numbering_series: [book, book] }, { numbering_series: [{ ...book, next_invoice_number: 214 }] },
    { numbering_series: [{ ...book, last_date: '2026-12-10' }] }, { numbering_series: [{ ...book, format: '{seq}' }] },
  ]) {
    const edited = { ...original, ...change };
    const response = await t.propose({ ...input, report: { ...edited, report_sha256: checksum(edited) } });
    expect(response.statusCode, response.body).toBe(422);
  }
  expect((await t.get(url)).json().data).toEqual([]);
  const pending = await t.open();
  for (const change of [{ previous_writer_stopped: false }, { register_reconciled: false }, { exclusive_writer: 'aruba' }]) {
    expect((await t.approve(pending, { ...accept(pending), ...change })).statusCode).toBe(422);
  }
  for (const change of [{ review_sha256: '0'.repeat(64) }, { expected_next_number: '213/1' }]) {
    expect((await t.approve(pending, { ...accept(pending), ...change })).statusCode).toBe(409);
  }
  expect((await t.get(url + '/' + pending.id)).json().status).toBe('pending');
});

it('rejects a stale profile or import, keeps the hold during replacement, then records who signed off', async () => {
  const t = await setup();
  const original = await t.open();
  const patch = await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: t.headers(), payload: { seat: { street_number: '98' } } });
  expect(patch.statusCode, patch.body).toBe(200);
  expect((await t.approve(original)).statusCode).toBe(409);
  const edit = { ...request(t.company.id), supersedes: original.id };
  const replaced = await t.open(edit);
  expect(replaced.profile_version).toBeGreaterThan(original.profile_version);
  expect((await t.propose(edit)).json()).toEqual(replaced);
  expect((await t.get(url + '/' + original.id)).json()).toMatchObject({ status: 'superseded', superseded_by: replaced.id });
  expect((await t.approve(original)).statusCode).toBe(409);
  const archived = await t.post('/v1/invoice_imports', historical('2/01'));
  expect(archived.statusCode, archived.body).toBe(201);
  expect((await t.approve(replaced)).statusCode).toBe(409);
  const reviewed = await t.open({ ...edit, supersedes: replaced.id });
  expect(reviewed.history_entries).toBe(1);
  expect(await t.series()).toMatchObject({ next_number: null, opening_id: reviewed.id });
  const accepted = await t.approve(reviewed);
  expect(accepted.statusCode, accepted.body).toBe(200);
  expect(accepted.json()).toMatchObject({ status: 'approved', approved_by: 'owner', supersedes: replaced.id });
});

it('does not open a book below a number observed in the historical journal', async () => {
  const t = await setup();
  const archived = await t.post('/v1/invoice_imports', historical('400/01'));
  expect(archived.statusCode, archived.body).toBe(201);
  const refused = await t.propose();
  expect(refused.json()).toMatchObject({ code: 'numbering_history_conflict' });
  expect(await t.series()).toBeUndefined();
  const review = await t.open(request(t.company.id, '01', 401));
  expect((await t.approve(review)).statusCode).toBe(200);
});

it('blocks an imported number arriving after approval at numbering and again at queue time', async () => {
  for (const stage of ['finalize', 'send'] as const) {
    const t = await setup();
    const opening = await t.open();
    expect((await t.approve(opening)).statusCode).toBe(200);
    const id = await t.draft('01');
    if (stage === 'send') expect((await t.act(id)).json().number).toBe('213/01');
    expect((await t.post('/v1/invoice_imports', historical('213/01'))).statusCode).toBe(201);
    const response = await t.act(id, stage);
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json()).toMatchObject({ code: 'numbering_history_conflict' });
    expect(await t.series()).toMatchObject({ next_number: stage === 'send' ? '214/01' : '213/01' });
    expect(t.dispatchJob).not.toHaveBeenCalled();
  }
});

it('enforces an unsuffixed opening on the seeded FV counter and never reopens a used year', async () => {
  const t = await setup();
  const pending = await t.open(request(t.company.id, 'FV', 42));
  expect(pending.previous_next).toBe(1);
  expect((await t.approve(pending)).statusCode).toBe(200);
  const early = await t.draft('FV', '2026-12-02');
  const refused = await t.act(early);
  expect(refused.statusCode, refused.body).toBe(422);
  expect(refused.json().errors[0].code).toBe('numbering.before_opening');
  const inRange = await t.draft('FV', '2026-12-04');
  expect((await t.act(inRange)).json().number).toBe('42');
  const independent = await t.post('/v1/numbering_series', { code: '09', year: 2026, next_invoice_number: 1 });
  expect(independent.statusCode).toBe(201);
  const other = await t.draft('09');
  expect((await t.act(other)).json().number).toBe('1/09');
  expect((await t.act(other, 'void')).statusCode).toBe(200);
  expect((await t.propose(request(t.company.id, '09', 3))).statusCode).toBe(409);
});

it('keeps 31 December and 1 January separate at midnight in Rome and rejects a prior-year approval', async () => {
  const t = await setup();
  t.tick('2026-12-31T22:59:59Z');
  const review = await t.open();
  const late = await t.open(request(t.company.id, '02', 3));
  expect((await t.approve(review)).statusCode).toBe(200);
  expect((await t.act(await t.draft('01'))).json().number).toBe('213/01');
  t.tick('2026-12-31T23:00:00Z');
  expect((await t.approve(late)).statusCode).toBe(409);
  expect((await t.act(await t.draft('01'))).json().number).toBe('1/01');
  expect((await t.propose(request(t.company.id, '03'))).statusCode).toBe(422);
});

it('opening and allocation of a previously unused counter cannot both win', async () => {
  const t = await setup();
  const id = await t.draft('FV');
  const [reservation, finalize] = await Promise.all([t.propose(request(t.company.id, 'FV', 6)), t.act(id)]);
  expect([reservation.statusCode, finalize.statusCode].sort()).toEqual(reservation.statusCode === 201 ? [201, 409] : [200, 409]);
  if (reservation.statusCode === 201) expect(await t.series('FV')).toMatchObject({ next_number: null, opening_state: 'pending' });
  else expect((await t.get('/v1/invoices/' + id)).json().number).toBe('1');
});

it('cannot convert a sandbox ERP series into an OpenFatture opening', async () => {
  const t = await setup();
  const result = await t.post('/v1/numbering_series', {
    code: '01', year: 2026, next_invoice_number: 1, numbering_authority: 'erp', confirm_external_writer: true,
  });
  expect(result.statusCode, result.body).toBe(201);
  expect((await t.propose()).statusCode).toBe(409);
  expect(await t.series()).toMatchObject({ numbering_authority: 'erp', next_number: '1/01' });
});

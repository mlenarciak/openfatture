import { expect, it } from 'vitest';
import { handle } from '@openfatture/fatturapa-worker/handler';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { remaining } from '../src/v1/historical-credit-evidence.js';
import { review, type Row } from '../src/v1/historical-credit-schema.js';
import { books } from './support/books.js';
import { approve, archived, base64, correction, decide, inspect, legacy, lookup, ref, reviews, upload, xml } from './support/historical-credit.js';

async function race(kv?: KeyValueStore) {
  const t = await books(kv);
  const id = await upload(t);
  const first = await inspect(t, id);
  expect(first).toMatchObject({ status: 'review', original: { number: 'FV-12/2026', receipt_type: 'RC' },
    available_after_imports: [{ rate: '22.00', taxable: '1540.00', tax: '338.80', total: '1878.80' }], prior_credits: [] });
  const credit = await upload(t, archived(correction(), '18201', 'MC'));
  const current = await inspect(t, id);
  expect(current).toMatchObject({ status: 'review', prior_credits: [{ source: credit, receipt_type: 'MC' }],
    available_after_imports: [{ rate: '22.00', taxable: '1440.00', tax: '316.80', total: '1756.80' }] });
  expect((await t.post(reviews(id), decide(first))).statusCode).toBe(409);
  expect((await t.post(reviews(id), { ...decide(current), expected_prior_credits: [] })).statusCode).toBe(409);
  const result = await Promise.all([0, 1].map(() => t.post(reviews(id), decide(current))));
  expect(result.map(r => r.statusCode).sort(), result[0]!.body).toEqual([200, 201]);
  const decision = review.parse(result[0]!.json());
  expect(result[1]!.json()).toEqual(decision);
  expect(await inspect(t, id)).toMatchObject({ status: 'approved', latest: decision, external_evidence_verified: false });
  expect((await t.get(legacy + '/' + id)).json()).toMatchObject({ credit_allowed: false, dispatch_allowed: false, outcome_verified: false });
  const command = { action: 'withdraw', record_sha256: decision.record_sha256 };
  expect((await t.post(reviews(id), command)).statusCode).toBe(201);
  expect((await t.post(reviews(id), command)).statusCode).toBe(200);
  expect((await t.post(reviews(id), decide(current))).statusCode).toBe(200);
  expect(await inspect(t, id)).toMatchObject({ status: 'review', latest: { sequence: 2, previous_sha256: decision.record_sha256, action: 'withdraw' } });
  const page = (await t.get(reviews(id) + '?limit=1')).json();
  expect(page).toMatchObject({ has_more: true, data: [{ sequence: 2 }] });
  expect((await t.get(reviews(id) + '?cursor=' + page.next_cursor)).json().data).toEqual([decision]);
  expect((await t.get('/v1/invoices')).json().data).toEqual([]);
  expect(t.queue).toEqual([]);
}
it('pins the receipt, previous notes and review token and resolves concurrent identical decisions', () => race());
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(endpoint)('fences the owner, history, evidence and previous review on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await race(new DynamoKV({ client: local.client, table: local.table })); } finally { await local.drop(); }
}, 18000);

it('never offsets tax, net or a different rate against a spare gross amount', () => {
  const high: Row = { rate: '22.00', taxable: '100.00', tax: '22.00', total: '122.00' };
  const low: Row = { rate: '4.00', taxable: '20.00', tax: '0.80', total: '20.80' };
  expect(remaining([high, low], [[{ ...high, taxable: '99.99', tax: '22.01' }]])).toBeNull();
  expect(remaining([high, low], [[{ ...high, taxable: '100.01', tax: '21.99' }]])).toBeNull();
  expect(remaining([high, low], [[{ ...low, rate: '5.00' }]])).toBeNull();
  expect(remaining([high, low], [[low], [low]])).toBeNull();
  expect(remaining([high, low], [[low]])).toEqual([high, { ...low, taxable: '0.00', tax: '0.00', total: '0.00' }]);
});

it('refuses a mismatch in receipt identity, content, status, filename or XML, even on a clean import', async () => {
  for (const change of ['hash', 'sdi', 'xml', 'type', 'name', 'late_pi', 'extra_notice']) {
    const t = await books();
    const entry = archived();
    const file = entry.evidence[0]!;
    const receipt = Buffer.from(file.content_base64, 'base64').toString('utf8');
    if (change === 'hash') file.content_base64 = base64(receipt.replace(entry.sha256, '9'.repeat(64)));
    if (change === 'sdi') file.content_base64 = base64(receipt.replace('>18200<', '>17200<'));
    if (change === 'xml') file.content_base64 = base64('<RicevutaConsegna/>');
    if (change === 'type') entry.attempts[0]!.status = 'not_delivered';
    if (change === 'name') file.file_name = file.file_name.replace('_RC_', '_MC_');
    if (change === 'late_pi') file.content_base64 = base64(receipt.replace('<Hash>', '<?other test?><Hash>'));
    if (change === 'extra_notice') entry.evidence.push({ ...file });
    const id = await upload(t, entry);
    expect((await t.get(legacy + '/' + id)).json().findings).toEqual([]);
    const current = await inspect(t, id);
    expect(current, change).toMatchObject({ status: 'blocked', blocked_by: 'original_evidence', original: null });
    expect((await t.post(reviews(id), decide(current))).statusCode).toBe(409);
  }
}, 15000);

it('separates the person responsible from an exporting accountant or scoped application', async () => {
  const t = await books();
  const id = await upload(t);
  await t.join(t.company, 'manager', 'admin');
  await t.join(t.company, 'reader', 'accountant');
  await t.join(t.company, 'viewer', 'viewer');
  const scopes = ['exports:read', 'invoices:read'];
  const key = t.keyFor(...scopes);
  const grant = { account: t.company.account, company: t.company.id };
  const agent = t.as(t.key(grant, 'test', scopes, true));
  const unconstrained = t.as(t.key(grant, 'test'));
  const current = await inspect(t, id);
  for (const headers of [key, t.as('manager'), t.as('reader')]) {
    expect((await t.get(lookup(id), headers)).statusCode).toBe(200);
    const request = { ...headers, 'openfatture-company': t.company.id, 'openfatture-mode': 'test' };
    expect((await t.post(reviews(id), decide(current), request)).statusCode).toBe(403);
  }
  for (const headers of [agent, unconstrained, t.keyFor('invoices:read'), t.keyFor('exports:read'), t.as('viewer')]) {
    expect((await t.get(lookup(id), headers)).statusCode).toBe(403);
    expect((await t.get(reviews(id), headers)).statusCode).toBe(403);
  }
  expect((await t.get(lookup(id), t.as('owner', 'live'))).statusCode).toBe(404);
  expect((await t.get(lookup(id), t.as('outsider'))).statusCode).toBe(404);
  expect((await t.post(reviews(id), { ...decide(current), previous_writer_stopped: false })).statusCode).toBe(422);
  expect((await t.post(reviews(id), { ...decide(current), evidence_sha256: current.original_sha256 })).statusCode).toBe(409);
  expect((await t.get(reviews(id))).json().data).toEqual([]);
});

it('preserves decisions across revisions, but never trusts a superseded source or a stale history head', async () => {
  const t = await books();
  const id = await upload(t);
  const prior = await approve(t, id);
  const revision = await upload(t, { ...archived(), revises: id });
  expect(await inspect(t, id)).toMatchObject({ status: 'blocked', blocked_by: 'superseded' });
  expect(await inspect(t, revision)).toMatchObject({ status: 'review', latest: prior });
  const next = await approve(t, revision);
  expect((await t.get(reviews(id))).json().data).toEqual([next, prior]);
  expect((await t.post(reviews(id), { action: 'withdraw', record_sha256: next.record_sha256 })).statusCode).toBe(409);
  await upload(t, archived(xml.replace('FV-12/2026', '123/02'), '19201'));
  expect(await inspect(t, revision)).toMatchObject({ status: 'review', latest: next });
  t.artifacts.evidence.clear();
  expect((await t.get(lookup(revision))).statusCode).toBe(410);
  expect((await t.post(reviews(revision), { action: 'withdraw', record_sha256: next.record_sha256 })).statusCode).toBe(201);
  expect((await t.get(reviews(revision))).json().data[0]).toMatchObject({ action: 'withdraw', sequence: 3 });
});

it('blocks unsupported sales, incomplete credit references and missing evidence for related notes', async () => {
  for (const item of [
    { expected: 'ambiguous_history', input: archived(correction('CN-1', ''), '19201') },
    { expected: 'ambiguous_history', input: archived(correction('CN-1', ref.replace('12-01', '12-02')), '19201') },
    { expected: 'ambiguous_history', input: archived(correction('CN-1', ref.replace('<Data>2026-12-01</Data>', '')), '19201') },
    { expected: 'ambiguous_history', input: { ...archived(correction(), '19201'), content_base64: base64('not xml'),
      sha256: undefined, allow_unreadable: true } },
    { expected: 'prior_evidence', input: { ...archived(correction(), '19201'), evidence: [] } },
    { expected: 'ambiguous_history', input: archived(xml.replace('1</NumeroLinea>', '3</NumeroLinea>'), '19201') },
    { expected: 'fully_credited', input: archived(xml.replace('TD01', 'TD04').replace('FV-12/2026', 'CN-1')
      .replace('</DatiGenerali>', ref + '</DatiGenerali>'), '19201') },
  ]) {
    const t = await books();
    const id = await upload(t);
    await upload(t, item.input);
    expect(await inspect(t, id)).toMatchObject({ status: 'blocked', blocked_by: item.expected });
  }
  const t = await books();
  const unsupported = await upload(t, archived(xml.replace('<EsigibilitaIVA>I', '<EsigibilitaIVA>S')));
  expect(await inspect(t, unsupported)).toMatchObject({ status: 'blocked', blocked_by: 'original_evidence' });
}, 15000);

it('finds an existing native invoice before authorization and prevents an independent second credit pool', async () => {
  const t = await books();
  const native = await t.issue();
  const id = await upload(t, archived(xml.replace('FV-12/2026', native.number)));
  expect(await inspect(t, id)).toMatchObject({ status: 'blocked', blocked_by: 'native_sale' });
});

it('identifies simulated receipts and keeps receipt contents and signature bytes inside the parser', async () => {
  const cmd = { op: 'inspect_receipt', xml_base64: archived().evidence[0]!.content_base64 };
  expect(await handle(cmd)).toEqual({ ok: true, op: cmd.op,
    receipt: { type: 'RC', file_name: archived().file_name, sdi_id: '18200', sha256: archived().sha256, simulated_or_empty: true } });
  expect(await handle({ ...cmd, xml_base64: base64('x'.repeat(262150)) })).toMatchObject({ ok: false, error: 'invalid_request' });
});

it('keeps separate rates on a mixed original and refuses excess prior credit at a single rate', async () => {
  const t = await books();
  const mixed = xml.replace('1878.80', '1734.80').replace('1540.00', '340.00').replace('338.80', '74.80')
    .replace('<AliquotaIVA>22.00', '<AliquotaIVA>10.00').replace('<DatiRiepilogo>', [
      '<DatiRiepilogo><AliquotaIVA>10.00</AliquotaIVA><ImponibileImporto>1200.00</ImponibileImporto>',
      '<Imposta>120.00</Imposta><EsigibilitaIVA>I</EsigibilitaIVA></DatiRiepilogo><DatiRiepilogo>',
    ].join(''));
  const id = await upload(t, archived(mixed));
  await upload(t, archived(correction('CN-1'), '19101'));
  expect(await inspect(t, id)).toMatchObject({ status: 'review', available_after_imports: [
    { rate: '10.00', taxable: '1200.00', tax: '120.00', total: '1320.00' },
    { rate: '22.00', taxable: '240.00', tax: '52.80', total: '292.80' },
  ] });
  for (const n of [2, 3, 4]) await upload(t, archived(correction('CN-' + n), '1910' + n));
  expect(await inspect(t, id)).toMatchObject({ blocked_by: 'excess_credit', available_after_imports: [] });
});

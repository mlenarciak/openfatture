import type { FastifyInstance } from 'fastify';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryKV, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { createPresetProfile } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { evidenceKey, MemoryArtifacts, s3Artifacts } from '../src/artifacts.js';
import { keys, tenantScope } from '../src/repo/index.js';
import { harness, NOW } from './support/companies.js';
import type { Detail } from '../src/v1/purchases-schema.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const profile = createPresetProfile('srl');
const vat = profile.identity.vat_number;
const xml = readFileSync(new URL('../../../packages/fatturapa/test/fixtures/golden/srl-22.xml', import.meta.url), 'utf8')
  .replace('73635221994', vat);
const body = xml.match(/<FatturaElettronicaBody>[\s\S]+?<\/FatturaElettronicaBody>/)![0]!;
const second = body.replace('FV-12/2026', 'FV-13/2026');
const encode = (input: string) => Buffer.from(input).toString('base64');
const hash = (input: string) => createHash('sha256').update(input).digest('hex');
const simulate = '/v1/test_helpers/received_invoices';
const inbox = '/v1/received_invoices/';
const purchases = '/v1/purchases';
const fixture = { sdi_id: '18200', file_name: 'example.xml', content_base64: encode(xml) };
const read = 'received_invoices:read';
const write = 'received_invoices:review';
async function setup(dynamo = false) {
  const clock = () => NOW.getTime();
  const store: KeyValueStore = dynamo ? new DynamoKV({ table: ledger!.table, client: ledger!.client, clock }) : new MemoryKV({ clock });
  const artifacts = new MemoryArtifacts();
  const dispatchJob = vi.fn();
  const readIncoming = vi.fn();
  const h = harness(store, { worker: handle, artifacts, fiscalArchive: { readIncoming, exists: vi.fn(), downloadUrl: vi.fn() }, dispatchJob });
  apps.push(h.app);
  const c = await h.create('buyer', { profile });
  const staff = (who = 'buyer', mode = 'test', company = c.id) => h.as(who, { 'openfatture-company': company, 'openfatture-mode': mode });
  const auth = (scopes: string[] | null, agent = false) => h.as(h.key({ account: c.account, company: c.id }, 'test', scopes, agent));
  const get = (url: string, headers = staff()) => h.call({ method: 'GET', url, headers });
  const post = (url: string, payload: object, headers = staff()) => h.call({ method: 'POST', url, payload, headers });
  const details = async (id: string) => {
    const checked = await get(inbox + id);
    expect(checked.statusCode, checked.body).toBe(200);
    expect(checked.headers['cache-control']).toContain('no-store');
    return checked.json() as Detail;
  };
  const upload = async (payload: object = fixture, headers = staff()) => {
    const response = await post(simulate, payload, headers);
    expect(response.statusCode, response.body).toBe(201);
    return details(response.json().id);
  };
  const decide = (delivery: Detail, data: object, headers = staff()) => post(inbox + delivery.id + '/reviews', {
    sha256: delivery.sha256, version: 0, body_index: 1, action: 'approve', expected_amount: '1878.80', ...data,
  }, headers);
  return { ...h, staff, c, auth, get, post, upload, details, decide, dispatchJob, artifacts, readIncoming };
}

for (const dynamo of endpoint ? [false, true] : [false]) describe(dynamo ? 'purchase review on DynamoDB Local' : 'purchase review in memory', () => {
  it('recovers the exact approval when the supplier claim becomes visible between two independent reads', async () => {
    const h = await setup(dynamo);
    const delivery = await h.upload(fixture);
    const winner = await h.decide(delivery, {});
    expect(winner.statusCode).toBe(200);
    const scope = tenantScope({ account: h.c.account, company: h.c.id, mode: 'test' });
    const target = keys.purchaseReview(scope, delivery.id, 1);
    // Initial replay and the inspection read precede the commit. The supplier claim read then observes the winner.
    const real = h.repository.read.bind(h.repository);
    let lookups = 0;
    vi.spyOn(h.repository, 'read').mockImplementation(async (access, key) => {
      if (key.pk === target.pk && key.sk === target.sk && ++lookups <= 2) return undefined;
      return real(access, key);
    });
    const response = await h.decide(delivery, {});
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual(winner.json());
    expect(lookups).toBeGreaterThan(2);
    expect((await h.get(purchases)).json().data).toHaveLength(1);
    expect((await h.decide(delivery, { expected_amount: '1878.79' })).statusCode).toBe(409);
  });

  it('records each eligible body once, including a lost reply and two independent approvals of the same supplier document', async () => {
    const h = await setup(dynamo);
    const contents = xml.replace(body, body + second);
    const payload = { ...fixture, content_base64: encode(contents) };
    const key = h.auth([read, write]);
    const delivery = await h.upload(payload, key);
    expect(delivery).toMatchObject({ livemode: false, buyer_matches: true, source: 'simulation', issues: [], body_count: 2,
      documents: [{ eligible: true, index: 1, payable: '1878.80' }, { eligible: true, index: 2, number: 'FV-13/2026' }] });
    const byNumber = await h.post('/v1/purchase_inbox/search?limit=1', { number: 'fv-13/2026' }, h.auth([read]));
    expect(byNumber.statusCode, byNumber.body).toBe(200);
    expect(byNumber.json()).toMatchObject({ page: { pending: 2, files_examined: 1, incomplete_files: 0 }, has_more: false,
      data: [{ body_count: 2, received_invoice: delivery.id, documents: [{ body_index: 2, number: 'FV-13/2026' }] }] });
    const retry = await h.post(simulate, payload);
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.json().id).toBe(delivery.id);
    expect((await h.post(simulate, fixture)).json().code).toBe('received_file_conflict');
    const page = await h.get(simulate, h.auth([read]));
    expect(page.json().data.map((row: { id: string }) => row.id)).toEqual([delivery.id]);
    const another = await h.upload({ ...fixture, sdi_id: '18201' });
    const outcomes = await Promise.all([h.decide(delivery, {}, key), h.decide(another, {})]);
    expect(outcomes.map(row => row.statusCode).sort(), outcomes.map(row => row.body).join()).toEqual([200, 409]);
    const [winner, loser] = outcomes[0]!.statusCode === 200 ? [delivery, another] : [another, delivery];
    const approved = outcomes.find(row => row.statusCode === 200)!.json();
    expect((await h.decide(winner, {}, winner === delivery ? key : h.staff())).json()).toEqual(approved);
    expect((await h.details(loser.id)).documents[0]).toMatchObject({ eligible: false, possible_duplicate: approved.purchase, issues: ['duplicate'] });
    const replies = await Promise.all([h.decide(delivery, { body_index: 2 }), h.decide(delivery, { body_index: 2 })]);
    expect(replies.map(r => r.statusCode)).toEqual([200, 200]);
    expect(replies[0]!.json()).toEqual(replies[1]!.json());
    const purchasesPage = await h.get(purchases + '?limit=1');
    expect(purchasesPage.statusCode, purchasesPage.body).toBe(200);
    expect(purchasesPage.headers.link).toContain('rel="next"');
    const next = await h.get(purchases + '?limit=1&cursor=' + purchasesPage.json().next_cursor);
    expect(next.json().data[0].id).not.toBe(purchasesPage.json().data[0].id);
    expect((await h.get(purchases)).json().data).toHaveLength(2);
    const purchase = await h.get(purchases + '/' + approved.purchase);
    expect(purchase.json()).toMatchObject({ received_invoice: winner.id, sdi_id: winner.sdi_id, body_index: 1, sha256: winner.sha256,
      metadata_sha256: winner.metadata!.sha256, payable: '1878.80', tax: '338.80', buyer_vat_number: vat, review: approved.id });
    expect((await h.get('/v1/invoices')).json().data).toHaveLength(0);
    expect(h.readIncoming).not.toHaveBeenCalled();
    expect(h.dispatchJob).not.toHaveBeenCalled();
  });

  it('holds, excludes, reopens and approves using the current digest, displayed cents and a conditional review version', async () => {
    const h = await setup(dynamo);
    const row = await h.upload();
    const hold = { action: 'hold', reason: 'supplier_query', expected_amount: undefined };
    for (const rejection of [{ sha256: 'b'.repeat(64) }, { version: 1 }, { body_index: 2 }, { expected_amount: '1878.81' }]) {
      expect((await h.decide(row, rejection)).statusCode).toBe(409);
    }
    const held = await h.decide(row, hold);
    expect(held.json()).toMatchObject({ state: 'held', version: 1, sdi_changed: false, purchase: null, actor: { type: 'user', id: 'buyer' } });
    expect((await h.decide(row, { version: 1 })).statusCode).toBe(409);
    expect((await h.decide(row, { ...hold, action: 'exclude', version: 1 })).json().state).toBe('excluded');
    expect((await h.decide(row, { action: 'reopen', expected_amount: undefined, version: 2 })).json().state).toBe('pending');
    expect((await h.decide(row, hold)).statusCode).toBe(409);
    expect((await h.decide(row, { version: 3 })).json().state).toBe('approved');
    expect((await h.decide(row, { ...hold, version: 4 })).statusCode).toBe(409);
    expect((await h.get(inbox + row.id + '/reviews')).json().data.map((v: { version: number }) => v.version).sort()).toEqual([1, 2, 3, 4]);
    expect((await h.details(row.id)).documents[0]).toMatchObject({ version: 4, eligible: false, state: 'approved', issues: [] });
    expect(h.dispatchJob).not.toHaveBeenCalled();
  });
});

it('retains envelopes, malformed data and metadata scenarios as test-only exceptions without looking up another company', async () => {
  const h = await setup();
  const scenarios = [
    { bytes: 'MIIA', issue: 'signed_envelope' }, { bytes: 'UEsDBA==', issue: 'zip' },
    { bytes: encode('<not-an-invoice/>'), issue: 'unsupported_format' }, { bytes: encode('not XML'), issue: 'invalid_xml' },
    { bytes: encode(xml.replace(vat, '12345678903')), issue: 'buyer_mismatch' },
    { bytes: encode(xml.replace(vat, '')), issue: 'buyer_mismatch' },
    { bytes: encode(xml), metadata: 'missing', issue: 'missing_metadata' }, { bytes: encode(xml), metadata: 'wrong_hash', issue: 'metadata_mismatch' },
    { bytes: encode(xml.replace('FPR12', 'FPA12')), issue: 'unsupported_format' },
    { bytes: encode(xml.replace('</FatturaElettronicaHeader>', '<Signature/></FatturaElettronicaHeader>')), issue: 'xml_signature' },
  ];
  for (const [i, scenario] of scenarios.entries()) {
    const row = await h.upload({ ...fixture, sdi_id: String(1000 + i), content_base64: scenario.bytes, metadata: scenario.metadata });
    expect(row.issues, scenario.issue).toContain(scenario.issue);
    expect(row.documents.every(doc => !doc.eligible)).toBe(true);
    expect((await h.get(inbox + row.id + '/files/original')).json().content_base64).toBe(scenario.bytes);
    const index = row.documents.length ? 1 : 0;
    expect((await h.decide(row, { body_index: index })).statusCode).toBe(409);
    const held = await h.decide(row, { body_index: index, action: 'hold', reason: 'unsupported', expected_amount: undefined });
    expect(held.json()).toMatchObject({ state: 'held', body_index: index, sdi_changed: false });
    if (!index) expect((await h.details(row.id)).file_review?.id).toBe(held.json().id);
  }
  expect((await h.get(purchases)).json().data).toEqual([]);
  expect(h.readIncoming).not.toHaveBeenCalled();
  expect(h.dispatchJob).not.toHaveBeenCalled();
});

it('preserves embedded attachments and both digests, detects changed working copies and checks the metadata again on approval', async () => {
  const h = await setup();
  const contents = xml.replace('</FatturaElettronicaBody>',
    '<Allegati><NomeAttachment>PRIVATE.pdf</NomeAttachment><Attachment>SGVsbG8=</Attachment></Allegati></FatturaElettronicaBody>');
  const row = await h.upload({ ...fixture, content_base64: encode(contents) });
  expect(row.documents[0]).toMatchObject({ attachment_count: 1, eligible: true });
  expect(JSON.stringify(row)).not.toContain('PRIVATE.pdf');
  const bytes = await h.get(inbox + row.id + '/files/original');
  expect(bytes.json().content_base64).toBe(encode(contents));
  expect(bytes.json().sha256).toBe(hash(contents));
  expect(bytes.headers['cache-control']).toContain('no-store');
  const meta = await h.get(inbox + row.id + '/files/metadata');
  expect(meta.statusCode).toBe(200);
  expect(meta.json().sha256).toBe(row.metadata!.sha256);
  expect(Buffer.from(meta.json().content_base64, 'base64').toString()).toContain(row.sha256);
  h.artifacts.evidence.set(evidenceKey({ livemode: false, company: h.c.id, sha256: row.metadata!.sha256 }), Buffer.from('altered'));
  expect((await h.get(inbox + row.id + '/files/metadata')).statusCode).toBe(410);
  expect((await h.decide(row, {})).statusCode).toBe(409);
  expect((await h.details(row.id)).issues).toContain('missing_metadata');
  expect((await h.get(purchases)).json().data).toEqual([]);
});

it('holds unsupported credit, currency, installments, mismatched totals and duplicate bodies independently', async () => {
  const h = await setup();
  const installment = '<DettaglioPagamento><ModalitaPagamento>MP05</ModalitaPagamento><ImportoPagamento>939.40</ImportoPagamento></DettaglioPagamento>';
  const terms = '<DatiPagamento><CondizioniPagamento>TP01</CondizioniPagamento>' + installment.repeat(2) + '</DatiPagamento>';
  for (const [i, [doc, issue]] of [
    [second.replace('TD01', 'TD04'), 'document_type'], [second.replace('EUR', 'GBP'), 'currency'],
    [second.replace('1878.80', '1878.81'), 'amount'], [second.replace('</FatturaElettronicaBody>', terms + '</FatturaElettronicaBody>'), 'payment_schedule'],
    [body, 'duplicate'],
  ].entries()) {
    const row = await h.upload({ ...fixture, sdi_id: String(400 + i), content_base64: encode(xml.replace(body, body + doc)) });
    expect(row.documents[1]?.issues).toContain(issue);
    expect((await h.decide(row, { body_index: 2 })).statusCode).toBe(409);
    if (issue === 'duplicate') expect(row.documents[0]?.issues).toContain(issue);
  }
  expect((await h.get(purchases)).json().data).toEqual([]);
});

it('denies live test helpers, cross-business and cross-mode reads, agents and readers without review permission', async () => {
  const h = await setup();
  const other = await h.create('other', { profile });
  const otherHeaders = h.staff('other', 'test', other.id);
  const live = h.staff('buyer', 'live');
  const reader = h.auth([read]);
  for (const headers of [live]) {
    expect((await h.get(simulate, headers)).statusCode).toBe(404);
    expect((await h.post(simulate, fixture, headers)).statusCode).toBe(404);
  }
  expect((await h.get(simulate, h.auth(['invoices:read']))).statusCode).toBe(403);
  expect((await h.post(simulate, fixture, reader)).statusCode).toBe(403);
  const row = await h.upload();
  const unrelated = await h.post(simulate, fixture, otherHeaders);
  // A test ID is namespaced per tenant even if two independent sandboxes use identical samples.
  expect(unrelated.statusCode).toBe(201);
  const secondId = unrelated.json().id;
  expect(secondId).toBeTruthy();
  expect(secondId).not.toBe(row.id);
  await h.join(h.c, 'books', 'accountant');
  const url = inbox + row.id;
  expect((await h.get(url, h.staff('books'))).statusCode).toBe(200);
  for (const auth of [reader, h.staff('books'), h.auth([write]), h.auth([read, write], true), h.auth(null)]) {
    expect((await h.decide(row, {}, auth)).statusCode).toBe(403);
  }
  expect((await h.decide(row, {}, otherHeaders)).statusCode).toBe(404);
  const result = await h.decide(row, {});
  const p = purchases + '/' + result.json().purchase;
  for (const path of [url, url + '/reviews', url + '/files/metadata', p]) {
    expect((await h.get(path, otherHeaders)).statusCode).toBe(404);
    expect((await h.get(path, live)).statusCode).toBe(404);
    expect((await h.get(path, h.auth(['invoices:read']))).statusCode).toBe(403);
  }
  expect((await h.get(purchases, h.auth(['invoices:read']))).statusCode).toBe(403);
  expect((await h.get(p, reader)).statusCode).toBe(200);
  expect((await h.get(purchases, otherHeaders)).json().data).toEqual([]);
  expect((await h.get(purchases, live)).json().data).toEqual([]);
  expect(h.readIncoming).not.toHaveBeenCalled();
});

it('restricts archive reads to pinned company file paths and bounds both streams', async () => {
  const bytes = Buffer.from([0xff, 0x80, 0x40]);
  const destroy = vi.fn();
  const send = vi.fn().mockResolvedValueOnce({ ContentLength: 3, Body: { transformToByteArray: async () => bytes } })
    .mockResolvedValueOnce({ ContentLength: 2 * 1024 * 1024, Body: { destroy } })
    .mockRejectedValueOnce({ $metadata: { httpStatusCode: 404 } });
  const s3 = s3Artifacts('synthetic', { send } as never);
  const name = '/cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCF/' + 'a'.repeat(64) + '.xml';
  expect(await s3.readIncoming!('sdi/received' + name)).toEqual(bytes);
  expect(await s3.readIncoming!('sdi/metadata' + name)).toBeUndefined();
  expect(destroy).toHaveBeenCalled();
  expect(await s3.readIncoming!('sdi/received' + name)).toBeUndefined();
  for (const path of ['sdi/issued', 'sdi/receipts', 'sdi/rejected', '../sdi/received']) {
    await expect(s3.readIncoming!(path + name)).rejects.toThrow(RangeError);
  }
  expect(send).toHaveBeenCalledTimes(3);
});

it('creates a marked example for the selected test profile with no private profile name or address', async () => {
  const h = await setup();
  const data = { sample: 'domestic', file_name: 'example.xml', sdi_id: '18200' };
  const doc = await h.upload(data);
  expect(doc).toMatchObject({ buyer_matches: true, issues: [], documents: [{ eligible: true, payable: '122.00', number: 'TEST-18200' }] });
  const result = await h.get(inbox + doc.id + '/files/original');
  const text = Buffer.from(result.json().content_base64, 'base64').toString();
  expect(text).toContain('DOCUMENTO DI PROVA');
  expect(text).toContain('Cliente di prova');
  expect((await h.post(simulate, { ...data, ...fixture })).statusCode).toBe(422);
  expect((await h.post(simulate, data, h.staff('buyer', 'live'))).statusCode).toBe(404);
});

it('exposes purchase events only to readers of incoming files and limits each event to references', async () => {
  const h = await setup();
  const delivery = await h.upload();
  const decision = (await h.decide(delivery, {})).json();
  const list = async (grant: string) => {
    const page = await h.get('/v1/events', h.auth(['events:read', grant]));
    expect(page.statusCode, page.body).toBe(200);
    return page.json().data.map((event: { type: string; data: object }) => [event.type, event.data]);
  };
  const expected = [
    ['received_invoice.created', { id: delivery.id, version: null }],
    ['received_invoice.reviewed', { id: delivery.id, body_index: 1, version: 1 }],
    ['purchase.created', { id: decision.purchase, body_index: 1, version: 1 }],
  ];
  expect(await list(read)).toEqual(expect.arrayContaining(expected));
  expect(await list('invoices:read')).toEqual([]);
});

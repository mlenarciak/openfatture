import { expect, it } from 'vitest';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { canonical } from '../src/v1/canonical.js';
import { sha256 } from '../src/v1/invoice-files.js';
import { keys, tenantScope } from '../src/repo/index.js';
import { NOW } from './support/companies.js';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { books, line, open } from './support/books.js';
import { approve, archived, correction, decide, inspect, legacy, lookup, reviews, upload, type Books } from './support/historical-credit.js';

const route = (id: string) => legacy + '/' + id + '/credit_note';
const buyer = { type: 'it_business', vat_number: '73635221994', name: 'Cliente Sandbox SRL',
  address: { street: 'Via di Prova', street_number: '7', city: 'Milano', province: 'MI', postal_code: '20121' },
  delivery: { recipient_code: 'SBX0000' } };
const input = (review_sha256: string) => ({
  review_sha256, buyer_and_reason_checked: true, date: '2026-12-07', customer: buyer,
  lines: [line('100.00')], expected_total: '122.00', notes: ['Storno parziale concordato'],
});

async function setup(kv?: KeyValueStore) {
  const t = await books(kv);
  const id = await upload(t);
  await upload(t, archived(correction(), '18201', 'MC'));
  const decision = await approve(t, id);
  return { t, id, decision, body: input(decision.record_sha256) };
}
async function draft(t: Books, id: string, body: object) {
  const response = await t.post(route(id), body);
  expect(response.statusCode, response.body).toBe(201);
  return response.json().id as string;
}

async function race(kv?: KeyValueStore) {
  const { t, id, body } = await setup(kv);
  for (const code of ['06', '07']) {
    expect((await t.post('/v1/numbering_series', { code, year: 2026, next_invoice_number: 1 })).statusCode).toBe(201);
  }
  const ids = await Promise.all(['06', '07'].map(series => draft(t, id, {
    ...body, series, lines: [line('900.00')], expected_total: '1098.00',
  })));
  const start = await inspect(t, id);
  expect(start.notes).toHaveLength(2);
  expect(start.available_for_new_notes).toEqual(start.available_after_imports);
  const results = await Promise.all(ids.map(n => t.post(t.doc(n) + '/finalize', {})));
  expect(results.map(r => r.statusCode).sort(), results.map(r => r.body).join()).toEqual([200, 409]);
  const winner = results.find(r => r.statusCode === 200)!.json().id;
  const loser = ids.find(n => n !== winner)!;
  expect((await t.get(t.doc(loser))).json()).toMatchObject({ status: 'draft', number: null });
  expect((await inspect(t, id)).available_for_new_notes).toMatchObject([{ taxable: '540.00', tax: '118.80', total: '658.80' }]);
  expect((await t.post(t.doc(winner) + '/reopen', {})).statusCode).toBe(200);
  expect((await inspect(t, id)).available_for_new_notes).toEqual(start.available_after_imports);
  const second = await t.post(t.doc(loser) + '/finalize', {});
  expect(second.json()).toMatchObject({ number: expect.stringMatching(/^1\/0[67]$/), status: 'finalized' });
  expect((await t.post(t.doc(winner) + '/finalize', {})).statusCode).toBe(409);
  expect((await t.post(t.doc(loser) + '/void', {})).statusCode).toBe(200);
  expect((await t.post(t.doc(winner) + '/void', {})).statusCode).toBe(200);
  expect((await inspect(t, id)).notes?.every(r => r.status === 'voided' && !r.reserved)).toBe(true);
  expect((await inspect(t, id)).available_for_new_notes).toEqual(start.available_after_imports);
}

it('reserves one balance across competing series and releases only on an allowed reopen or void', () => race());
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(endpoint)('fences the history, review, amount and register in one DynamoDB Local transaction', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await race(new DynamoKV({ client: local.client, table: local.table, clock: () => NOW.getTime() })); } finally { await local.drop(); }
}, 20000);

it('links in both directions, retries one draft, renders TD04, reports the external origin and never creates a new receivable', async () => {
  const { t, id, body, decision } = await setup();
  const headers = { ...t.as(), 'idempotency-key': 'history-credit-integration-001' };
  const draft = await t.post(route(id), body, headers);
  expect(draft.statusCode, draft.body).toBe(201);
  const note = draft.json();
  expect(note).toMatchObject({
    type: 'credit_note', document_type: 'TD04', number: null, status: 'draft',
    origin_import: { id, sha256: decision.original_sha256, review_sha256: decision.record_sha256 },
    related_document: { number: 'FV-12/2026', date: '2026-12-01', sdi_id: '18200' },
  });
  const doc = t.doc(note.id);
  const issued = await t.deliver(note.id);
  expect(issued.status).toBe('delivered');
  const xml = (await t.get(doc + '/xml')).body;
  expect(xml).toContain('<TipoDocumento>TD04</TipoDocumento>');
  expect(xml).toContain('<DatiFattureCollegate>');
  expect(xml).toContain('<IdDocumento>FV-12/2026</IdDocumento>');
  expect(xml).toContain('<Data>2026-12-01</Data>');
  const again = await t.post(route(id), body, headers);
  expect(again.statusCode, again.body).toBe(201);
  expect(again.headers['idempotent-replayed'], again.body.slice(0, 360)).toBe('true');
  expect(again.json()).toMatchObject({ id: note.id, status: 'delivered' });
  expect((await t.post(route(id), { ...body, notes: ['Cambio'] }, headers)).statusCode).toBe(422);
  expect((await t.get('/v1/invoices')).json().data).toMatchObject([{ id: note.id, origin_import: note.origin_import }]);
  expect(await inspect(t, id)).toMatchObject({
    status: 'approved', notes: [{ id: note.id, reserved: true, number: '1', status: 'delivered', source: id }],
    available_for_new_notes: [{ rate: '22.00', taxable: '1340.00', tax: '294.80', total: '1634.80' }],
  });
  expect((await t.get(open + '?side=receivable')).json().data).toEqual([]);
  const period = await t.post('/v1/period_exports', { period: '2026-12' });
  expect(period.statusCode, period.body).toBe(201);
  const downloaded = (await t.get('/v1/period_exports/' + period.json().id)).json();
  const { report } = downloaded;
  expect(report.documents).toMatchObject([{ id: note.id, origin_import: note.origin_import, applied_to_balance: false }]);
  expect(report.exceptions).toContainEqual(expect.objectContaining({ id: note.id, code: 'unallocated_credit' }));
  expect(report.totals.unallocated_credit).toBe('122.00');
  const { verify } = await import(new URL('../../docs/public/examples/period-close.mjs', import.meta.url).href);
  expect(verify(downloaded, period.json().sha256).totals.unallocated_credit).toBe('122.00');
  report.documents[0].origin_import.id = 'invalid';
  downloaded.bytes = Buffer.byteLength(canonical(report));
  downloaded.sha256 = sha256(canonical(report));
  expect(() => verify(downloaded)).toThrow('historical credit');
});

it('requires approval and all drafting rights before performing an idempotent write', async () => {
  const t = await books();
  const id = await upload(t);
  const url = route(id);
  expect((await t.post(url, input('a'.repeat(64)))).statusCode).toBe(409);
  const saved = await approve(t, id);
  const body = input(saved.record_sha256);
  const scopes = ['exports:read', 'invoices:write', 'invoices:send'];
  const agent = t.as(t.key({ company: t.company.id, account: t.company.account }, 'test', scopes, true));
  for (const header of [agent, t.keyFor(), ...scopes.map(s => t.keyFor(...scopes.filter(v => v !== s)))]) {
    expect((await t.post(url, body, header)).statusCode).toBe(403);
  }
  expect((await t.post(url, body, t.as('owner', 'live'))).statusCode).toBe(404);
  expect((await t.post(url, body, t.as('outsider'))).statusCode).toBe(404);
  expect((await t.post(url, input('0'.repeat(64)))).statusCode).toBe(409);
  const key = t.keyFor(...scopes);
  const accepted = await t.post(url, body, key);
  expect(accepted.statusCode, accepted.body).toBe(201);
  expect((await t.call({ method: 'DELETE', url: t.doc(accepted.json().id), headers: t.as() })).statusCode).toBe(200);
  expect((await inspect(t, id)).notes).toEqual([]);
});

it('prevents a generic write, changed buyer, replaced original, inferred VAT, altered tax or stale expected total', async () => {
  const { t, id, body } = await setup();
  const url = route(id);
  const asSale = { type: 'credit_note', document_type: 'TD04',
    related_document: { number: 'FV-12/2026', date: '2026-12-01', sdi_id: '18200' }, customer: buyer, lines: body.lines };
  expect((await t.post('/v1/invoices', { ...asSale, origin_import: { id } })).statusCode).toBe(422);
  for (const patch of [
    { ...asSale }, { buyer_and_reason_checked: false }, { expected_total: '0.01' }, { date: '2026-11-30' },
    { customer: { ...buyer, name: 'Altra società' } }, { customer: { ...buyer, vat_number: '20150261996' } },
    { lines: [{ unit_price: '100.00', description: 'Senza aliquota' }] }, { lines: [line('101.00'), line('-1.00')] },
  ]) {
    const response = await t.post(url, { ...body, ...patch });
    expect(response.statusCode, response.body).toBe(422);
  }
  expect((await t.post(url, { ...body, lines: [line('100.00', '10.00')], expected_total: '110.00' })).statusCode).toBe(409);
  expect((await t.post(url, { ...body, lines: [line('1440.01')], expected_total: '1756.81' })).statusCode).toBe(409);
  const note = t.doc(await draft(t, id, body));
  const patch = (payload: object, headers = t.as()) => t.call({ method: 'PATCH', url: note, payload, headers });
  expect((await patch({ type: 'invoice', document_type: 'TD01', related_document: null })).statusCode).toBe(422);
  expect((await patch({ customer: { name: 'Altra società' } })).statusCode).toBe(422);
  expect((await patch({ related_document: { number: 'other' } })).statusCode).toBe(422);
  expect((await patch({ lines: [line('41.00')] }, t.keyFor('invoices:write', 'invoices:send'))).statusCode).toBe(403);
  const updated = await patch({ lines: [line('40.00')], origin_import: null });
  expect(updated.statusCode, updated.body).toBe(200);
  expect(updated.json()).toMatchObject({ origin_import: { id }, totals: { document_total: '48.80' } });
  expect(await inspect(t, id)).toMatchObject({ notes: [{ reserved: false, rows: [{ taxable: '40.00' }] }] });
});

it('rejects a stale decision before numbering and queueing, then reconciles the same bytes across a new revision', async () => {
  const { t, id, body } = await setup();
  const note = t.doc(await draft(t, id, body));
  const version = await upload(t, { ...archived(), revises: id });
  expect((await t.post(note + '/finalize', {})).statusCode).toBe(409);
  expect((await t.get(note)).json().number).toBeNull();
  const next = await approve(t, version);
  expect((await t.post(route(id), input(next.record_sha256))).statusCode).toBe(409);
  expect((await t.post(note + '/finalize', {})).statusCode).toBe(200);
  expect((await inspect(t, version)).notes).toMatchObject([{ source: id, reserved: true }]);
  expect((await t.post(reviews(version), { action: 'withdraw', record_sha256: next.record_sha256 })).statusCode).toBe(201);
  const send = await t.post(note + '/send', {});
  expect(send.statusCode, send.body).toBe(409);
  expect(t.queue).toHaveLength(0);
  expect((await t.get(note)).json()).toMatchObject({ status: 'finalized', sdi: null });
  await approve(t, version);
  expect((await t.post(note + '/send', {})).statusCode).toBe(200);
  expect(t.queue).toHaveLength(1);
});

it('keeps a rejected credit reserved until explicitly reopened and allows a smaller correction with the held number', async () => {
  const { t, id, body } = await setup();
  const record = await draft(t, id, body);
  const doc = t.doc(record);
  const refused = await t.deliver(record, { test_scenario: { outcome: 'NS', errors: ['00423'] } });
  expect(refused.status).toBe('rejected');
  expect((await inspect(t, id)).notes).toMatchObject([{ reserved: true, status: 'rejected' }]);
  expect((await t.post(doc + '/reopen', { reason: 'sdi_rejected' })).statusCode).toBe(200);
  expect((await inspect(t, id)).notes).toMatchObject([{ reserved: false, status: 'draft' }]);
  const changed = await t.call({ method: 'PATCH', url: doc, headers: t.as(), payload: { lines: [line('50.00')] } });
  expect(changed.statusCode, changed.body).toBe(200);
  const issued = await t.deliver(record);
  expect(issued).toMatchObject({ number: refused.number, status: 'delivered' });
  expect((await inspect(t, id)).available_for_new_notes).toMatchObject([{ taxable: '1390.00', tax: '305.80' }]);
});

it('blocks missing file evidence before any number or queue entry, while permitting cleanup', async () => {
  const { t, id, body } = await setup();
  const doc = t.doc(await draft(t, id, body));
  t.artifacts.evidence.clear();
  expect((await t.post(doc + '/send', { finalize: true })).statusCode).toBe(410);
  expect((await t.get(doc)).json().number).toBeNull();
  expect(t.queue).toHaveLength(0);
  expect((await t.call({ method: 'DELETE', url: doc, headers: t.as() })).statusCode).toBe(200);
});

it('checks the live XML hand-out independently of a send, using local synthetic evidence and an isolated worker stub', async () => {
  let fixture = false;
  const t = await books(undefined, async request => {
    const result = await handle(request);
    if (fixture && result.ok && result.op === 'inspect_receipt' && result.receipt) {
      return { ...result, receipt: { ...result.receipt, simulated_or_empty: false } };
    }
    return result;
  });
  const scope = tenantScope({ account: t.company.account, company: t.company.id, mode: 'live' });
  const unit = t.repository.unitOfWork(scope, { type: 'system', name: 'test-activation' }, { administer: 'company' });
  unit.update(keys.company(scope), { set: { live_status: 'active' } });
  await unit.commit({ event: { type: 'company.updated', object: { object: 'company', id: t.company.id } },
    audit: { action: 'live.activate', target: t.company.id } });
  const headers = t.as('owner', 'live');
  const post = (url: string, payload: object) => t.post(url, payload, headers);
  const imported = await post(legacy, archived());
  expect(imported.statusCode, imported.body).toBe(201);
  const id = imported.json().id;
  const check = async () => (await t.get(lookup(id), headers)).json();
  expect(await check()).toMatchObject({ status: 'blocked', blocked_by: 'original_evidence' });
  fixture = true;
  const grant = async () => (await post(reviews(id), decide(await check()))).json().record_sha256;
  const digest = await grant();
  const note = await post(route(id), input(digest));
  expect(note.statusCode, note.body).toBe(201);
  const doc = t.doc(note.json().id);
  expect((await post(doc + '/finalize', {})).statusCode).toBe(200);
  expect((await post(reviews(id), { action: 'withdraw', record_sha256: digest })).statusCode).toBe(201);
  expect((await t.get(doc + '/xml', headers)).statusCode).toBe(409);
  expect((await t.get(doc, headers)).json().exported_at).toBeNull();
  await grant();
  expect((await t.get(doc + '/xml', headers)).statusCode).toBe(200);
  expect((await t.get(doc, headers)).json().exported_at).toBeTruthy();
  expect(t.queue).toHaveLength(0);
});

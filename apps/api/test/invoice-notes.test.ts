import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryKV, type Key, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { MemoryArtifacts } from '../src/artifacts.js';
import { ProviderWorker } from '../src/handlers/provider-worker.js';
import { memoryWorkerArtifacts } from '../src/provider-artifacts.js';
import { JobStore } from '../src/repo/index.js';
import { EXAMPLE_INPUT } from '../src/v1/invoice-schemas.js';
import { harness, NOW } from './support/companies.js';

const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const root = '/v1/invoices';
const line = (unit_price: string, rate = '22.00') => ({ description: 'Quota servizio', unit_price, vat: { rate } });
const docs = (id: string) => root + '/' + id;
const original = { ...EXAMPLE_INPUT, lines: [line('100.00')], client_reference_id: 'sale-1', metadata: { test: 'only on the original' } };

async function setup(kv: KeyValueStore = new MemoryKV(), preset: 'srl' | 'forfettario_professional' = 'srl') {
  let clock = NOW.getTime();
  const now = () => new Date(clock);
  const artifacts = new MemoryArtifacts();
  const queue: Key[] = [];
  const worker = new ProviderWorker({ jobs: new JobStore(kv, { clock: () => clock }), now, artifacts: memoryWorkerArtifacts(artifacts), log: () => {} });
  const api = harness(kv, { worker: handle, artifacts, now, dispatchJob: key => queue.push(key) });
  apps.push(api.app);
  const profile = createPresetProfile(preset);
  const company = await api.create('owner', { profile: preset === 'srl' ? { ...profile, ordinario: { ...profile.ordinario, additional_tax_regimes: ['RF11', 'RF18'] } } : profile });
  const as = (who = 'owner', mode = 'test', id = company.id) => api.as(who, { 'openfatture-company': id, 'openfatture-mode': mode });
  const key = (...scopes: string[]) => api.as(api.key({ company: company.id, account: company.account }, 'test', scopes));
  const call = (method: 'POST' | 'GET' | 'PATCH', url: string, payload?: object, headers: Record<string, string> = as()) => {
    clock++;
    return api.call({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  };
  const act = (id: string, action: string, payload?: object, headers?: Record<string, string>) => call('POST', docs(id) + '/' + action, payload, headers);
  const get = async (id: string) => (await call('GET', docs(id))).json();
  const issue = async (payload: object = original) => {
    const draft = await call('POST', root, payload);
    expect(draft.statusCode, draft.body).toBe(201);
    return deliver(draft.json().id as string);
  };
  const deliver = async (id: string) => {
    const sent = await act(id, 'send', { finalize: true });
    expect(sent.statusCode, sent.body).toBe(200);
    while (queue.length) { clock++; await worker.run(queue.shift()!); }
    return get(id);
  };
  const register = async (code: string) => {
    const response = await call('POST', '/v1/numbering_series', { code, year: 2026, next_invoice_number: 1 });
    expect(response.statusCode, response.body).toBe(201);
  };
  return { ...api, company, get, call, act, as, keyFor: key, register, issue, deliver };
}

async function race(kv: KeyValueStore) {
  const t = await setup(kv);
  const source = await t.issue();
  await t.register('06');
  await t.register('07');
  const drafts = await Promise.all(['06', '07'].map(series => t.act(source.id, 'credit_note', { series, lines: [line('70.00')] })));
  for (const draft of drafts) expect(draft.statusCode, draft.body).toBe(201);
  const finals = await Promise.all(drafts.map(draft => t.act(draft.json().id, 'finalize')));
  expect(finals.map(r => r.statusCode).sort()).toEqual([200, 422]);
  const losing = finals.findIndex(r => r.statusCode === 422);
  const winner = finals.find(r => r.statusCode === 200)!.json();
  const other = drafts[losing]!.json();
  expect(finals[losing]!.json().errors[0].code).toBe('adjustment.credit_limit');
  expect((await t.get(other.id)).number).toBeNull();
  expect((await t.act(winner.id, 'reopen')).statusCode).toBe(200);
  expect((await t.act(other.id, 'finalize')).json().number).toBe('1/' + other.series);
  expect((await t.act(winner.id, 'finalize')).statusCode).toBe(422);
  expect((await t.act(other.id, 'void')).statusCode).toBe(200);
  expect((await t.act(winner.id, 'finalize')).json().number).toBe(winner.number);
}

describe('linked credit and debit notes', () => {
  it('uses the original snapshot, series and rate and links the file through RC and a signed summary', async () => {
    const t = await setup();
    await t.register('01');
    await t.register('06');
    const customer = await t.call('POST', '/v1/customers', EXAMPLE_INPUT.customer);
    expect(customer.statusCode, customer.body).toBe(201);
    const buyer = customer.json().id;
    const source = await t.issue({ ...original, customer: buyer, series: '01', lines: [{ description: 'Originale', unit_price: '100.00' }] });
    expect(source).toMatchObject({ number: '1/01', status: 'delivered', totals: { document_total: '122.00' } });
    expect((await t.call('PATCH', '/v1/customers/' + buyer, { name: 'Cliente diverso S.r.l.' })).statusCode).toBe(200);
    expect((await t.call('PATCH', '/v1/company/profile', { ordinario: { vat_default_rate: '10.00' } })).statusCode).toBe(200);
    const body = { series: '06', client_reference_id: 'adjustment-21', expected_total: '122.00', notes: ['Storno concordato'] };
    const made = await t.act(source.id, 'credit_note', body, { ...t.as(), 'if-match': '"' + source.version + '"' });
    expect(made.statusCode, made.body).toBe(201);
    const note = made.json();
    expect(made.headers.location).toBe(docs(note.id));
    expect(made.headers.etag).toBe('"1"');
    expect(note).toMatchObject({ status: 'draft', type: 'credit_note', document_type: 'TD04', number: null, origin_invoice: source.id,
      client_reference_id: body.client_reference_id, series: '06', related_document: { number: '1/01', date: source.date },
      customer: source.customer_details, customer_details: source.customer_details, totals: { document_total: '122.00', revenue_effect: '-122.00' } });
    expect(note.payment).toBeUndefined();
    expect(note.metadata).toBeUndefined();
    expect((await t.act(source.id, 'credit_note', body)).json().code).toBe('duplicate_client_reference');
    expect((await t.deliver(note.id))).toMatchObject({ status: 'delivered', number: '1/06', origin_invoice: source.id });
    const xml = (await t.call('GET', docs(note.id) + '/xml')).body;
    expect(xml).toContain('<TipoDocumento>TD04</TipoDocumento>');
    expect(xml).toMatch(/<DatiFattureCollegate>\s*<IdDocumento>1\/01<\/IdDocumento>\s*<Data>2026-12-07<\/Data>/);
    expect((await t.call('GET', root + '/summary')).json()).toMatchObject({ count: 2, revenue_effect: '0.00' });
    expect((await t.act(note.id, 'debit_note')).json().code).toBe('invoice_not_adjustable');
    expect((await t.get(source.id)).version).toBe(source.version);
  });

  it.each(['it', 'en'])('runs the documented %s partial credit with the ETag of its original', async locale => {
    const guide = readFileSync(new URL('../../docs/src/content/docs/' + locale + '/api/invoices.md', import.meta.url), 'utf8');
    const examples = guide.split('```json\n').slice(1).map(block => JSON.parse(block.split('\n```')[0]!));
    const input = examples.find(example => example.client_reference_id === 'adjustment-21');
    const t = await setup();
    const source = await t.issue();
    const originalResponse = await t.call('GET', docs(source.id));
    const result = await t.act(source.id, 'credit_note', input, { ...t.as(), 'if-match': String(originalResponse.headers.etag) });
    expect(result.statusCode, result.body).toBe(201);
    expect(result.json()).toMatchObject({ origin_invoice: source.id, totals: { document_total: '30.50', revenue_effect: '-30.50' } });
  });

  it('creates a positive debit after MC without mutating the old number and checks expected totals', async () => {
    const t = await setup();
    const source = await t.issue({ ...original, customer: { ...original.customer, delivery: { recipient_code: 'MC00000' } } });
    expect(source.status).toBe('not_delivered');
    const payload = { lines: [line('25.00')] };
    expect((await t.act(source.id, 'debit_note', { ...payload, expected_total: '0.01' })).statusCode).toBe(422);
    const response = await t.act(source.id, 'debit_note', { ...payload, expected_total: '30.50' });
    expect(response.statusCode, response.body).toBe(201);
    const issued = await t.deliver(response.json().id);
    expect(issued).toMatchObject({ number: '2', document_type: 'TD05', origin_invoice: source.id, totals: { revenue_effect: '30.50' } });
    expect((await t.get(source.id)).number).toBe('1');
  });

  it('does not let a positive TD05 mask an unreserved credit in another VAT band', async () => {
    const t = await setup();
    const source = await t.issue();
    const lines = [line('200.00', '10.00'), line('-150.00')];
    const draft = (await t.act(source.id, 'debit_note', { lines: [line('1.00')] })).json();
    for (const response of [await t.act(source.id, 'debit_note', { lines }), await t.call('PATCH', docs(draft.id), { lines })]) {
      expect(response.statusCode).toBe(422);
      expect(response.json().errors[0].code).toBe('adjustment.negative_debit_band');
    }
    const discount = await t.act(source.id, 'debit_note', { lines: [line('20.00'), line('-5.00')] });
    expect(discount.statusCode, discount.body).toBe(201);
  });

  it('uses a fresh duty decision for an RF11 adjustment with replacement lines', async () => {
    const t = await setup();
    const travel = (price: string) => ({ ...line(price), vat: { rate: '0.00', nature: 'N3.6', legal_reference: 'Art. 74-ter' } });
    const source = await t.issue({ ...original, operation_regime: 'RF11', lines: [travel('100.00')],
      overrides: { stamp_duty: { applies: true, charge_customer: true } } });
    const lines = [travel('5.00')];
    const implicit = await t.act(source.id, 'credit_note', { lines });
    expect(implicit.statusCode, implicit.body).toBe(422);
    expect(implicit.json().errors[0].code).toBe('operation_regime.stamp_decision');
    const chosen = await t.act(source.id, 'credit_note', { lines, overrides: { stamp_duty: { applies: false } } });
    expect(chosen.json()).toMatchObject({ stamp_duty: { applies: false }, totals: { document_total: '5.00' } });
  });

  it('locks buyer, type, regime, source and link across PATCH, including round trips', async () => {
    const t = await setup();
    const source = await t.issue();
    const note = (await t.act(source.id, 'credit_note')).json();
    expect(note.origin_invoice).toBe(source.id);
    for (const edit of [
      { customer: { name: 'Replaced' } }, { related_document: { number: '2' } }, { related_document: null },
      { type: 'invoice', document_type: 'TD01', related_document: null }, { type: 'debit_note', document_type: 'TD05' },
      { operation_regime: 'RF11' }, { date: '2026-12-06' }, { lines: [line('-20.00')] },
    ]) {
      const bad = await t.call('PATCH', docs(note.id), edit);
      expect(bad.statusCode, bad.body).toBe(422);
    }
    const patched = await t.call('PATCH', docs(note.id), { ...note, origin_invoice: 'forged', lines: [line('40.00')] });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(patched.json()).toMatchObject({ origin_invoice: source.id, totals: { document_total: '48.80' } });
    const ordinary = await t.call('POST', root, { ...original, client_reference_id: 'sale-2' });
    expect((await t.call('PATCH', docs(ordinary.json().id), note)).statusCode).toBe(422);
    expect((await t.call('POST', root, note)).statusCode).toBe(422);
  });

  it.each(['credit_note', 'debit_note'])('locks resolved foreign consumer IDs for a %s across profile edits', async kind => {
    const t = await setup();
    const update = (placeholder: string) => t.call('PATCH', '/v1/company/profile', { foreign_consumer_placeholder: placeholder });
    expect((await update('99999999999')).statusCode).toBe(200);
    const customer = { type: 'foreign_individual', first_name: 'Erika', last_name: 'Muster', country: 'DE',
      address: { country: 'DE', city: 'Berlin', street: 'Musterstraße', street_number: '1' } };
    const source = await t.issue({ ...original, customer });
    const draft = await t.act(source.id, kind, { lines: [line('20.00')] });
    expect(draft.statusCode, draft.body).toBe(201);
    expect((await update('88888888888')).statusCode).toBe(200);
    for (const response of [await t.act(source.id, kind), await t.act(draft.json().id, 'finalize')]) {
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().errors[0]).toMatchObject({ pointer: '/customer', code: 'adjustment.original_mismatch' });
    }
    expect((await t.get(draft.json().id)).number).toBeNull();
  });

  it('retains the original insurance declaration even when the stamp would not change the document total', async () => {
    const t = await setup();
    const source = await t.issue({ ...original, operation_regime: 'RF18', altri_dati_gestionali: [{ type: 'NB1' }],
      lines: [{ ...line('100.00'), vat: { rate: '0.00', nature: 'N4', legal_reference: 'Art. 10' } }] });
    const note = (await t.act(source.id, 'credit_note')).json();
    expect(note.stamp_duty.applies).toBe(false);
    const removed = await t.call('PATCH', docs(note.id), { altri_dati_gestionali: null });
    expect(removed.statusCode).toBe(422);
    expect(removed.json().errors[0]).toMatchObject({ pointer: '/altri_dati_gestionali', code: 'adjustment.original_mismatch' });
    expect(await t.deliver(note.id)).toMatchObject({ stamp_duty: { applies: false }, status: 'delivered' });
  });

  it('requires an issued original, read/write and send access in this company and mode', async () => {
    const t = await setup();
    const draft = (await t.call('POST', root, original)).json();
    expect((await t.act(draft.id, 'credit_note')).json().code).toBe('invoice_not_adjustable');
    const source = await t.deliver(draft.id);
    const other = await t.create('other');
    expect((await t.act(source.id, 'credit_note', {}, t.as('other', 'test', other.id))).statusCode).toBe(404);
    expect((await t.act(source.id, 'debit_note', {}, t.as('owner', 'live'))).statusCode).toBe(404);
    expect((await t.act(source.id, 'credit_note', {}, { ...t.as(), 'if-match': '"1"' })).statusCode).toBe(412);
    for (const scopes of [['invoices:read'], ['invoices:write'], ['invoices:send'], ['invoices:issue']]) {
      expect((await t.act(source.id, 'credit_note', {}, t.keyFor(...scopes))).statusCode).toBe(403);
    }
    const writer = t.keyFor('invoices:write', 'invoices:send');
    expect((await t.act(source.id, 'credit_note', { customer: original.customer }, writer)).statusCode).toBe(422);
    const created = await t.act(source.id, 'credit_note', { lines: [line('10.00')] }, writer);
    expect(created.statusCode, created.body).toBe(201);
    expect((await t.call('PATCH', docs(created.json().id), { lines: [line('50.00')] }, t.keyFor('invoices:write'))).statusCode).toBe(403);
    expect((await t.act(created.json().id, 'finalize', {}, t.keyFor('invoices:issue'))).statusCode).toBe(200);
    const rejected = await t.issue({ ...original, client_reference_id: 'other', customer: { ...original.customer, delivery: { recipient_code: 'NS00423' } } });
    expect(rejected.status).toBe('rejected');
    expect((await t.act(rejected.id, 'debit_note')).statusCode).toBe(409);
  });

  it('checks enabled activities before queueing and leaves an unsent credit available when restored', async () => {
    const t = await setup();
    const source = await t.issue({ ...original, operation_regime: 'RF11',
      lines: [{ ...line('100.00'), vat: { rate: '0.00', nature: 'N5', legal_reference: 'Art. 74-ter' } }] });
    const draft = (await t.act(source.id, 'credit_note')).json();
    expect((await t.act(draft.id, 'finalize')).statusCode).toBe(200);
    const change = (additional_tax_regimes: string[]) => t.call('PATCH', '/v1/company/profile', { ordinario: { additional_tax_regimes } });
    expect((await change(['RF18'])).statusCode).toBe(200);
    const held = await t.act(draft.id, 'send', { expected_review_hash: draft.review_hash });
    expect(held.statusCode, held.body).toBe(422);
    expect(held.json().errors[0].code).toBe('invoice.issuer_changed');
    expect(await t.get(draft.id)).toMatchObject({ status: 'finalized', sdi: null });
    expect((await change(['RF11', 'RF18'])).statusCode).toBe(200);
    expect((await t.deliver(draft.id)).status).toBe('delivered');
  });

  it('preserves travel activity and refuses excessive totals and swapped VAT categories', async () => {
    const t = await setup();
    const travel = (price: string) => ({ ...line(price), vat: { rate: '0.00', nature: 'N5', legal_reference: 'Art. 74-ter' } });
    const source = await t.issue({ ...original, operation_regime: 'RF11', lines: [travel('100.00')] });
    const note = await t.act(source.id, 'credit_note', { lines: [travel('10.00')] });
    expect(note.statusCode, note.body).toBe(201);
    expect(await t.deliver(note.json().id)).toMatchObject({ status: 'delivered', tax_regime: 'RF11', operation_regime: 'RF11', totals: { document_total: '10.00' } });
    const sale = await t.issue({ ...original, client_reference_id: 'sale-2', lines: [line('10.00'), line('100.00', '10.00')] });
    for (const item of [line('10.01'), line('1.00', '5.00'), line('100.01', '10.00')]) {
      expect((await t.act(sale.id, 'credit_note', { lines: [item] })).json().errors[0].code).toBe('adjustment.credit_limit');
    }
  });

  it('reserves the remaining credit across registers and releases only on an allowed reopen or void', () => race(new MemoryKV()));
  it.runIf(process.env[DYNAMODB_ENDPOINT_ENV])('shares the credit reservation across different registers on DynamoDB Local', async () => {
    const local = await createLocalLedger(process.env[DYNAMODB_ENDPOINT_ENV]!);
    try { await race(new DynamoKV({ client: local.client, table: local.table })); } finally { await local.drop(); }
  }, 30_000);
});

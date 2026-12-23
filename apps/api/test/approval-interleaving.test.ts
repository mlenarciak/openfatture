import { afterEach, describe, expect, it } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryKV, type Key } from '@openfatture/storage';
import { MemoryArtifacts } from '../src/artifacts.js';
import { ProviderWorker } from '../src/handlers/provider-worker.js';
import { memoryWorkerArtifacts } from '../src/provider-artifacts.js';
import { JobStore, tenantScope } from '../src/repo/index.js';
import { EXAMPLE_INPUT } from '../src/v1/invoice-schemas.js';
import { harness, NOW } from './support/companies.js';

const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const root = '/v1/invoices';
const line = { description: 'Quota servizio', unit_price: '100.00', vat: { rate: '22.00' } };
const sale = { customer: EXAMPLE_INPUT.customer, lines: [line], date: '2026-12-07' };

async function setup() {
  let time = NOW.getTime();
  const now = () => new Date(time);
  const kv = new MemoryKV();
  const artifacts = new MemoryArtifacts();
  const queue: Key[] = [];
  const h = harness(kv, { worker: handle, artifacts, now, dispatchJob: key => queue.push(key) });
  apps.push(h.app);
  const company = await h.create('owner', { profile: createPresetProfile('srl') });
  const scope = tenantScope({ account: company.account, company: company.id, mode: 'test' });
  const call = (method: 'POST' | 'GET' | 'PATCH', url: string, payload?: object, extra: Record<string, string> = {}) => {
    time++;
    return h.call({
      method, url, headers: h.as('owner', { 'openfatture-company': company.id, 'openfatture-mode': 'test', ...extra }),
      ...(payload ? { payload } : {}),
    });
  };
  const next = async () => (await call('GET', '/v1/numbering_series')).json().data[0].next_number;
  const attempts = (id: string) => h.repository.transmissions(scope, id);
  const issueSale = async () => {
    const draft = await call('POST', root, sale);
    expect(draft.statusCode, draft.body).toBe(201);
    const url = root + '/' + draft.json().id;
    const sent = await call('POST', url + '/send', { finalize: true });
    expect(sent.statusCode, sent.body).toBe(200);
    const worker = new ProviderWorker({ jobs: new JobStore(kv, { clock: () => time }), now, artifacts: memoryWorkerArtifacts(artifacts), log: () => {} });
    while (queue.length) { time++; await worker.run(queue.shift()!); }
    expect((await call('GET', url)).json().status).toBe('delivered');
    return url;
  };
  return { kv, artifacts, queue, call, next, attempts, issueSale };
}

describe('concurrent changes between invoice review, numbering and transmission', () => {
  it('refuses to queue a replacement credit revision after this send finalized the reviewed one', async () => {
    const t = await setup();
    const source = await t.issueSale();
    const made = await t.call('POST', source + '/credit_note');
    expect(made.statusCode, made.body).toBe(201);
    const note = made.json();
    const url = root + '/' + note.id;

    // Let another operator change the note after the numbering transaction commits, before send can queue it.
    const transact = t.kv.transact.bind(t.kv);
    let replaced = false;
    t.kv.transact = async ops => {
      await transact(ops);
      if (replaced || !ops.some(op => 'put' in op && op.put.id === note.id && op.put.status === 'finalized')) return;
      replaced = true;
      expect((await t.call('POST', url + '/reopen')).statusCode).toBe(200);
      expect((await t.call('PATCH', url, { lines: [{ ...line, description: 'Rettifica diversa' }] })).statusCode).toBe(200);
      expect((await t.call('POST', url + '/finalize')).statusCode).toBe(200);
    };

    // If-Match protects this request even when the caller supplied only the number, date and total checks.
    const sent = await t.call('POST', url + '/send', {
      finalize: true, expected_number: '2', expected_date: note.date, expected_total: '122.00',
    }, { 'if-match': String(made.headers.etag) });
    expect(replaced).toBe(true);
    expect(sent.statusCode, sent.body).toBe(412);
    expect(sent.json().code).toBe('precondition_failed');
    const current = (await t.call('GET', url)).json();
    expect(current).toMatchObject({ status: 'finalized', revision: 2, number: '2', totals: { document_total: '122.00' } });
    expect(current.review_hash).not.toBe(note.review_hash);
    expect(await t.next()).toBe('3');
    expect(await t.attempts(note.id)).toHaveLength(0);
    expect(t.queue).toHaveLength(0);
  });

  it.each(['buyer', 'profile'])('rechecks the %s changed during render storage before consuming a number', async dependency => {
    const t = await setup();
    const buyer = await t.call('POST', '/v1/customers', sale.customer);
    expect(buyer.statusCode, buyer.body).toBe(201);
    // Explicit 22% keeps the total fixed even when the issuer changes its default rate.
    const input = { ...sale, customer: buyer.json().id };
    const made = await t.call('POST', root, input);
    expect(made.statusCode, made.body).toBe(201);
    const draft = made.json();
    const url = root + '/' + draft.id;
    const put = t.artifacts.putRender.bind(t.artifacts);
    let changed = false;
    t.artifacts.putRender = async file => {
      const stored = await put(file);
      if (!changed) {
        changed = true;
        const edit = dependency === 'buyer'
          ? await t.call('PATCH', '/v1/customers/' + input.customer, { name: 'Cliente aggiornato S.r.l.' })
          : await t.call('PATCH', '/v1/company/profile', { ordinario: { vat_default_rate: '10.00' } });
        expect(edit.statusCode, edit.body).toBe(200);
      }
      return stored;
    };
    const sent = await t.call('POST', url + '/send', {
      finalize: true, expected_number: '1', expected_date: draft.date, expected_total: '122.00', expected_review_hash: draft.review_hash,
    }, { 'if-match': String(made.headers.etag) });
    expect(changed).toBe(true);
    expect(sent.statusCode, sent.body).toBe(422);
    expect(sent.json().errors[0]).toMatchObject({ code: 'invoice.review_changed', pointer: '/expected_review_hash' });
    const fresh = await t.call('POST', root + '/preview', input);
    expect(fresh.statusCode, fresh.body).toBe(200);
    expect(fresh.json().totals.document_total).toBe(draft.totals.document_total);
    expect(fresh.json().review_hash).not.toBe(draft.review_hash);
    expect((await t.call('GET', url)).json()).toMatchObject({ status: 'draft', number: null, version: draft.version, artifacts: { canonical: null } });
    expect(await t.next()).toBe('1');
    expect(await t.attempts(draft.id)).toHaveLength(0);
    expect(t.queue).toHaveLength(0);
  });
});

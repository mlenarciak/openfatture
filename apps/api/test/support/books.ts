import type { FastifyInstance } from 'fastify';
import { afterEach, expect } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryKV, type Key, type KeyValueStore } from '@openfatture/storage';
import { MemoryArtifacts } from '../../src/artifacts.js';
import { ProviderWorker } from '../../src/handlers/provider-worker.js';
import { memoryWorkerArtifacts } from '../../src/provider-artifacts.js';
import { JobStore, tenantScope } from '../../src/repo/index.js';
import { EXAMPLE_INPUT } from '../../src/v1/invoice-schemas.js';
import { harness, NOW } from './companies.js';

const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
export const line = (unit_price: string, rate = '22.00') => ({ description: 'Quota servizio', unit_price, vat: { rate } });
export const saleInput = { ...EXAMPLE_INPUT, date: '2026-12-07', lines: [line('100.00')], payment: { method: 'MP05', due_date: '2026-12-10' } };
export const sales = '/v1/invoices';
export const open = '/v1/open_items';
export const purchasePath = '/v1/purchases';
export const payment = (reference: string, amount: string, balance_token: string, date = '2026-12-07') => ({
  action: 'record', reference, amount, balance_token, date, method: 'transfer',
});
export async function books(kv?: KeyValueStore, parser: FatturapaWorker = handle, recurringDrafts = false) {
  let ms = NOW.getTime();
  // Keep the repository clock and the synthetic API clock together, including idempotency expiry.
  kv ??= new MemoryKV({ clock: () => ms });
  const now = () => new Date(ms);
  const artifacts = new MemoryArtifacts();
  const queue: Key[] = [];
  const worker = new ProviderWorker({ jobs: new JobStore(kv, { clock: () => ms }), now, artifacts: memoryWorkerArtifacts(artifacts), log: () => {} });
  const api = harness(kv, { recurringDrafts, worker: parser, artifacts, now, dispatchJob: key => queue.push(key) });
  apps.push(api.app);
  const company = await api.create('owner', { profile: createPresetProfile('srl') });
  const scope = tenantScope({ account: company.account, company: company.id, mode: 'test' });
  const as = (who = 'owner', mode = 'test', id = company.id) => api.as(who, { 'openfatture-company': id, 'openfatture-mode': mode });
  const keyFor = (...scopes: string[]) => api.as(api.key({ company: company.id, account: company.account }, 'test', scopes));
  const get = (url: string, headers = as()) => api.call({ url, headers });
  const post = (url: string, payload: object, headers = as()) => api.call({ method: 'POST', url, headers, payload });
  const doc = (id: string) => sales + '/' + id;
  const drain = async () => {
    while (queue.length) { ms++; await worker.run(queue.shift()!); }
  };
  const deliver = async (id: string, options: object = {}) => {
    const sent = await post(doc(id) + '/send', { finalize: true, ...options });
    expect(sent.statusCode, sent.body).toBe(200);
    await drain();
    return (await get(doc(id))).json();
  };
  const draft = async (input: object = saleInput) => {
    const result = await post(sales, input);
    expect(result.statusCode, result.body).toBe(201);
    return result.json().id as string;
  };
  const issue = async (input: object = saleInput) => deliver(await draft(input));
  const balance = async (id: string) => {
    const result = await get(open + '/' + id);
    expect(result.statusCode, result.body).toBe(200);
    return result.json();
  };
  const incoming = async (sdi_id: string, metadata = 'generate', approve = true) => {
    const result = await post('/v1/test_helpers/received_invoices', { sdi_id, metadata, sample: 'domestic', file_name: 'example.xml' });
    expect(result.statusCode, result.body).toBe(201);
    const file = result.json();
    if (!approve) return file;
    const review = await post('/v1/received_invoices/' + file.id + '/reviews', {
      version: 0, body_index: 1, sha256: file.sha256, action: 'approve', expected_amount: '122.00',
    });
    expect(review.statusCode, review.body).toBe(200);
    return (await get(purchasePath + '/' + review.json().purchase)).json();
  };
  return { ...api, artifacts, queue, company, scope, get, post, as, keyFor, doc, issue, deliver, drain, draft, balance, incoming, advance: (days: number) => { ms += days * 86_400_000; } };
}

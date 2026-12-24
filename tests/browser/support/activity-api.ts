// Isolated synthetic sale. Both modes use in-memory storage and transports only, including the direct receipt.
import { createHash } from 'node:crypto';
import { todayInRome } from '@openfatture/domain/civil-date';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryKV, type Key } from '@openfatture/storage';
import { buildReceipt } from '@openfatture/providers';
import { MemoryArtifacts } from '../../../apps/api/src/artifacts.js';
import { JobStore, changeDirectBinding, tenantScope } from '../../../apps/api/src/repo/index.js';
import { SdiLedger } from '../../../apps/api/src/repo/sdi-direct.js';
import { consumeReceipt } from '../../../apps/api/src/sdi/receipts.js';
import { dispatch } from '../../../apps/api/src/sdi/sender.js';
import { recurringRunner } from '../../../apps/api/src/handlers/recurring-drafts.js';
import { ProviderWorker } from '../../../apps/api/src/handlers/provider-worker.js';
import { memoryWorkerArtifacts } from '../../../apps/api/src/provider-artifacts.js';
import { limitedCompany } from './limited-company.js';
import { harness, pathF } from '../../../apps/api/test/support/companies.js';

const live = process.argv.includes('--active');
const mc = process.argv.includes('--mc');
const mode = live ? 'live' : 'test';
const kv = new MemoryKV();
const artifacts = new MemoryArtifacts();
const jobs: Key[] = [];
const now = () => new Date();
const hosted = process.argv.includes('--hosted');
const h = harness(kv, { now, worker: handle, artifacts, directSdi: live, recurringDrafts: hosted, dispatchJob: key => jobs.push(key) });
// Test-only clock driven by the fixture owner. The browser never sends this command.
if (hosted) h.app.post('/v1/fixture/tick', async (request, reply) => {
  if (request.headers.authorization !== 'Bearer user:owner' || request.headers['openfatture-company'] !== company.id ||
      request.headers['openfatture-mode'] !== mode) return reply.code(403).send({});
  return { ...await recurringRunner(kv, now).sweep(), queued: jobs.length };
});
const srl = process.argv.includes('--srl') ? limitedCompany() : undefined;
const identity = srl?.identity ?? { ...pathF().profile.identity, vat_number: '12345678903', tax_code: 'RSSMRA85T10A562S' };
const company = await h.create('owner', srl ? { profile: srl } : pathF({ profile: { identity } }));
const scope = tenantScope({ account: company.account, company: company.id, mode });
if (live) await changeDirectBinding(h.repository, scope, {
  action: 'activate', vat: identity.vat_number, taxCode: identity.tax_code, evidenceSha256: 'a'.repeat(64),
  companyVersion: (await h.repository.company(scope))!.version, profileVersion: (await h.repository.profile(scope))!.version,
}, now());
const headers = h.as('owner', { 'openfatture-company': company.id, 'openfatture-mode': mode });
const post = async (url: string, payload: object) => {
  const result = await h.call({ method: 'POST', url, headers, payload });
  if (result.statusCode >= 300) throw new Error(result.body);
  return result.json();
};
const transmitter = '01234567897';
const date = todayInRome(new Date(Date.now() - 2 * 86400000));
const buyer = {
  type: 'it_business', name: 'Cliente Esempio', vat_number: transmitter, email: 'accounts+1@example.invalid', courtesy_copy: true,
  address: { street: 'Via Esempio', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' },
  delivery: { recipient_code: live ? 'ABC1234' : 'RC00000' },
};
const customer = process.argv.includes('--saved') ? (await post('/v1/customers', buyer)).id : buyer;
const { id } = await post('/v1/invoices', {
  date, customer,
  lines: [{ description: 'Consulenza', unit_price: '50.00' }], payment: { method: 'MP05', due_date: date },
});
await post('/v1/invoices/' + id + '/send', { finalize: true, ...(mc && !live && { test_scenario: { outcome: 'MC' } }) });
if (!live) {
  const worker = new ProviderWorker({ jobs: new JobStore(kv), now, artifacts: memoryWorkerArtifacts(artifacts), log: () => {} });
  while (jobs.length) await worker.run(jobs.shift()!);
} else {
  const ledger = new SdiLedger(kv);
  const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
  const identificativoSdI = '432123456789';
  const received = now();
  const files: { name: string; data: Buffer }[] = [];
  await dispatch(ledger, jobs.shift()!, {
    transmitter, now, canonical: async key => Buffer.from((await artifacts.read(key))!),
    archive: async (ref, body) => { if (ref.sha256 !== hash(Buffer.from(body))) throw new Error('Artifact mismatch'); },
    prepare: async (name, data) => async () => {
      files.push({ name, data: Buffer.from(data) });
      return { kind: 'response', identificativoSdI, dataOraRicezione: received.toISOString() };
    },
  });
  const file = files[0]!;
  const receipt = buildReceipt({ type: mc ? 'MC' : 'RC', sdi_id: identificativoSdI, invoice_file_name: file.name,
    received_at: received, outcome_at: now(), hash: hash(file.data) });
  const bytes = Buffer.from(receipt.xml);
  const identity = { service: 'TrasmissioneFatture', operation: mc ? 'NotificaMancataConsegna' : 'RicevutaConsegna', identificativoSdI,
    attachments: [{ role: 'file', name: receipt.file_name, sha256: hash(bytes), size: bytes.length }] };
  const path = ['prod', 'operator', identity.service, identity.operation, hash(JSON.stringify(identity))].join('/');
  const key = path + '/manifest.json';
  const peer = '3'.repeat(64);
  const manifest = { schemaVersion: 2, environment: 'prod', providerContext: 'operator', ...identity, peerSha256: peer, receivedAt: now().toISOString() };
  const store = new Map([[key, Buffer.from(JSON.stringify(manifest))], [path + '/attachments/file-' + hash(bytes) + '.bin', bytes]]);
  const result = await consumeReceipt(ledger, key, {
    pins: peer, providerContext: 'operator', read: async object => store.get(object)!, verify: async () => true,
  });
  if (result !== 'applied') throw new Error('Unmatched test receipt');
}
const balance = await h.call({ url: '/v1/open_items/' + id, headers });
if (balance.statusCode !== 200 || balance.json().reminder_eligible !== !mc) throw new Error(balance.body);
await post('/v1/invoices/' + id + '/payments', { action: 'record', amount: '10.00', date,
  reference: 'deposit-001', method: 'transfer', balance_token: balance.json().balance_token });
const api = await h.app.listen({ port: 0, host: '127.0.0.1' });
console.info(JSON.stringify({ api, company: company.id }));

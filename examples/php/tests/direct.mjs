// Real Fastify routes, direct sender, XML and receipt reconciliation. All storage and provider I/O
// are in memory. PHP gets an isolated pipe, no secret, real account or connection to SdI.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { createPresetProfile } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { buildReceipt, sdiError } from '@openfatture/providers';
import { MemoryKV } from '@openfatture/storage';
import { MemoryArtifacts } from '../../../apps/api/src/artifacts.ts';
import { changeDirectBinding, tenantScope } from '../../../apps/api/src/repo/index.ts';
import { SdiLedger } from '../../../apps/api/src/repo/sdi-direct.ts';
import { consumeReceipt } from '../../../apps/api/src/sdi/receipts.ts';
import { dispatch } from '../../../apps/api/src/sdi/sender.ts';
import { archiveKey } from '../../../apps/api/src/sdi/storage.ts';
import { harness, NOW } from '../../../apps/api/test/support/companies.ts';
import { run } from './runner.mjs';

const host = 'files.example.invalid';
const vat = '12345678903';
const buyer = '01234567897';
const date = new Date(NOW.getTime() + 2000);
const bytes = new Map();
const sha = data => createHash('sha256').update(data).digest('hex');
const jobs = [];
const kv = new MemoryKV();
const ledger = new SdiLedger(kv);
const artifacts = new MemoryArtifacts();
const api = harness(kv, {
  worker: handle, artifacts, directSdi: true, dispatchJob: key => jobs.push(key),
  fiscalArchive: { exists: async k => bytes.has(k), downloadUrl: async k => 'https://' + host + '/' + k + '?fixture=1' },
});
const profile = createPresetProfile('srl');
const company = await api.create('author', { profile: { ...profile, identity: { ...profile.identity, vat_number: vat, tax_code: vat } } });
const tenant = { account: company.account, company: company.id };
const scope = tenantScope({ ...tenant, mode: 'live' });
const bind = async action => changeDirectBinding(api.repository, scope, {
  action, vat, taxCode: vat, evidenceSha256: 'a'.repeat(64),
  companyVersion: (await api.repository.company(scope)).version, profileVersion: (await api.repository.profile(scope)).version,
}, NOW);
await bind('activate');
const headers = api.as('author', { 'openfatture-company': company.id, 'openfatture-mode': 'live' });
for (const code of ['01', '02', '03', '04']) {
  const response = await api.call({ method: 'POST', url: '/v1/numbering_series', headers,
    payload: { code, year: 2026, next_invoice_number: 1, not_before: '2026-12-01' } });
  assert.equal(response.statusCode, 201);
}
const grants = {
  draft: ['company:read', 'invoices:write'], issue: ['company:read', 'invoices:issue'],
  send: ['company:read', 'invoices:read', 'invoices:send'], read: ['company:read', 'invoices:read'],
};
const credentials = Object.fromEntries(Object.entries(grants).map(([label, scopes]) => [label, api.key(tenant, 'live', scopes)]));
const operations = { RC: 'RicevutaConsegna', MC: 'NotificaMancataConsegna', NS: 'NotificaScarto' };
const peer = '3'.repeat(64);
async function receipt(type, { name, data, id }) {
  const message = buildReceipt({ type, sdi_id: id, invoice_file_name: name, received_at: NOW, outcome_at: date,
    hash: sha(data), ...(type === 'NS' ? { errors: [sdiError('00423', 'validator')] } : {}) });
  const control = Buffer.from(message.xml);
  const attachments = [{ role: 'file', name: message.file_name, sha256: sha(control), size: control.length }];
  const identity = { service: 'TrasmissioneFatture', operation: operations[type], identificativoSdI: id, attachments };
  const path = ['prod', 'operator', identity.service, identity.operation, sha(JSON.stringify(identity))].join('/');
  const key = path + '/manifest.json';
  const manifest = { schemaVersion: 2, environment: 'prod', providerContext: 'operator', ...identity, peerSha256: peer, receivedAt: date.toISOString() };
  const store = new Map([[key, Buffer.from(JSON.stringify(manifest))], [path + '/attachments/file-' + sha(control) + '.bin', control]]);
  const outcome = await consumeReceipt(ledger, key, {
    pins: peer, providerContext: 'operator', read: async k => store.get(k),
    verify: async v => Buffer.from(v).equals(control), // Only this synthetic receipt. No real signature or trust chain.
    archiveOutcome: async (file, notice) => {
      assert.equal(file.sha256, sha(data));
      const receiptKey = archiveKey('receipts', scope.company, notice.xml.sha256);
      bytes.set(archiveKey(type === 'NS' ? 'rejected' : 'issued', scope.company, file.sha256), data);
      bytes.set(receiptKey, control);
      return { ...notice, xml: { ...notice.xml, key: receiptKey } };
    },
  });
  assert.equal(outcome, 'applied');
}

const { child, answer, exit } = run('direct');
const writes = new Set();
const deliveries = [];
let dispatching, finish, result, calls = 0;
const deadline = setTimeout(() => child.kill(), 180_000);
try {
  answer({ ...tenant, host, now: NOW.getTime() / 1000, seller: vat, tax_code: vat, buyer });
  for await (const line of createInterface({ input: child.stdout })) {
    const req = JSON.parse(line);
    if (req.finished) { result = req; continue; }
    if (req.command) {
      switch (req.command) {
        case 'dispatch': {
          assert.equal(jobs.length, 1);
          const entered = Promise.withResolvers();
          const response = Promise.withResolvers();
          finish = () => response.resolve({ kind: 'response', identificativoSdI: deliveries.at(-1).id, dataOraRicezione: NOW.toISOString() });
          dispatching = dispatch(ledger, jobs.shift(), {
            transmitter: buyer, now: () => date, canonical: async k => Buffer.from(await artifacts.read(k)),
            archive: async (ref, body) => assert.equal(ref.sha256, sha(body)),
            prepare: async (name, body) => async () => {
              deliveries.push({ id: String(432123456789 - deliveries.length), name, data: Buffer.from(body) });
              entered.resolve('handoff');
              return response.promise;
            },
          });
          assert.equal(await Promise.race([entered.promise, dispatching]), 'handoff');
          break;
        }
        case 'accept': finish(); await dispatching; break;
        case 'RC': case 'MC': case 'NS': await receipt(req.command, deliveries.at(-1)); break;
        case 'suspend': case 'resume': await bind(req.command); break;
        case 'subsequent_export': {
          // A separate operator views the already issued document. The bridge never calls this endpoint.
          const reply = await api.call({ url: '/v1/invoices/' + req.id + '/xml', headers });
          assert.equal(reply.statusCode, 200);
          break;
        }
        case 'read': {
          const u = new URL(req.url);
          assert.equal(u.origin, 'https://' + host);
          assert.equal(u.search, '?fixture=1');
          const file = bytes.get(u.pathname.slice(1));
          assert.ok(file);
          answer({ body: file.toString('base64') });
          continue;
        }
        default: throw new Error('Unrecognized test command');
      }
      answer({ ok: true });
      continue;
    }
    assert.ok(Object.hasOwn(credentials, req.as));
    assert.match(req.path, /^\/(me|company|numbering_series|invoices)(\/|\?|$)/);
    assert.ok(!req.path.includes('/xml'));
    assert.ok(['GET', 'POST'].includes(req.method));
    if (req.as === 'read') assert.equal(req.method, 'GET');
    if (req.method === 'POST' && !['/invoices/preview', '/invoices/validate'].includes(req.path)) {
      const key = req.path === '/invoices' ? req.body.client_reference_id : req.path;
      assert.ok(!writes.has(key), 'duplicate write');
      writes.add(key);
    }
    calls++;
    const response = await api.call({ method: req.method, url: '/v1' + req.path,
      remoteAddress: '10.91.' + (calls >> 8 & 255) + '.' + (calls & 255),
      headers: api.as(credentials[req.as], { 'openfatture-company': scope.company, 'openfatture-mode': 'live',
        'openfatture-version': '2026-12-01', ...(req.etag ? { 'if-match': req.etag } : {}) }),
      ...(req.body ? { payload: req.body } : {}) });
    const data = response.json();
    if (response.statusCode >= 400) console.error(response.statusCode, data.code, data.errors?.[0]?.code);
    if (req.path.includes('/files/')) assert.ok(response.headers['cache-control'].includes('no-store'));
    answer({ status: response.statusCode, data, etag: response.headers.etag ?? null });
  }
  assert.equal((await exit)[0], 0);
  assert.ok(result?.finished);
  assert.equal(writes.size, 9);
  assert.equal(deliveries.length, 3);
  assert.equal(bytes.size, 6);
  assert.equal(jobs.length, 0);
  console.log('PHP ' + result.runtime + ' direct channel simulation passed. ' + result.cases + ' assertions, ' +
    calls + ' requests, three distinct sends and three matching RC, MC and NS evidence pairs.');
} finally {
  clearTimeout(deadline);
  child.stdin.end();
  if (child.exitCode === null) child.kill();
  await api.app.close();
}

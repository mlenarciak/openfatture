// Run from the repository root with Node 22 and tsx. This test passes only fictional documents
// over pipes. The PHP process has no network and the API's provider is the in-memory sandbox.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { createPresetProfile, createSyntheticIdentifiers } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryKV } from '@openfatture/storage';
import { MemoryArtifacts } from '../../../apps/api/src/artifacts.ts';
import { ProviderWorker } from '../../../apps/api/src/handlers/provider-worker.ts';
import { memoryWorkerArtifacts } from '../../../apps/api/src/provider-artifacts.ts';
import { JobStore } from '../../../apps/api/src/repo/index.ts';
import { harness, NOW } from '../../../apps/api/test/support/companies.ts';

import { run } from './runner.mjs';

const jobs = [];
let clock = NOW.getTime();
const now = () => new Date(clock);
const kv = new MemoryKV({ clock: () => clock });
const artifacts = new MemoryArtifacts();
const worker = new ProviderWorker({ jobs: new JobStore(kv, { clock: () => clock }), now,
  artifacts: memoryWorkerArtifacts(artifacts), log: () => {} });
const api = harness(kv, { worker: handle, artifacts, now, dispatchJob: key => jobs.push(key) });
const root = '/v1/invoices';
const profile = createPresetProfile('srl');
profile.ordinario.additional_tax_regimes = ['RF11', 'RF18'];
const company = await api.create('author', { profile });
const scope = { company: company.id, account: company.account };
const headers = api.as('author', { 'openfatture-company': company.id, 'openfatture-mode': 'test' });
const grants = {
  draft: ['company:read', 'invoices:write'], issue: ['company:read', 'invoices:issue'],
  send: ['company:read', 'invoices:read', 'invoices:send'], read: ['company:read', 'invoices:read'],
  credit: ['company:read', 'invoices:write', 'invoices:send'],
  extra: ['company:read', 'invoices:write', 'company:write'],
};
const credentials = Object.fromEntries(Object.entries(grants).map(([label, scopes]) => [label, api.key(scope, 'test', scopes)]));
const registers = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '16'];
for (const code of registers) {
  const result = await api.call({ method: 'POST', url: '/v1/numbering_series', headers,
    payload: { code, year: 2026, next_invoice_number: 1, not_before: '2026-12-01' } });
  assert.equal(result.statusCode, 201);
}
const ids = createSyntheticIdentifiers(32412);
const config = { ...scope, seller: profile.identity.vat_number, tax_code: profile.identity.tax_code, buyer: ids.partitaIva() };
const { child, answer, exit } = run('contract');
let result;
const writes = new Map();
let calls = 0;
const boundaries = ['2027-01-10', '2027-01-11'];
const schemas = [];
const renewals = new Map();
const patches = new Map();
const deadline = setTimeout(() => child.kill(), 180_000);
try {
  answer(config);
  for await (const line of createInterface({ input: child.stdout })) {
    const req = JSON.parse(line);
    if (req.finished) { result = req; continue; }
    if (req.advance) {
      assert.equal(req.advance, boundaries.shift());
      clock = new Date(req.advance + 'T09:00:00Z').getTime();
      answer({ advanced: true });
      continue;
    }
    assert.ok(Object.hasOwn(credentials, req.as));
    assert.match(req.path, /^\/(me|company|numbering_series|invoices)(\/|\?|$)/);
    assert.ok(!req.path.includes('/xml'));
    assert.ok(['GET', 'POST', 'PATCH'].includes(req.method));
    if (req.method === 'PATCH') {
      assert.match(req.path, /^\/invoices\/inv_[0-9A-HJKMNP-TV-Z]{26}$/);
      assert.ok(['draft', 'credit'].includes(req.as));
      assert.equal(req.etag, '"1"');
      assert.deepEqual(Object.keys(req.body).sort(), ['client_reference_id', 'expected_total']);
      assert.match(req.body.client_reference_id, /^renew:0[356]$/);
      assert.equal(req.body.expected_total, '122.00');
      assert.ok(!patches.has(req.path), 'Renewal PATCH was replayed');
      patches.set(req.path, req.body.client_reference_id);
    }
    if (req.method === 'POST' && !['/invoices/preview', '/invoices/validate'].includes(req.path)) {
      if (req.path.endsWith('/credit_note')) {
        assert.equal(req.as, 'credit');
        assert.match(req.etag, /^"[1-9][0-9]*"$/);
        assert.ok(!['customer', 'customer_details', 'related_document', 'origin_invoice', 'type', 'document_type', 'operation_regime']
          .some(k => Object.hasOwn(req.body, k)));
      }
      const key = req.path === '/invoices' ? 'create/' + req.body.client_reference_id : req.path;
      const seen = (writes.get(key) ?? 0) + 1;
      assert.equal(seen, 1, 'A remote write was attempted twice');
      writes.set(key, seen);
    }
    clock++;
    calls++;
    const response = await api.call({ method: req.method, url: '/v1' + req.path,
      remoteAddress: '10.75.' + (calls >> 8 & 255) + '.' + (calls & 255),
      headers: api.as(credentials[req.as], { 'openfatture-company': scope.company, 'openfatture-mode': 'test',
        'openfatture-version': '2026-12-01', ...(req.etag ? { 'if-match': req.etag } : {}) }),
      ...(req.body ? { payload: req.body } : {}) });
    const data = response.json();
    if (req.path === '/invoices/validate' && req.body.date.startsWith('2027')) {
      assert.equal(response.statusCode, 200);
      if (req.body.client_reference_id.startsWith('renew:')) {
        const key = req.body.client_reference_id;
        const history = renewals.get(key) ?? [];
        history.push(data.xsd_version);
        renewals.set(key, history);
      } else {
        schemas.push([req.body.date, data.xsd_version]);
      }
    }
    if (response.statusCode >= 400) {
      // Only fixed codes are logged, even on a regression.
      console.error('HTTP ' + response.statusCode + ' ' + data.code + ' ' + (data.errors?.[0]?.code ?? ''));
    }
    assert.equal(response.headers['openfatture-version'], '2026-12-01');
    answer({ status: response.statusCode, data, etag: response.headers.etag ?? null });
    while (jobs.length) { clock++; await worker.run(jobs.shift()); }
  }
  assert.equal((await exit)[0], 0);
  assert.ok(result?.finished);
  assert.deepEqual(schemas, [['2027-01-10', '1.2.3'], ['2027-01-11', '1.2.4']]);
  assert.deepEqual([...patches.values()].sort(), ['renew:03', 'renew:05', 'renew:06']);
  assert.equal(renewals.size, 4);
  for (const history of renewals.values()) {
    assert.equal(history[0], '1.2.3');
    assert.equal(history.at(-1), '1.2.4');
  }
  assert.equal(writes.size, 47);
  assert.equal(result.sent.length, 14);
  const records = (await api.call({ url: root + '?limit=100', headers })).json().data;
  assert.equal(new Set(records.map(row => row.client_reference_id)).size, records.length);
  for (const id of result.sent) {
    const attempts = await api.call({ url: root + '/' + id + '/transmissions', headers });
    assert.equal(attempts.json().data.length, 1);
  }
  console.log('PHP ' + result.runtime + ' passed. ' + result.cases + ' assertions, ' + calls +
    ' in-process API calls, ' + (writes.size + patches.size) + ' distinct writes and ' + result.sent.length + ' single-attempt sandbox invoices.');
} finally {
  clearTimeout(deadline);
  child.stdin.end();
  if (child.exitCode === null) child.kill();
  await api.app.close();
}

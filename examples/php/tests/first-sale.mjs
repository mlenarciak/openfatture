// Public PHP sample, real sandbox API over pipes. No Docker networking, production credentials or external bills.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryKV } from '@openfatture/storage';
import { MemoryArtifacts } from '../../../apps/api/src/artifacts.ts';
import { ProviderWorker } from '../../../apps/api/src/handlers/provider-worker.ts';
import { memoryWorkerArtifacts } from '../../../apps/api/src/provider-artifacts.ts';
import { JobStore } from '../../../apps/api/src/repo/index.ts';
import { harness, NOW } from '../../../apps/api/test/support/companies.ts';
import { run } from './runner.mjs';

let stamp = NOW.getTime();
const now = () => new Date(stamp);
const db = new MemoryKV({ clock: () => stamp });
const jobs = [];
let count = 0;
const artifacts = new MemoryArtifacts();
const worker = new ProviderWorker({ jobs: new JobStore(db, { clock: () => stamp }),
  now, artifacts: memoryWorkerArtifacts(artifacts), log: () => {} });
const api = harness(db, { now, worker: handle, artifacts, dispatchJob: key => { jobs.push(key); count++; } });
const firm = await api.create('dev', { display_name: 'Sandbox', sandbox_only: true, preset: 'srl' });
const grants = ['company:read', 'invoices:write', 'invoices:issue', 'invoices:send'];
const key = api.key({ company: firm.id, account: firm.account }, 'test', grants);
const { child, answer, exit } = run('first-sale');
const lines = createInterface({ input: child.stdout });
let result;
let requests = 0;
let dropped = false;
try {
  answer({ key, company: firm.id });
  for await (const line of lines) {
    const req = JSON.parse(line);
    if (req.complete) { result = req; break; }
    requests++;
    assert.equal(req.headers['openfatture-mode'], 'test');
    assert.equal(req.headers['openfatture-company'], firm.id);
    assert.equal(req.headers['openfatture-version'], '2026-12-01');
    if (req.path.endsWith('/send')) {
      assert.equal(req.headers['if-match'], '"1"');
      assert.match(req.headers['idempotency-key'], /-send$/);
    }
    if (req.path === '/v1/invoices') assert.match(req.headers['idempotency-key'], /-draft$/);
    const response = await api.call({ url: req.path, method: req.method, headers: api.as(key, req.headers),
      ...(req.data && { payload: req.data }) });
    while (jobs.length) { stamp++; await worker.run(jobs.shift()); }
    if (req.path.endsWith('/send') && !dropped) {
      assert.equal(response.statusCode, 200);
      dropped = true;
      answer({ error: 'lost response' });
    } else if (response.statusCode >= 400) {
      answer({ error: 'HTTP ' + response.statusCode });
    } else answer({ data: response.json() });
  }
  child.stdin.end();
  assert.equal((await exit)[0], 0);
  assert.ok(result?.complete && dropped);
  assert.equal(count, 3);
  const headers = api.as('dev', { 'openfatture-company': firm.id, 'openfatture-mode': 'test' });
  const invoices = (await api.call({ url: '/v1/invoices', headers })).json().data;
  assert.equal(invoices.length, 3);
  for (const invoice of invoices) {
    const attempts = (await api.call({ url: '/v1/invoices/' + invoice.id + '/transmissions', headers })).json();
    assert.equal(attempts.data.length, 1);
  }
  console.info('PHP ' + result.version + ' passed. ' + requests + ' requests, three outcomes and one attempt per invoice.');
} finally {
  lines.close();
  child.stdin.end();
  if (child.exitCode === null) child.kill();
  await api.app.close();
}

// Run the actual, downloadable CLI files. The only substitution is the origin of a disposable HTTPS listener.
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryKV, type Key } from '@openfatture/storage';
import { MemoryArtifacts } from '../src/artifacts.js';
import { ProviderWorker } from '../src/handlers/provider-worker.js';
import { memoryWorkerArtifacts } from '../src/provider-artifacts.js';
import { JobStore } from '../src/repo/index.js';
import { harness, NOW } from './support/companies.js';

const required = ['company:read', 'invoices:write', 'invoices:issue', 'invoices:send'];
const commands = { sh: ['bash'], mts: [process.execPath, '--experimental-strip-types'] };
for (const language of ['sh', 'mts'] as const) it(language + ' hosted sample only writes in a dedicated SRL sandbox and recovers a lost reply once', async () => {
  const local = mkdtempSync(join(tmpdir(), 'openfatture-starter-'));
  const cert = join(local, 'sample.crt');
  const key = join(local, 'sample.key');
  const script = join(local, 'first-sale.' + language);
  const store = new MemoryKV({ clock: () => NOW.getTime() });
  const artifacts = new MemoryArtifacts();
  const jobs: Key[] = [];
  let sent = 0;
  let clock = NOW.getTime();
  const now = () => new Date(clock);
  const worker = new ProviderWorker({ jobs: new JobStore(store, { clock: () => clock }), now,
    artifacts: memoryWorkerArtifacts(artifacts), log: () => {} });
  const api = harness(store, { now, worker: handle, artifacts, dispatchJob: item => { jobs.push(item); sent++; } });
  try {
    const company = await api.create('dev', { display_name: 'SRL demo', preset: 'srl', sandbox_only: true });
    const target = { company: company.id, account: company.account };
    const token = api.key(target, 'test', required);
    const ref = 'demo-test-001';
    const calls: { method: string; path: string; mode: string; company: string; retry?: string; version?: string }[] = [];
    let interrupt = true;
    let redirect = false;
    execFileSync('openssl', ['req', '-new', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
      '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    const server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, async (request, response) => {
      const url = request.url!;
      const method = request.method === 'POST' ? 'POST' : 'GET';
      const headers = request.headers as Record<string, string>;
      const chunks = [];
      for await (const part of request) chunks.push(part);
      const body = Buffer.concat(chunks).toString('utf8');
      calls.push({ method, path: url, mode: headers['openfatture-mode']!, company: headers['openfatture-company']!,
        ...(headers['idempotency-key'] && { retry: headers['idempotency-key'] }), ...(headers['if-match'] && { version: headers['if-match'] }) });
      if (redirect) {
        response.writeHead(307, { location: '/must-not-follow' });
        response.end();
        return;
      }
      const result = await api.call({ url, method, headers, ...(body && { payload: body }) });
      while (jobs.length) { clock++; await worker.run(jobs.shift()!); }
      if (url.endsWith('/send') && interrupt && result.statusCode === 200) {
        interrupt = false;
        response.destroy();
        return;
      }
      response.writeHead(result.statusCode, { 'content-type': 'application/json' });
      response.end(result.body);
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Expected loopback');
      const source = readFileSync(new URL('../../docs/public/examples/first-sale.' + language, import.meta.url), 'utf8');
      expect(source.match(/https:\/\//g)).toHaveLength(1);
      const data = source.replace('https://api.openfatture.com/v1', 'https://127.0.0.1:' + address.port + '/v1');
      expect(data).not.toContain('api.openfatture.com');
      writeFileSync(script, data);
      const run = async (credential: string, id = company.id, reference = ref, outcome = 'RC') => {
        const [bin, ...args] = commands[language];
        const output = await promisify(execFile)(bin!, [...args, script], { cwd: local, timeout: 15_000, env: {
          PATH: process.env.PATH, NODE_EXTRA_CA_CERTS: cert, CURL_CA_BUNDLE: cert,
          OPENFATTURE_API_KEY: credential, OF_COMPANY: id, OF_REFERENCE: reference, OF_OUTCOME: outcome,
        } });
        expect(output.stdout.includes(credential) || output.stderr.includes(credential)).toBe(false);
        return JSON.parse(output.stdout);
      };
      for (const invalid of ['of_live_' + 'a'.repeat(38), 'demo', token + '\nextra']) {
        await expect(run(invalid)).rejects.toThrow();
      }
      await expect(run(token, company.id, 'demo-;unsafe')).rejects.toThrow();
      await expect(run(token, company.id, ref, 'OTHER')).rejects.toThrow();
      expect(calls).toHaveLength(0);
      redirect = true;
      await expect(run(token)).rejects.toThrow();
      expect(calls.map(x => x.path)).toEqual(['/v1/me']);
      redirect = false;
      for (const bad of [api.key(target, 'test', []), api.key(target, 'test', [...required, 'company:write']), api.key(target, 'test', required, true)]) {
        await expect(run(bad)).rejects.toThrow();
      }
      const other = await api.create('ops');
      await expect(run(api.key({ company: other.id, account: other.account }, 'test', required), other.id)).rejects.toThrow();
      const different = await api.create('solo', { display_name: 'Solo', preset: 'forfettario_professional', sandbox_only: true });
      await expect(run(api.key({ company: different.id, account: different.account }, 'test', required), different.id)).rejects.toThrow();
      expect(calls.every(call => call.method === 'GET')).toBe(true);
      calls.length = 0;
      await expect(run(token)).rejects.toThrow();
      expect(interrupt).toBe(false);
      const invoice = await run(token);
      expect(invoice).toMatchObject({ reference: ref, number: '1', total: '122.00', livemode: false, status: 'delivered' });
      expect(await run(token)).toEqual(invoice);
      expect(sent).toBe(1);
      expect(calls.every(r => r.mode === 'test' && r.company === company.id)).toBe(true);
      expect(calls.filter(r => r.path.endsWith('/send'))).toMatchObject([{ retry: ref + '-send', version: '"1"' }]);
      expect(calls.filter(r => r.path === '/v1/invoices').every(r => r.retry === ref + '-draft')).toBe(true);
      const headers = api.as('dev', { 'openfatture-company': company.id, 'openfatture-mode': 'test' });
      const docs = (await api.call({ url: '/v1/invoices', headers })).json();
      expect(docs.data).toHaveLength(1);
      const tx = (await api.call({ url: '/v1/invoices/' + invoice.id + '/transmissions', headers })).json();
      expect(tx.data).toHaveLength(1);
      await expect(run(token, company.id, ref, 'MC')).rejects.toThrow();
      expect(sent).toBe(1);
      for (const [outcome, status] of [['MC', 'not_delivered'], ['NS', 'rejected']] as const) {
        const sample = await run(token, company.id, ref + '-' + outcome, outcome);
        expect(sample).toMatchObject({ outcome, status, livemode: false, total: '122.00' });
      }
      expect(sent).toBe(3);
    } finally { server.closeAllConnections(); server.close(); }
  } finally { await api.app.close(); rmSync(local, { force: true, recursive: true }); }
}, 45000);

import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { evidenceKey } from '../src/artifacts.js';
import failures from '../../docs/public/examples/sandbox-failures.json';
import { books } from './support/books.js';
import { examples } from './support/recovery.js';

const asset = (name: string) => fileURLToPath(new URL('../../docs/public/examples/event-recovery.' + name, import.meta.url));
const run = promisify(execFile);
const samples = async () => JSON.parse(await readFile(asset('json'), 'utf8')) as Awaited<ReturnType<typeof examples>>;

it('pins all five examples to the real simulated worker, the invoice version and the public feed', async () => {
  const simulated = await examples();
  expect(await samples()).toEqual(simulated);
  const related = simulated.cases[0]!.events.filter(e => ['invoice.submitted', 'sdi_notification.received', 'invoice.delivered'].includes(e.type));
  expect(related.length).toBe(3);
  expect(new Set(related.map(e => e.id)).size).toBe(3);
  expect(new Set(related.map(e => e.data.version)).size).toBe(1);
  expect(new Set(related.map(e => e.created)).size).toBe(1);
  expect(simulated.cases.find(row => row.name === 'late_receipt')!.arrivals.map(row => row.read.status)).toEqual([
    'submitted', 'delivered', 'delivered', 'delivered',
  ]);
});

it('recovers all unique events across both sources without moving a newer invoice backwards', async () => {
  const result = await run(process.execPath, [asset('mjs')], { env: {} });
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout)).toEqual([
    { name: 'out_of_order', status: 'delivered', fiscal_issuance: 'issued', attempt: 1, reads: 4, duplicates: 1, older_reads_ignored: 0 },
    { name: 'missing_webhook', status: 'not_delivered', fiscal_issuance: 'issued', attempt: 1, reads: 3, duplicates: 0, older_reads_ignored: 0 },
    { name: 'duplicate', status: 'rejected', fiscal_issuance: 'not_issued', attempt: 1, reads: 2, duplicates: 2, older_reads_ignored: 0 },
    { name: 'earlier_attempt', status: 'delivered', fiscal_issuance: 'issued', attempt: 2, reads: 3, duplicates: 1, older_reads_ignored: 1 },
    { name: 'late_receipt', status: 'delivered', fiscal_issuance: 'issued', attempt: 1, reads: 3, duplicates: 1, older_reads_ignored: 0 },
  ]);
});

it('refuses other companies, live events, stale reads, conflicting versions and missing rows without printing their data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'openfatture-recovery-'));
  try {
    const cli = join(dir, 'event-recovery.mjs');
    await copyFile(asset('mjs'), cli);
    type Entry = Awaited<ReturnType<typeof samples>>['cases'][number];
    const sabotage: Array<(row: Entry) => void> = [
      row => { row.events[0]!.company = 'private-other-tenant'; },
      row => { row.events[0]!.livemode = true; },
      row => { row.arrivals[0]!.read.version = 2; },
      row => { row.arrivals[1]!.read.status = 'private-other-state'; },
      row => { row.events.pop(); },
    ];
    for (const change of sabotage) {
      const fixture = await samples();
      change(fixture.cases[0]!);
      await writeFile(join(dir, 'event-recovery.json'), JSON.stringify(fixture));
      await expect(run(process.execPath, [cli], { env: {} })).rejects.toMatchObject({
        code: 1, stdout: '', stderr: 'Recovery example failed. Check the original synthetic fixture and the expected invoice reads.\n',
      });
    }
  } finally { await rm(dir, { force: true, recursive: true }); }
});

it('retains the four synthetic exceptions, refuses approval and creates no purchase', async () => {
  const t = await books();
  expect(failures.livemode).toBe(false);
  for (const { request, issue } of failures.incoming) {
    const response = await t.post('/v1/test_helpers/received_invoices', request);
    expect(response.statusCode).toBe(201);
    const { id, sha256 } = response.json();
    const url = '/v1/received_invoices/' + id;
    const file = (await t.get(url)).json();
    expect(file.issues).toContain(issue);
    expect(file.documents.every((row: { eligible: boolean }) => !row.eligible)).toBe(true);
    if (request.content_base64) expect((await t.get(url + '/files/original')).json().content_base64).toBe(request.content_base64);
    const approve = await t.post(url + '/reviews', {
      version: 0, sha256, action: 'approve', body_index: file.documents.length ? 1 : 0, expected_amount: '122.00',
    });
    expect(approve.statusCode).toBe(409);
  }
  expect((await t.get('/v1/purchases')).json().data).toEqual([]);
  expect(t.queue).toEqual([]);
});

it('matches both export problems to real API responses with local storage failures', async () => {
  const t = await books();
  const [create, download] = failures.export_problems;
  expect(create.method).toBe('POST');
  expect(download.method).toBe('GET');
  const body = { period: '2026-12' };
  vi.spyOn(t.artifacts, 'putEvidence').mockRejectedValueOnce(new Error('offline'));
  const failed = await t.post(create.path, body);
  expect(failed.statusCode).toBe(create.problem.status);
  expect(failed.json()).toMatchObject(create.problem);
  expect((await t.get(create.path)).json().data).toEqual([]);
  const header = (await t.post(create.path, body)).json();
  const url = download.path.replace('{id}', header.id);
  t.artifacts.evidence.delete(evidenceKey(header));
  const missing = await t.get(url);
  expect(missing.statusCode).toBe(download.problem.status);
  expect(missing.json()).toMatchObject(download.problem);
  expect((await t.post(create.path, body)).json()).toEqual(header);
  expect((await t.get(url)).statusCode).toBe(200);
});

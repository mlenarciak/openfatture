import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { books } from './support/books.js';

const asset = (name: string) => fileURLToPath(new URL('../../docs/public/examples/' + name, import.meta.url));
const parser = fileURLToPath(new URL('../../../packages/domain/src/statement-file.ts', import.meta.url));
async function exercise(use: (ctx: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'openfatture-statements-'));
  try { await use(await setup(dir)); }
  finally { await rm(dir, { force: true, recursive: true }); }
}

async function setup(dir: string) {
  const t = await books();
  const origin = await t.app.listen({ host: '127.0.0.1', port: 0 });
  const calls: string[] = [];
  t.app.server.on('request', request => { calls.push(request.method + ' ' + request.url); });
  await copyFile(parser, join(dir, 'statement-file.mts'));
  await copyFile(asset('statement-import.mts'), join(dir, 'statement-import.mts'));
  const text = await readFile(asset('statement-example.csv'), 'utf8');
  const file = join(dir, 'synthetic.csv');
  await writeFile(file, text);
  const grant = ['statements:write', 'collections:read', 'received_invoices:read', 'invoices:read'];
  const token = (scopes = grant) => t.key({ account: t.company.account, company: t.company.id }, 'test', scopes);
  const key = token();
  const run = async (confirmation?: string, override: Record<string, string> = {}) => {
    const args = ['--no-warnings', '--experimental-strip-types', 'statement-import.mts',
      confirmation ? 'import' : 'preview', 'main', 'synthetic.csv', ...(confirmation ? [confirmation] : [])];
    return promisify(execFile)(process.execPath, args, { cwd: dir, env: { OF_ORIGIN: origin, OF_MODE: 'test',
      OF_COMPANY: t.company.id, ...(confirmation && { OF_API_KEY: key }), ...override } });
  };
  const prepare = async () => JSON.parse((await run()).stdout);
  return { calls, text, file, run, prepare, key, token, grant, t };
}

it('runs the downloadable statement client offline and against a local API, verifying overlap, privacy and interruption recovery', async () => {
  await exercise(async ({ t, calls, text, file, run, prepare, key }) => {
    const first = await prepare();
    expect(first).toMatchObject({ company: t.company.id, livemode: false, account: 'main', rows: 3, credit: '74.00', debit: '40.50' });
    expect(JSON.stringify(first)).not.toContain('DEMO-');
    expect(calls).toEqual([]);
    const send = async (confirmation: string) => {
      const result = await run(confirmation);
      expect(result.stderr).toBe('');
      expect(result.stdout.includes(key)).toBe(false);
      expect(result.stdout).not.toContain('DEMO-');
      return result.stdout.trim().split('\n').map(line => JSON.parse(line));
    };
    const rows = await send(first.confirmation);
    expect(calls).toEqual(['GET /v1/me', ...Array(3).fill('POST /v1/statement_movements')]);
    expect(rows[3]).toEqual({ verified: 3, inserted: 3, existing: 0, prior_evidence: 0 });
    const retry = await send(first.confirmation);
    expect(retry[0].id).toBe(rows[0].id);
    expect(retry[3]).toEqual({ verified: 3, inserted: 0, existing: 3, prior_evidence: 0 });
    // First row new, second conflicts, third must never be attempted.
    await writeFile(file, text.replace('DEMO-0001', 'DEMO-0004').replace('20,00', '19,99').replace('DEMO-0003', 'DEMO-0005'));
    const conflict = await prepare();
    await expect(run(conflict.confirmation)).rejects.toMatchObject({ stderr: expect.stringMatching(/line 3.*\n.*409/) });
    expect((await t.get('/v1/statement_movements')).json().data).toHaveLength(4);
    await writeFile(file, text.replace('DEMO-0001', 'DEMO-0004').replace('DEMO-0003', 'DEMO-0005'));
    const resolved = await prepare();
    expect((await send(resolved.confirmation))[3]).toEqual({ verified: 3, inserted: 1, existing: 2, prior_evidence: 2 });
    expect((await t.get('/v1/statement_movements')).json().data).toHaveLength(5);
    expect(t.queue).toHaveLength(0);
  });
});

it('blocks incomplete reviews, changed files, wrong targets and under-scoped credentials before posting', async () => {
  await exercise(async ({ calls, text, file, run, prepare, token, grant }) => {
    const { confirmation } = await prepare();
    await expect(run('a'.repeat(64))).rejects.toMatchObject({ stderr: expect.stringContaining('Review') });
    await expect(run(confirmation, { OF_MODE: 'live' })).rejects.toMatchObject({ stderr: expect.stringContaining('Review') });
    await expect(run(confirmation, { OF_COMPANY: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB' })).rejects.toMatchObject({ stderr: expect.stringContaining('Review') });
    await expect(run(confirmation, { OF_ORIGIN: 'https://example.invalid' })).rejects.toMatchObject({ stderr: expect.stringContaining('origin') });
    await writeFile(file, text.replaceAll('\n', '\r\n'));
    await expect(run(confirmation)).rejects.toMatchObject({ stderr: expect.stringContaining('Review') });
    await writeFile(file, text.replace('DEMO-0003', 'DEMO-0002'));
    await expect(run(confirmation)).rejects.toMatchObject({ stderr: 'Invalid statement input (duplicate) on line 4\n' });
    expect(calls).toEqual([]);
    await writeFile(file, text);
    await expect(run(confirmation, { OF_API_KEY: token(grant.slice(1)) })).rejects.toMatchObject({ stderr: expect.stringContaining('permissions') });
    expect(calls).toEqual(['GET /v1/me']);
  });
});

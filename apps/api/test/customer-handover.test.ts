import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { books, payment, purchasePath } from './support/books.js';

const scopes = ['collections:read', 'received_invoices:read', 'invoices:read', 'exports:read'];
const script = fileURLToPath(new URL('../../docs/public/examples/handover.mjs', import.meta.url));
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
async function exercise(use: (test: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const parent = await mkdtemp(join(tmpdir(), 'openfatture-evidence-'));
  try { await use(await fixture(parent)); }
  finally { await rm(parent, { recursive: true, force: true }); }
}
async function fixture(parent: string) {
  const t = await books();
  const calls: string[] = [];
  t.app.server.on('request', req => { calls.push(req.method + ' ' + req.url); });
  const dir = join(parent, 'customer');
  const origin = await t.app.listen({ host: '127.0.0.1', port: 0 });
  const key = t.key({ company: t.company.id, account: t.company.account }, 'test', scopes);
  const env = { OF_COMPANY: t.company.id, OF_API_KEY: key, OF_MODE: 'test', OF_ORIGIN: origin };
  const publish = async () => {
    const frozen = await t.post('/v1/period_exports', { period: '2026-12' });
    expect(frozen.statusCode, frozen.body).toBe(201);
    calls.splice(0);
    return frozen.json() as { sha256: string; id: string };
  };
  async function run(args: string[], code = 0, setup: Record<string, string> = {}) {
    const result = await promisify(execFile)(process.execPath, [script, ...args], { env: setup })
      .then(data => ({ ...data, code: 0 }), (err: { code: number; stdout: string; stderr: string }) => err);
    expect(result.code, result.stdout + result.stderr).toBe(code);
    for (const secret of [key, 'Bearer ', origin, 'example.xml', 'cmp_', 'rin_', 'inv_', 'pex_', 'X-Amz-']) {
      expect(result.stdout + result.stderr).not.toContain(secret);
    }
    if (code === 1) {
      expect(result.stdout).toBe('');
      expect(result.stderr.length).toBeGreaterThan(0);
      return;
    }
    expect(result.stderr).toBe('');
    return JSON.parse(result.stdout);
  }
  return { ...t, dir, calls, env, run, publish };
}

it('collects an approved purchase and its metadata with GETs only, then verifies a private restore with no credentials', async () => {
  await exercise(async t => {
    const purchase = await t.incoming('17401');
    const token = (await t.balance(purchase.id)).balance_token;
    const paid = await t.post(purchasePath + '/' + purchase.id + '/payments', payment('recorded', '122.00', token));
    expect(paid.statusCode, paid.body).toBe(201);
    const { id, sha256 } = await t.publish();
    const args = ['collect', t.dir, id, sha256];
    const report = await t.run(args, 0, t.env);
    expect(report).toMatchObject({ status: 'matched', verified_references: 2, distinct_files: 2, exceptions: 0,
      report_sha256: sha256, gaps: {}, preservation_verified: false });
    expect(t.calls).toEqual(['GET /v1/me', 'GET /v1/period_exports/' + id,
      ...['original', 'metadata'].map(part => 'GET /v1/received_invoices/' + purchase.received_invoice + '/files/' + part)]);
    const manifest = join(t.dir, 'manifest.json');
    const files = join(t.dir, 'files');
    expect(report.manifest_sha256).toBe(sha(await readFile(manifest)));
    const verify = ['verify', t.dir, sha256, report.manifest_sha256];
    expect(await t.run(verify)).toEqual(report);
    expect(t.calls).toHaveLength(4);
    for (const path of [t.dir, files]) expect((await stat(path)).mode & 0o777).toBe(0o700);
    for (const path of [manifest, join(t.dir, 'report.json'), ...(await readdir(files)).map(name => join(files, name))]) {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
    await t.run(args, 1, t.env);
    expect(await t.run(verify)).toEqual(report);
    await t.run(['verify', t.dir, 'a'.repeat(64), report.manifest_sha256], 1);
    const original = join(files, (await readdir(files))[0]!);
    await chmod(original, 0o644);
    await t.run(verify, 1);
    await chmod(original, 0o600);
    await writeFile(join(files, 'unexpected.xml'), 'extra');
    await t.run(verify, 1);
    await rm(join(files, 'unexpected.xml'));
    const bytes = await readFile(original);
    await writeFile(original, 'tampered');
    await t.run(verify, 1);
    await rm(original);
    await t.run(verify, 1);
    await symlink(manifest, original);
    await t.run(verify, 1);
    await rm(original);
    await writeFile(original, bytes, { mode: 0o600 });
    const data = JSON.parse(await readFile(manifest, 'utf8'));
    data.items.pop();
    await writeFile(manifest, JSON.stringify(data), { mode: 0o600 });
    await t.run(verify, 1);
    await t.run(['verify', t.dir, sha256, sha(await readFile(manifest))], 1);
    expect(t.queue).toHaveLength(0);
  });
}, 15000);

it('flags missing MT, unresolved reviews and simulations without fetching a working sales XML', async () => {
  await exercise(async t => {
    await t.issue();
    const received = await t.incoming('17402', 'missing', false);
    const { id, sha256 } = await t.publish();
    const report = await t.run(['collect', t.dir, id, sha256], 2, t.env);
    expect(report).toMatchObject({ status: 'needs_review', verified_references: 1, distinct_files: 1,
      gaps: { missing_metadata: 1, sandbox_attempt: 1 } });
    expect(report.exceptions).toBeGreaterThan(0);
    expect(t.calls).toEqual(['GET /v1/me', 'GET /v1/period_exports/' + id, 'GET /v1/received_invoices/' + received.id + '/files/original']);
    expect(await t.run(['verify', t.dir, sha256, report.manifest_sha256], 2)).toEqual(report);
  });
});

it('refuses other companies, modes, non-customer keys and changed reports before requesting an original', async () => {
  await exercise(async t => {
    await t.incoming('17403');
    const { id, sha256 } = await t.publish();
    const args = ['collect', t.dir, id, sha256];
    const owner = { company: t.company.id, account: t.company.account };
    for (const override of [{ OF_COMPANY: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB' }, { OF_MODE: 'live' },
      { OF_API_KEY: t.key(owner, 'test', scopes, true) }, { OF_API_KEY: t.key(owner, 'test', null) },
      { OF_API_KEY: t.key(owner, 'test', [...scopes, 'invoices:issue']) },
      { OF_API_KEY: t.key(owner, 'test', scopes.slice(1)) }, { OF_ORIGIN: t.env.OF_ORIGIN + '/v1' }]) {
      await t.run(args, 1, { ...t.env, ...override });
    }
    expect(t.calls.every(path => path === 'GET /v1/me')).toBe(true);
    await t.run(['collect', t.dir, id, 'f'.repeat(64)], 1, t.env);
    expect(t.calls.at(-1)).toBe('GET /v1/period_exports/' + id);
    await expect(stat(t.dir)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

it('keeps accounting exceptions visible when every file was verified', async () => {
  await exercise(async t => {
    await t.incoming('17404');
    const { id, sha256 } = await t.publish();
    const report = await t.run(['collect', t.dir, id, sha256], 2, t.env);
    expect(report).toMatchObject({ status: 'needs_review', verified_references: 2, gaps: {}, exceptions: 1 });
    const data = JSON.parse(await readFile(join(t.dir, 'report.json'), 'utf8'));
    expect(data.report.exceptions).toMatchObject([{ code: 'missing_due_date' }]);
    expect(await t.run(['verify', t.dir, sha256, report.manifest_sha256], 2)).toEqual(report);
  });
});

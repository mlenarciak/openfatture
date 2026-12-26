import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { presignGet } from '../../src/artifacts.js';
import type { harness } from './companies.js';

const scopes = ['exports:read', 'received_invoices:read', 'collections:read', 'invoices:read'];
const api = 'https://api.openfatture.com';
const bucket = 'test-handover-example';
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
type Scenario = 'ok' | 'changed' | 'unavailable' | 'denied' | 'other_owner' | 'other_origin' | 'installation';

/** Both destinations are in memory, fed by the real Fastify endpoints and synthetic SdICoop envelopes. */
export async function collectEvidence(t: Pick<ReturnType<typeof harness>, 'call' | 'key'>,
  scope: { company: string; account: string }, files: Buffer[], scenario: Scenario = 'ok') {
  const key = t.key({ company: scope.company, account: scope.account }, 'live', scopes);
  const authorization = 'Bearer ' + key;
  const snapshot = await t.call({ method: 'POST', url: '/v1/period_exports', headers: { authorization }, payload: { period: '2026-12' } });
  expect([200, 201], snapshot.body).toContain(snapshot.statusCode);
  const { id, sha256 } = snapshot.json();
  const { collect, verify } = await import(new URL('../../../docs/public/examples/handover.mjs', import.meta.url).href);
  const env = { OF_COMPANY: scope.company, OF_API_KEY: key, OF_MODE: 'live', OF_ORIGIN: api };
  const parent = await mkdtemp(join(tmpdir(), 'openfatture-direct-'));
  const dir = join(parent, 'customer');
  const storage: string[] = [];
  const paths: string[] = [];
  async function request(target: string, init: RequestInit) {
    const url = new URL(target);
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit' });
    if (url.origin === api) {
      expect(new Headers(init.headers).get('authorization')).toBe(authorization);
      paths.push(url.pathname);
      expect(url.pathname).not.toMatch(/^\/v1\/invoices\/[^/]+\/xml/);
      if (scenario === 'denied' && url.pathname.endsWith('/receipt')) return new Response(null, { status: 403 });
      if (scenario === 'unavailable' && url.pathname.endsWith('/receipt')) return new Response(null, { status: 410 });
      const result = await t.call({ method: 'GET', url: url.pathname, headers: { authorization } });
      expect(result.statusCode, result.body).toBe(200);
      const data = result.json();
      if (data.object === 'me' && scenario === 'installation') data.credential.installation = 'ins_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
      if (data.object === 'artifact_link') {
        const path = new URL(data.url).pathname.slice(1);
        const object = scenario === 'other_owner' ? path.replace(scope.company, 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB') : path;
        data.url = presignGet({ bucket, key: object, region: 'eu-south-1', credentials: {
          accessKeyId: 'SIMULATED', secretAccessKey: 'example-only',
        }, now: new Date(), expiresIn: 300, ...(scenario === 'other_origin' && { host: 'example.invalid' }) });
      }
      return Response.json(data);
    }
    expect(new Headers(init.headers).get('authorization')).toBeNull();
    expect(url.hostname).toBe(bucket + '.s3.eu-south-1.amazonaws.com');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    const original = files.find(bytes => url.pathname.endsWith('/' + hash(bytes) + '.xml'))!;
    expect(original).toBeDefined();
    storage.push(url.pathname);
    return new Response(scenario === 'changed' ? 'corrupt' : new Uint8Array(original));
  }
  try {
    const run = collect(dir, id, sha256, env, request);
    if (scenario !== 'ok' && scenario !== 'unavailable') {
      const expected = scenario === 'denied' ? 'status 403' : scenario === 'changed' ? 'differ from' :
        scenario === 'installation' ? 'customer-controlled' : 'Unexpected archive reference';
      await expect(run).rejects.toThrow(expected);
      await expect(stat(join(dir, 'manifest.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      if (scenario === 'installation') expect(paths).toEqual(['/v1/me']);
      if (['other_origin', 'other_owner', 'installation'].includes(scenario)) expect(storage).toHaveLength(0);
      return;
    }
    const result = await run;
    expect(await verify(dir, sha256, result.manifest_sha256)).toEqual(result);
    for (const file of ['manifest.json', 'report.json']) {
      const body = await readFile(join(dir, file), 'utf8');
      expect(body).not.toContain(key);
      expect(body).not.toMatch(/X-Amz-|example\.invalid|amazonaws\.com/);
    }
    expect(result).toMatchObject({ livemode: true, preservation_verified: false });
    if (scenario === 'unavailable') {
      expect(result).toMatchObject({ status: 'needs_review', verified_references: 1, gaps: { unavailable: 1 } });
    } else {
      expect(result).toMatchObject({ verified_references: files.length, distinct_files: files.length, gaps: {} });
      for (const bytes of files) expect(await readFile(join(dir, 'files', hash(bytes) + '.bin'))).toEqual(bytes);
    }
    return { result, storage, paths };
  } finally { await rm(parent, { recursive: true, force: true }); }
}

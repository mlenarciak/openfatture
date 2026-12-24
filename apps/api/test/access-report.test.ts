import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryKV, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { accountScope, membershipItems, tenantScope } from '../src/repo/index.js';
import { accessReport } from '../src/v1/access-report-schema.js';
import { canonical } from '../src/v1/canonical.js';
import { sha256 } from '../src/v1/invoice-files.js';
import { harness, NOW, pathF } from './support/companies.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
const apps: FastifyInstance[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(apps.splice(0).map(app => app.close())); });
const customer = { mode: 'test', name: 'Private label', scopes: ['customers:read'], expires_at: null };
const hook = { url: 'https://hooks.example.com/revenue', enabled_events: ['invoice.created'] };
const manager = { kind: 'management', name: 'Private manager', scopes: ['members:invite', 'keys:create', 'members:read'],
  grantable_scopes: ['customers:read'], grantable_modes: ['test'], expires_at: null };

async function setup(dynamo = false, sandbox = false) {
  let ms = NOW.getTime();
  const clock = () => ms;
  const store: KeyValueStore = dynamo ? new DynamoKV({ table: ledger!.table, client: ledger!.client, clock }) : new MemoryKV({ clock });
  const h = harness(store, { now: () => new Date(ms), webhooks: {
    resolve: async () => ['93.184.216.34'], vault: { seal: async () => 'private-ciphertext', open: async () => { throw new Error('must never decrypt'); } },
  } });
  apps.push(h.app);
  const c = await h.create('anna', sandbox ? { sandbox_only: true, preset: 'srl' } : pathF());
  const base = '/v1/companies/' + c.id;
  const url = base + '/access_report';
  const company = { 'openfatture-company': c.id };
  const get = (as = 'anna', headers = {}) => h.call({ url, headers: h.as(as, headers) });
  const report = async (as?: string, headers?: Record<string, string>) => {
    const result = await get(as, headers);
    expect(result.statusCode, result.statusCode === 200 ? '' : result.body).toBe(200);
    expect(result.headers['cache-control']).toContain('no-store');
    const data = accessReport.parse(result.json());
    const { sha256: digest, ...body } = data;
    expect(digest).toBe(sha256(canonical(body)));
    expect(result.body).not.toMatch(/@|example\.com|private|digest|last4|ciphertext|https:|grant_hash|policy_hash|of_(test|live|manage)_/i);
    return data;
  };
  const send = (path: string, payload: object, as = 'anna', headers = {}) =>
    h.call({ method: 'POST', url: path, headers: h.as(as, { ...company, ...headers }), payload });
  const create = async (path: string, payload: object, as = 'anna', headers = {}) => {
    const result = await send(path, payload, as, headers);
    expect(result.statusCode, result.statusCode === 201 ? '' : result.body).toBe(201);
    return result.json();
  };
  const issue = async (input: object = customer, as = 'anna', owner = 'company') =>
    await create('/v1/api_keys?owner=' + owner, input, as) as { key: { id: string }; secret: string };
  const revoke = (path: string) => h.call({ url: path, method: 'DELETE', headers: h.as('anna', { ...company, 'if-match': '"1"' }) });
  return { ...h, another: h.create, c, base, url, get, report, send, create, issue, revoke, advance: (seconds: number) => { ms += seconds * 1000; } };
}

for (const dynamo of endpoint ? [false, true] : [false]) describe(dynamo ? 'access audit on DynamoDB Local' : 'access audit in memory', () => {
  it('distinguishes surviving credentials from role-bound hooks and invitations. Account metadata requires independent rights', async () => {
    const t = await setup(dynamo);
    await t.join(t.c, 'admin', 'admin');
    const account = await t.issue(customer, 'anna', 'account');
    const departed = await t.issue(customer, 'admin');
    const live = await t.issue({ ...customer, mode: 'live' });
    const callback = await t.create('/v1/webhook_endpoints', hook, 'admin', { 'openfatture-mode': 'live' });
    await t.create(t.base + '/invitations', { email: 'next@example.invalid', role: 'viewer' }, 'admin');
    const limited = await t.report('admin');
    expect(limited.coverage).toEqual({ modes: ['test', 'live'], account_keys: 'not_authorized' });
    expect(limited.keys.map(key => key.id).sort()).toEqual([departed.key.id, live.key.id].sort());
    expect(JSON.stringify(limited)).not.toContain(account.key.id);
    expect(limited.webhooks[0]).toMatchObject({ id: callback.id, mode: 'live', grant_active: true, owner: { type: 'user', id: 'admin' } });
    expect(limited.invitations[0]?.grant_active).toBe(true);
    const testOnly = await t.report('anna', { 'openfatture-mode': 'test' });
    expect(testOnly.coverage).toEqual({ modes: ['test'], account_keys: 'included' });
    expect(testOnly.keys.map(key => key.id).sort()).toEqual([departed.key.id, account.key.id].sort());
    expect(testOnly.webhooks).toHaveLength(0);
    expect((await t.revoke(t.base + '/members/admin')).statusCode).toBe(204);
    const removed = await t.report();
    expect(removed.people.map(row => row.subject)).not.toContain('admin');
    expect(removed.keys.find(key => key.id === departed.key.id)).toMatchObject({ status: 'active', created_by: { type: 'user', id: 'admin' } });
    expect(removed.webhooks[0]).toMatchObject({ status: 'enabled', grant_active: false });
    expect(removed.invitations[0]).toMatchObject({ grantor: { type: 'user', id: 'admin' }, grant_active: false });
    expect((await t.get('admin')).statusCode).toBe(404);
  });

  it('shows delegation through key and app boundaries before and after each revocation', async () => {
    const t = await setup(dynamo);
    const auth = await t.issue(manager);
    const child = await t.issue(customer, auth.secret);
    await t.create(t.base + '/invitations', { email: 'join@example.invalid', role: 'member', scopes: ['customers:read'] }, auth.secret);
    const test = { 'openfatture-mode': 'test' };
    const scopes = ['webhooks:write', 'invoices:read'];
    const app = await t.create('/v1/app_installations', { name: 'Private app', publisher: 'Private partner', reference: 'private',
      scopes, expires_at: null }, 'anna', test);
    const appKey = await t.issue({ ...customer, scopes, installation: app.id });
    await t.create('/v1/webhook_endpoints', hook, appKey.secret);
    const before = await t.report();
    expect(before.keys.find(key => key.id === child.key.id)).toMatchObject({ parent_key: auth.key.id, status: 'active' });
    expect(before.invitations[0]).toMatchObject({ grantor: { type: 'api_key', id: auth.key.id }, grant_active: true });
    expect(before.installations[0]).toMatchObject({ id: app.id, status: 'active' });
    expect(before.webhooks[0]).toMatchObject({ installation: app.id, grant_active: true, owner: { type: 'api_key', id: appKey.key.id } });
    expect((await t.get(auth.secret)).statusCode).toBe(403);
    expect((await t.get(child.secret)).statusCode).toBe(403);
    expect((await t.revoke('/v1/api_keys/' + auth.key.id)).statusCode).toBe(204);
    const revokeApp = await t.call({ url: '/v1/app_installations/' + app.id, method: 'DELETE', headers: t.as('anna', { ...test, 'openfatture-company': t.c.id }) });
    expect(revokeApp.statusCode).toBe(204);
    const after = await t.report();
    expect(after.keys.find(key => key.id === auth.key.id)?.status).toBe('revoked');
    for (const id of [child.key.id, appKey.key.id]) expect(after.keys.find(key => key.id === id)?.status).toBe('disabled');
    expect(after.invitations[0]?.grant_active).toBe(false);
    expect(after.installations[0]?.status).toBe('revoked');
    expect(after.webhooks[0]?.grant_active).toBe(false);
    expect(after.sha256).not.toBe(before.sha256);
  });
});

it('keeps expired direct access separate from inherited administration and omits lapsed invitations at the boundary', async () => {
  const t = await setup();
  const end = new Date(NOW.getTime() + 60000).toISOString();
  const input = { role: 'accountant', access_expires_at: end };
  const invited = await t.create(t.base + '/invitations', { email: 'advisor@example.invalid', ...input });
  await t.create(t.base + '/invitations', { email: 'omitted@example.invalid', ...input });
  expect((await t.call({ method: 'POST', url: '/v1/me/invitations/' + invited.invitation.id + '/accept', headers: t.as('advisor') })).statusCode).toBe(204);
  expect((await t.get('advisor')).statusCode).toBe(403);
  const scope = tenantScope({ account: t.c.account, company: t.c.id, mode: 'live' });
  const unit = t.repository.unitOfWork(scope, { type: 'user', subject: 'anna' }, { administer: 'account' });
  for (const row of membershipItems(accountScope(t.c.account), 'advisor', 'account_admin', NOW.toISOString())) unit.put(row);
  await unit.commit({ event: { type: 'company.updated', object: { object: 'company', id: t.c.id } },
    audit: { action: 'account.member.add', target: 'advisor' } });
  const key = await t.issue({ ...customer, expires_at: end });
  const before = await t.report('advisor');
  expect(before.people.find(row => row.subject === 'advisor')).toMatchObject({ company_status: 'active', account_role: 'account_admin' });
  expect(before.invitations).toHaveLength(1);
  t.advance(60);
  const after = await t.report('advisor');
  expect(after.people.find(row => row.subject === 'advisor')).toMatchObject({ company_status: 'expired', company_role: 'accountant', account_role: 'account_admin', access_expires_at: end });
  expect(after.invitations).toEqual([]);
  expect(after.keys.find(row => row.id === key.key.id)?.status).toBe('expired');
});

it('stays in one company and never opens a live mode partition for a sandbox', async () => {
  const t = await setup(false, true);
  const foreign = await t.another('other');
  const pages = vi.spyOn(t.repository, 'list');
  expect((await t.get('other')).statusCode).toBe(404);
  expect((await t.get('anna', { 'openfatture-company': foreign.id })).statusCode).toBe(403);
  expect((await t.get('anna', { 'openfatture-mode': 'live' })).statusCode).toBe(403);
  expect(pages).not.toHaveBeenCalled();
  expect((await t.report()).coverage.modes).toEqual(['test']);
  for (const [, request] of pages.mock.calls) {
    expect(request.consistent).toBe(true);
    expect(request.query.pk).not.toContain(foreign.id);
    expect(request.query.pk).not.toMatch(/live/i);
  }
});

it('reaches every direct grant across multiple strongly consistent pages and returns a stable checksum', async () => {
  const t = await setup();
  for (let i = 0; i < 104; i++) await t.join(t.c, 'staff-' + i, 'viewer');
  const first = await t.report();
  expect(first.people).toHaveLength(105);
  expect(new Set(first.people.map(person => person.subject)).size).toBe(105);
  expect(await t.report()).toEqual(first);
});

it.each(['addition', 'reviewer', 'expiry'])('fails closed on a concurrent %s', async change => {
  const t = await setup();
  await t.join(t.c, 'admin', 'admin');
  const end = new Date(NOW.getTime() + 60000).toISOString();
  await t.issue({ ...customer, expires_at: end });
  const read = t.repository.list.bind(t.repository);
  let mutated = false;
  vi.spyOn(t.repository, 'list').mockImplementation(async (codec, request) => {
    const page = await read(codec, request);
    if (!mutated && request.binding.filters['prefix'] === 'KEY#' && 'company' in request.binding.scope) {
      mutated = true;
      if (change === 'addition') await t.join(t.c, 'advisor', 'accountant');
      else if (change === 'reviewer') await t.revoke(t.base + '/members/admin');
    } else if (change === 'expiry' && mutated && request.binding.filters['prefix'] === 'KEY#') t.advance(60);
    return page;
  });
  const result = await t.get('admin');
  expect(mutated).toBe(true);
  expect(result.statusCode).toBe(change === 'reviewer' ? 404 : 409);
  expect(result.json()).not.toHaveProperty('people');
});

it('returns no partial data when the source limit is exceeded', async () => {
  const t = await setup();
  const read = t.repository.list.bind(t.repository);
  vi.spyOn(t.repository, 'list').mockImplementation(async (codec, request) => {
    const page = await read(codec, request);
    return request.binding.filters['prefix'] === 'MEMBER#' && 'company' in request.binding.scope
      ? { ...page, items: Array.from({ length: 5001 }, () => page.items[0]!) } : page;
  });
  const result = await t.get();
  expect(result.statusCode).toBe(422);
  expect(result.json().code).toBe('access_report_too_large');
  expect(result.json()).not.toHaveProperty('people');
});

it('refuses ambiguous key identities instead of attributing the key to one actor', async () => {
  const t = await setup();
  await t.issue();
  const read = t.repository.list.bind(t.repository);
  vi.spyOn(t.repository, 'list').mockImplementation(async (codec, request) => {
    const page = await read(codec, request);
    return request.binding.filters['prefix'] === 'KEY#' && 'company' in request.binding.scope
      ? { ...page, items: [...page.items, ...page.items] } : page;
  });
  const result = await t.get();
  expect(result.statusCode).toBe(409);
  expect(result.json().code).toBe('access_changed');
});

it('pins before and after reports offline and distinguishes one revoked app from independent authority', async () => {
  const t = await setup();
  const test = { 'openfatture-mode': 'test' };
  const scopes = ['webhooks:write', 'invoices:read'];
  const app = await t.create('/v1/app_installations', { name: 'Private app', publisher: 'Private partner', reference: 'first',
    scopes, expires_at: null }, 'anna', test);
  const delegated = await t.issue({ ...customer, scopes, installation: app.id });
  await t.create('/v1/webhook_endpoints', hook, delegated.secret);
  const separate = await t.issue(customer);
  await t.join(t.c, 'admin', 'admin');
  const before = await t.report();
  const limitedBefore = await t.report('admin');
  t.advance(30);
  const active = await t.report();
  const revoke = await t.call({ url: '/v1/app_installations/' + app.id, method: 'DELETE', headers: t.as('anna', { ...test, 'openfatture-company': t.c.id }) });
  expect(revoke.statusCode).toBe(204);
  const after = await t.report();
  const limitedAfter = await t.report('admin');
  const path = fileURLToPath(new URL('../../docs/public/examples/handover.mjs', import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), 'openfatture-disconnect-'));
  async function check(first: typeof before, second: typeof after, code: number, pin = second.sha256) {
    const a = join(dir, 'before.json');
    const b = join(dir, 'after.json');
    await writeFile(a, JSON.stringify(first), { mode: 0o600 });
    await writeFile(b, JSON.stringify(second), { mode: 0o600 });
    const args = [path, 'check-access', app.id, a, first.sha256, b, pin];
    const res = await promisify(execFile)(process.execPath, args, { env: {} })
      .then(data => ({ ...data, code: 0 }), (err: { code: number; stdout: string; stderr: string }) => err);
    expect(res.code, res.stdout + res.stderr).toBe(code);
    for (const value of ['anna', 'admin', app.id, t.c.id, delegated.key.id, delegated.secret, separate.key.id]) {
      expect(res.stdout + res.stderr).not.toContain(value);
    }
    if (code === 1) { expect(res.stdout).toBe(''); return; }
    return JSON.parse(res.stdout);
  }
  function altered(changes: Partial<typeof before>) {
    const { sha256: _digest, ...body } = { ...after, ...changes };
    return { ...body, sha256: sha256(canonical(body)) };
  }
  try {
    expect(await check(before, after, 0)).toMatchObject({
      installation_sha256: sha256(app.id), status: 'matched', mode: 'test', installation_revoked: true,
      linked_keys: 1, linked_webhooks: 1, keys_to_check: 0, webhooks_to_check: 0,
      review_separately: { other_active_keys: 1, people: 2 },
    });
    expect(await check(before, active, 2)).toMatchObject({ installation_revoked: false, keys_to_check: 1, webhooks_to_check: 1 });
    expect(await check(before, altered({ keys: [] }), 2)).toMatchObject({ keys_to_check: 1 });
    expect(await check(before, altered({ webhooks: [] }), 2)).toMatchObject({ webhooks_to_check: 1 });
    expect(await check(before, altered({ webhooks: before.webhooks }), 2)).toMatchObject({ webhooks_to_check: 1 });
    expect(await check(limitedBefore, limitedAfter, 2)).toMatchObject({ account_keys_included: false });
    await check(before, after, 1, 'f'.repeat(64));
    await check(before, altered({ company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB' }), 1);
    await check(after, before, 1);
    await check(before, limitedAfter, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 15000);

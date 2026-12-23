import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryKV, type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { harness, NOW, pathF } from './support/companies.js';
import { generateApiKey, parseApiKey } from '../src/v1/api-key-format.js';
import { loggedUrl } from '../src/app.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const customer = {
  type: 'it_business', name: 'Cliente Sintetico S.r.l.', vat_number: createSyntheticIdentifiers(6234).partitaIva(),
  address: { street: 'Via degli Esempi', postal_code: '20100', city: 'Milano', province: 'MI' }, delivery: { recipient_code: 'RC00000' },
};
const issued = { name: 'Sync', mode: 'test', scopes: ['invoices:read'], expires_at: null };
const manager = { name: 'Provisioning', kind: 'management', scopes: ['keys:create', 'keys:read', 'keys:rotate', 'keys:revoke',
  'members:read', 'members:invite', 'members:write'], grantable_scopes: ['invoices:write', 'customers:read'], expires_at: null };
const inHours = (hours: number) => new Date(NOW.getTime() + hours * 3600000).toISOString();

async function setup(dynamo = false, sandbox = false) {
  let ms = NOW.getTime();
  const clock = () => ms;
  const store: KeyValueStore = dynamo ? new DynamoKV({ table: ledger!.table, client: ledger!.client, clock }) : new MemoryKV({ clock });
  const h = harness(store, { worker: handle, now: () => new Date(ms) });
  apps.push(h.app);
  const c = await h.create('anna', sandbox ? { sandbox_only: true, preset: 'srl' } : pathF());
  const company = { 'openfatture-company': c.id };
  const send = (who: string, method: 'POST' | 'GET' | 'DELETE' | 'PATCH', url: string, payload?: Record<string, unknown>, headers?: Record<string, string>) =>
    h.call({ headers: h.as(who, headers), method, url, ...(payload ? { payload } : {}) });
  const keys = '/v1/api_keys';
  const create = (body: Record<string, unknown> = issued, as = 'anna', extra = {}, account = false) =>
    send(as, 'POST', keys + (account ? '?owner=account' : ''), body, { ...company, ...extra });
  const issue = async (body: Record<string, unknown> = issued, as = 'anna', account = false) => {
    const result = await create(body, as, {}, account);
    expect(result.statusCode, result.statusCode === 201 ? '' : result.body).toBe(201);
    return result.json() as { key: { id: string; created_by: { id: string }; version: number; last4: string }; secret: string };
  };
  const use = (secret: string, path = '/v1/me') => send(secret, 'GET', path);
  const inspect = (id: string, as = 'anna') => send(as, 'GET', keys + '/' + id, undefined, company);
  const roll = (id: string, hours = 0, as = 'anna', extra = {}) => send(as, 'POST', keys + '/' + id + '/roll', { overlap_hours: hours }, { ...company, ...extra });
  const revoke = (id: string, as = 'anna', extra = {}) => send(as, 'DELETE', keys + '/' + id, undefined, { ...company, ...extra });
  return { ...h, store, c, company, send, keys, create, makeCompany: h.create, issue, use, inspect, roll, revoke,
    advance: (seconds: number) => { ms += seconds * 1000; } };
}

for (const backend of ['memory', 'dynamo'] as const) {
  describe.runIf(backend === 'memory' || !!endpoint)(`API key lifecycle on ${backend}`, () => {
    it('authenticates with Basic or Bearer, stores no secret, meters use, bounds overlap and revokes both versions', async () => {
      const t = await setup(backend === 'dynamo');
      const once = { 'idempotency-key': 'from-my-crm' };
      const res = await t.create(issued, 'anna', once);
      expect(res.statusCode, res.statusCode === 201 ? '' : res.body).toBe(201);
      const { key, secret } = res.json();
      expect([res.headers['cache-control'], res.headers.etag, res.headers.location]).toEqual(['no-store', '"1"', t.keys + '/' + key.id]);
      expect(key).toMatchObject({ name: 'Sync', status: 'active', last4: secret.slice(-4), created_by: { role: 'owner', id: 'anna' }, expires_at: null, last_used_at: null });
      expect(parseApiKey(secret)?.mode).toBe('test');
      expect((await t.create(issued, 'anna', once)).json().code).toBe('secret_already_issued');
      expect((await t.use(secret)).json().credential).toMatchObject({ id: key.id, scopes: issued.scopes, kind: 'operational', livemode: false });
      const basic = 'Basic ' + Buffer.from(secret + ':').toString('base64');
      expect((await t.call({ url: '/v1/invoices', headers: { authorization: basic } })).statusCode).toBe(200);
      t.advance(59);
      expect((await t.use(secret, '/v1/customers')).statusCode).toBe(403);
      const firstUse = (await t.inspect(key.id)).json();
      expect(firstUse.last_used_at).toBe(NOW.toISOString());
      t.advance(1);
      expect((await t.use(secret)).statusCode).toBe(200);
      const detail = await t.inspect(key.id);
      expect(detail.statusCode).toBe(200);
      expect(detail.json().last_used_at).toBe(new Date(NOW.getTime() + 60000).toISOString());
      const list = await t.send('anna', 'GET', t.keys, undefined, t.company);
      expect(list.json().data).toEqual([detail.json()]);
      for (const response of [detail, list]) {
        expect(response.body.includes(secret)).toBe(false);
        expect(response.body).not.toMatch(/secret|digest|policy_hash/);
      }
      if (t.store instanceof MemoryKV) {
        expect(JSON.stringify(t.store.snapshot()).includes(secret)).toBe(false);
        expect(t.store.snapshot().filter(item => item.action === 'api_key.created')).toHaveLength(1);
      }
      const rolled = await t.roll(key.id, 1, 'anna', { 'if-match': '"1"', 'idempotency-key': 'rotate' });
      expect(rolled.statusCode).toBe(200);
      expect(rolled.headers['cache-control']).toBe('no-store');
      const next = rolled.json().secret;
      expect((await t.roll(key.id, 1, 'anna', { 'idempotency-key': 'rotate' })).json().code).toBe('secret_already_issued');
      expect((await t.roll(key.id, 1, 'anna', { 'if-match': '"1"' })).statusCode).toBe(412);
      for (const token of [secret, next]) expect((await t.use(token)).statusCode).toBe(200);
      t.advance(3600);
      expect((await t.use(secret)).statusCode).toBe(401);
      const third = (await t.roll(key.id, 168)).json().secret;
      expect((await t.use(third)).statusCode).toBe(200);
      expect((await t.revoke(key.id, 'anna', { 'if-match': '"1"' })).statusCode).toBe(412);
      expect((await t.revoke(key.id)).statusCode).toBe(204);
      expect((await t.revoke(key.id)).statusCode).toBe(204);
      for (const token of [secret, next, third]) expect((await t.use(token)).statusCode).toBe(401);
      expect((await t.inspect(key.id)).json().status).toBe('revoked');
      expect((await t.roll(key.id)).json().code).toBe('api_key_inactive');
    }, 30_000);

    it('limits delegation, carries a grant through rotation, and disables children and pending invitations on revocation', async () => {
      const t = await setup(backend === 'dynamo');
      const { key, secret } = await t.issue({ ...manager, expires_at: inHours(72) });
      expect(parseApiKey(secret)?.mode).toBe('manage');
      expect((await t.use(secret)).json().credential).toMatchObject({ kind: 'management', grantable_modes: ['test'], grantable_scopes: manager.grantable_scopes });
      for (const path of ['/v1/invoices', '/v1/company', '/v1/companies', '/v1/me/invitations']) {
        expect((await t.use(secret, path)).statusCode, path).toBe(403);
      }
      expect((await t.send(secret, 'POST', '/v1/lookups/vat', {})).statusCode).toBe(403);
      expect((await t.send(secret, 'POST', '/v1/fatturapa/render', {})).statusCode).toBe(403);
      expect((await t.create(manager, secret)).statusCode).toBe(403);
      expect((await t.create(issued, secret)).statusCode).toBe(403);
      for (const extra of [{ expires_at: inHours(73) }, { scopes: ['invoices:issue'] }, { mode: 'live' }]) {
        expect((await t.create({ ...issued, expires_at: inHours(72), ...extra }, secret)).statusCode).toBe(403);
      }
      const child = await t.issue({ ...issued, expires_at: inHours(72) }, secret);
      expect((await t.use(child.secret, '/v1/invoices')).statusCode).toBe(200);
      expect((await t.inspect(child.key.id, secret)).json().parent_key).toBe(key.id);
      expect((await t.inspect(key.id, secret)).statusCode).toBe(404);
      const team = '/v1/companies/' + t.c.id;
      const invite = (who: string, role = 'member', scopes?: string[]) => t.send(secret, 'POST', team + '/invitations', {
        email: who + '@example.invalid', role, ...(scopes ? { scopes } : {}),
      });
      for (const role of ['admin', 'approver', 'viewer', 'accountant']) expect((await invite('bea', role)).statusCode).toBe(403);
      expect((await invite('bea', 'member', ['invoices:send'])).statusCode).toBe(403);
      const bea = await invite('bea', 'member', ['invoices:read']);
      expect(bea.statusCode, bea.body).toBe(201);
      const pending = await invite('carlo', 'member', ['customers:read']);
      const accept = (user: string, id: string) => t.send(user, 'POST', `/v1/me/invitations/${id}/accept`);
      const newParent = (await t.roll(key.id)).json().secret;
      expect((await t.use(secret)).statusCode).toBe(401);
      expect((await t.use(child.secret)).statusCode).toBe(200);
      expect((await accept('bea', bea.json().invitation.id)).statusCode).toBe(204);
      expect((await t.use(newParent, team + '/members')).statusCode).toBe(200);
      const edited = await t.send(newParent, 'PATCH', team + '/members/bea', { role: 'member', scopes: ['invoices:write'] });
      expect(edited.statusCode, edited.body).toBe(200);
      expect((await t.send(newParent, 'PATCH', team + '/members/bea', { role: 'admin' })).statusCode).toBe(403);
      expect((await t.send(newParent, 'DELETE', team + '/members/anna')).statusCode).toBe(403);
      expect((await t.revoke(key.id)).statusCode).toBe(204);
      expect((await t.use(newParent)).statusCode).toBe(401);
      expect((await t.use(child.secret)).statusCode).toBe(401);
      expect((await t.inspect(child.key.id)).json().status).toBe('disabled');
      expect((await t.roll(child.key.id)).statusCode).toBe(409);
      expect((await accept('carlo', pending.json().invitation.id)).statusCode).toBe(403);
      expect((await t.use('bea')).json().memberships.companies).toContainEqual(expect.objectContaining({ id: t.c.id, scopes: ['invoices:write'] }));
    }, 30_000);
  });
}

it('hands an RF19 invoice from CRM to drafting, issuing, sending and a read-only practice with independent credentials', async () => {
  const t = await setup();
  const key = async (...scopes: string[]) => (await t.issue({ ...issued, scopes })).secret;
  const book = await key('customers:write');
  const drafts = await key('invoices:write', 'customers:read');
  const issuer = await key('invoices:issue');
  const sender = await key('invoices:send');
  const reader = await key('invoices:read');
  const customerResponse = await t.send(book, 'POST', '/v1/customers', customer);
  expect(customerResponse.statusCode, customerResponse.body).toBe(201);
  expect((await t.use(book, '/v1/invoices')).statusCode).toBe(403);
  const draft = { customer: customerResponse.json().id, lines: [{ description: 'Consulenza', unit_price: '1000.00' }] };
  expect((await t.send(drafts, 'POST', '/v1/customers', customer)).statusCode).toBe(403);
  expect((await t.send(issuer, 'POST', '/v1/invoices', draft)).statusCode).toBe(403);
  const inlineOnly = await key('invoices:write');
  for (const suffix of ['', '/preview', '/validate']) {
    expect((await t.send(inlineOnly, 'POST', '/v1/invoices' + suffix, draft)).statusCode).toBe(403);
  }
  const made = await t.send(drafts, 'POST', '/v1/invoices', draft);
  expect(made.statusCode, made.body).toBe(201);
  const path = '/v1/invoices/' + made.json().id;
  expect((await t.send(drafts, 'POST', path + '/finalize')).statusCode).toBe(403);
  expect((await t.send(sender, 'POST', path + '/send', { finalize: true })).statusCode).toBe(403);
  expect((await t.use(reader, path)).json().status).toBe('draft');
  expect((await t.send(issuer, 'POST', path + '/finalize')).statusCode).toBe(200);
  expect((await t.send(issuer, 'POST', path + '/send')).statusCode).toBe(403);
  expect((await t.use(sender, path)).statusCode).toBe(403);
  const sent = await t.send(sender, 'POST', path + '/send');
  expect(sent.statusCode, sent.body).toBe(200);
  expect(sent.body).not.toContain(customer.name);
  expect((await t.use(reader, path)).json().status).toBe('submitting');
  expect((await t.use(reader, path + '/xml')).body).toContain('FatturaElettronica');
  expect((await t.use(reader, path + '/transmissions')).statusCode).toBe(200);
  expect((await t.send(reader, 'DELETE', path)).statusCode).toBe(403);
  const live = await t.issue({ ...issued, mode: 'live' });
  expect((await t.use(live.secret, path)).statusCode).toBe(404);
  expect((await t.send(reader, 'GET', path, undefined, { 'openfatture-mode': 'live' })).statusCode).toBe(400);
});

it('limits key administration to the correct company or account, across real companies and sandboxes', async () => {
  const t = await setup();
  const sibling = await t.makeCompany('anna', { sandbox_only: true, preset: 'srl' });
  const unrelated = await t.makeCompany('maria');
  await t.join(t.c, 'bea', 'admin');
  await t.join(t.c, 'carlo', 'member');
  for (const actor of ['carlo', 'maria']) expect((await t.create(issued, actor)).statusCode).toBe(actor === 'maria' ? 404 : 403);
  expect((await t.create(manager, 'bea')).statusCode).toBe(403);
  expect((await t.create(issued, 'bea', {}, true)).statusCode).toBe(403);
  expect((await t.create({ ...issued, mode: 'live' }, 'anna', { 'openfatture-company': sibling.id })).json().code).toBe('sandbox_only');
  const account = await t.issue({ ...issued, scopes: ['company:read', 'companies:read', 'companies:write'] }, 'anna', true);
  expect((await t.use(account.secret, '/v1/company')).json().code).toBe('company_required');
  expect((await t.use(account.secret, '/v1/companies')).json().data).toHaveLength(2);
  const select = (id: string) => t.send(account.secret, 'GET', '/v1/company', undefined, { 'openfatture-company': id });
  expect((await select(sibling.id)).statusCode).toBe(200);
  expect((await select(unrelated.id)).statusCode).toBe(404);
  expect((await t.send(account.secret, 'POST', '/v1/companies', { sandbox_only: true, preset: 'srl' })).statusCode).toBe(201);
  expect((await t.send(account.secret, 'POST', '/v1/companies', pathF())).statusCode).toBe(403);
  expect((await t.use(account.secret, t.keys)).statusCode).toBe(403);
  expect((await t.inspect(account.key.id)).statusCode).toBe(404);
  const owned = await t.send('anna', 'GET', t.keys + '?owner=account', undefined, t.company);
  expect(owned.json().data[0]).toMatchObject({ company: null, id: account.key.id, created_by: { role: 'account_owner' } });
  const ordinary = await t.issue(issued, 'bea');
  const mgmt = await t.issue(manager);
  for (const who of [ordinary.secret, 'carlo']) {
    expect((await t.inspect(ordinary.key.id, who)).statusCode).toBe(403);
    expect((await t.roll(ordinary.key.id, 0, who)).statusCode).toBe(403);
    expect((await t.revoke(ordinary.key.id, who)).statusCode).toBe(403);
  }
  expect((await t.roll(mgmt.key.id, 0, 'bea')).statusCode).toBe(403);
  expect((await t.revoke(mgmt.key.id, 'bea')).statusCode).toBe(403);
  expect((await t.roll(ordinary.key.id, 0, mgmt.secret)).statusCode).toBe(403);
  expect((await t.create(issued, mgmt.secret, { 'openfatture-company': sibling.id })).json().code).toBe('company_mismatch');
  expect((await t.send(mgmt.secret, 'GET', '/v1/companies/' + unrelated.id + '/members')).statusCode).toBe(404);
  expect((await t.send('anna', 'GET', t.keys + '/' + ordinary.key.id, undefined, { 'openfatture-company': sibling.id })).statusCode).toBe(404);
  expect((await t.send('anna', 'DELETE', '/v1/companies/' + t.c.id + '/members/bea')).statusCode).toBe(204);
  expect((await t.use(ordinary.secret)).statusCode).toBe(200);
  expect((await t.revoke(ordinary.key.id, mgmt.secret)).statusCode).toBe(204);
  expect((await t.use(ordinary.secret)).statusCode).toBe(401);
  expect((await t.send('anna', 'DELETE', t.keys + '/' + account.key.id + '?owner=account', undefined, t.company)).statusCode).toBe(204);
  expect((await t.use(account.secret)).statusCode).toBe(401);
});

it('enforces expiry at the boundary, limits overlap, and rejects invalid grants or expired rotations', async () => {
  const t = await setup(undefined, true);
  const { secret, key } = await t.issue({ ...issued, expires_at: '2026-12-07T12:00:00+01:00' });
  const next = await t.roll(key.id, 168);
  expect(next.json().key.previous_expires_at).toBe(inHours(1));
  expect((await t.roll(key.id, 169)).statusCode).toBe(422);
  t.advance(3599);
  for (const s of [secret, next.json().secret]) expect((await t.use(s)).statusCode).toBe(200);
  t.advance(1);
  for (const s of [secret, next.json().secret]) expect((await t.use(s)).statusCode).toBe(401);
  expect((await t.inspect(key.id)).json().status).toBe('expired');
  expect((await t.roll(key.id)).json().code).toBe('api_key_inactive');
  for (const invalid of [
    { ...issued, scopes: [] }, { ...issued, scopes: ['keys:create'] }, { ...issued, scopes: ['companies:write'] },
    { ...issued, scopes: ['invoices:read', 'invoices:read'] }, { ...issued, scopes: ['invoices:*'] }, { ...issued, name: secret },
    { ...issued, expires_at: inHours(1) }, { ...issued, agent: true, scopes: ['invoices:issue'] },
    { ...issued, grantable_scopes: ['invoices:write'] }, { ...manager, mode: 'test' }, { ...manager, grantable_scopes: [] },
    { ...manager, scopes: ['keys:read', 'invoices:read'] }, { ...manager, grantable_modes: [] },
    { name: 'Never assume no expiry', mode: 'test', scopes: ['company:read'] },
  ]) expect((await t.create(invalid)).statusCode).toBe(422);
  expect((await t.create({ ...manager, grantable_modes: ['live'] })).statusCode).toBe(403);
  const agent = await t.issue({ ...issued, agent: true, scopes: ['invoices:write'] });
  expect((await t.use(agent.secret)).json().credential.agent).toBe(true);
});

it('keeps management lists scoped and prevents read-only administration from changing keys or people', async () => {
  const t = await setup();
  const read = await t.issue({ kind: 'management', scopes: ['keys:read', 'members:read'], name: 'Review', expires_at: null });
  const { key } = await t.issue();
  await t.issue();
  const paged = await t.use(read.secret, t.keys + '?limit=1');
  expect(paged.json().data).toHaveLength(1);
  expect(paged.json().data[0].kind).toBe('operational');
  expect(paged.headers.link).toContain('owner=company');
  const more = await t.use(read.secret, t.keys + '?cursor=' + paged.json().next_cursor);
  expect(more.json().data).toHaveLength(1);
  expect(more.json().data[0].kind).toBe('operational');
  expect((await t.use(read.secret, t.keys + '?owner=account')).statusCode).toBe(403);
  expect((await t.send('anna', 'GET', t.keys)).statusCode).toBe(400);
  expect((await t.create(issued, read.secret)).statusCode).toBe(403);
  expect((await t.revoke(key.id, read.secret)).statusCode).toBe(403);
  expect((await t.roll(key.id, 0, read.secret)).statusCode).toBe(403);
  const team = '/v1/companies/' + t.c.id;
  expect((await t.use(read.secret, team + '/members')).statusCode).toBe(200);
  expect((await t.send(read.secret, 'POST', team + '/invitations', { email: 'giulia@example.invalid', role: 'viewer' })).statusCode).toBe(403);
  expect((await t.send(read.secret, 'GET', '/v1/me', undefined, { 'openfatture-mode': 'test' })).statusCode).toBe(400);
});

it('guards concurrent rotation, disallows leaking management tokens in URLs, and only caches misses', async () => {
  const t = await setup();
  const { key, secret } = await t.issue(manager);
  for (const token of [secret, secret.replace('of_manage_', 'o%2566_%256Danage%255f')]) {
    const url = '/v1/' + token;
    expect(loggedUrl(url)).toBe('/v1/of_***');
    const error = await t.call({ url });
    expect(error.json()).toMatchObject({ instance: '/v1/of_***', code: 'api_key_in_query' });
    expect(error.body).not.toContain(secret.slice(10));
  }
  expect((await t.call({ url: '/v1/me?q=' + secret })).json().code).toBe('api_key_in_query');
  const spy = vi.spyOn(t.repository, 'apiKeyLookup');
  const unknown = generateApiKey('manage');
  expect((await t.use(unknown.slice(0, -1))).statusCode).toBe(401);
  expect(spy).not.toHaveBeenCalled();
  for (let i = 0; i < 3; i++) expect((await t.use(unknown)).statusCode).toBe(401);
  expect(spy).toHaveBeenCalledTimes(1);
  t.advance(61);
  expect((await t.use(unknown)).statusCode).toBe(401);
  expect(spy).toHaveBeenCalledTimes(2);
  const raced = await Promise.all([t.roll(key.id, 0, 'anna', { 'if-match': '"1"' }), t.roll(key.id, 0, 'anna', { 'if-match': '"1"' })]);
  expect(raced.map(r => r.statusCode).sort()).toEqual([200, expect.toBeOneOf([409, 412])]);
  expect((await t.use(secret)).statusCode).toBe(401);
  const fresh = raced.find(response => response.statusCode === 200)!.json().secret;
  expect((await t.use(fresh)).statusCode).toBe(200);
  const child = await t.issue(issued, fresh);
  const rotated = await t.roll(child.key.id, 0, fresh);
  expect(rotated.statusCode).toBe(200);
  expect((await t.use(child.secret)).statusCode).toBe(401);
  expect((await t.use(rotated.json().secret)).statusCode).toBe(200);
});

it('shows only this company’s access events to human administrators, omitting addresses and key material', async () => {
  const t = await setup();
  const url = '/v1/companies/' + t.c.id;
  const key = await t.issue();
  await t.roll(key.key.id);
  await t.revoke(key.key.id);
  await t.issue(issued, 'anna', true);
  const mgmt = await t.issue(manager);
  const invite = await t.send(mgmt.secret, 'POST', url + '/invitations', { email: 'giulia@example.invalid', role: 'member', scopes: ['customers:read'] });
  expect(invite.statusCode).toBe(201);
  expect((await t.send('giulia', 'POST', '/v1/me/invitations/' + invite.json().invitation.id + '/accept')).statusCode).toBe(204);
  const path = url + '/access_events';
  for (const who of ['giulia', mgmt.secret]) expect((await t.use(who, path)).statusCode).toBe(403);
  const events = await t.use('anna', path);
  expect(events.statusCode).toBe(200);
  expect(events.json().data.map((event: { type: string }) => event.type)).toEqual([
    'member.joined', 'invitation.created', 'api_key.created', 'api_key.revoked', 'api_key.rolled', 'api_key.created',
  ]);
  expect(events.body).not.toMatch(/example\.invalid|digest|secret|of_manage_|of_test_|last4/);
  const page = await t.use('anna', path + '?limit=2');
  expect(page.json().has_more).toBe(true);
  expect((await t.use('anna', path + '?cursor=' + page.json().next_cursor)).json().data).toEqual(events.json().data.slice(2));
});

it('preserves human deadlines across management key rotation, ceiling checks and revocation', async () => {
  const t = await setup();
  const { secret, key } = await t.issue(manager);
  const base = '/v1/companies/' + t.c.id;
  const grant = { role: 'member', scopes: ['customers:read'], access_expires_at: inHours(2) };
  const invited = await t.send(secret, 'POST', base + '/invitations', { email: 'temp@example.invalid', ...grant });
  expect(invited.statusCode, invited.body).toBe(201);
  expect(invited.json().invitation).toMatchObject(grant);
  const rotated = (await t.roll(key.id)).json().secret;
  expect((await t.send('temp', 'POST', '/v1/me/invitations/' + invited.json().invitation.id + '/accept')).statusCode).toBe(204);
  const path = base + '/members/temp';
  const ifMatch = { 'if-match': '"1"' };
  expect((await t.send(rotated, 'PATCH', path, { ...grant, scopes: ['invoices:send'] }, ifMatch)).statusCode).toBe(403);
  const edited = await t.send(rotated, 'PATCH', path, { role: 'member', scopes: ['invoices:read'] });
  expect(edited.json()).toMatchObject({ version: 2, access_expires_at: grant.access_expires_at });
  expect((await t.revoke(key.id)).statusCode).toBe(204);
  expect((await t.use('temp')).json().memberships.companies).toHaveLength(1);
  t.advance(7200);
  expect((await t.use('temp')).json().memberships.companies).toEqual([]);
});

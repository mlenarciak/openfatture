import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DRAFT_SCOPES } from '@openfatture/domain/access';
import type { FastifyInstance } from 'fastify';
import { harness, NOW, pathF } from './support/companies.js';
import { invitationMailer } from '../src/v1/invitation-mail.js';
import type { SessionOptions } from '../src/v1/session.js';
import { tenantScope, UnitOfWorkConflict } from '../src/repo/index.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

async function setup(store?: KeyValueStore, options: Parameters<typeof harness>[1] = {}, sandbox = false) {
  const h = harness(store, options);
  apps.push(h.app);
  const c = await h.create('anna', sandbox ? { sandbox_only: true, preset: 'srl' } : pathF());
  const base = '/v1/companies/' + c.id;
  const send = (who: string, method: 'POST' | 'GET' | 'DELETE' | 'PATCH', url: string, payload?: Record<string, unknown>, headers?: Record<string, string>) =>
    h.call({ headers: h.as(who, headers), method, url, ...(payload ? { payload } : {}) });
  const invite = (who: string, role = 'member', extra = {}, by = 'anna') =>
    send(by, 'POST', base + '/invitations', { email: who + '@example.invalid', role, ...extra });
  const invited = async (who: string, role = 'member', extra = {}, by = 'anna') => {
    const response = await invite(who, role, extra, by);
    expect(response.statusCode, response.body).toBe(201);
    return response.json().invitation.id as string;
  };
  const decide = (who: string, id: string, choice = 'accept') => send(who, 'POST', `/v1/me/invitations/${id}/${choice}`);
  const change = (who: string, subject: string, grant?: Record<string, unknown>, version?: number) =>
    send(who, grant ? 'PATCH' : 'DELETE', base + '/members/' + subject, grant, version ? { 'if-match': `"${version}"` } : {});
  const me = async (who: string) => (await send(who, 'GET', '/v1/me')).json().memberships.companies;
  const inbox = (who: string) => send(who, 'GET', '/v1/me/invitations');
  const headers = { 'openfatture-company': c.id, 'openfatture-mode': 'test' };
  return { ...h, c, base, send, invite, invited, decide, change, me, inbox, headers };
}

for (const backend of ['memory', 'dynamo'] as const) {
  describe.runIf(backend === 'memory' || !!endpoint)(`team transactions on ${backend}`, () => {
    const start = () => setup(backend === 'memory' ? undefined : new DynamoKV({ table: ledger!.table, client: ledger!.client, clock: () => NOW.getTime() }));
    it('joins a second company, narrows permissions without a new token and removes both membership edges', async () => {
      const h = await start();
      const own = await h.create('bea');
      const id = await h.invited('bea', 'member', { email: '  Bea@Example.invalid ' });
      expect((await h.invite('bea')).json().code).toBe('invitation_pending');
      expect((await h.inbox('bea')).json().data).toEqual([expect.objectContaining({ invitation: expect.objectContaining({ id, email: 'bea@example.invalid', scopes: DRAFT_SCOPES }) })]);
      expect((await h.inbox('carlo')).json().data).toEqual([]);
      expect((await h.decide('carlo', id)).statusCode).toBe(404);
      const accepted = await h.decide('bea', id);
      expect(accepted.statusCode, accepted.body).toBe(204);
      expect((await h.decide('bea', id)).statusCode).toBe(404);
      expect(await h.me('bea')).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: own.id, role: 'owner' }), expect.objectContaining({ id: h.c.id, role: 'member', scopes: DRAFT_SCOPES }),
      ]));
      const members = await h.send('anna', 'GET', h.base + '/members?limit=1');
      expect(members.json().account_access).toEqual([{ subject: 'anna', role: 'account_owner' }]);
      expect(members.headers.link).toContain('rel="next"');
      const more = await h.send('anna', 'GET', h.base + '/members?cursor=' + members.json().next_cursor);
      expect(more.json().data).toEqual([expect.objectContaining({ subject: 'bea', email: 'bea@example.invalid', version: 1 })]);
      const get = (resource: string) => h.send('bea', 'GET', '/v1/' + resource, undefined, h.headers);
      expect((await get('invoices')).statusCode).toBe(200);
      const changed = await h.change('anna', 'bea', { role: 'member', scopes: ['customers:write'] }, 1);
      expect(changed.statusCode, changed.body).toBe(200);
      expect(changed.headers.etag).toBe('"2"');
      expect((await get('customers')).statusCode).toBe(200);
      for (const resource of ['invoices', 'company/profile', 'products']) expect((await get(resource)).statusCode).toBe(403);
      expect((await h.change('anna', 'bea', { role: 'accountant' }, 1)).statusCode).toBe(412);
      expect((await h.change('anna', 'bea', { role: 'accountant' }, 2)).json()).not.toHaveProperty('scopes');
      expect((await h.change('anna', 'bea', undefined, 2)).statusCode).toBe(412);
      expect((await h.change('anna', 'bea', undefined, 3)).statusCode).toBe(204);
      expect((await get('customers')).statusCode).toBe(404);
      expect(await h.me('bea')).toEqual([expect.objectContaining({ id: own.id, role: 'owner' })]);
    }, 30_000);

    it('handles a single winner on concurrent acceptance, declines and withdrawals, even after an ID is copied', async () => {
      const h = await start();
      const id = await h.invited('bea', 'accountant');
      const [a, b] = await Promise.all([h.decide('bea', id), h.decide('bea', id)]);
      expect([a.statusCode, b.statusCode].sort()).toEqual([204, expect.toBeOneOf([404, 409])]);
      expect((await h.inbox('bea')).json().data).toEqual([]);
      const repeated = await h.invited('bea', 'admin');
      expect((await h.decide('bea', repeated)).statusCode).toBe(409);
      expect(await h.me('bea')).toContainEqual(expect.objectContaining({ id: h.c.id, role: 'accountant' }));
      expect((await h.decide('bea', repeated, 'decline')).statusCode).toBe(204);
      const withdrawn = await h.invited('carlo', 'viewer');
      expect((await h.send('anna', 'GET', h.base + '/invitations')).json().data.map((v: { id: string }) => v.id)).toEqual([withdrawn]);
      expect((await h.send('anna', 'DELETE', h.base + '/invitations/' + withdrawn)).statusCode).toBe(204);
      expect((await h.decide('carlo', withdrawn)).statusCode).toBe(404);
      expect((await h.inbox('carlo')).json().data).toEqual([]);
    }, 30_000);
  });
}

it('refuses a replay with an edited grant, an empty cursor and a unit without company administration', async () => {
  const h = await setup();
  const id = await h.invited('bea');
  const scope = tenantScope({ account: h.c.account, company: h.c.id, mode: 'live' });
  const invitation = (await h.repository.team.invitation(scope, id))!;
  const forged = { ...invitation, scopes: ['invoices:send' as const] };
  const unit = () => h.repository.unitOfWork(scope, { type: 'user', subject: 'bea' }, { administer: 'company' });
  const command = { kind: 'accept' as const, email: invitation.email, invitation: forged };
  await expect(unit().commitTeam(command)).rejects.toBeInstanceOf(UnitOfWorkConflict);
  expect(await h.me('bea')).toEqual([]);
  expect((await h.send('anna', 'GET', h.base + '/members?cursor=')).json().code).toBe('invalid_cursor');
  expect(() => h.repository.unitOfWork(scope, { type: 'user', subject: 'bea' }).commitTeam(command)).toThrow('company unit');
  expect((await h.decide('bea', id)).statusCode).toBe(204);
  expect((await h.me('bea'))[0].scopes).toEqual(DRAFT_SCOPES);
});

it('blocks administrative escalation and checks the inviter again on acceptance', async () => {
  const h = await setup();
  await h.join(h.c, 'admin', 'admin');
  await h.join(h.c, 'low', 'viewer');
  const manager = await h.invited('boss', 'admin');
  expect((await h.invite('new', 'admin', {}, 'admin')).statusCode).toBe(403);
  expect((await h.change('admin', 'low', { role: 'admin' })).statusCode).toBe(403);
  expect((await h.change('admin', 'low', { role: 'owner' })).statusCode).toBe(403);
  expect((await h.change('admin', 'anna')).statusCode).toBe(403);
  expect((await h.change('anna', 'anna')).statusCode).toBe(403);
  expect((await h.send('admin', 'DELETE', h.base + '/invitations/' + manager)).statusCode).toBe(403);
  expect((await h.invite('boss2', 'owner')).statusCode).toBe(422);
  expect((await h.invite('carlo', 'viewer', { scopes: ['invoices:issue'] })).statusCode).toBe(422);
  expect((await h.invite('carlo', 'member', { scopes: ['company:write'] })).statusCode).toBe(422);
  expect((await h.invite('carlo', 'member', { scopes: [] })).statusCode).toBe(422);
  const pending = await h.invited('carlo', 'member', {}, 'admin');
  expect((await h.change('anna', 'admin', { role: 'viewer' })).statusCode).toBe(200);
  expect((await h.decide('carlo', pending)).statusCode).toBe(403);
  expect(await h.me('carlo')).toEqual([]);
  const own = await h.invited('anna');
  expect((await h.decide('anna', own)).statusCode).toBe(403);
  expect((await h.decide('anna', own, 'decline')).statusCode).toBe(204);
  expect((await h.inbox('unverified')).statusCode).toBe(403);
  const key = h.key({ account: h.c.account, company: h.c.id }, 'live');
  for (const who of ['low', key]) {
    expect((await h.send(who, 'GET', h.base + '/members')).statusCode).toBe(403);
    expect((await h.send(who, 'GET', h.base + '/invitations')).statusCode).toBe(403);
    expect((await h.invite('bea', 'viewer', {}, who)).statusCode).toBe(403);
    expect((await h.change(who, 'admin', { role: 'member' })).statusCode).toBe(403);
    expect((await h.change(who, 'admin')).statusCode).toBe(403);
  }
  expect((await h.inbox(key)).statusCode).toBe(403);
  expect((await h.decide(key, pending, 'decline')).statusCode).toBe(403);
  expect((await h.send('foreign', 'GET', h.base + '/members')).statusCode).toBe(404);
});

it('does not expose another company’s invite or let two co-owners demote each other at once', async () => {
  const h = await setup();
  const other = await h.create('anna');
  const id = await h.invited('bea', 'viewer');
  const foreign = await h.send('anna', 'DELETE', '/v1/companies/' + other.id + '/invitations/' + id);
  expect(foreign.statusCode).toBe(404);
  expect((await h.decide('bea', id)).statusCode).toBe(204);
  expect((await h.change('anna', 'bea', { role: 'owner' })).statusCode).toBe(200);
  await h.join(h.c, 'carlo', 'owner');
  const demotions = await Promise.all([h.change('bea', 'carlo', { role: 'viewer' }), h.change('carlo', 'bea', { role: 'viewer' })]);
  expect(demotions.map(response => response.statusCode).sort()).toEqual([200, 403]);
  expect((await h.send('bea', 'GET', '/v1/companies/' + other.id + '/members')).statusCode).toBe(404);
});

it('expires before storage cleanup, permits a new invitation, honours the daily cap and keeps the inbox when mail fails', async () => {
  let date = NOW;
  const mailer = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(undefined);
  const h = await setup(undefined, { now: () => date, sendInvitation: mailer }, true);
  const first = await h.invite('bea', 'viewer', { send_email: true });
  expect(first.json().delivery).toBe('unavailable');
  expect((await h.inbox('bea')).json().data).toHaveLength(1);
  expect((await h.invite('bea', 'viewer', { send_email: true })).statusCode).toBe(409);
  expect(mailer).toHaveBeenCalledTimes(1);
  const second = await h.invite('carlo', 'viewer', { send_email: true, locale: 'en' });
  expect(second.json().delivery).toBe('submitted');
  for (let i = 2; i < 20; i++) await h.invited('worker' + i);
  const extra = await h.invite('extra', 'member', { send_email: true });
  expect(extra.statusCode, extra.body).toBe(429);
  expect(extra.headers['retry-after']).toBe('50400');
  expect(mailer).toHaveBeenCalledTimes(2);
  date = new Date(NOW.getTime() + 7 * 86400_000);
  expect((await h.inbox('bea')).json().data).toEqual([]);
  const id = await h.invited('bea');
  expect((await h.decide('bea', first.json().invitation.id)).statusCode).toBe(404);
  expect((await h.decide('bea', id)).statusCode).toBe(204);
  const scope = tenantScope({ account: h.c.account, company: h.c.id, mode: 'test' });
  expect((await h.repository.companyMember(scope, 'bea'))?.role).toBe('member');
});

const session: SessionOptions = {
  domain: 'https://auth.example.invalid', origin: 'https://app.example.invalid', clientId: 'test',
  redirectUri: 'https://app.example.invalid/auth/callback', key: async () => Buffer.alloc(32, 1),
};
it('binds the Cognito mailbox to the authenticated subject and fails closed on outage or unverified mail', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({ sub: 'bea', email: 'bea@example.invalid', email_verified: 'true' }))
    .mockResolvedValueOnce(Response.json({ sub: 'anna', email: 'bea@example.invalid', email_verified: true }))
    .mockResolvedValueOnce(Response.json({ sub: 'bea', email: 'bea@example.invalid', email_verified: 'false' }))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({ sub: 'bea', email: 'BEA@example.invalid', email_verified: true }));
  const h = await setup(undefined, { session: { ...session, fetch: fetcher } });
  const id = await h.invited('bea');
  expect((await h.inbox('bea')).json().data[0].invitation.id).toBe(id);
  expect(String(fetcher.mock.calls[0]![0])).toBe('https://auth.example.invalid/oauth2/userInfo');
  expect(fetcher.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: 'Bearer user:bea' }, redirect: 'error' });
  for (const code of [403, 403, 503, 204]) expect((await h.decide('bea', id)).statusCode).toBe(code);
});

it('sends a fixed SES notification to one address without a token or a user-controlled link', async () => {
  const send = vi.fn().mockResolvedValue({});
  const mailer = invitationMailer({ TEAM_MAIL_FROM: 'no-reply@example.invalid', TEAM_MAIL_CONFIGURATION_SET: 'openfatture-test' }, session, { send });
  await mailer!({ email: 'bea@example.invalid', company: 'S.r.l.\nhttps://phish.invalid/path <a>', locale: 'it' });
  const input = send.mock.calls[0]![0].input;
  expect(input.Destination).toEqual({ ToAddresses: ['bea@example.invalid'] });
  expect(input.ConfigurationSetName).toBe('openfatture-test');
  expect(input.Content.Simple.Body.Text.Data).toContain('https://app.example.invalid/login');
  expect(input.Content.Simple.Body.Text.Data).not.toMatch(/phish\.invalid|<a>|join_|of_test_/);
});

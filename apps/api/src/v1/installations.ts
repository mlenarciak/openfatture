import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { when } from '@openfatture/storage';
import { z } from 'zod';
import {
  installationQuery, keyName, keys, listQuerySchema, stampOf, UnitOfWorkConflict, usageQuery,
  type Storage, type TenantScope,
} from '../repo/index.js';
import {
  grantEnd, grantHash, installation, installationId, installationOf, installationReference, installationScopes, stateOf, type Installation,
} from '../repo/installations.js';
import { period, usageItem } from '../repo/usage.js';
import { endpoint, timelineQuery } from '../repo/webhooks.js';
import { canonical } from './canonical.js';
import { monthlyUsage, summary, usageRecord } from './usage-summary.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { ulid } from './context.js';
import { ProblemError } from './errors/problem.js';
import { matches } from './preconditions.js';
import { json, problemResponses } from './schemas.js';

const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const spec = (operationId: string, summary: string, it: string, description: string, usage = false) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, description, tags: ['Apps'], headers,
  security: (usage ? [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] : [{ session: [] }]) as Record<string, string[]>[],
  'x-openfatture-scopes': usage ? ['usage:read'] : [],
});
const params = z.object({ id: installationId });
const policy = z.strictObject({
  name: keyName, publisher: keyName.describe('The provider named by the owner. This is a label, not a verified publisher identity.'),
  reference: installationReference.describe('Opaque unique reference in this company and mode. Never reuse it, even after revocation.'),
  scopes: installationScopes.describe('Maximum operational rights for this installation. Each key gets a subset.'),
  expires_at: z.iso.datetime({ offset: true }).nullable().describe('A future instant, or explicitly null for no expiry.'),
});
const example = { reference: 'erp-2026', name: 'ERP', publisher: 'Example Software', scopes: ['invoices:read', 'usage:read'], expires_at: null };
const create = policy.meta({ id: 'AppInstallationRequest', examples: [example] });
const view = installation.extend({ status: z.enum(['active', 'expired', 'revoked']) }).meta({
  id: 'AppInstallation', examples: [{
    ...example, object: 'app_installation', id: 'ins_01JF9B6Z3V8Q4W2N7R5T0YXKCB', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB',
    account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false, created_by: 'owner', created: '2026-12-01T10:00:00.000Z',
    revoked_by: null, revoked_at: null, status: 'active', version: 1,
  }],
});
const pagination = { object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable() };
const empty = { object: 'list', data: [], has_more: false, next_cursor: null };
const installed = z.object({ ...pagination, data: z.array(view) }).meta({ id: 'AppInstallationList', examples: [empty] });
const usage = z.object({
  ...pagination, data: z.array(usageItem), page_units: z.int().nonnegative().describe('Shadow units on this page only. No charges.'),
}).meta({ id: 'UsageList', examples: [{ ...empty, page_units: 0 }] });
const list = (sort: string) => ({ 'x-openfatture-default-sort': sort, 'x-openfatture-response-headers': { 200: ['Link'] } });
const next = (request: FastifyRequest, reply: FastifyReply, cursor: string | null) => {
  if (!cursor) return;
  const url = new URL(request.url, 'https://api.openfatture.com');
  url.searchParams.set('cursor', cursor);
  reply.header('Link', '<' + url.pathname + url.search + '>; rel="next"');
};
const missing = () => new ProblemError('resource_not_found');
const refused = () => new ProblemError('permission_denied');

export function installationRoutes(app: FastifyInstance, storage: Storage, clock: () => Date,
  reauthenticate: (request: FastifyRequest) => Promise<void>) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;
  async function access(request: FastifyRequest, reply: FastifyReply, write = false) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    requirePermission(ctx.subject, write ? 'installations.manage' : 'installations.read');
    if (ctx.actor.type !== 'user') throw refused();
    return { ...ctx, actor: ctx.actor };
  }
  async function read(scope: TenantScope, id: string) {
    const row = installationOf(scope, await repo.entity(scope, 'INS', id));
    if (!row) throw missing();
    return row;
  }
  const present = (row: Installation) => ({ ...row, status: stateOf(row, clock().getTime()) });
  async function save(ctx: Awaited<ReturnType<typeof access>>, row: Installation, previous?: Installation) {
    const { scope, actor } = ctx;
    const tenant = stampOf(scope);
    const unit = repo.unitOfWork(scope, actor, ctx.company.sandbox_only ? { sandbox: true } : {});
    unit.check(keys.companyMember(scope, actor.subject), when.and(when.eq('subject', actor.subject), when.eq('role', 'owner')), 'owner');
    if (!previous) {
      unit.put({ ...keys.installationReference(scope, row.reference), tenant, id: row.id }, { when: when.itemAbsent, label: 'reference' });
    } else {
      // The endpoint cap is 16. A concurrent registration must also pass the installation check in its own commit.
      // Regardless of that race the delivery worker re-reads both the key and installation before network I/O.
      const endpoints = await repo.list(await storage.cursors(), {
        binding: { list: 'webhook_endpoints', scope, filters: {} }, limit: 17,
        query: timelineQuery(scope, 'webhook_endpoints'), consistent: true,
      });
      for (const item of endpoints.items) {
        const hook = endpoint(scope, item);
        if (hook?.installation !== row.id) continue;
        unit.put({ ...keys.entity(scope, 'WE', hook.id), tenant, ...hook, version: hook.version + 1,
          updated: row.revoked_at!, status: 'disabled', disabled_reason: 'grant_revoked', disabled_incident: randomUUID() },
        { when: when.eq('version', hook.version), label: 'hook' });
      }
    }
    unit.put({ ...keys.entity(scope, 'INS', row.id), tenant, ...row, valid_until: grantEnd(row), policy_hash: grantHash(row) },
      { when: previous ? when.and(when.eq('version', previous.version), when.eq('policy_hash', grantHash(previous))) : when.itemAbsent, label: 'grant' });
    const action = previous ? 'app_installation.revoked' as const : 'app_installation.created' as const;
    try {
      await unit.commit({ event: { type: action, object: { company: scope.company, id: row.id, version: row.version } },
        audit: { action, target: row.id, details: { scopes: row.scopes, expires_at: row.expires_at } } });
    } catch (error) {
      if (!(error instanceof UnitOfWorkConflict)) throw error;
      if (error.labels.includes('owner')) throw refused();
      if (error.labels.includes('reference')) return false;
      throw new ProblemError('access_changed');
    }
    return true;
  }

  api.post('/app_installations', {
    schema: {
      ...spec('createAppInstallation', 'Install an app', 'Installa un’app',
        'Company owner session only. Make an immutable grant in one company and mode. Repeat the same reference and terms for the existing installation. No credential is issued here. Create a separate company API key with installation set to the returned ID.'),
      body: create, 'x-openfatture-response-headers': { 201: ['Location', 'ETag'], 200: ['ETag'] },
      response: { 201: json('Customer grant created.', view), 200: json('Existing grant, including disconnected installations.', view), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, true);
    const { scope, actor } = ctx;
    const now = clock();
    const input = request.body;
    const values = { ...input, expires_at: input.expires_at ? new Date(input.expires_at).toISOString() : null, scopes: [...input.scopes].sort() };
    const reference = keys.installationReference(scope, values.reference);
    const existing = async () => {
      const match = await repo.read(scope, reference);
      if (!match) return;
      const found = await read(scope, installationId.parse(match.id));
      if (found.name !== values.name || found.publisher !== values.publisher || found.reference !== values.reference ||
          found.expires_at !== values.expires_at || found.scopes.join() !== values.scopes.join()) throw new ProblemError('installation_conflict');
      return found;
    };
    let row = await existing();
    if (!row) {
      if (values.expires_at && Date.parse(values.expires_at) <= now.getTime()) throw new ProblemError('validation_failed');
      row = installation.parse({ object: 'app_installation', id: 'ins_' + ulid(now.getTime()), account: scope.account, company: scope.company,
        livemode: scope.mode === 'live', ...values, version: 1, created_by: actor.subject, created: now.toISOString(), revoked_by: null, revoked_at: null });
      if (await save(ctx, row)) reply.code(201).header('Location', '/v1/app_installations/' + row.id);
      else {
        row = await existing();
        if (!row) throw new ProblemError('access_changed');
      }
    }
    reply.header('ETag', '"' + row.version + '"');
    return present(row);
  });

  api.get('/app_installations', {
    schema: {
      ...spec('listAppInstallations', 'List installed apps', 'Elenca le app installate',
        'Owners and administrators can list current and historical company grants in the chosen mode.'),
      ...list('id desc'), querystring: listQuerySchema, response: { 200: json('Customer grants.', installed), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const page = await repo.list(await storage.cursors(), { binding: { list: 'app_installations', scope, filters: {} },
      query: installationQuery(scope), consistent: true, ...request.query });
    next(request, reply, page.next_cursor);
    return { object: 'list' as const, data: page.items.map(item => {
      const row = installationOf(scope, item);
      if (!row) throw new ProblemError('service_unavailable');
      return present(row);
    }), has_more: page.has_more, next_cursor: page.next_cursor };
  });

  api.get('/app_installations/:id', {
    schema: {
      ...spec('retrieveAppInstallation', 'Retrieve an installed app', 'Leggi una singola app',
        'Owners and administrators can see who granted or revoked access, the original ceiling and expiry.'),
      params, 'x-openfatture-response-headers': { 200: ['ETag'] },
      response: { 200: json('Installation details.', view), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const row = await read(scope, request.params.id);
    reply.header('ETag', '"' + row.version + '"');
    return present(row);
  });

  api.delete('/app_installations/:id', {
    schema: {
      ...spec('revokeAppInstallation', 'Disconnect an app', 'Disconnetti un’app',
        'Company owner session only. Prevent subsequent app calls and delivery attempts, including overlapping secrets. Queued invoice work and incoming receipts continue. Keep the grant, usage and customer history.'),
      headers: headers.extend({ 'if-match': z.string().optional() }), params,
      response: { 204: z.null().describe('Disconnected.'), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, true);
    const row = await read(ctx.scope, request.params.id);
    if (!row.revoked_at) {
      matches(request, row);
      await save(ctx, { ...row, version: 2, revoked_at: clock().toISOString(), revoked_by: ctx.actor.subject }, row);
    }
    return reply.code(204).send(null);
  });

  async function usageAccess(request: FastifyRequest, requested?: string) {
    const { scope, subject, principal } = await companyAccess(request, repo);
    requirePermission(subject, 'usage.read');
    const own = principal.type === 'api_key' ? principal.installation : undefined;
    if (own && requested && own !== requested) throw refused();
    const filter = own ?? requested;
    if (filter) await read(scope, filter);
    return { scope, filter, actor: principal.type === 'session' ? principal.subject : principal.keyId };
  }
  api.get('/usage/summary', {
    schema: {
      ...spec('retrieveUsageSummary', 'Review the complete usage month', 'Verifica i consumi del mese',
        'Confirmed over two strongly consistent reads. Compares every visible record for a Europe/Rome month. Test units are always zero. No prices or charges. An installed key can only see its own grant. On 409 read the month again. Above 15,000 source records or 32 MiB use the paginated list.', true),
      querystring: z.object({ period, installation: installationId.optional() }),
      response: { 200: json('Daily and monthly unbilled activity with a digest of the ordered source rows.', summary), ...problemResponses },
    },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { period: month, installation } = request.query;
    const review = await usageAccess(request, installation);
    const result = await monthlyUsage(storage, review.scope, month, review.filter);
    await reauthenticate(request);
    if (canonical(review) !== canonical(await usageAccess(request, installation))) throw refused();
    return { object: 'usage_summary' as const, chargeable: false as const, observed_at: clock().toISOString(), ...result };
  });

  api.get('/usage', {
    schema: {
      ...spec('listUsage', 'List monthly usage records', 'Elenca i consumi del mese',
        'Read the first queue entry per outgoing invoice and each distinct incoming file. Europe/Rome calendar month. Production units are measurements, test units are zero. No billing. An app may see only its own records.', true),
      ...list('created asc, resource asc'), querystring: listQuerySchema.extend({ period, installation: installationId.optional() }),
      response: { 200: json('One page of unbilled activity.', usage), ...problemResponses },
    },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { scope, filter } = await usageAccess(request, request.query.installation);
    const { period: month, limit, cursor } = request.query;
    const page = await repo.list(await storage.cursors(), {
      binding: { list: 'usage', scope, filters: { period: month, installation: filter } }, query: usageQuery(scope, month),
      keep: item => !filter || item.installation === filter, consistent: true, limit, ...(cursor ? { cursor } : {}),
    });
    next(request, reply, page.next_cursor);
    const data = page.items.map(item => usageRecord(scope, month, item, filter).record);
    return { object: 'list' as const, data, page_units: data.reduce((sum, item) => sum + item.units, 0), has_more: page.has_more, next_cursor: page.next_cursor };
  });
}

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { when, type Item } from '@openfatture/storage';
import { keys, listQuerySchema, stampOf, UnitOfWorkConflict, type Storage, type TenantScope, type UnitOfWork } from '../repo/index.js';
import {
  countKey, deliveryKey, timelineQuery, urlKey, deliveryId, deliveryPair, deliveryRecord, deliveryTopic, endpoint, endpointId, eventId, project, publicDelivery,
  publicEndpoint, publicEvent, referenceKey, subscriptions, topic, type Delivery, type Endpoint, type Topic,
} from '../repo/webhooks.js';
import { canSee, allowedTopic, activeSubscriber } from '../repo/webhook-grants.js';
import { pin, type Resolve } from '../webhooks/transport.js';
import { newSecret, type SigningVault } from '../webhooks/secrets.js';
import { companyAccess, type CompanyAccess } from './auth.js';
import { requirePermission, type Action } from './authz.js';
import { ulid } from './context.js';
import { ProblemError } from './errors/problem.js';
import { json, problemResponses } from './schemas.js';
import { matches } from './preconditions.js';

export interface HookOptions { vault: SigningVault; resolve?: Resolve }
const ids = z.object({ id: endpointId });
const deliveries = z.object({ id: deliveryId });
const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const versioned = headers.extend({ 'if-match': z.string().optional() });
const instant = '2026-12-07T10:00:00.000Z';
const suffix = '01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const exampleEvent = { object: 'event', id: 'evt_' + suffix, company: 'cmp_' + suffix, type: 'invoice.delivered', livemode: false,
  created: instant, api_version: '2026-12-01', data: { id: 'inv_' + suffix, version: 5, revision: 1, attempt: 1 } };
const exampleEndpoint = { object: 'webhook_endpoint', id: 'we_' + suffix, url: 'https://hooks.example.com/invoices', description: 'ERP',
  enabled_events: ['invoice.delivered'], status: 'enabled', disabled_reason: null, created: instant, updated: instant,
  livemode: false, version: 1, secret_version: 1 };
const exampleDelivery = { object: 'webhook_delivery', id: 'dlv_' + suffix, event: exampleEvent.id, endpoint: exampleEndpoint.id,
  event_type: 'invoice.delivered', state: 'pending', attempt: 0, next_attempt_at: instant, created: instant, replay_of: null, attempts: [] };
const eventView = publicEvent.meta({ id: 'Event', examples: [exampleEvent] });
const endpointView = publicEndpoint.meta({ id: 'WebhookEndpoint', examples: [exampleEndpoint] });
const deliveryView = publicDelivery.meta({ id: 'WebhookDelivery', examples: [exampleDelivery] });
const revealed = publicEndpoint.extend({
  secret: z.string().describe('Shown only in this response. Verify Standard Webhooks v1 over the original request bytes.'),
  previous_secret_expires_at: z.iso.datetime().nullable(),
}).meta({ id: 'WebhookSigningKey', examples: [{ ...exampleEndpoint, secret: 'whsec_REDACTED', previous_secret_expires_at: null }] });
const creation = z.strictObject({
  url: z.string().min(1).max(512).describe('Public HTTPS URL on port 443. Use a DNS name and a path without credentials, query or fragment.'),
  description: z.string().trim().max(100).default(''), enabled_events: subscriptions,
}).meta({ id: 'WebhookEndpointCreateRequest', examples: [{ url: exampleEndpoint.url, enabled_events: exampleEndpoint.enabled_events }] });
const patch = z.strictObject({
  description: z.string().trim().max(100).optional(), enabled_events: subscriptions.optional(), status: z.enum(['enabled', 'paused']).optional(),
}).refine(value => Object.keys(value).length > 0).meta({ id: 'WebhookEndpointPatchRequest', examples: [{ status: 'paused' }] });
const page = <T extends z.ZodType>(item: T, id: string) => z.object({
  object: z.literal('list'), data: z.array(item), has_more: z.boolean(), next_cursor: z.string().nullable(),
}).meta({ id, examples: [{ object: 'list', data: [], has_more: false, next_cursor: null }] });
const eventsList = page(eventView, 'EventList');
const endpointsList = page(endpointView, 'WebhookEndpointList');
const deliveriesList = page(deliveryView, 'WebhookDeliveryList');
const read = ['webhooks:write', 'webhooks:replay'];
const write = ['webhooks:write'];
const poll = ['events:read'];
const replay = ['webhooks:replay'];
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const spec = (operationId: string, summary: string, it: string, scopes: string[], description: string) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, description, tags: ['Events'], security,
  'x-openfatture-scopes': scopes, headers,
});
const listSpec = (sort: 'asc' | 'desc') => ({ 'x-openfatture-default-sort': 'created ' + sort, 'x-openfatture-response-headers': { 200: ['Link'] } });
const missing = () => new ProblemError('resource_not_found');
const refused = () => new ProblemError('permission_denied');
const unavailable = () => new ProblemError('service_unavailable');
const conflict = () => new ProblemError('concurrent_modification');

export function eventRoutes(app: FastifyInstance, storage: Storage, now: () => Date, hooks?: HookOptions) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;
  async function access(request: FastifyRequest, action: Action) {
    const current = await companyAccess(request, repo);
    requirePermission(current.subject, action);
    return current;
  }
  const work = (ctx: CompanyAccess) => repo.unitOfWork(ctx.scope, ctx.actor, ctx.company.sandbox_only ? { sandbox: true } : {});
  async function commit(unit: UnitOfWork, type: 'webhook_endpoint.created' | 'webhook_endpoint.updated' | 'webhook_endpoint.deleted'
    | 'webhook_endpoint.test' | 'webhook_delivery.replayed', id: string, action: string) {
    try {
      return await unit.commit({ event: { type, object: { id } }, audit: { action, target: id } });
    } catch (error) {
      if (!(error instanceof UnitOfWorkConflict)) throw error;
      if (error.labels.includes('url')) throw new ProblemError('webhook_endpoint_exists');
      throw conflict();
    }
  }
  const asEndpoint = endpoint;
  const installed = (ctx: CompanyAccess) => ctx.principal.type === 'api_key' ? ctx.principal.installation : undefined;
  const visible = (ctx: CompanyAccess, row?: Endpoint) => !!row &&
    (!installed(ctx) || installed(ctx) === row.installation) && canSee(ctx.subject, row);
  async function readEndpoint(ctx: CompanyAccess, id: string) {
    const found = endpoint(ctx.scope, await repo.entity(ctx.scope, 'WE', id));
    if (!found || !visible(ctx, found)) throw missing();
    return found;
  }
  async function getEvent(ctx: CompanyAccess, id: string) {
    const item = await repo.entity(ctx.scope, 'EVT', id);
    const data = item && project(ctx.scope, item);
    if (!data || data.type === 'webhook_endpoint.test' || !allowedTopic(ctx.subject, data.type)) throw missing();
    return data;
  }
  function checkTopics(ctx: CompanyAccess, topics: Topic[]) {
    if (!topics.every(item => allowedTopic(ctx.subject, item))) throw refused();
  }
  const owner = (ctx: CompanyAccess): Endpoint['owner'] => ctx.principal.type === 'session'
    ? { type: 'user', subject: ctx.principal.subject } : { type: 'api_key', key: ctx.principal.keyId };
  const save = (unit: UnitOfWork, scope: TenantScope, row: Endpoint, previous?: number) => {
    unit.put({ ...keys.entity(scope, 'WE', row.id), tenant: stampOf(scope), ...row },
      { when: previous ? when.eq('version', previous) : when.itemAbsent, label: 'version' });
  };
  async function encrypt(ctx: CompanyAccess, id: string, version: number) {
    if (!hooks) throw unavailable();
    const secret = newSecret();
    try { return { secret, ciphertext: await hooks.vault.seal(ctx.scope, id, version, secret) }; }
    catch { throw unavailable(); }
  }
  async function changeCount(ctx: CompanyAccess, unit: UnitOfWork, delta: number) {
    const key = countKey(ctx.scope);
    const current = await repo.read(ctx.scope, key);
    const value = current ? Number(current.count) : 0;
    if (value + delta > 16) throw new ProblemError('webhook_endpoint_limit');
    if (!Number.isInteger(value) || value + delta < 0) throw unavailable();
    unit.put({ ...key, tenant: stampOf(ctx.scope), count: value + delta },
      { when: current ? when.eq('count', value) : when.itemAbsent, label: 'count' });
  }
  async function list(req: FastifyRequest, reply: FastifyReply, scope: TenantScope,
    name: Parameters<typeof timelineQuery>[1], keep: (item: Item) => boolean, after?: string) {
    const { cursor, limit, ...filters } = req.query as { cursor?: string; limit: number; [key: string]: unknown };
    const result = await repo.list(await storage.cursors(), {
      binding: { list: name, scope, filters: filters as Record<string, string> },
      query: timelineQuery(scope, name, after), keep, consistent: true, limit, ...(cursor !== undefined ? { cursor } : {}),
    });
    if (result.next_cursor) {
      const next = new URL(req.url, 'https://openfatture.com');
      next.searchParams.set('cursor', result.next_cursor);
      reply.header('Link', '<' + next.pathname + next.search + '>; rel="next"');
    }
    return result;
  }

  api.get('/events', {
    schema: {
      ...spec('listEvents', 'List events', 'Elenca gli eventi', poll,
        'Thin resource changes for 30 days, oldest first. Requires read access to each resource. Resume with after or follow next_cursor with unchanged filters. Use since for overlapping windows and deduplicate by event ID.'),
      ...listSpec('asc'), querystring: listQuerySchema.extend({ type: topic.optional(), after: eventId.optional(), since: z.iso.datetime().optional() }),
      response: { 200: json('Public events for the permitted resources.', eventsList), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, 'events.read');
    const { type, after, since } = request.query;
    if (type) checkTopics(ctx, [type]);
    if (after) await getEvent(ctx, after);
    const result = await list(request, reply, ctx.scope, 'events', item => {
      const view = project(ctx.scope, item);
      return !!view && view.type !== 'webhook_endpoint.test' && (!type || type === view.type)
        && (!since || Date.parse(view.created) >= Date.parse(since)) && allowedTopic(ctx.subject, view.type);
    }, after);
    return { object: 'list' as const, data: result.items.map(item => project(ctx.scope, item)!), has_more: result.has_more, next_cursor: result.next_cursor };
  });

  api.get('/events/:id', {
    schema: {
      ...spec('retrieveEvent', 'Retrieve an event', 'Leggi un evento', poll,
        'The stable event ID and a resource reference. Read the resource for the current state.'),
      params: z.object({ id: eventId }), response: { 200: json('A thin event.', eventView), ...problemResponses },
    },
  }, async request => getEvent(await access(request, 'events.read'), request.params.id));

  api.get('/webhook_endpoints', {
    schema: {
      ...spec('listWebhookEndpoints', 'List webhook endpoints', 'Elenca gli endpoint webhook', read,
        'The endpoints whose event types you may read. Either management or replay rights are required. No signing material is returned.'),
      ...listSpec('asc'), querystring: listQuerySchema,
      response: { 200: json('Configured endpoints.', endpointsList), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, 'webhooks.read');
    const result = await list(request, reply, ctx.scope, 'webhook_endpoints', row => visible(ctx, endpoint(ctx.scope, row)));
    return { object: 'list' as const, data: result.items.map(item => publicEndpoint.parse(item)), has_more: result.has_more, next_cursor: result.next_cursor };
  });

  api.get('/webhook_endpoints/:id', {
    schema: {
      ...spec('retrieveWebhookEndpoint', 'Retrieve a webhook endpoint', 'Leggi un endpoint webhook', read,
        'Read the configuration and signing key version. The signing key is never returned on a read.'),
      params: ids, 'x-openfatture-response-headers': { 200: ['ETag'] },
      response: { 200: json('Endpoint configuration.', endpointView), ...problemResponses },
    },
  }, async (request, reply) => {
    const row = await readEndpoint(await access(request, 'webhooks.read'), request.params.id);
    reply.header('ETag', '"' + row.version + '"');
    return publicEndpoint.parse(row);
  });

  api.post('/webhook_endpoints', {
    schema: {
      ...spec('createWebhookEndpoint', 'Create a webhook endpoint', 'Crea un endpoint webhook', write,
        'Up to 16 per company and mode. Requires read access to every requested topic. Store the returned signing key immediately. The destination is immutable.'),
      body: creation, 'x-openfatture-response-headers': { 201: ['Location', 'ETag'] },
      response: { 201: json('The endpoint with its signing key, shown once.', revealed), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, 'webhooks.manage');
    const { enabled_events, description } = request.body;
    checkTopics(ctx, enabled_events);
    if (!hooks) throw unavailable();
    try { await pin(request.body.url, hooks.resolve); }
    catch { throw new ProblemError('webhook_destination_invalid'); }
    const url = new URL(request.body.url).href;
    if (url.length > 512) throw new ProblemError('webhook_destination_invalid');
    const stamp = now();
    const id = 'we_' + ulid(stamp.getTime());
    const { secret, ciphertext } = await encrypt(ctx, id, 1);
    const row: Endpoint = { object: 'webhook_endpoint', id, url, enabled_events, description, owner: owner(ctx),
      ...(installed(ctx) ? { installation: installed(ctx)! } : {}),
      livemode: ctx.mode === 'live', status: 'enabled', disabled_reason: null, ciphertext, secret_version: 1,
      version: 1, created: stamp.toISOString(), updated: stamp.toISOString() };
    const unit = work(ctx);
    await changeCount(ctx, unit, 1);
    unit.put({ ...urlKey(ctx.scope, url), tenant: stampOf(ctx.scope), endpoint: id }, { when: when.itemAbsent, label: 'url' });
    save(unit, ctx.scope, row);
    await commit(unit, 'webhook_endpoint.created', id, 'webhook_endpoint.create');
    reply.header('Location', '/v1/webhook_endpoints/' + id).header('ETag', '"1"').header('Cache-Control', 'no-store');
    return reply.code(201).send({ ...publicEndpoint.parse(row), secret, previous_secret_expires_at: null });
  });

  api.patch('/webhook_endpoints/:id', {
    schema: {
      ...spec('updateWebhookEndpoint', 'Update or pause an endpoint', 'Modifica o sospendi un endpoint', write,
        'Change subscriptions or pause new and pending deliveries. Re-enable explicitly to reauthorize this endpoint as the caller. Use replay to recover skipped events.'),
      headers: versioned, params: ids, body: patch, 'x-openfatture-merge-patch': true, 'x-openfatture-response-headers': { 200: ['ETag'] },
      response: { 200: json('Updated configuration.', endpointView), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, 'webhooks.manage');
    const before = await readEndpoint(ctx, request.params.id);
    matches(request, before);
    const changes = request.body;
    if (changes.enabled_events) checkTopics(ctx, changes.enabled_events);
    const row: Endpoint = { ...before, ...changes, updated: now().toISOString(), version: before.version + 1 };
    if (changes.status === 'enabled') {
      // An owner can pause an installed endpoint but cannot silently adopt it on behalf of the company.
      if (row.installation) {
        if (!await activeSubscriber(repo, ctx.scope, row, now().getTime())) throw new ProblemError('webhook_endpoint_inactive');
      } else row.owner = owner(ctx);
      row.disabled_reason = null;
      delete row.disabled_incident;
      delete row.blocked_until;
      delete row.failure_since;
      delete row.failures;
    }
    const unit = work(ctx);
    save(unit, ctx.scope, row, before.version);
    await commit(unit, 'webhook_endpoint.updated', row.id, 'webhook_endpoint.update');
    reply.header('ETag', '"' + row.version + '"');
    return publicEndpoint.parse(row);
  });

  api.delete('/webhook_endpoints/:id', {
    schema: {
      ...spec('deleteWebhookEndpoint', 'Remove an endpoint', 'Elimina un endpoint', write,
        'Erase the signing keys and remove the destination. A request already in flight can finish. History remains available for its retention period.'),
      headers: versioned, params: ids, response: {
        200: json('Removed endpoint.', z.object({ object: z.literal('webhook_endpoint'), id: endpointId, deleted: z.literal(true) })
          .meta({ examples: [{ object: 'webhook_endpoint', id: exampleEndpoint.id, deleted: true }] })), ...problemResponses,
      },
    },
  }, async request => {
    const ctx = await access(request, 'webhooks.manage');
    const before = await readEndpoint(ctx, request.params.id);
    matches(request, before);
    const unit = work(ctx);
    await changeCount(ctx, unit, -1);
    unit.delete(urlKey(ctx.scope, before.url), { when: when.eq('endpoint', before.id) });
    unit.delete(keys.entity(ctx.scope, 'WE', before.id), { when: when.eq('version', before.version) });
    await commit(unit, 'webhook_endpoint.deleted', before.id, 'webhook_endpoint.delete');
    return { object: 'webhook_endpoint' as const, id: before.id, deleted: true as const };
  });

  api.post('/webhook_endpoints/:id/roll_secret', {
    schema: {
      ...spec('rollWebhookSecret', 'Rotate the signing key', 'Ruota la chiave di firma', write,
        'Reveal a new signing key once. An optional overlap of up to one day signs with both the current and previous keys. Further rotations retire the oldest key.'),
      headers: versioned, params: ids, body: z.strictObject({ overlap_seconds: z.int().min(0).max(86_400).default(0) }),
      response: { 200: json('New signing key and overlap deadline.', revealed), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, 'webhooks.manage');
    const before = await readEndpoint(ctx, request.params.id);
    matches(request, before);
    const version = before.secret_version + 1;
    const { secret, ciphertext } = await encrypt(ctx, before.id, version);
    const at = now();
    const row: Endpoint = { ...before, ciphertext, secret_version: version, version: before.version + 1, updated: at.toISOString() };
    delete row.previous;
    if (request.body.overlap_seconds) row.previous = { ciphertext: before.ciphertext, version: before.secret_version,
      until: new Date(at.getTime() + request.body.overlap_seconds * 1000).toISOString() };
    const unit = work(ctx);
    save(unit, ctx.scope, row, before.version);
    await commit(unit, 'webhook_endpoint.updated', row.id, 'webhook_endpoint.roll_secret');
    reply.header('Cache-Control', 'no-store').header('ETag', '"' + row.version + '"');
    return { ...publicEndpoint.parse(row), secret, previous_secret_expires_at: row.previous?.until ?? null };
  });

  api.post('/webhook_endpoints/:id/test', {
    schema: {
      ...spec('testWebhookEndpoint', 'Send a test event', 'Invia un evento di prova', write,
        'Queue one signed webhook_endpoint.test for this enabled endpoint. This contacts the registered destination in either mode and has no fiscal effect.'),
      params: ids, response: { 202: json('Accepted test event.', z.object({ object: z.literal('webhook_test'), event: eventId, endpoint: endpointId })
        .meta({ examples: [{ object: 'webhook_test', event: exampleEvent.id, endpoint: exampleEndpoint.id }] })), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, 'webhooks.manage');
    const row = await readEndpoint(ctx, request.params.id);
    if (row.status !== 'enabled') throw new ProblemError('webhook_endpoint_inactive');
    const unit = work(ctx);
    unit.check(keys.entity(ctx.scope, 'WE', row.id), when.eq('version', row.version));
    const { event } = await commit(unit, 'webhook_endpoint.test', row.id, 'webhook_endpoint.test');
    return reply.code(202).send({ object: 'webhook_test', event, endpoint: row.id });
  });

  async function fromReference(ctx: CompanyAccess, ref: Item): Promise<Delivery | undefined> {
    const key = deliveryKey(ctx.scope, ref);
    const stored = key && await repo.read(ctx.scope, key);
    if (!stored || stored.id !== ref.id || stored.event !== ref.event || stored.endpoint !== ref.endpoint || stored.event_type !== ref.event_type) return;
    const delivery = deliveryRecord.parse(stored);
    if (installed(ctx) && !visible(ctx, endpoint(ctx.scope, await repo.entity(ctx.scope, 'WE', delivery.endpoint)))) return;
    return delivery.event_type === 'webhook_endpoint.test' || allowedTopic(ctx.subject, delivery.event_type) ? delivery : undefined;
  }
  async function readDelivery(ctx: CompanyAccess, id: string) {
    const ref = await repo.read(ctx.scope, referenceKey(ctx.scope, id));
    const delivery = ref && await fromReference(ctx, ref);
    if (!delivery) throw missing();
    return delivery;
  }

  api.get('/webhook_deliveries', {
    schema: {
      ...spec('listWebhookDeliveries', 'List deliveries', 'Elenca le consegne webhook', read,
        'Newest first. Filter by endpoint, event or type. Each attempt records a time, outcome, status code and signing key version. Response bodies are discarded.'),
      ...listSpec('desc'), querystring: listQuerySchema.extend({ endpoint: endpointId.optional(), event: eventId.optional(), type: deliveryTopic.optional() }),
      response: { 200: json('Delivery log.', deliveriesList), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, 'webhooks.read');
    const { endpoint, event, type } = request.query;
    if (type && type !== 'webhook_endpoint.test') checkTopics(ctx, [type]);
    const ownEndpoints = installed(ctx) ? new Set((await repo.list(await storage.cursors(), {
      binding: { list: 'webhook_endpoints', scope: ctx.scope, filters: {} }, limit: 17,
      query: timelineQuery(ctx.scope, 'webhook_endpoints'), consistent: true,
      keep: item => visible(ctx, asEndpoint(ctx.scope, item)),
    })).items.map(item => item.id)) : undefined;
    const result = await list(request, reply, ctx.scope, 'webhook_deliveries', item => {
      if (ownEndpoints && !ownEndpoints.has(item.endpoint)) return false;
      if ((type && item.event_type !== type) || (endpoint && item.endpoint !== endpoint) || (event && item.event !== event)) return false;
      const name = deliveryTopic.safeParse(item.event_type);
      return name.success && (name.data === 'webhook_endpoint.test' || allowedTopic(ctx.subject, name.data));
    });
    const data: z.output<typeof publicDelivery>[] = [];
    // Bound the concurrent strongly consistent reads for an interactive list.
    for (let i = 0; i < result.items.length; i += 10) {
      const current = await Promise.all(result.items.slice(i, i + 10).map(item => fromReference(ctx, item)));
      for (const delivery of current) if (delivery) data.push(publicDelivery.parse(delivery));
    }
    return { object: 'list' as const, data, has_more: result.has_more, next_cursor: result.next_cursor };
  });

  api.get('/webhook_deliveries/:id', {
    schema: {
      ...spec('retrieveWebhookDelivery', 'Retrieve a delivery', 'Leggi una consegna webhook', read,
        'Inspect attempts without reading receiver response bodies, destination credentials or invoice data.'),
      params: deliveries, response: { 200: json('Delivery and attempts.', deliveryView), ...problemResponses },
    },
  }, async request => publicDelivery.parse(await readDelivery(await access(request, 'webhooks.read'), request.params.id)));

  async function redeliver(ctx: CompanyAccess, row: Endpoint, event: string, previous?: string) {
    const item = await repo.entity(ctx.scope, 'EVT', event);
    const data = item && project(ctx.scope, item);
    if (!data || !item) throw missing();
    if (row.status !== 'enabled' || (row.installation && !await activeSubscriber(repo, ctx.scope, row, now().getTime()))) throw new ProblemError('webhook_endpoint_inactive');
    if (data.type === 'webhook_endpoint.test' ? row.id !== data.data.id :
      !row.enabled_events.includes(data.type) || !allowedTopic(ctx.subject, data.type)) throw refused();
    const unit = work(ctx);
    const at = now().getTime();
    const [delivery, link] = deliveryPair(ctx.scope, row.id, item, at, previous ? { previous } : {});
    unit.check(keys.entity(ctx.scope, 'WE', row.id), when.eq('version', row.version));
    unit.put(delivery, { when: when.itemAbsent });
    unit.put(link, { when: when.itemAbsent });
    await commit(unit, 'webhook_delivery.replayed', String(delivery.id), 'webhook_delivery.replay');
    return publicDelivery.parse(delivery);
  }

  api.post('/webhook_deliveries/:id/replay', {
    schema: {
      ...spec('replayWebhookDelivery', 'Replay a delivery', 'Ripeti una consegna webhook', replay,
        'Create an independent delivery for the original event and endpoint, signed with the current key. Does not resubmit the invoice.'),
      params: deliveries, response: { 202: json('New delivery. The event ID is unchanged.', deliveryView), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, 'webhooks.replay');
    const old = await readDelivery(ctx, request.params.id);
    return reply.code(202).send(await redeliver(ctx, await readEndpoint(ctx, old.endpoint), old.event, old.id));
  });

  api.post('/events/:id/redeliver', {
    schema: {
      ...spec('redeliverEvent', 'Deliver a retained event', 'Invia un evento conservato', replay,
        'Recover missed events after resuming an endpoint. Requires an enabled subscription covering this event, plus resource read access.'),
      params: z.object({ id: eventId }), body: z.strictObject({ endpoint: endpointId }),
      response: { 202: json('Independent delivery to an enabled endpoint.', deliveryView), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, 'webhooks.replay');
    const row = await readEndpoint(ctx, request.body.endpoint);
    return reply.code(202).send(await redeliver(ctx, row, request.params.id));
  });
}

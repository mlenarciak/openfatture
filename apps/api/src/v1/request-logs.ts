import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listQuerySchema, requestLogQuery, type Storage } from '../repo/index.js';
import { asRequestLog, requestLogFields } from '../repo/request-log.js';
import { companyAccess, traceSubject } from './auth.js';
import { requirePermission } from './authz.js';
import { nextPage } from './commercial.js';
import { requestedVersion } from './context.js';
import { ProblemError } from './errors/problem.js';
import { json, problemResponses } from './schemas.js';

const root = '/request_logs';
const { method, operation_id, api_key_id, id } = requestLogFields.shape;
const query = listQuerySchema.extend({
  method: method.optional(), api_key_id: api_key_id.optional(), operation_id: operation_id.optional(),
  status: z.coerce.number().int().min(100).max(599).optional(),
}).strict();
const entry = requestLogFields.meta({
  id: 'RequestLog',
  examples: [{
    object: 'request_log', id: 'req_01JF9B6Z3V8Q4W2N7R5T0YXKCB', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB',
    livemode: false, api_key_id: 'key_01JF9B6Z3V8Q4W2N7R5T0YXKCB', method: 'GET', operation_id: 'retrieveMe',
    api_version: '2026-12-01', status: 200, duration_ms: 42, idempotent_replayed: false,
    recorded_at: '2026-12-12T08:30:00.000Z', expires_at: '2026-12-19T08:30:00.000Z',
  }],
});
const page = z.object({
  object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable(), data: z.array(entry),
}).meta({ id: 'RequestLogList', examples: [{ object: 'list', has_more: false, next_cursor: null, data: [] }] });

const spec = (operationId: string, summary: string, it: string, description: string) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['API keys'], security: [{ session: [] }] as Record<string, string[]>[],
  'x-openfatture-scopes': [], headers: z.object({ 'openfatture-company': z.string(), 'openfatture-mode': z.enum(['test', 'live']) }),
  description: description + ' Owner or administrator session only. Seven days of optional company key diagnostics for the selected mode. No bodies, URLs or secrets. An absent log does not establish whether an operation ran.',
});

/**
 * Record only the static operation ID and metadata from the authenticated credential
 * and prepared response. Neither a supplied Request-Id nor a company header is trusted.
 * Diagnostic writes are best effort and must never fail or replay a business command.
 */
export function requestLogRoutes(app: FastifyInstance, storage: Storage, clock: () => Date) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;
  const seen = new WeakSet<FastifyRequest>();
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.headers['openfatture-trace'] !== 'record' || seen.has(request)) return payload;
    seen.add(request);
    let timer: NodeJS.Timeout | undefined;
    try {
      const who = traceSubject(request);
      if (!who) return payload;
      const schema = request.routeOptions.schema;
      const version = requestedVersion(request.headers['openfatture-version']);
      const verb = method.safeParse(request.method);
      if (!schema?.operationId || !schema.security?.some(option => 'api_key' in option) || !version || !verb.success) return payload;
      const write = repo.requestLog.record(who.scope, {
        id: request.id, api_key_id: who.id, api_version: version, method: verb.data, operation_id: schema.operationId,
        status: reply.statusCode, duration_ms: Math.max(0, Math.round(reply.elapsedTime)),
        idempotent_replayed: reply.getHeader('idempotent-replayed') === 'true',
      }, clock().getTime());
      await Promise.race([write, new Promise<void>(resolve => { timer = setTimeout(resolve, 200).unref(); })]);
    } catch {
      request.log.warn({ requestId: request.id }, 'Optional request log unavailable');
    } finally { if (timer) clearTimeout(timer); }
    return payload;
  });

  async function access(request: FastifyRequest, reply: FastifyReply) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    requirePermission(ctx.subject, 'request_logs.read');
    return ctx.scope;
  }
  api.get(root, {
    schema: {
      ...spec('listRequestLogs', 'List recorded API calls', 'Elenca le chiamate API registrate',
        'Include OpenFatture-Trace: record on the original authenticated company key call. Filters are exact and combined. Follow next_cursor even after an empty filtered page.'),
      querystring: query, 'x-openfatture-default-sort': 'id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('One page of optional request diagnostics.', page), ...problemResponses },
    },
  }, async (request, reply) => {
    const scope = await access(request, reply);
    const { limit, cursor, ...terms } = request.query;
    const result = await repo.list(await storage.cursors(), {
      binding: { list: 'request_logs', scope, filters: terms }, query: requestLogQuery(scope),
      limit, consistent: true, ...(cursor !== undefined && { cursor }),
    });
    const now = clock().getTime();
    const data = result.items.flatMap(item => {
      const row = asRequestLog(scope, item, now);
      return row && (!terms.status || terms.status === row.status) && (!terms.method || terms.method === row.method) &&
        (!terms.api_key_id || terms.api_key_id === row.api_key_id) && (!terms.operation_id || terms.operation_id === row.operation_id) ? [row] : [];
    });
    nextPage(request, reply, result.next_cursor);
    return { object: 'list' as const, data, has_more: result.has_more, next_cursor: result.next_cursor };
  });

  api.get(root + '/:id', {
    schema: {
      ...spec('retrieveRequestLog', 'Retrieve a recorded API call', 'Recupera una chiamata API registrata',
        'Use the exact Request-Id returned on the call. Missing, expired and out-of-scope records all return 404.'),
      params: z.object({ id }), response: { 200: json('The recorded diagnostic metadata.', entry), ...problemResponses },
    },
  }, async (request, reply) => {
    const scope = await access(request, reply);
    const item = await repo.entity(scope, 'REQ', request.params.id);
    const row = item && asRequestLog(scope, item, clock().getTime());
    if (!row) throw new ProblemError('resource_not_found');
    return row;
  });
}

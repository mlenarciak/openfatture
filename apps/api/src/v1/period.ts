import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listQuerySchema, periodQuery } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { download, exportList, period, periodId, periodRequest, snapshot } from './period-schema.js';
import { downloadPeriod, header, makePeriod, type PeriodPorts } from './period-store.js';
import { json, problemResponses } from './schemas.js';

const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const spec = (operationId: string, summary: string, it: string, description: string) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Books'], headers, security,
  description: description + ' All four company permissions are required.',
  'x-openfatture-scopes': ['exports:read', 'invoices:read', 'received_invoices:read', 'collections:read'],
});

export function periodRoutes(app: FastifyInstance, ports: PeriodPorts) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { storage } = ports;
  const repo = storage.repository;
  async function access(request: FastifyRequest, reply: FastifyReply) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    for (const action of ['exports.read', 'invoices.read', 'received_invoices.read', 'collections.read'] as const) {
      requirePermission(ctx.subject, action);
    }
    return ctx;
  }
  api.post('/period_exports', {
    schema: {
      ...spec('createPeriodExport', 'Prepare a monthly report', 'Prepara un prospetto mensile',
        'Freeze issued sales, credits, approved purchases, balances, movements, evidence references and open questions for a Rome month. Repeat for a new view after corrections. No filings or accounting locks. A changing journal returns 409. Limits are 15,000 source rows, 32 MiB of sources and 3 MiB of canonical report.'),
      body: periodRequest, response: { 201: json('Frozen view.', snapshot), 200: json('Identical report already recorded.', snapshot), ...problemResponses },
    },
  }, async (request, reply) => {
    const result = await makePeriod(ports, await access(request, reply), request.body.period);
    return reply.code(result.created ? 201 : 200).send(result.data);
  });
  api.get('/period_exports', {
    schema: {
      ...spec('listPeriodExports', 'List monthly reports', 'Elenca i prospetti mensili',
        'Filter by period. Keep following next_cursor through empty pages. The original totals and digests remain visible after working files expire.'),
      querystring: listQuerySchema.extend({ period: period.optional() }),
      'x-openfatture-default-sort': 'id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Monthly reports.', exportList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { period, cursor, limit } = request.query;
    const page = await repo.list(await storage.cursors(), {
      binding: { list: 'period_exports', scope, filters: period ? { period } : {} }, query: periodQuery(scope),
      keep: raw => !period || header(scope, raw).period === period,
      consistent: true, limit, ...(cursor ? { cursor } : {}),
    });
    if (page.next_cursor) {
      const url = new URL(request.url, 'https://api.openfatture.com');
      url.searchParams.set('cursor', page.next_cursor);
      reply.header('Link', '<' + url.pathname + url.search + '>; rel="next"');
    }
    return { object: 'list' as const, data: page.items.map(raw => header(scope, raw)), has_more: page.has_more, next_cursor: page.next_cursor };
  });
  api.get('/period_exports/:id', {
    schema: {
      ...spec('retrievePeriodExport', 'Download a monthly report', 'Scarica un prospetto mensile',
        'Verify the digest of the report object and reconcile the document and movement rows. Retain your own copy. Working bytes expire after 90 days in test and 400 in live.'),
      params: z.object({ id: periodId }), response: { 200: json('Verified report and summary.', download), ...problemResponses },
    },
  }, async (request, reply) => downloadPeriod(ports, (await access(request, reply)).scope, request.params.id));
}

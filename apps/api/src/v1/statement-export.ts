import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listQuerySchema, statementExportQuery } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { periodId } from './period-schema.js';
import type { PeriodPorts } from './period-store.js';
import { json, problemResponses } from './schemas.js';
import { download, exportId, exportList, exportRequest, snapshot } from './statement-export-schema.js';
import { downloadStatement, header, makeStatement } from './statement-export-store.js';

const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const spec = (operationId: string, summary: string, it: string, description: string) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Books'], headers, security,
  description: description + ' All five company permissions are required.',
  'x-openfatture-scopes': ['exports:read', 'statements:read', 'collections:read', 'invoices:read', 'received_invoices:read'],
});

export function statementExportRoutes(app: FastifyInstance, ports: PeriodPorts) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { storage } = ports;
  const repo = storage.repository;
  async function access(request: FastifyRequest, reply: FastifyReply) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    for (const action of ['exports.read', 'statements.read', 'collections.read', 'invoices.read', 'received_invoices.read'] as const) {
      requirePermission(ctx.subject, action);
    }
    return ctx;
  }
  api.post('/statement_exports', {
    schema: {
      ...spec('createStatementExport', 'Freeze statement reconciliation', 'Salva la riconciliazione bancaria',
        'Pair the selected monthly report and digest with the latest observed matches. All postings through the cutoff must agree. Includes earlier entries and only connected later history. Repeat after adjustments for a new snapshot. Up to 15,000 source rows, 32 MiB of sources and 3 MiB of canonical report.'),
      body: exportRequest, response: { 201: json('Frozen matching report.', snapshot),
        200: json('Identical report already saved.', snapshot), ...problemResponses },
    },
  }, async (request, reply) => {
    const result = await makeStatement(ports, await access(request, reply), request.body);
    return reply.code(result.created ? 201 : 200).send(result.data);
  });
  api.get('/statement_exports', {
    schema: {
      ...spec('listStatementExports', 'List statement reports', 'Elenca le riconciliazioni salvate',
        'Filter by the exact monthly report ID. Follow next_cursor even on an empty page. Digests and totals remain after working files expire.'),
      querystring: listQuerySchema.extend({ period_export: periodId.optional() }),
      'x-openfatture-default-sort': 'id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Statement reports.', exportList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { period_export, cursor, limit } = request.query;
    const page = await repo.list(await storage.cursors(), {
      binding: { list: 'statement_exports', scope, filters: period_export ? { period_export } : {} }, query: statementExportQuery(scope),
      keep: raw => !period_export || header(scope, raw).period_export === period_export,
      consistent: true, limit, ...(cursor ? { cursor } : {}),
    });
    if (page.next_cursor) {
      const url = new URL(request.url, 'https://api.openfatture.com');
      url.searchParams.set('cursor', page.next_cursor);
      reply.header('Link', '<' + url.pathname + url.search + '>; rel="next"');
    }
    return { object: 'list' as const, data: page.items.map(raw => header(scope, raw)), has_more: page.has_more, next_cursor: page.next_cursor };
  });
  api.get('/statement_exports/:id', {
    schema: {
      ...spec('retrieveStatementExport', 'Download a matching report', 'Scarica la riconciliazione bancaria',
        'Verify the digest of the report object and pair it with the original monthly file using period_export and period_sha256. Save both privately. Working bytes expire after 90 days in test and 400 in live.'),
      params: z.object({ id: exportId }), response: { 200: json('Verified report and summary.', download), ...problemResponses },
    },
  }, async (request, reply) => downloadStatement(ports, (await access(request, reply)).scope, request.params.id));
}

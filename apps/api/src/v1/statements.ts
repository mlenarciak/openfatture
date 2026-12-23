import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { statementQuery, type Storage } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { json, problemResponses } from './schemas.js';
import { movement, movementId, movementInput, movementList, statementFilter } from './statements-schema.js';
import { checkMovement, importMovement, readMovement } from './statements-store.js';

const path = '/statement_movements';
const params = z.object({ id: movementId });
const spec = (operationId: string, summary: string, it: string, description: string, write = false) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Collections'],
  description: description + ' All four company permissions are required. No bank connection or money transfer.',
  headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
  security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] as Record<string, string[]>[],
  'x-openfatture-scopes': [write ? 'statements:write' : 'statements:read', 'collections:read', 'invoices:read', 'received_invoices:read'],
});
function link(request: FastifyRequest, reply: FastifyReply, cursor: string | null) {
  if (!cursor) return;
  const url = new URL(request.url, 'https://api.openfatture.com');
  url.searchParams.set('cursor', cursor);
  reply.header('Link', '<' + url.pathname + url.search + '>; rel="next"');
}

export function statementRoutes(app: FastifyInstance, storage: Storage, clock: () => Date) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;
  async function access(request: FastifyRequest, reply: FastifyReply, write = false) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    requirePermission(ctx.subject, write ? 'statements.write' : 'statements.read');
    requirePermission(ctx.subject, 'collections.read');
    requirePermission(ctx.subject, 'invoices.read');
    requirePermission(ctx.subject, 'received_invoices.read');
    return ctx;
  }
  api.post(path, {
    schema: {
      ...spec('importStatementMovement', 'Import one bank statement entry', 'Importa un movimento da estratto conto',
        'Record a posted EUR entry with a stable account alias and digests only. An overlapping statement returns the current entry with its original evidence. The same account and reference with different booking details returns 409. No sale, payable or payment is created.', true),
      body: movementInput, response: {
        201: json('Statement entry recorded.', movement), 200: json('Previously recorded entry.', movement), ...problemResponses,
      },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, true);
    const result = await importMovement(storage, ctx, request.body, clock());
    return reply.code(result.created ? 201 : 200).send(result.data);
  });
  api.get(path + '/:id', {
    schema: {
      ...spec('retrieveStatementMovement', 'Retrieve a bank statement entry', 'Leggi un movimento da estratto conto',
        'Review the booking and the amount that is still unmatched. An excluded entry keeps its original remaining amount for audit.'),
      params, response: { 200: json('Current movement.', movement), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply);
    return readMovement(storage, ctx.scope, request.params.id);
  });
  api.get(path, {
    schema: {
      ...spec('listStatementMovements', 'List bank statement entries', 'Elenca i movimenti da estratto conto',
        'Filter by booking month, account, direction and current state. Newest import ID first. Filters can leave empty pages, so follow every cursor.'),
      querystring: statementFilter, 'x-openfatture-default-sort': 'id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Statement entries.', movementList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { cursor, limit, ...filters } = request.query;
    const page = await repo.list(await storage.cursors(), {
      binding: { list: 'statement_movements', scope, filters }, query: statementQuery(scope),
      limit, consistent: true, ...(cursor && { cursor }),
    });
    const data = page.items.map(raw => checkMovement(scope, raw)).filter(row =>
      (!filters.period || row.date.startsWith(filters.period)) && (!filters.direction || row.direction === filters.direction) &&
      (!filters.account || row.account === filters.account) && (!filters.state || row.state === filters.state));
    link(request, reply, page.next_cursor);
    return { object: 'list' as const, data, has_more: page.has_more, next_cursor: page.next_cursor };
  });
}

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listQuerySchema, statementQuery, type Storage } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { json, problemResponses } from './schemas.js';
import { paymentId } from './collections-schema.js';
import { adjust } from './statement-matching.js';
import { candidates } from './statement-candidates.js';
import { adjustment, adjustmentInput, adjustmentList, paymentFilter, paymentReconciliation, paymentReconciliationList } from './statement-matching-schema.js';
import { inspectCash } from './statement-payment.js';
import { activity } from './statements-review.js';
import { movement, movementId, movementInput, movementList, statementFilter } from './statements-schema.js';
import { checkMovement, importMovement, readMovement } from './statements-store.js';

const path = '/statement_movements';
const params = z.object({ id: movementId });
const spec = (operationId: string, summary: string, it: string, description: string, write = false, match = false) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Collections'],
  description: description + ' All four company permissions are required. No bank connection or money transfer.',
  headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
  security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] as Record<string, string[]>[],
  'x-openfatture-scopes': [write ? 'statements:write' : 'statements:read', match ? 'collections:write' : 'collections:read', 'invoices:read', 'received_invoices:read'],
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
  async function access(request: FastifyRequest, reply: FastifyReply, write = false, match = false) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    requirePermission(ctx.subject, write ? 'statements.write' : 'statements.read');
    requirePermission(ctx.subject, match ? 'collections.write' : 'collections.read');
    requirePermission(ctx.subject, 'invoices.read');
    requirePermission(ctx.subject, 'received_invoices.read');
    return ctx;
  }
  const journal = {
    querystring: listQuerySchema, 'x-openfatture-default-sort': 'version desc', 'x-openfatture-response-headers': { 200: ['Link'] },
  };
  api.get('/payment_reconciliations', {
    schema: {
      ...spec('listPaymentReconciliations', 'Find payments for statement review', 'Cerca incassi e pagamenti da abbinare',
        'Up to ten payments or reversals examined in descending payment ID order. Default to eligible balances with money left to match. Filter by cash date month, direction, side, document or state and follow cursors through empty pages. No automatic matching.'),
      querystring: paymentFilter, 'x-openfatture-default-sort': 'payment.id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Payment headers with current matching balances.', paymentReconciliationList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const page = await candidates(storage, scope, request.query);
    link(request, reply, page.next_cursor);
    return page;
  });
  api.get('/payments/:id/reconciliation', {
    schema: {
      ...spec('retrievePaymentReconciliation', 'Review a payment against statements', 'Verifica un pagamento rispetto agli estratti conto',
        'Check the original payment or reversal and its remaining amount before allocating. A clerical correction cancels both entries for matching. A real return has the opposite direction. Newest payment version first, up to 20 entries per page.'),
      ...journal, 'x-openfatture-default-sort': 'payment_version desc', params: z.object({ id: paymentId }),
      response: { 200: json('Payment and statement links.', paymentReconciliation), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { data } = await inspectCash(storage, scope, request.params.id);
    const entries = await activity(storage, scope, data, request.query);
    link(request, reply, entries.next_cursor);
    return { object: 'payment_reconciliation' as const, ...data, ...entries };
  });
  const adjustments = path + '/:id/adjustments';
  api.get(adjustments, {
    schema: {
      ...spec('listStatementAdjustments', 'Review statement matches', 'Controlla gli abbinamenti del movimento',
        'Read the statement entry and a page of its allocations, releases, exclusions and reopenings, newest movement version first. Up to 20 entries per page. Restart if the head changes.'),
      ...journal, params, response: { 200: json('Statement entry and latest adjustments.', adjustmentList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const data = await readMovement(storage, scope, request.params.id);
    const entries = await activity(storage, scope, data, request.query);
    link(request, reply, entries.next_cursor);
    return { object: 'statement_adjustment_list' as const, movement: data, ...entries };
  });
  api.post(adjustments, {
    schema: {
      ...spec('adjustStatementMovement', 'Match a statement entry or correct a decision', 'Abbina un movimento o rettifica una decisione',
        'Use the current version and review digests. Allocate a positive portion of an eligible payment or release a whole allocation by movement version. Exclude an unmatched entry or reopen an excluded one. This never changes the payment or invoice. Repeat the identical request as the same actor for recovery.', true, true),
      params, body: adjustmentInput, response: {
        201: json('Adjustment recorded.', adjustment), 200: json('Original adjustment on replay.', adjustment), ...problemResponses,
      },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, true, true);
    const result = await adjust(storage, ctx, request.params.id, request.body, clock());
    return reply.code(result.created ? 201 : 200).send(result.data);
  });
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

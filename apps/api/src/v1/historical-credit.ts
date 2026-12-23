import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { historicalCreditQuery, listQuerySchema } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { damaged } from './collections-balance.js';
import { basis, review, reviewPage, reviewRequest } from './historical-credit-schema.js';
import { decide, inspectBasis, parseReview } from './historical-credit-store.js';
import { importId } from './history-schema.js';
import { readImport } from './history-store.js';
import { fileRoute } from './invoice-files.js';
import type { PurchasePorts } from './purchases-files.js';
import { json, problemResponses } from './schemas.js';

const common = {
  tags: ['History'], params: z.object({ id: importId }),
  headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
  security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] as Record<string, string[]>[],
  'x-openfatture-scopes': ['exports:read', 'invoices:read'],
};

export function historicalCreditRoutes(app: FastifyInstance, ports: PurchasePorts) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { storage } = ports;
  const repo = storage.repository;

  async function access(request: FastifyRequest, reply: FastifyReply, write = false) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    requirePermission(ctx.subject, 'exports.read');
    requirePermission(ctx.subject, 'invoices.read');
    if (write) requirePermission(ctx.subject, 'historical_credit.review');
    return ctx;
  }
  api.get('/invoice_imports/:id/credit_basis', {
    config: fileRoute.config,
    schema: {
      ...common, operationId: 'retrieveHistoricalCreditBasis', summary: 'Reconcile an imported sale and its earlier credits',
      'x-i18n': { it: { summary: 'Riconcilia una vendita importata e le note di credito precedenti' } },
      description: 'Read an imported ordinary domestic TD01, match each uploaded receipt to its exact original and compute residual net, VAT and gross after reconciled imports for each rate. Both scopes are required. No authentication of provider evidence or change to the original.',
      response: { 200: json('Evidence, current decision and any blocking reason.', basis), ...problemResponses },
    },
  }, async (request, reply) => (await inspectBasis(ports, await access(request, reply), request.params.id)).view);
  api.post('/invoice_imports/:id/credit_reviews', {
    config: fileRoute.config,
    schema: {
      ...common, operationId: 'recordHistoricalCreditReview', summary: 'Record or withdraw an owner review of a prior sale',
      'x-i18n': { it: { summary: 'Registra o ritira la verifica di una vendita precedente' } },
      headers: z.object({ 'openfatture-company': z.string(), 'openfatture-mode': z.enum(['test', 'live']) }),
      security: [{ session: [] }] as Record<string, string[]>[], 'x-openfatture-scopes': [],
      description: 'Direct owner session only. Confirm all prior credits in journal order, the original and the digest of separate register evidence after stopping the previous writer. A new import or profile change requires a fresh decision. Withdraw by the latest approval digest. Neither action assigns a number or sends an invoice.',
      body: reviewRequest,
      response: { 201: json('Owner decision.', review), 200: json('Exact retry by this owner.', review), ...problemResponses },
    },
  }, async (request, reply) => {
    const result = await decide(ports, await access(request, reply, true), request.params.id, request.body);
    return reply.code(result.created ? 201 : 200).send(result.data);
  });
  api.get('/invoice_imports/:id/credit_reviews', {
    schema: {
      ...common, operationId: 'listHistoricalCreditReviews', summary: 'List credit decisions for an imported original',
      'x-i18n': { it: { summary: 'Elenca le verifiche per le note su un originale importato' } },
      description: 'Newest first, including approvals and withdrawals across revisions of the same original. Both read scopes are required. Use the current basis to check eligibility.',
      querystring: listQuerySchema, 'x-openfatture-default-sort': 'sequence desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Owner decisions for these exact bytes.', reviewPage), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { id } = request.params;
    const hash = (await readImport(repo, scope, id)).files[0]?.sha256;
    if (!hash) throw damaged();
    const { cursor, limit } = request.query;
    const result = await repo.list(await storage.cursors(), {
      binding: { list: 'historical_credit_reviews', scope, filters: { id } }, query: historicalCreditQuery(scope, hash),
      limit, consistent: true, ...(cursor ? { cursor } : {}),
    });
    if (result.next_cursor) reply.header('Link', `</v1/invoice_imports/${id}/credit_reviews?${new URLSearchParams({ cursor: result.next_cursor, limit: String(limit) })}>; rel="next"`);
    return { object: 'list' as const, data: result.items.map(row => parseReview(scope, hash, row)), has_more: result.has_more, next_cursor: result.next_cursor };
  });
}

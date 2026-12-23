import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { quoteQuery, type Storage } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { nextPage, type PrepareSale } from './commercial.js';
import { convertQuote } from './quote-conversion.js';
import { decisionInput, draftInput, quote, quoteFilter, quoteId, quoteInput, quoteList } from './quotes-schema.js';
import { checked, createQuote, presentQuote, quoteSummary, readQuote, recordDecision } from './quotes-store.js';
import { json, problemResponses } from './schemas.js';

const path = '/quotes';
const params = z.object({ id: quoteId });
const spec = (operationId: string, summary: string, it: string, description: string, scopes = ['quotes:read']) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Invoices'],
  description: description + ' Quotes are commercial documents. No fiscal number, receivable or SdI transmission is created.',
  headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
  security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] as Record<string, string[]>[],
  'x-openfatture-scopes': scopes,
});
export function quoteRoutes(app: FastifyInstance, storage: Storage, now: () => Date, prepare: PrepareSale) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;
  async function access(request: FastifyRequest, reply: FastifyReply, action: 'quotes.read' | 'quotes.write' | 'quotes.decide') {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    requirePermission(ctx.subject, action);
    return ctx;
  }
  api.post(path, {
    schema: {
      ...spec('createQuote', 'Save a reviewed quote', 'Salva un preventivo verificato',
        'Use today in Rome and the review hash from previewInvoice. Submit the same positive TD01 offer under RF01 or RF19. A saved customer also requires customers:read. Repeat the same request as the same actor for recovery. The reference stays reserved in the company and mode.',
        ['quotes:write', 'invoices:read']),
      body: quoteInput, 'x-openfatture-response-headers': { 201: ['Location'] },
      response: { 201: json('Frozen offer.', quote), 200: json('The original offer with its current decision.', quote), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, 'quotes.write');
    requirePermission(ctx.subject, 'invoices.read');
    const stamp = now();
    const result = await createQuote(storage, ctx, request.body, prepare, stamp, request.locale!);
    if (result.created) reply.header('Location', '/v1/quotes/' + result.row.id).code(201);
    return presentQuote(result.row, stamp);
  });
  api.get(path, {
    schema: {
      ...spec('listQuotes', 'List quotes and outcomes', 'Elenca preventivi ed esiti',
        'Newest IDs first. Status is evaluated at read time. Follow the cursor even through empty filtered pages.'),
      querystring: quoteFilter, 'x-openfatture-default-sort': 'id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Commercial headers and draft links.', quoteList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply, 'quotes.read');
    const { cursor, limit, ...filters } = request.query;
    const page = await repo.list(await storage.cursors(), {
      binding: { list: 'quotes', scope, filters }, query: quoteQuery(scope), limit, consistent: true, ...(cursor && { cursor }),
    });
    const stamp = now();
    const data = page.items.map(raw => quoteSummary(checked(scope, raw), stamp)).filter(row => !filters.status || row.status === filters.status);
    nextPage(request, reply, page.next_cursor);
    return { object: 'list' as const, data, has_more: page.has_more, next_cursor: page.next_cursor };
  });
  api.get(path + '/:id', {
    schema: {
      ...spec('retrieveQuote', 'Inspect a quote', 'Controlla un preventivo',
        'Read the original terms, the reported decision and the permanent link to any converted draft. Fetch that invoice separately to check changes or deletion.'),
      params, response: { 200: json('The offer and its current status.', quote), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, 'quotes.read');
    return presentQuote(await readQuote(storage, ctx.scope, request.params.id), now());
  });
  api.post(path + '/:id/decisions', {
    schema: {
      ...spec('recordQuoteDecision', 'Record a quote decision', 'Registra l’esito di un preventivo',
        'Record one acceptance, refusal or withdrawal by the expiry date. A caller attests to external evidence. OpenFatture never verifies the signature or sends a message. The same actor can retry identical evidence.',
        ['quotes:decide']),
      params, body: decisionInput, response: { 200: json('Quote with its decision.', quote), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, 'quotes.decide');
    const stamp = now();
    return presentQuote(await recordDecision(storage, ctx, request.params.id, request.body, stamp), stamp);
  });
  api.post(path + '/:id/draft', {
    schema: {
      ...spec('convertQuote', 'Convert an accepted quote to one draft', 'Converti un preventivo accettato in una bozza',
        'Check the exact accepted amount, date and decision. The issuer, buyer, rules and terms must still match. A saved customer also requires customers:read. An identical retry returns the original draft link, even if the draft was deleted.',
        ['quotes:write', 'invoices:write']),
      params, body: draftInput, response: { 200: json('Quote with its permanent invoice link.', quote), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, 'quotes.write');
    const stamp = now();
    return presentQuote(await convertQuote(storage, ctx, request.params.id, request.body, prepare, stamp, request.locale!), stamp);
  });
}

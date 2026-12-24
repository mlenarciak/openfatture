import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { foreignPurchaseQuery, selfInvoiceQuery } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { nextPage } from './commercial.js';
import { ProblemError } from './errors/problem.js';
import { inspectPurchase, type Services } from './foreign-review.js';
import {
  create, draftId, input, invoices, listDrafts, listSources, preview, purchase, purchases,
  self, sourceId, sourceSummary,
} from './foreign-schemas.js';
import { checkEntry, checkSource, readDraft, readSource, recordPurchase } from './foreign-store.js';
import { fileRoute } from './invoice-files.js';
import { json, problemResponses } from './schemas.js';
import { history, request as simulationRequest, simulation } from './self-invoice-schemas.js';
import { historyFor, simulate, trialXML } from './self-invoice-simulations.js';

const sources = '/foreign_purchases';
const drafts = '/self_invoices';
const spec = (operationId: string, summary: string, it: string, description: string, write = false) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Purchases'],
  description: description + ' No fiscal number, payment, posting, transmission or sales revenue.',
  headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
  security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] as Record<string, string[]>[],
  'x-openfatture-scopes': [write ? 'self_invoices:write' : 'self_invoices:read', 'company:read'],
});
export function foreignRoutes(app: FastifyInstance, services: Services) {
  const { storage, now } = services;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;
  async function access(request: FastifyRequest, reply: FastifyReply, write = false, sandbox = false) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    if (sandbox && ctx.mode !== 'test') throw new ProblemError('route_not_found');
    requirePermission(ctx.subject, write ? 'self_invoices.write' : 'self_invoices.read');
    requirePermission(ctx.subject, 'company.read');
    return ctx;
  }
  const simulations = '/test_helpers/self_invoices/:id/simulations';
  const trial = (operation: string, title: string, it: string, details: string, write = false) => ({
    ...spec(operation, title, it, 'Test only, 404 in live. ' + details, write), tags: ['Test helpers'],
    params: z.object({ id: draftId }),
  });
  api.get(simulations, {
    schema: {
      ...trial('listSelfInvoiceSimulations', 'Check the test history for a self-invoice', 'Consulta le prove di un’autofattura',
        'Each test is independent. Use next_attempt to run another scenario, up to 20 per draft.'),
      response: { 200: json('Trials in attempt order and the next available attempt.', history), ...problemResponses },
    },
  }, async (request, reply) => historyFor(services, (await access(request, reply, false, true)).scope, request.params.id));

  api.post(simulations, {
    ...fileRoute,
    schema: {
      ...trial('simulateSelfInvoice', 'Simulate a self-invoice outcome', 'Simula un esito per un’autofattura',
        'Choose an outcome to exercise. Recheck the approved example and store the marked XML with an annual sandbox number. The draft stays unnumbered. Retry the same attempt, actor, outcome and digest to recover a lost response.', true),
      body: simulationRequest,
      response: { 201: json('New test result.', simulation), 200: json('Same test result.', simulation), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, true, true);
    const result = await simulate(services, ctx, request.params.id, request.body, request.locale!);
    return reply.code(result.created ? 201 : 200).send(result.data);
  });

  api.get(simulations + '/:attempt/xml', {
    schema: {
      ...trial('downloadSelfInvoiceSimulation', 'Download the marked XML for a test', 'Scarica il file XML della prova',
        'Return the exact XML saved for this simulation. Compare the bytes and SHA-256 with that attempt. Never submit this file.'),
      params: z.object({ id: draftId, attempt: z.string().regex(/^(?:[1-9]|1\d|20)$/) }),
      response: {
        200: { description: 'Marked sandbox XML as an attachment.', content: { 'application/xml': { schema: z.string() } } },
        ...problemResponses,
      },
    },
  }, async (request, reply) => {
    const { id, attempt } = request.params;
    const { scope } = await access(request, reply, false, true);
    const xml = await trialXML(services, scope, id, Number(attempt));
    return reply.type('application/xml; charset=utf-8').header('Content-Disposition', `attachment; filename="TEST-${id}-${attempt}.xml"`).send(xml);
  });

  api.post(sources + '/preview', {
    ...fileRoute,
    schema: {
      ...spec('previewForeignPurchase', 'Review a foreign purchase', 'Verifica un acquisto estero',
        'One EUR transaction on an original retained by the buyer. Check classification, amounts, dates and the marked XML example for applicable TD17, TD18 or TD19 cases. No record is saved. Live review requires an active direct company.'),
      body: input, response: { 200: json('Review the buyer, supplier, document and treatment, then retain review_sha256.', preview), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply);
    return inspectPurchase(services, ctx, request.body.purchase, now(), request.locale!);
  });
  api.post(sources, {
    ...fileRoute,
    schema: {
      ...spec('createForeignPurchase', 'Record a foreign purchase', 'Registra un acquisto estero',
        'Confirm a current review and check other reporting channels. Save an immutable source and, when applicable, one unnumbered self-invoice draft. A supplier number or original file cannot be reused. Identical retries by the same actor recover the result.', true),
      body: create, 'x-openfatture-response-headers': { 201: ['Location'] },
      response: { 201: json('New purchase record.', purchase), 200: json('Existing purchase from the same confirmed request.', purchase), ...problemResponses },
    },
  }, async (request, reply) => {
    const result = await recordPurchase(services, await access(request, reply, true), request.body, now(), request.locale!);
    if (result.created) reply.header('Location', '/v1' + sources + '/' + result.data.id).code(201);
    return result.data;
  });
  api.get(sources, {
    schema: {
      ...spec('listForeignPurchases', 'List foreign purchases', 'Elenca gli acquisti esteri',
        'Includes transactions outside reporting. Filter by the chosen purchase case. Follow the cursor even through empty filtered pages.'),
      querystring: listSources, 'x-openfatture-default-sort': 'id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Purchases with the original reference and any linked draft.', purchases), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { cursor, limit, ...filters } = request.query;
    const page = await repo.list(await storage.cursors(), {
      binding: { list: 'foreign_purchases', scope, filters }, query: foreignPurchaseQuery(scope), consistent: true, limit,
      ...(cursor && { cursor }),
    });
    const data = page.items.map(raw => sourceSummary(checkSource(scope, raw))).filter(row => !filters.kind || row.kind === filters.kind);
    nextPage(request, reply, page.next_cursor);
    return { object: 'list' as const, data, has_more: page.has_more, next_cursor: page.next_cursor };
  });
  api.get(sources + '/:id', {
    schema: {
      ...spec('retrieveForeignPurchase', 'Retrieve a foreign purchase', 'Consulta un acquisto estero',
        'Review the original fingerprint, buyer, classification, checks and draft link. The evidence file remains with the buyer.'),
      params: z.object({ id: sourceId }), response: { 200: json('Recorded foreign purchase.', purchase), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { request_sha256: _private, ...data } = await readSource(storage, scope, request.params.id);
    return data;
  });
  api.get(drafts, {
    schema: {
      ...spec('listSelfInvoices', 'List self-invoices', 'Elenca le autofatture',
        'Filter by document date and type. The date index can lag. Follow the cursor even through empty filtered pages. For a newly created draft, follow the ID on the purchase.'),
      querystring: listDrafts, 'x-openfatture-default-sort': 'date desc, id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Self-invoice register by document date.', invoices), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { cursor, limit, ...filters } = request.query;
    const { date_from: from, date_to: to, document_type } = filters;
    if (from && to && from > to) throw new ProblemError('validation_failed');
    const page = await repo.list(await storage.cursors(), {
      binding: { list: 'self_invoices', scope, filters }, limit, ...(cursor && { cursor }),
      query: selfInvoiceQuery(scope, { ...(from && { from }), ...(to && { to }) }),
    });
    const data = page.items.map(raw => checkEntry(scope, raw)).filter(row => !document_type || row.document_type === document_type);
    nextPage(request, reply, page.next_cursor);
    return { object: 'list' as const, data, has_more: page.has_more, next_cursor: page.next_cursor };
  });
  api.get(drafts + '/:id', {
    schema: {
      ...spec('retrieveSelfInvoice', 'Retrieve a self-invoice', 'Consulta un’autofattura',
        'Read the supplier, Italian buyer, original reference, tax summaries and proposed date from the reviewed source.'),
      params: z.object({ id: draftId }), response: { 200: json('Self-invoice draft and linked source.', self), ...problemResponses },
    },
  }, async (request, reply) => readDraft(storage, (await access(request, reply)).scope, request.params.id));
}

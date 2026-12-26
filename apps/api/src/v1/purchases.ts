import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { MAX_EVIDENCE_BYTES } from '../artifacts.js';
import { classificationQuery, decisionQuery, listQuerySchema, purchaseQuery, receivedInvoiceListQuery, toList, type TenantScope } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { ProblemError } from './errors/problem.js';
import { fileRoute, sha256 } from './invoice-files.js';
import { approvedPurchase, classificationPage, classify } from './purchase-classification.js';
import { classification, classificationInput, classificationList } from './purchase-classification-schema.js';
import { searchInbox } from './purchase-inbox.js';
import { inboxPage, inboxPaging, inboxSearch } from './purchase-inbox-schema.js';
import { decide } from './purchases-decisions.js';
import { partBytes, simulate, source, type PurchasePorts } from './purchases-files.js';
import { inspectDeliveryForPurchase } from './purchases-inspection.js';
import {
  decisionRequest, detail, download, fileKind, purchase, purchaseId, purchaseList, receivedIdSchema, review, reviewList, simulation, testInput, testList,
} from './purchases-schema.js';
import { purchaseReviewSummary, summaryHeaders } from './review-summary.js';
import { json, problemResponses } from './schemas.js';

const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const read = ['received_invoices:read'];
const write = [...read, 'received_invoices:review'];
const params = z.object({ id: receivedIdSchema });
const spec = (operationId: string, summary: string, it: string, description: string, scopes = read, sandbox = false) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, description, tags: [sandbox ? 'Test helpers' : 'Purchases'], security, headers,
  'x-openfatture-scopes': scopes,
});
const list = (sort: string) => ({
  querystring: listQuerySchema, 'x-openfatture-default-sort': sort, 'x-openfatture-response-headers': { 200: ['Link'] },
});

export function purchaseRoutes(app: FastifyInstance, ports: PurchasePorts) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { storage } = ports;
  const repo = storage.repository;
  async function access(request: FastifyRequest, reply: FastifyReply, change = false, test = false) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    if (test && ctx.mode !== 'test') throw new ProblemError('route_not_found');
    requirePermission(ctx.subject, 'received_invoices.read');
    if (change) {
      requirePermission(ctx.subject, 'received_invoices.review');
      if (ctx.subject.kind === 'key' && (ctx.subject.agent || ctx.subject.scopes === null)) throw new ProblemError('permission_denied');
    }
    return ctx;
  }
  async function page(request: FastifyRequest, reply: FastifyReply, scope: TenantScope, kind: 'simulations' | 'purchases' | 'reviews' | 'classifications', id?: string) {
    const { limit, cursor } = request.query as { limit: number; cursor?: string };
    const result = await repo.list(await storage.cursors(), {
      binding: { list: kind, scope, filters: id ? { id } : {} },
      query: kind === 'simulations' ? receivedInvoiceListQuery(scope) :
        kind === 'classifications' && id ? classificationQuery(scope, id) : id ? decisionQuery(scope, id) : purchaseQuery(scope),
      limit, ...(cursor !== undefined ? { cursor } : {}), ...(kind !== 'simulations' && { consistent: true }),
    });
    if (result.next_cursor) reply.header('Link', '<' + request.url.split('?')[0] + '?' +
      new URLSearchParams({ limit: String(limit), cursor: result.next_cursor }) + '>; rel="next"');
    return result;
  }

  api.post('/test_helpers/received_invoices', {
    ...fileRoute,
    schema: {
      ...spec('simulateReceivedInvoice', 'Simulate an incoming file', 'Simula una fattura ricevuta',
        'Test mode only, 404 in live. Keep exact synthetic bytes with generated metadata in the selected sandbox. Repeat an identical delivery safely. No production lookup or SdI reply. Both scopes required.', write, true),
      body: testInput, response: { 201: json('Test delivery created.', simulation), 200: json('Same delivery.', simulation), ...problemResponses },
    },
  }, async (request, reply) => {
    const result = await simulate(ports, await access(request, reply, true, true), request.body);
    return reply.code(result.created ? 201 : 200).send(result.data);
  });

  api.get('/test_helpers/received_invoices', {
    schema: {
      ...spec('listSimulatedReceivedInvoices', 'List test deliveries', 'Elenca le consegne di prova',
        'Test mode only, 404 in live. Simulated files are separate from the verified live inbox.', read, true),
      ...list('received_at desc, id desc'), response: { 200: json('Simulated files.', testList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply, false, true);
    return toList(await page(request, reply, scope, 'simulations'), item => simulation.parse(item));
  });

  api.get('/received_invoices/:id', {
    schema: {
      ...spec('retrieveReceivedInvoice', 'Inspect a received file and its bodies', 'Controlla un file ricevuto e i singoli corpi',
        'Checks the original, metadata, buyer, each document, current decision and duplicate risk. Read the file and body issues separately. A test file belongs only to its sandbox.'),
      params, response: { 200: json('Purchase review by body.', detail), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    return (await inspectDeliveryForPurchase(ports, scope, request.params.id, request.locale!)).data;
  });

  api.get('/received_invoices/:id/files/:kind', {
    schema: {
      ...spec('retrieveReceivedFile', 'Download original or metadata bytes', 'Scarica originale o metadati',
        'Get a verified original or associated metadata in base64. Use the private XML download link for live originals over 4 MiB. Embedded attachments stay in the original.'),
      params: params.extend({ kind: fileKind }), response: { 200: json('Exact file bytes.', download), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { id, kind } = request.params;
    const record = await source(ports, scope, id);
    const bytes = await partBytes(ports, scope, record, kind);
    if (!bytes) throw new ProblemError('evidence_unavailable');
    if (bytes.length > MAX_EVIDENCE_BYTES) throw new ProblemError('payload_too_large');
    return { object: 'received_file' as const, received_invoice: id, livemode: record.livemode, kind,
      bytes: bytes.length, sha256: sha256(bytes), content_base64: bytes.toString('base64') };
  });

  api.post('/received_invoices/:id/reviews', {
    schema: {
      ...spec('reviewReceivedInvoice', 'Record a purchase decision', 'Registra la decisione su un acquisto',
        'Check the file digest and current body version. Hold or exclude with a reason, reopen for review, or approve one eligible domestic TD01 EUR payable with its expected amount. Approval is final and duplicate guarded. Accounting decisions never change the SdI delivery or move funds. Both scopes required.', write),
      params, body: decisionRequest, response: { 200: json('Decision or exact retry.', review), ...problemResponses },
    },
  }, async (request, reply) => decide(ports, await access(request, reply, true), request.params.id, request.body, request.locale!));

  api.get('/received_invoices/:id/reviews', {
    schema: {
      ...spec('listPurchaseReviews', 'List accounting decisions', 'Elenca le decisioni contabili',
        'Immutable review history for this file, including the operator, body, version and reason. Use the version to order decisions on the same body.'),
      params, ...list('id desc'), response: { 200: json('Review history.', reviewList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    await source(ports, scope, request.params.id);
    return toList(await page(request, reply, scope, 'reviews', request.params.id), item => review.parse(item));
  });

  api.get('/purchase_inbox/summary', {
    schema: {
      ...spec('getPurchaseInboxSummary', 'Count supplier reviews', 'Conta i controlli sugli acquisti',
        'One page of unfiltered inbox counts. Includes whole-file reviews and incomplete coverage. No archived content, supplier details or amounts. Use every next_cursor, even if a page has zero pending reviews.'),
      querystring: inboxPaging, 'x-openfatture-default-sort': 'received_invoice asc',
      'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Review counts for one company and mode.', purchaseReviewSummary), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const observed_at = ports.now().toISOString();
    const { company, livemode, page, has_more, next_cursor } = await searchInbox(ports, scope,
      { inspect_unindexed: false }, request.query, request.locale!, 'summary');
    summaryHeaders(request, reply, request.query.limit, next_cursor);
    return { object: 'purchase_inbox_summary' as const, company, livemode, observed_at, page, has_more, next_cursor };
  });

  api.post('/purchase_inbox/search', {
    config: fileRoute.config,
    schema: {
      ...spec('searchPurchaseInbox', 'Search inbound files and approved purchases', 'Cerca tra le fatture ricevute e gli acquisti approvati',
        'Read-only search. Send filters in the body, even if empty. Files in ascending ID order, bodies in original order. Counts apply to this page before body filters. Incomplete files may not match supplier or document filters. Follow next_cursor with the same body, even on an empty page. Read current evidence and versions before making a decision.'),
      querystring: inboxPaging, body: inboxSearch, 'x-openfatture-default-sort': 'received_invoice asc',
      response: { 200: json('Matching files and page coverage.', inboxPage), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    return searchInbox(ports, scope, request.body, request.query, request.locale!);
  });

  api.get('/purchases', {
    schema: {
      ...spec('listPurchases', 'List approved purchases', 'Elenca gli acquisti approvati',
        'Approved payables only, separate from the received files and from cash payments. Each purchase links one delivery and body.'),
      ...list('id desc'), response: { 200: json('Approved purchases.', purchaseList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    return toList(await page(request, reply, scope, 'purchases'), item => purchase.parse(item));
  });

  api.get('/purchases/:id', {
    schema: {
      ...spec('retrievePurchase', 'Retrieve an approved purchase', 'Leggi un acquisto approvato',
        'Read the original amount, invoice number, evidence digests, approval and supplier for one approved body.'),
      params: z.object({ id: purchaseId }), response: { 200: json('Approved purchase.', purchase), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    return approvedPurchase(repo, scope, request.params.id);
  });

  api.get('/purchases/:id/classifications', {
    schema: {
      ...spec('listPurchaseClassifications', 'List cost category changes', 'Elenca le modifiche della categoria di spesa',
        'Latest first. An empty first page means the approved purchase has no category. A reopened category needs review. The purchase and payable stay unchanged.'),
      params: z.object({ id: purchaseId }), ...list('version desc'),
      response: { 200: json('Cost category history.', classificationList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const source = await approvedPurchase(repo, scope, request.params.id);
    const result = await page(request, reply, scope, 'classifications', source.id);
    const data = await classificationPage(repo, scope, source, result.items);
    return { object: 'list' as const, data, has_more: result.has_more, next_cursor: result.next_cursor };
  });

  api.post('/purchases/:id/classifications', {
    schema: {
      ...spec('classifyPurchase', 'Record or reopen a cost category', 'Assegna o riapri la categoria di spesa',
        'Append one internal allocation against the approved body, source, review and previous version and digest. An identical retry by the same actor returns the original entry. A conflicting change returns 409. No changes to SdI, tax, payment, posting or prior exports.', write),
      params: z.object({ id: purchaseId }), body: classificationInput,
      response: { 201: json('Classification appended.', classification), 200: json('Exact replay.', classification), ...problemResponses },
    },
  }, async (request, reply) => {
    const result = await classify(repo, await access(request, reply, true), request.params.id, request.body, ports.now());
    return reply.code(result.created ? 201 : 200).send(result.data);
  });
}

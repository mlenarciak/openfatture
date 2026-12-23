import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { customerNoticeQuery, INVOICE_ID, listQuerySchema, type Storage } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { customerNotice, noticeInput, noticeList } from './customer-notices-schema.js';
import { logNotice, readNotice, verifiedNoticePage } from './customer-notices-store.js';
import { json, problemResponses } from './schemas.js';

const path = '/invoices/:id/transmissions/:attempt/customer_notices';
const params = z.object({ id: z.string().regex(INVOICE_ID), attempt: z.string().regex(/^[1-9][0-9]{0,3}$/) });
const spec = (operationId: string, summary: string, it: string, description: string, write = false) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, description, params, tags: ['Invoices'],
  security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] as Record<string, string[]>[],
  headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
  'x-openfatture-scopes': write ? ['invoices:read', 'communications:write', 'transmissions:write'] : ['invoices:read', 'communications:read'],
});

export function customerNoticeRoutes(app: FastifyInstance, storage: Storage, clock: () => Date) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;
  async function access(request: FastifyRequest, reply: FastifyReply, write = false) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    requirePermission(ctx.subject, 'invoices.read');
    requirePermission(ctx.subject, write ? 'communications.write' : 'communications.read');
    if (write) requirePermission(ctx.subject, 'transmissions.acknowledge');
    return ctx;
  }
  api.get(path, {
    schema: {
      ...spec('listCustomerNotices', 'Review customer contact after MC', 'Controlla gli avvisi al cliente dopo una mancata consegna',
        'For a delivery failure notice (MC), check whether somebody reported telling the customer where the original is available. The list is newest first. The review digest and previous digest refer to the current head. Start over when it changes.'),
      querystring: listQuerySchema, 'x-openfatture-default-sort': 'version desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('The MC follow-up and contact history.', noticeList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const invoice = request.params.id;
    const attempt = Number(request.params.attempt);
    const { header } = await readNotice(repo, scope, invoice, attempt);
    const { limit, cursor } = request.query;
    const result = await repo.list(await storage.cursors(), {
      binding: { list: 'customer_notices', scope, filters: { invoice, attempt, head: header.previous_sha256 } },
      query: customerNoticeQuery(scope, invoice, attempt), consistent: true, limit, ...(cursor !== undefined && { cursor }),
    });
    const data = await verifiedNoticePage(repo, scope, header, result.items, cursor === undefined, result.has_more);
    if (result.next_cursor) reply.header('Link', '<' + request.url.split('?')[0] + '?' +
      new URLSearchParams({ limit: String(limit), cursor: result.next_cursor }) + '>; rel="next"');
    return { object: 'customer_notice_list' as const, ...header, data, has_more: result.has_more, next_cursor: result.next_cursor };
  });

  api.post(path, {
    schema: {
      ...spec('recordCustomerNotice', 'Record or withdraw an MC contact report', 'Registra o ritira la dichiarazione di avviso al cliente',
        'Record a separate customer contact for the exact issued MC invoice and attempt. Record requires the channel, contact date, digest of separate evidence and confirmation of explaining availability. Withdraw requires a reason. Do not send customer details. No message is sent. Neither operation changes the fiscal outcome, the receivable or the receipt.', true),
      body: noticeInput, response: {
        201: json('Contact report recorded.', customerNotice),
        200: json('Same actor and same report at the same position.', customerNotice),
        ...problemResponses,
      },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, true);
    const result = await logNotice(repo, ctx, request.params.id, Number(request.params.attempt), request.body, clock());
    return reply.code(result.created ? 201 : 200).send(result.data);
  });
}

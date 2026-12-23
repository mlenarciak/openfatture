import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  exceptionInvoiceQuery, INVOICE_ID, keys, listQuerySchema, paymentQuery, purchaseQuery, type Storage,
} from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { damaged, inspectBalance, kindOf, notFound, sourceOf } from './collections-balance.js';
import { holdEvent, holdInput, item, itemId, itemList, paymentId, paymentInput, paymentRecord, payments, side, type OpenItem, type Payment } from './collections-schema.js';
import { checkPayment, postPayment, setHold } from './collections-store.js';
import { purchaseId } from './purchases-schema.js';
import { json, problemResponses } from './schemas.js';

const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const spec = (operationId: string, summary: string, it: string, description: string, write = false, resource?: 'invoices' | 'purchases') => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Collections'], security, headers,
  description: description + (resource ? ' Requires both the document permission and the collection permission.' :
    ' Requires collection access plus invoices:read for a receivable or received_invoices:read for a payable.'),
  'x-openfatture-scopes': [write ? 'collections:write' : 'collections:read',
    ...(resource === 'invoices' ? ['invoices:read'] : resource === 'purchases' ? ['received_invoices:read'] : ['invoices:read', 'received_invoices:read'])],
});
const params = z.object({ id: itemId });
const list = (sort: string) => ({ 'x-openfatture-default-sort': sort, 'x-openfatture-response-headers': { 200: ['Link'] } });
const openQuery = listQuerySchema.extend({
  side: side.default('receivable'), state: z.enum(['all', 'open', 'overdue', 'review', 'settled']).default('open'),
});
const next = (request: FastifyRequest, reply: FastifyReply, cursor: string | null) => {
  if (!cursor) return;
  const url = new URL(request.url, 'https://api.openfatture.com');
  url.searchParams.set('cursor', cursor);
  reply.header('Link', '<' + url.pathname + url.search + '>; rel="next"');
};
function matchesFilter(row: OpenItem, state: z.output<typeof openQuery>['state']) {
  switch (state) {
    case 'open': return row.status !== 'settled';
    case 'overdue': return row.overdue_days > 0;
    case 'review': return !!row.hold || row.credit_review || row.status === 'excess';
    case 'settled': return row.status === 'settled';
    case 'all': return true;
  }
}

export function collectionsRoutes(app: FastifyInstance, storage: Storage, clock: () => Date) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;
  async function access(request: FastifyRequest, reply: FastifyReply, category: OpenItem['side'], write = false) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    requirePermission(ctx.subject, category === 'receivable' ? 'invoices.read' : 'received_invoices.read');
    requirePermission(ctx.subject, write ? 'collections.write' : 'collections.read');
    return ctx;
  }
  api.get('/open_items', {
    schema: {
      ...spec('listOpenItems', 'List open items', 'Elenca le partite',
        'Issued sales including debit notes, or approved purchases. Credits reduce the original after a confirmed outcome. Filtered pages may be empty. Follow next_cursor. Overdue days use the Rome date.'),
      ...list('id desc'), querystring: openQuery, response: { 200: json('Open items.', itemList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { side: category, state, cursor, limit } = request.query;
    const { scope } = await access(request, reply, category);
    const page = await repo.list(await storage.cursors(), {
      binding: { list: 'open_items', scope, filters: { side: category, state } },
      query: category === 'receivable' ? exceptionInvoiceQuery(scope) : purchaseQuery(scope),
      keep: raw => category === 'payable' || (raw.fiscal_issuance === 'issued' && (raw.status === 'delivered' || raw.status === 'not_delivered')),
      consistent: true, limit, ...(cursor ? { cursor } : {}),
    });
    next(request, reply, page.next_cursor);
    const data: OpenItem[] = [];
    const stamp = clock();
    // Bound concurrent reads and return the source cursor even on a page containing only credit notes.
    for (let offset = 0; offset < page.items.length; offset += 6) {
      const current = await Promise.all(page.items.slice(offset, offset + 6).map(async raw => {
        const source = sourceOf(scope, raw);
        return source && (await inspectBalance(storage, scope, source.id, stamp, source)).data;
      }));
      for (const row of current) if (row && matchesFilter(row, state)) data.push(row);
    }
    return { object: 'list' as const, data, has_more: page.has_more, next_cursor: page.next_cursor };
  });

  api.get('/open_items/:id', {
    schema: {
      ...spec('retrieveOpenItem', 'Review the current balance', 'Controlla il saldo attuale',
        'Use the invoice or purchase ID. Check the current balance_token, holds, linked credits, excess cash and reminder eligibility before recording a change.'),
      params, response: { 200: json('Document and current balance.', item), ...problemResponses },
    },
  }, async (request, reply) => {
    const { id } = request.params;
    const { scope } = await access(request, reply, kindOf(id));
    return (await inspectBalance(storage, scope, id, clock())).data;
  });

  api.post('/open_items/:id/holds', {
    schema: {
      ...spec('createCollectionHold', 'Hold or resume collection', 'Sospendi o riattiva una partita',
        'Set a reason to block collection and reminder eligibility. Set reason to null to release the hold. Neither action changes the invoice or contacts anyone.', true),
      params, body: holdInput, response: { 200: json('Recorded hold change or the identical last action.', holdEvent), ...problemResponses },
    },
  }, async (request, reply) => {
    const { id } = request.params;
    return setHold(storage, await access(request, reply, kindOf(id), true), id, request.body, clock());
  });

  for (const resource of ['invoices', 'purchases'] as const) {
    const sale = resource === 'invoices';
    const name = sale ? 'Invoice' : 'Purchase';
    const category = sale ? 'receivable' : 'payable';
    const route = '/' + resource + '/:id/payments';
    const params = z.object({ id: sale ? z.string().regex(INVOICE_ID) : purchaseId });
    api.get(route, {
      schema: {
        ...spec('list' + name + 'Payments', sale ? 'List invoice receipts' : 'List supplier payments',
          sale ? 'Elenca gli incassi della fattura' : 'Elenca i pagamenti al fornitore',
          'Immutable records and reversals in reverse posting order. A reversal subtracts its positive amount. Hold changes can leave gaps in the sequence.', false, resource),
        ...list('version desc'), params, querystring: listQuerySchema,
        response: { 200: json('Cash entries for this document.', payments), ...problemResponses },
      },
    }, async (request, reply) => {
      const { id } = request.params;
      const { scope } = await access(request, reply, category);
      const source = await repo.entity(scope, sale ? 'INV' : 'PUR', id);
      if (!source) throw notFound();
      const { limit, cursor } = request.query;
      const page = await repo.list(await storage.cursors(), {
        binding: { list: 'payments', scope, filters: { id } }, query: paymentQuery(scope, id),
        consistent: true, limit, ...(cursor ? { cursor } : {}),
      });
      next(request, reply, page.next_cursor);
      const data: Payment[] = [];
      for (let offset = 0; offset < page.items.length; offset += 8) {
        data.push(...await Promise.all(page.items.slice(offset, offset + 8).map(async raw => {
          const row = checkPayment(scope, raw);
          if (row.document !== id || raw.sk !== keys.paymentByVersion(scope, id, row.version).sk) throw damaged();
          const reverse = row.action === 'record' && await repo.read(scope, keys.paymentReversal(scope, row.id));
          if (reverse && reverse.document !== id) throw damaged();
          return reverse ? { ...row, reversed_by: paymentId.parse(reverse.id) } : row;
        })));
      }
      return { object: 'list' as const, data, has_more: page.has_more, next_cursor: page.next_cursor };
    });
    api.post(route, {
      schema: {
        ...spec('create' + name + 'Payment', sale ? 'Record or reverse an invoice receipt' : 'Record or reverse a supplier payment',
          sale ? 'Registra o storna un incasso' : 'Registra o storna un pagamento al fornitore',
          'Record an observed EUR amount or reverse one prior record in full. Use a unique reference and a fresh balance_token. Exact retries recover the same posting. This never transfers money or changes the fiscal state.', true, resource),
        params, body: paymentInput,
        response: { 201: json('New payment entry.', paymentRecord), 200: json('Same posting.', paymentRecord), ...problemResponses },
      },
    }, async (request, reply) => {
      const { id } = request.params;
      const result = await postPayment(storage, await access(request, reply, category, true), id, request.body, clock());
      return reply.code(result.created ? 201 : 200).send(result.data);
    });
  }
}

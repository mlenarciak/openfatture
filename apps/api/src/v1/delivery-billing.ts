import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { deliveryBillingsFor, listQuerySchema, type Storage } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { nextPage, type PrepareSale } from './commercial.js';
import { plan } from './delivery-billing-plan.js';
import { billing, billingId, billingInput, page, preview, previewInput } from './delivery-billing-schema.js';
import { linkedBilling, readBilling, reserve } from './delivery-billing-store.js';
import { noteId } from './delivery-notes-schema.js';
import { readNote } from './delivery-notes-store.js';
import { json, problemResponses } from './schemas.js';

const path = '/delivery_billings';
const read = ['delivery_notes:read', 'invoices:read'];
const spec = (operationId: string, summary: string, it: string, description: string, scopes = read) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Invoices'],
  description: description + ' Scoped to one company and mode. Never numbers or sends an invoice.',
  headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
  security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] as Record<string, string[]>[],
  'x-openfatture-scopes': scopes,
});

export function deliveryBillingRoutes(app: FastifyInstance, storage: Storage, now: () => Date, prepare: PrepareSale) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  async function access(request: FastifyRequest, reply: FastifyReply, operation: 'preview' | 'commit' | 'read') {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, storage.repository);
    requirePermission(ctx.subject, operation === 'commit' ? 'delivery_notes.write' : 'delivery_notes.read');
    requirePermission(ctx.subject, operation === 'commit' ? 'drafts.write' : 'invoices.read');
    if (operation !== 'read') requirePermission(ctx.subject, 'customers.read');
    return ctx;
  }
  api.post(path + '/preview', {
    schema: {
      ...spec('previewDeliveryBilling', 'Preview a deferred sale', 'Controlla la fattura differita',
        'Check the DDT IDs, current versions, digests and line quantities for one customer and month. See the TD24 dated on the last delivery and remaining quantities before committing.',
        [...read, 'customers:read']),
      body: previewInput, response: { 200: json('Unreserved selection and resulting invoice.', preview), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, 'preview');
    return (await plan(storage, ctx, request.body, prepare, request.locale!)).projected;
  });

  api.post(path, {
    schema: {
      ...spec('createDeliveryBilling', 'Reserve quantities and create a TD24 draft', 'Impegna le quantità e crea una bozza TD24',
        'Submit the identical selection with the reviewed digest and gross total. All source balances, links and the invoice draft commit together. Retry as the same actor with the same body and reference. Deleting the unnumbered draft or validly voiding it requires delivery_notes:write and releases its quantities without reusing its reference.',
        ['delivery_notes:write', 'invoices:write', 'customers:read']),
      body: billingInput, 'x-openfatture-response-headers': { 201: ['Location'] },
      response: { 201: json('Reservation and draft link.', billing), 200: json('The original result with its current release status.', billing), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, 'commit');
    const result = await reserve(storage, ctx, request.body, prepare, request.locale!, now);
    if (result.created) reply.header('Location', '/v1' + path + '/' + result.row.id).code(201);
    return result.row;
  });

  api.get(path + '/:id', {
    schema: {
      ...spec('retrieveDeliveryBilling', 'Inspect a delivery reservation', 'Controlla le quantità impegnate',
        'Follow the immutable invoice and DDT line assignments, including any later release. The remaining_after values describe the reservation instant. Read each DDT for current availability.'),
      params: z.object({ id: billingId }), response: { 200: json('One reservation.', billing), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, 'read');
    return billing.parse(await readBilling(storage, ctx.scope, request.params.id));
  });

  api.get('/delivery_notes/:id/billings', {
    schema: {
      ...spec('listDeliveryBillings', 'List a delivery note’s reservations', 'Elenca le fatture collegate al DDT',
        'See every reservation for this note, including those released. Each entry identifies all the notes on the same sale. Follow the cursor for older entries.'),
      params: z.object({ id: noteId }), querystring: listQuerySchema.extend({ limit: z.coerce.number().int().min(1).max(10).default(10) }),
      'x-openfatture-default-sort': 'id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Delivery reservation history.', page), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply, 'read');
    const { id } = request.params;
    const { cursor, limit } = request.query;
    await readNote(storage, scope, id);
    const rows = await storage.repository.list(await storage.cursors(), {
      binding: { list: 'delivery_billings', scope, filters: { id } }, query: deliveryBillingsFor(scope, id),
      limit, consistent: true, ...(cursor && { cursor }),
    });
    const data = await Promise.all(rows.items.map(link => linkedBilling(storage, scope, link, id)));
    nextPage(request, reply, rows.next_cursor);
    return { object: 'list' as const, data, has_more: rows.has_more, next_cursor: rows.next_cursor };
  });
}

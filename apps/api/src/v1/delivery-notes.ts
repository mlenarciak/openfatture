import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { deliveryNoteQuery, type Storage } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { nextPage, type PrepareSale } from './commercial.js';
import { advance, register } from './delivery-notes-actions.js';
import { cancel, create, deliveryNote, deliveryNoteList, dispatch, filter, issue, noteId, revise } from './delivery-notes-schema.js';
import { checked, header, present, readNote } from './delivery-notes-store.js';
import { json, problemResponses } from './schemas.js';

const path = '/delivery_notes';
const params = z.object({ id: noteId });
const spec = (operationId: string, summary: string, it: string, description: string, scopes: string[]) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Invoices'],
  description: description + ' Scoped to one company and mode. No email, SdI transmission or payment.',
  headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
  security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] as Record<string, string[]>[],
  'x-openfatture-scopes': scopes,
});
const found = { 200: json('Current delivery note.', deliveryNote), ...problemResponses };

export function deliveryNoteRoutes(app: FastifyInstance, storage: Storage, now: () => Date, prepare: PrepareSale) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;
  async function context(request: FastifyRequest, reply: FastifyReply, action: 'delivery_notes.read' | 'delivery_notes.write' | 'delivery_notes.issue') {
    reply.header('Cache-Control', 'private, no-store');
    const access = await companyAccess(request, repo);
    requirePermission(access.subject, action);
    return { access, now, storage, prepare, locale: request.locale! };
  }
  api.get(path, {
    schema: {
      ...spec('listDeliveryNotes', 'List delivery notes', 'Elenca i DDT',
        'Newest IDs first. Filter on the document month in Rome, the exact customer ID, reference or number and whether any shipped quantities remain. Follow the cursor even through empty pages.', ['delivery_notes:read']),
      querystring: filter, 'x-openfatture-default-sort': 'id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Delivery notes and availability.', deliveryNoteList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { access: { scope } } = await context(request, reply, 'delivery_notes.read');
    const { limit, cursor, ...filters } = request.query;
    const page = await repo.list(await storage.cursors(), {
      binding: { list: 'delivery_notes', scope, filters }, query: deliveryNoteQuery(scope), limit, consistent: true, ...(cursor && { cursor }),
    });
    const data = page.items.map(raw => header(checked(scope, raw))).filter(row =>
      (!filters.month || row.date.startsWith(filters.month)) && (!filters.customer || row.customer === filters.customer) &&
      (!filters.number || row.number === filters.number) && (!filters.reference || row.reference === filters.reference) &&
      (!filters.status || row.status === filters.status) && (!filters.available || String(row.available) === filters.available));
    nextPage(request, reply, page.next_cursor);
    return { object: 'list' as const, data, has_more: page.has_more, next_cursor: page.next_cursor };
  });
  api.post(path, {
    schema: {
      ...spec('registerDeliveryNote', 'Prepare a delivery note', 'Prepara un DDT',
        'Prepare goods for an ordinary domestic RF01 sale from an S.r.l. Include one saved business customer, positive quantities and prices, explicit units and VAT, destination and carrier when applicable. Repeating the same reference and body as the same actor returns the current record.', ['delivery_notes:write', 'customers:read']),
      body: create, 'x-openfatture-response-headers': { 201: ['Location'] },
      response: { 201: json('New unissued delivery note.', deliveryNote), ...found },
    },
  }, async (request, reply) => {
    const work = await context(request, reply, 'delivery_notes.write');
    const result = await register(work, request.body);
    if (result.created) reply.header('Location', '/v1' + path + '/' + result.row.id).code(201);
    return present(storage, work.access.scope, result.row);
  });
  api.get(path + '/:id', {
    schema: {
      ...spec('retrieveDeliveryNote', 'Inspect a delivery note', 'Controlla un DDT',
        'Read the current terms, number, handover evidence and quantities. A proposed next number is advisory until issued.', ['delivery_notes:read']),
      params, response: found,
    },
  }, async (request, reply) => {
    const { access: { scope } } = await context(request, reply, 'delivery_notes.read');
    return present(storage, scope, await readNote(storage, scope, request.params.id));
  });
  api.post(path + '/:id/revisions', {
    schema: {
      ...spec('reviseDeliveryNote', 'Revise a delivery draft', 'Modifica la bozza del DDT',
        'Replace all details on an unissued draft against its exact version and state. Recheck the latest seller and customer before issue. The commercial reference is permanent.', ['delivery_notes:write', 'customers:read']),
      params, body: revise, response: found,
    },
  }, async (request, reply) => {
    const work = await context(request, reply, 'delivery_notes.write');
    return present(storage, work.access.scope, await advance(work, request.params.id, request.body));
  });
  api.post(path + '/:id/cancel', {
    schema: {
      ...spec('cancelDeliveryDraft', 'Discard an unissued delivery note', 'Annulla un DDT in bozza',
        'Keep a cancelled record in the journal. Only applies to drafts. For an issued but unused document use the dispatch action with evidence.', ['delivery_notes:write']),
      params, body: cancel, response: found,
    },
  }, async (request, reply) => {
    const work = await context(request, reply, 'delivery_notes.write');
    return present(storage, work.access.scope, await advance(work, request.params.id, request.body));
  });
  api.post(path + '/:id/issue', {
    schema: {
      ...spec('issueDeliveryNote', 'Issue a numbered delivery note', 'Emetti un DDT numerato',
        'Only on the date of shipment in Rome, before departure. Check that the separate OF-DDT annual series is exclusive. Confirm the exact next number, state and version. Live issue requires a current active direct company. This never allocates an invoice number.', ['delivery_notes:issue', 'customers:read']),
      params, body: issue, response: found,
    },
  }, async (request, reply) => {
    const work = await context(request, reply, 'delivery_notes.issue');
    return present(storage, work.access.scope, await advance(work, request.params.id, request.body));
  });
  api.post(path + '/:id/dispatch', {
    schema: {
      ...spec('recordDeliveryDispatch', 'Record dispatch or non-use', 'Registra la spedizione o il mancato utilizzo',
        'Keep independent evidence and submit only its digest. Mark shipped once or cancel an issued but unused note before it has shipped. No number is recycled. This is a declaration by the actor.', ['delivery_notes:issue']),
      params, body: dispatch, response: found,
    },
  }, async (request, reply) => {
    const work = await context(request, reply, 'delivery_notes.issue');
    return present(storage, work.access.scope, await advance(work, request.params.id, request.body));
  });
}

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { communicationQuery, INVOICE_ID, listQuerySchema } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { notFound } from './collections-balance.js';
import { makeDraft } from './communications-draft.js';
import { inspectMessage } from './communications-preview.js';
import { draft, kind, message, messageId, messages, prepareInput, preview, previewInput, reportInput } from './communications-schema.js';
import { checkKind, listedMessage, observe, prepare } from './communications-store.js';
import { fileRoute } from './invoice-files.js';
import type { PdfOptions } from './invoice-pdf.js';
import { json, problemResponses } from './schemas.js';

const root = '/invoices/:id/communications';
const byId = root + '/:message';
const params = z.object({ id: z.string().regex(INVOICE_ID) });
const byMessage = params.extend({ message: messageId });
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const spec = (operationId: string, summary: string, it: string, detail: string, write = false) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Communications'], security, headers,
  description: detail + ' Requires invoice access and the communication permission. Reminders also require collections:read. No operation sends an email or changes the invoice.',
  'x-openfatture-scopes': ['invoices:read', write ? 'communications:write' : 'communications:read'],
});
const result = { 201: json('Recorded in this mode.', message), 200: json('The same request, with its latest status.', message), ...problemResponses };

export function communicationRoutes(app: FastifyInstance, options: PdfOptions, reauthenticate: (request: FastifyRequest) => Promise<void>) {
  const { storage, now } = options;
  const repo = storage.repository;
  const api = app.withTypeProvider<ZodTypeProvider>();
  async function access(request: FastifyRequest, reply: FastifyReply, write = false) {
    reply.header('Cache-Control', 'private, no-store');
    const current = await companyAccess(request, repo);
    requirePermission(current.subject, 'invoices.read');
    requirePermission(current.subject, write ? 'communications.write' : 'communications.read');
    return current;
  }
  api.post(root + '/preview', {
    schema: {
      ...spec('previewCommunication', 'Review a customer message', 'Verifica un messaggio al cliente',
        'Fixed template for one issued invoice. Check blocked before showing the recipient and text. A review token binds this actor, company, invoice version, customer, language, Rome day and any balance.', true),
      params, body: previewInput, response: { 200: json('The exact content or a reason to stop.', preview), ...problemResponses },
    },
  }, async (request, reply) => {
    const current = await access(request, reply, true);
    checkKind(current, request.body.kind);
    return (await inspectMessage(storage, current, request.params.id, request.body, now())).data;
  });
  api.post(root, {
    schema: {
      ...spec('prepareCommunication', 'Prepare a customer message', 'Prepara un messaggio al cliente',
        'Review both recipient and content. Capture in the test mailbox or prepare an unsent live draft. One per invoice, kind and Rome day, at most 50 per company and mode that day. Exact retries recover the same message.', true),
      params, body: prepareInput, response: result,
    },
  }, async (request, reply) => {
    const recorded = await prepare(storage, await access(request, reply, true), request.params.id, request.body, now());
    return reply.code(recorded.created ? 201 : 200).send(recorded.data);
  });
  api.get(byId + '/draft', {
    ...fileRoute,
    schema: {
      ...spec('retrieveCommunicationDraft', 'Download an unsent draft', 'Scarica la bozza da inviare',
        'Live only, by the same actor on the same Rome day, while still prepared and eligible. Save the returned eml string exactly and verify its SHA-256. A courtesy draft contains the PDF. Open in a trusted mail client and check the sender and recipient before sending.', true),
      params: byMessage, response: { 200: json('Private, unsent email for a local client.', draft), ...problemResponses },
    },
  }, (request, reply) => makeDraft(options, async refresh => {
    if (refresh) await reauthenticate(request);
    return access(request, reply, true);
  }, request.params.id, request.params.message));
  api.post(byId + '/observations', {
    schema: {
      ...spec('observeCommunication', 'Record an external outcome', 'Registra un esito esterno',
        'Report sent, failed or cancelled first. From sent, report delivered, failed, bounced or complaint. A complaint may also follow delivery. Provide the digest of separate evidence except for cancellation. A bounce or complaint suppresses the address in this company and mode. All observations are unverified.', true),
      params: byMessage, body: reportInput, response: result,
    },
  }, async (request, reply) => {
    const recorded = await observe(storage, await access(request, reply, true), request.params.id, request.params.message, request.body, now());
    return reply.code(recorded.created ? 201 : 200).send(recorded.data);
  });
  for (const mailbox of [false, true]) {
    api.get(mailbox ? '/test_mail' : root, {
      schema: {
        ...spec(mailbox ? 'listTestMail' : 'listCommunications', mailbox ? 'Inspect captured test messages' : 'Read customer correspondence',
          mailbox ? 'Consulta la posta di test' : 'Consulta i messaggi al cliente',
          mailbox ? 'Test company mailbox, grouped by kind. All addresses are synthetic. In live mode this route is unavailable.' :
            'One message kind per request. The latest status includes the actor and earlier observations. A claim of delivery is independent from SdI and payment.'),
        'x-openfatture-default-sort': 'id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
        ...(!mailbox ? { params } : {}), querystring: listQuerySchema.extend({ kind }),
        response: { 200: json('Messages in reverse ID order.', messages), ...problemResponses },
      },
    }, async (request, reply) => {
      const current = await access(request, reply);
      const { scope } = current;
      if (mailbox && scope.mode !== 'test') throw notFound();
      const { kind, cursor, limit } = request.query;
      checkKind(current, kind);
      const invoice = mailbox ? undefined : params.parse(request.params).id;
      if (invoice && !await repo.entity(scope, 'INV', invoice)) throw notFound();
      const page = await repo.list(await storage.cursors(), {
        binding: { list: mailbox ? 'test_mail' : 'communications', scope, filters: { kind, invoice: invoice ?? null } },
        query: communicationQuery(scope, kind, invoice), consistent: true, limit, ...(cursor ? { cursor } : {}),
      });
      if (page.next_cursor) {
        const url = new URL(request.url, 'https://api.openfatture.com');
        url.searchParams.set('cursor', page.next_cursor);
        reply.header('Link', '<' + url.pathname + url.search + '>; rel="next"');
      }
      const data = [];
      for (let i = 0; i < page.items.length; i += 8) {
        data.push(...await Promise.all(page.items.slice(i, i + 8).map(pointer => listedMessage(storage, scope, pointer, kind, invoice))));
      }
      return { object: 'list' as const, data, has_more: page.has_more, next_cursor: page.next_cursor };
    });
  }
}

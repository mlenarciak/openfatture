import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { INVOICE_ID, listQuerySchema, receivedInvoiceListQuery, toList } from '../repo/index.js';
import { archiveKey } from '../sdi/storage.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import type { V1Options } from './index.js';
import { ProblemError } from './errors/problem.js';
import { json, problemResponses } from './schemas.js';

const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const example = { object: 'received_invoice', id: 'rin_01JZ8X2Q4M7N3P5R6S7T8V9W0X', livemode: true, sdi_id: '123456789012',
  received_at: '2026-12-11T09:18:00.000Z', file_name: 'IT01234567897_Z9Q7A.xml', sha256: 'a'.repeat(64) };
const received = z.object({
  object: z.literal('received_invoice'), id: z.string().regex(/^rin_[0-9A-HJKMNP-TV-Z]{26}$/), livemode: z.literal(true),
  sdi_id: z.string(), received_at: z.iso.datetime(), file_name: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).meta({ id: 'ReceivedInvoice', description: 'One verified SdI delivery to this company. A file can contain multiple invoice bodies.', examples: [example] });
const page = z.object({ object: z.literal('list'), data: z.array(received), has_more: z.boolean(), next_cursor: z.string().nullable() })
  .meta({ id: 'ReceivedInvoiceList', description: 'Incoming files ordered by reception time, newest first.', examples: [{ object: 'list', data: [example], has_more: false, next_cursor: null }] });
const link = z.object({
  object: z.literal('artifact_link'), artifact: z.enum(['received', 'receipt', 'fiscal_original', 'rejected']),
  url: z.url(), file_name: z.string(), expires_at: z.iso.datetime(), sha256: z.string(),
}).meta({ id: 'SdiArtifactLink', description: 'Private five-minute link to authenticated SdI evidence. Do not log, share or cache this URL.', examples: [
    { object: 'artifact_link', artifact: 'received', file_name: example.file_name, url: 'https://storage.example.invalid/document.xml', expires_at: '2026-12-11T09:23:00.000Z', sha256: example.sha256 },
  ] });
const response = { 200: json('A temporary download link.', link), ...problemResponses };

export function sdiRoutes(app: FastifyInstance, options: V1Options) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { repository } = options.storage;
  const reader = async (request: FastifyRequest, action: 'received_invoices.read' | 'invoices.read') => {
    const access = await companyAccess(request, repository);
    requirePermission(access.subject, action);
    if (access.mode !== 'live') throw new ProblemError('live_credentials_required');
    return access;
  };
  const download = async (reply: FastifyReply, key: string, name: string, sha256: string, artifact: z.infer<typeof link>['artifact']) => {
    const store = options.fiscalArchive;
    if (!store || !await store.exists(key)) throw new ProblemError('artifact_unavailable');
    const now = options.now?.() ?? new Date();
    const url = await store.downloadUrl(key, name, 300);
    if (!url) throw new ProblemError('artifact_unavailable');
    reply.header('Cache-Control', 'private, no-store');
    return { object: 'artifact_link' as const, artifact, url, file_name: name, expires_at: new Date(now.getTime() + 300000).toISOString(), sha256 };
  };
  api.get('/received_invoices', {
    schema: {
      operationId: 'listReceivedInvoices', summary: 'List incoming invoices', tags: ['Invoices'],
      'x-i18n': { it: { summary: 'Elenca le fatture ricevute' } },
      description: 'Lists live SdI files routed to this verified buyer, newest first. The list excludes quarantined files. Use the next cursor with the same company and mode.',
      security, 'x-openfatture-scopes': ['received_invoices:read'], headers, 'x-openfatture-default-sort': 'received_at desc, id desc', 'x-openfatture-response-headers': { 200: ['Link'] }, querystring: listQuerySchema,
      response: { 200: json('Incoming invoices.', page), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await reader(request, 'received_invoices.read');
    const { cursor, limit } = request.query;
    const result = await repository.list(await options.storage.cursors(), {
      binding: { list: 'received_invoices', scope, filters: {} }, query: receivedInvoiceListQuery(scope),
      limit, ...(cursor !== undefined ? { cursor } : {}),
    });
    if (result.next_cursor) reply.header('Link', '</v1/received_invoices?' + new URLSearchParams({ limit: String(limit), cursor: result.next_cursor }) + '>; rel="next"');
    return toList(result, item => received.parse(item));
  });

  api.get('/received_invoices/:id/xml', {
    schema: {
      operationId: 'downloadReceivedInvoice', summary: 'Download an incoming invoice', tags: ['Invoices'],
      'x-i18n': { it: { summary: 'Scarica una fattura ricevuta' } },
      description: 'Returns a five-minute link to the original XML delivered by SdI. Make a separate GET without credentials. Verify the SHA-256 digest after download. Live mode only.',
      security, 'x-openfatture-scopes': ['received_invoices:read'], headers, params: z.object({ id: z.string() }), response,
    },
  }, async (request, reply) => {
    const { scope } = await reader(request, 'received_invoices.read');
    const item = await repository.entity(scope, 'RIN', request.params.id);
    if (!item || item.id !== request.params.id) throw new ProblemError('resource_not_found');
    const record = received.parse(item);
    // Always reconstruct the key from the authenticated company, not a stored path or user input.
    return download(reply, archiveKey('received', scope.company, record.sha256), record.file_name, record.sha256, 'received');
  });

  api.get('/invoices/:id/transmissions/:attempt/files/:kind', {
    schema: {
      operationId: 'downloadTransmissionFile', summary: 'Download the transmitted invoice or signed receipt', tags: ['Invoices'],
      'x-i18n': { it: { summary: 'Scarica il file trasmesso o la ricevuta firmata' } },
      description: 'Returns a five-minute link for a completed live SdICoop attempt. Choose invoice for the exact submitted bytes or receipt for the signed RC, MC or NS. A rejected file is marked rejected. Only attempts with a reconciled receipt have these files.',
      security, 'x-openfatture-scopes': ['invoices:read'], headers,
      params: z.object({ id: z.string(), attempt: z.coerce.number().int().positive(), kind: z.enum(['invoice', 'receipt']) }), response,
    },
  }, async (request, reply) => {
    const { scope } = await reader(request, 'invoices.read');
    const { id, attempt, kind } = request.params;
    if (!INVOICE_ID.test(id)) throw new ProblemError('resource_not_found');
    const row = (await repository.transmissions(scope, id)).find(t => t.attempt.number === attempt)?.attempt;
    const notification = row?.notifications[0];
    if (!row || row.invoice_id !== id || row.adapter !== 'sdi-direct' || !row.file_name || !row.prepared || !notification ||
        !['delivered', 'not_delivered', 'rejected'].includes(row.state)) throw new ProblemError('resource_not_found');
    if (kind === 'receipt') {
      const digest = notification.xml.sha256;
      return download(reply, archiveKey('receipts', scope.company, digest), notification.file_name, digest, 'receipt');
    }
    const rejected = row.state === 'rejected';
    const digest = row.prepared.sha256;
    return download(reply, archiveKey(rejected ? 'rejected' : 'issued', scope.company, digest), row.file_name, digest, rejected ? 'rejected' : 'fiscal_original');
  });
}

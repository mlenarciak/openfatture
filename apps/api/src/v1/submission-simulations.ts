import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listQuerySchema, submissionQuery } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { nextPage } from './commercial.js';
import { fileRoute } from './invoice-files.js';
import { json, problemResponses } from './schemas.js';
import { asTrial, assertTrial, readTrial, trialFile } from './submission-read.js';
import { command, fields, file, page, simulation, trialId } from './submission-schemas.js';
import { rehearse, type Services } from './submission-store.js';

const root = '/test_helpers/invoice_submissions';
const params = z.object({ id: trialId });
const filters = listQuerySchema.extend({
  series: fields.shape.series.optional(), client_reference_id: fields.shape.client_reference_id.optional(),
});
const spec = (operationId: string, summary: string, it: string, description: string, write = false) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Test helpers'],
  description: 'Test only, 404 in live. ' + description + ' Use a session or an explicitly scoped, non-agent company key. No sale, posting or real dispatch.',
  headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
  security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] as Record<string, string[]>[],
  'x-openfatture-scopes': ['invoices:read', 'invoice_submissions:read', ...(write ? ['invoices:issue'] : [])],
});

export function simulationRoutes(app: FastifyInstance, services: Services) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { storage, artifacts } = services;
  async function access(request: FastifyRequest, reply: FastifyReply, write = false) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, storage.repository);
    assertTrial(ctx);
    requirePermission(ctx.subject, 'invoices.read');
    requirePermission(ctx.subject, 'invoice_submissions.preview');
    if (write) requirePermission(ctx.subject, 'invoices.finalize');
    return ctx;
  }
  api.post(root, {
    ...fileRoute,
    schema: {
      ...spec('simulateInvoiceSubmission', 'Rehearse an ERP invoice', 'Prova una fattura del gestionale',
        'Repeat the review with exact marked XML, a dedicated ERP register, independent expected values and an opaque reference. Only a simulated NS can be corrected. Keep the previous buyer, date, issuer, number and reference. Identical retries by the same actor return the existing attempt.', true),
      body: command, 'x-openfatture-response-headers': { 201: ['Location'] },
      response: { 201: json('Recorded a new sandbox outcome.', simulation), 200: json('Previous outcome for an identical request.', simulation), ...problemResponses },
    },
  }, async (request, reply) => {
    const result = await rehearse(services, await access(request, reply, true), request.body, request.locale!);
    if (result.created) reply.header('Location', '/v1' + root + '/' + result.data.id).code(201);
    return result.data;
  });
  api.get(root, {
    schema: {
      ...spec('listInvoiceSubmissionSimulations', 'List ERP invoice rehearsals', 'Elenca le prove del gestionale',
        'Follow next_cursor through empty filtered pages. Use a series code or an opaque reference to locate all attempts for one document.'),
      querystring: filters, 'x-openfatture-default-sort': 'id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Attempts with unchanged source and simulated file hashes.', page), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { limit, cursor, ...terms } = request.query;
    const result = await storage.repository.list(await storage.cursors(), {
      binding: { list: 'erp_simulations', scope, filters: terms }, query: submissionQuery(scope),
      limit, consistent: true, ...(cursor && { cursor }),
    });
    const data = result.items.map(raw => asTrial(scope, raw)).filter(row => (!terms.series || row.series === terms.series) &&
      (!terms.client_reference_id || row.client_reference_id === terms.client_reference_id));
    nextPage(request, reply, result.next_cursor);
    return { object: 'list' as const, data, has_more: result.has_more, next_cursor: result.next_cursor };
  });
  api.get(root + '/:id', {
    schema: {
      ...spec('retrieveInvoiceSubmissionSimulation', 'Read an ERP rehearsal', 'Leggi una prova del gestionale',
        'Check the outcome and the first attempt. A trial never becomes an invoice or an SdI receipt.'),
      params, response: { 200: json('A single immutable ERP attempt.', simulation), ...problemResponses },
    },
  }, async (request, reply) => readTrial(storage, (await access(request, reply)).scope, request.params.id));
  api.get(root + '/:id/file', {
    schema: {
      ...spec('downloadInvoiceSubmissionSimulation', 'Retrieve the exact ERP test file', 'Recupera il file di prova originale del gestionale',
        'Decode content_base64. Verify the byte count and both SHA-256 values. The same bytes back the original and the simulated payload. Never submit the file.'),
      params, response: { 200: json('The original marked XML bytes in base64.', file), ...problemResponses },
    },
  }, async (request, reply) => trialFile(artifacts, await readTrial(storage, (await access(request, reply)).scope, request.params.id)));
}

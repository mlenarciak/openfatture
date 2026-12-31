import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listQuerySchema, preservationQuery } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { handoffSchemas, item, observationRequest, page, policyRequest, record, sourceId, summary } from './preservation-schema.js';
import { append, inspect, inspectItem, parseRecord } from './preservation-store.js';
import { inspectHandoff } from './preservation-handoff.js';
import type { PurchasePorts } from './purchases-files.js';
import { json, problemResponses } from './schemas.js';

const params = z.object({ id: sourceId });
const common = {
  tags: ['Books'], headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
  security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] as Record<string, string[]>[],
  'x-openfatture-scopes': ['exports:read', 'invoices:read', 'received_invoices:read'],
};
const write = {
  ...common, headers: z.object({ 'openfatture-company': z.string(), 'openfatture-mode': z.enum(['test', 'live']) }),
  security: [{ session: [] }] as Record<string, string[]>[], 'x-openfatture-scopes': [],
  response: { 201: json('Evidence recorded.', record), 200: json('Identical request by this operator.', record), ...problemResponses },
};

export function preservationRoutes(app: FastifyInstance, ports: PurchasePorts) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { storage } = ports;
  const repo = storage.repository;

  async function access(request: FastifyRequest, reply: FastifyReply, action?: 'preservation.policy' | 'preservation.observe') {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    for (const permission of ['exports.read', 'invoices.read', 'received_invoices.read'] as const) requirePermission(ctx.subject, permission);
    if (action) requirePermission(ctx.subject, action);
    return ctx;
  }
  api.get('/preservation', {
    schema: {
      ...common, operationId: 'retrievePreservation', summary: 'Read preservation coverage and journal head',
      'x-i18n': { it: { summary: 'Consulta la copertura di conservazione e l’ultima impronta' } },
      description: 'Read the declared agreement, issuer match and current journal digest in this company and mode. All three read permissions are required. No provider lookup, statutory verification or proof of deposit.',
      response: { 200: json('Declared coverage.', summary), ...problemResponses },
    },
  }, async (request, reply) => (await inspect(ports, (await access(request, reply)).scope)).data);
  api.post('/preservation/policies', {
    schema: {
      ...write, operationId: 'recordPreservationPolicy', summary: 'Record a preservation agreement',
      'x-i18n': { it: { summary: 'Registra un accordo di conservazione' } },
      description: 'Direct company owner session only. Retain the agreement privately. Record its digest, provider reference, coverage window, direction and explicit backfill choice. For AdE, use the confirmed ordinary start in coverage_from, normally the day after enrolment. If requested and confirmed, backfill_from is the earlier start for eligible SdI transit through enrolment day inclusive. Otherwise use null. Each version replaces the active declaration and preserves prior evidence. This operation never signs a contract or enrolls a company.',
      body: policyRequest,
    },
  }, async (request, reply) => {
    const result = await append(ports, await access(request, reply, 'preservation.policy'), { kind: 'policy', input: request.body });
    return reply.code(result.created ? 201 : 200).send(result.data);
  });
  api.get('/preservation/items/:id', {
    schema: {
      ...common, params, operationId: 'retrievePreservationItem', summary: 'Check one original and the latest evidence',
      'x-i18n': { it: { summary: 'Controlla un originale e le ultime prove' } },
      description: 'Use an issued invoice ID, received file ID or current reconciled single-document import ID. Coverage uses the document date for sales and imports and the receipt date in Rome for incoming files. All three read permissions are required. A receipt records an external observation only.',
      response: { 200: json('Current file, policy and observation.', item), ...problemResponses },
    },
  }, async (request, reply) => (await inspectItem(ports, (await access(request, reply)).scope, request.params.id)).view);
  api.get('/preservation/items/:id/handoff', {
    schema: {
      ...common, params, operationId: 'retrievePreservationHandoff', summary: 'Plan an external preservation handoff',
      'x-i18n': { it: { summary: 'Prepara il passaggio a un conservatore esterno' } },
      description: 'Read a next action and, only for eligible external originals, an exact file selector. All three read permissions are required. No file, provider URL, transfer, reservation or proof is created. For AdE, verify the transit date and result on the portal. For external deposits, pin company, mode and agreement, verify bytes, re-read this decision and deduplicate independently. Test sales lack a live transmission archive. See the preservation guide.',
      response: { 200: json('Read-only assessment for one original.', handoffSchemas().handoff), ...problemResponses },
    },
  }, async (request, reply) => inspectHandoff(ports, (await access(request, reply)).scope, request.params.id));
  api.post('/preservation/items/:id/observations', {
    schema: {
      ...write, params, operationId: 'recordPreservationObservation', summary: 'Record external preservation evidence',
      'x-i18n': { it: { summary: 'Annota una prova del processo di conservazione' } },
      description: 'A direct company owner or administrator can record a submission, rejection, deposit report, retrieval, retrieval failure or dispute. Follow allowed_actions. For a covered AdE file, the first observation may be the result of an esibizione request. Use a stable case code in deposit_reference, the actual outcome date on or after coverage_from and the distinct package or anomaly notice digest. For retrieval, check the exact extracted original against the workspace digest. Keep the evidence separately. This operation never uploads an invoice or certifies preservation.',
      body: observationRequest,
    },
  }, async (request, reply) => {
    const result = await append(ports, await access(request, reply, 'preservation.observe'), {
      kind: 'observation', id: request.params.id, input: request.body,
    });
    return reply.code(result.created ? 201 : 200).send(result.data);
  });
  api.get('/preservation/records', {
    schema: {
      ...common, operationId: 'listPreservationRecords', summary: 'Export the preservation evidence journal',
      'x-i18n': { it: { summary: 'Esporta il registro delle prove di conservazione' } },
      description: 'Follow every cursor in descending sequence. Verify the digest chain against the head and keep the original provider files separately. All three read permissions are required. Historical evidence retains its original agreement.',
      querystring: listQuerySchema, 'x-openfatture-default-sort': 'sequence desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Immutable evidence entries.', page), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { cursor, limit } = request.query;
    const result = await repo.list(await storage.cursors(), {
      binding: { list: 'preservation_records', scope, filters: {} }, query: preservationQuery(scope),
      limit, consistent: true, ...(cursor ? { cursor } : {}),
    });
    if (result.next_cursor) reply.header('Link', `</v1/preservation/records?${new URLSearchParams({ cursor: result.next_cursor, limit: String(limit) })}>; rel="next"`);
    return { object: 'list' as const, data: result.items.map(row => parseRecord(scope, row)), has_more: result.has_more, next_cursor: result.next_cursor };
  });
}

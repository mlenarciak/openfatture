import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listQuerySchema, openingQuery } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { approval, opening, openings, proposal } from './numbering-opening-schema.js';
import { approve, denied, openingOf, propose, readOpening, type OpeningPorts, type Operator } from './numbering-opening-store.js';
import { openingId } from './numbering-report.js';
import { json, problemResponses } from './schemas.js';

const headers = z.object({ 'openfatture-company': z.string(), 'openfatture-mode': z.enum(['test', 'live']) });
const params = z.object({ id: openingId });
const meta = (operationId: string, summary: string, it: string, description: string) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Invoices'],
  headers, 'x-openfatture-scopes': [], security: [{ session: [] }] as Record<string, string[]>[],
  description: description + ' Explicit OpenFatture-Company and OpenFatture-Mode. Direct company owner or administrator session only. API keys cannot manage a handover.',
});

export function openingRoutes(app: FastifyInstance, ports: OpeningPorts) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { storage } = ports;
  const repo = storage.repository;

  async function access(request: FastifyRequest, reply: FastifyReply, release = false): Promise<Operator> {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    requirePermission(ctx.subject, release ? 'numbering.approve' : 'numbering.propose');
    const role = ctx.subject.kind === 'person' && ctx.subject.role;
    if (ctx.actor.type !== 'user' || (role !== 'admin' && role !== 'owner')) throw denied();
    return { ...ctx, actor: ctx.actor, role };
  }

  api.post('/numbering_openings', {
    schema: {
      ...meta('proposeNumberingOpening', 'Put a register on hold for handover', 'Sospendi un sezionale per il passaggio',
        'Submit the restricted output of prepare-openings.ts and select one current-year annual series. A proposal locks the unused counter. Replacing a pending proposal requires its ID. It never resets an active counter, transmits an invoice or activates a company. Repeating the same payload returns its current decision.'),
      body: proposal, response: { 201: json('Register held for approval.', opening), 200: json('Existing proposal.', opening), ...problemResponses },
    },
  }, async (request, reply) => {
    const result = await propose(ports, await access(request, reply), request.body);
    return reply.code(result.created ? 201 : 200).send(result.data);
  });
  api.get('/numbering_openings', {
    schema: {
      ...meta('listNumberingOpenings', 'List register handovers', 'Elenca i passaggi di sezionale',
        'Read pending, superseded and approved proposals in the selected mode. A pending register stays on hold until approved.'),
      querystring: listQuerySchema, 'x-openfatture-default-sort': 'id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Handover decisions.', openings), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { cursor, limit } = request.query;
    const page = await repo.list(await storage.cursors(), {
      binding: { list: 'numbering_openings', scope, filters: {} }, query: openingQuery(scope),
      limit, consistent: true, ...(cursor ? { cursor } : {}),
    });
    if (page.next_cursor) reply.header('Link', `</v1/numbering_openings?${new URLSearchParams({ cursor: page.next_cursor, limit: String(limit) })}>; rel="next"`);
    return { object: 'list' as const, data: page.items.map(raw => openingOf(scope, raw)), has_more: page.has_more, next_cursor: page.next_cursor };
  });
  api.get('/numbering_openings/:id', {
    schema: {
      ...meta('retrieveNumberingOpening', 'Review an opening number', 'Verifica il numero di apertura',
        'Compare the report digest, register, date and first number with the retained evidence. The review hash binds the proposal including its profile and history versions.'),
      params, response: { 200: json('Register decision and evidence digests.', opening), ...problemResponses },
    },
  }, async (request, reply) => readOpening(repo, (await access(request, reply)).scope, request.params.id));

  api.post('/numbering_openings/:id/approve', {
    schema: {
      ...meta('approveNumberingOpening', 'Approve an annual register handover', 'Approva il passaggio di un sezionale annuale',
        'Only the company owner can approve. Confirm the previous writer has stopped, reconcile the register and designate OpenFatture as the only writer. Repeat the exact review hash and first number including the suffix. A separate reviewer, when selected, cannot be the proposer. An approval is final for this year and register.'),
      params, body: approval, response: { 200: json('Approved opening, including an exact retry by the same owner.', opening), ...problemResponses },
    },
  }, async (request, reply) => approve(ports, await access(request, reply, true), request.params.id, request.body));
}

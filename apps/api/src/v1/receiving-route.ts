import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { listQuerySchema, routeObservations } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import type { V1Options } from './index.js';
import { ProblemError } from './errors/problem.js';
import { registration, registrationInput, registrations, route } from './receiving-route-schema.js';
import { inspectRoute, observed, recordObservation } from './receiving-route-store.js';
import { json, problemResponses } from './schemas.js';

const session = {
  tags: ['Companies'], headers: z.object({ 'openfatture-company': z.string(), 'openfatture-mode': z.enum(['test', 'live']) }),
  security: [{ session: [] }] as Record<string, string[]>[], 'x-openfatture-scopes': [],
};

export function receivingRouteRoutes(app: FastifyInstance, options: V1Options) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { storage } = options;
  const repo = storage.repository;
  const channel = options.directSdi ? options.recipientCode : undefined;
  async function manager(request: FastifyRequest, reply: FastifyReply, write = false) {
    reply.header('Cache-Control', 'private, no-store');
    const access = await companyAccess(request, repo);
    requirePermission(access.subject, write ? 'receiving_route.observe' : 'receiving_route.history');
    const role = access.subject.kind === 'person' && access.subject.role;
    if (access.actor.type !== 'user' || !(role === 'owner' || !write && role === 'admin')) throw new ProblemError('permission_denied');
    if (access.mode !== 'live') throw new ProblemError('live_credentials_required');
    return access;
  }

  api.get('/receiving_route', {
    schema: {
      operationId: 'retrieveReceivingRoute', summary: 'Check the receiving channel', tags: ['Companies'],
      'x-i18n': { it: { summary: 'Controlla il canale di ricezione' } },
      description: 'Read the buyer profile, verified OpenFatture route and latest owner observation of the external registration separately. No call to the tax portal. Test mode never returns a live recipient code or activation. Both read scopes are required. Use a scoped operational key or session.',
      headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
      security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] as Record<string, string[]>[],
      'x-openfatture-scopes': ['company:read', 'received_invoices:read'],
      response: { 200: json('Company receiving route.', route), ...problemResponses },
    },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const access = await companyAccess(request, repo);
    requirePermission(access.subject, 'company.read');
    requirePermission(access.subject, 'received_invoices.read');
    if (access.principal.type === 'api_key' && (access.principal.agent || !access.principal.scopes)) throw new ProblemError('permission_denied');
    return (await inspectRoute(repo, access, channel)).data;
  });
  api.get('/receiving_route/registrations', {
    schema: {
      ...session, operationId: 'listReceivingRegistrations', summary: 'List portal observations',
      'x-i18n': { it: { summary: 'Elenca le verifiche sul portale' } },
      description: 'Company owners and administrators with a live session can review the observation history including the evidence digests. Each entry describes a manual check, never a request to change routing.',
      querystring: listQuerySchema, 'x-openfatture-default-sort': 'version desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Observed registrations.', registrations), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await manager(request, reply);
    const { cursor, limit } = request.query;
    const page = await repo.list(await storage.cursors(), {
      binding: { list: 'receiving_registrations', scope, filters: {} }, query: routeObservations(scope),
      limit, consistent: true, ...(cursor ? { cursor } : {}),
    });
    if (page.next_cursor) reply.header('Link', `</v1/receiving_route/registrations?${new URLSearchParams({ cursor: page.next_cursor, limit: String(limit) })}>; rel="next"`);
    return { object: 'list' as const, data: page.items.map(raw => observed(scope, raw)), has_more: page.has_more, next_cursor: page.next_cursor };
  });
  api.post('/receiving_route/registrations', {
    schema: {
      ...session, operationId: 'recordReceivingRegistration', summary: 'Record a portal check',
      'x-i18n': { it: { summary: 'Registra una verifica sul portale' } },
      description: 'Live session of a direct company owner only. Review the current route and independently check the registered address in Fatture e Corrispettivi. Submit only the digest of retained proof. This operation never alters the channel, external portal, activation or invoice delivery. Repeating the latest observation with its original token returns that record.',
      body: registrationInput, response: {
        201: json('Observation recorded.', registration), 200: json('Identical observation.', registration), ...problemResponses,
      },
    },
  }, async (request, reply) => {
    const access = await manager(request, reply, true);
    const result = await recordObservation(repo, access, channel, request.body, options.now?.() ?? new Date());
    return reply.code(result.created ? 201 : 200).send(result.record);
  });
}

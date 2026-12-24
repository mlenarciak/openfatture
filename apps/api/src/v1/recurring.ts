import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { todayInRome } from '@openfatture/domain';
import { keys, recurringQuery, type Storage } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { nextPage } from './commercial.js';
import { step } from './recurring-actions.js';
import { plan, type Readers } from './recurring-plan.js';
import { changeInput, createInput, draftInput, filter, list, planInput, preview, publicRow, recurrenceId, recurring, summary } from './recurring-schema.js';
import { checked, createSchedule, damaged, readSchedule } from './recurring-store.js';
import { json, problemResponses } from './schemas.js';

const path = '/recurring_invoices';
const params = z.object({ id: recurrenceId });
const rights = {
  read: ['recurring_invoices:read', 'invoices:read'],
  preview: ['recurring_invoices:read', 'invoices:read', 'customers:read'],
  manage: ['recurring_invoices:write', 'invoices:read'],
  draft: ['recurring_invoices:write', 'invoices:write', 'customers:read'],
};
const spec = (operationId: string, summary: string, it: string, description: string, permission: keyof typeof rights) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Invoices'],
  description: description + ' Recurring invoices never assign numbers or send to SdI.',
  headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
  security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] as Record<string, string[]>[],
  'x-openfatture-scopes': rights[permission],
});
export function recurringRoutes(app: FastifyInstance, storage: Storage, now: () => Date, readers: Readers) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;
  async function access(request: FastifyRequest, reply: FastifyReply, permission: keyof typeof rights) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    requirePermission(ctx.subject, permission === 'read' || permission === 'preview' ? 'recurring_invoices.read' : 'recurring_invoices.write');
    requirePermission(ctx.subject, 'invoices.read');
    if (permission === 'draft') requirePermission(ctx.subject, 'drafts.write');
    if (permission === 'draft' || permission === 'preview') requirePermission(ctx.subject, 'customers.read');
    return ctx;
  }
  api.post(path + '/preview', {
    schema: {
      ...spec('previewRecurringInvoice', 'Preview a recurring invoice', 'Verifica il piano di fatturazione',
        'Start with an issued TD01 and a saved domestic buyer. Inspect the template derived today, the exact payment offset, all adjusted dates and missing days. No schedule is saved.', 'preview'),
      body: planInput, response: { 200: json('Terms and draft dates. The review hash binds the entire plan.', preview), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, 'preview');
    return (await plan(readers, ctx, request.body, now(), request.locale!)).proposal;
  });
  api.post(path, {
    schema: {
      ...spec('createRecurringInvoice', 'Save a recurring invoice schedule', 'Salva un piano di fatturazione',
        'Confirm a reviewed preview. One active or paused schedule per source in this company and mode. Repeat the original request as the same actor for recovery. Draft generation requires a separate request.', 'draft'),
      body: createInput, 'x-openfatture-response-headers': { 201: ['Location'] },
      response: { 201: json('New schedule.', recurring), 200: json('Current state of the existing schedule.', recurring), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, 'draft');
    const result = await createSchedule(storage, readers, ctx, request.body, now(), request.locale!);
    if (result.created) reply.header('Location', '/v1' + path + '/' + result.row.id).code(201);
    return publicRow(result.row);
  });
  api.get(path, {
    schema: {
      ...spec('listRecurringInvoices', 'List recurring invoices', 'Elenca le fatture ricorrenti',
        'Newest schedule IDs first. Filter by original invoice, status or active dates due today or overdue in Rome. Follow the cursor even through empty filtered pages.', 'read'),
      querystring: filter, 'x-openfatture-default-sort': 'id desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Schedule headers including next cycle and version.', list), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply, 'read');
    const { cursor, limit, ...filters } = request.query;
    // Only one schedule can own an original. Opening setup for a past invoice must
    // not walk all of the company's historical plans looking for a single active one.
    if (!cursor && !filters.due && filters.source && (filters.status === 'active' || filters.status === 'paused')) {
      const current = await repo.read(scope, keys.recurrenceSource(scope, filters.source));
      const data: ReturnType<typeof summary>[] = [];
      if (current && !current.closed) {
        const id = recurrenceId.safeParse(current.id);
        if (!id.success) throw damaged();
        const row = await readSchedule(storage, scope, id.data);
        if (row.source.id !== filters.source) throw damaged();
        if (row.status === filters.status) data.push(summary(row));
      }
      return { object: 'list' as const, data, has_more: false, next_cursor: null };
    }
    const day = todayInRome(now());
    const page = await repo.list(await storage.cursors(), {
      binding: { list: 'recurring_invoices', scope, filters: { ...filters, ...(filters.due && { day }) } },
      query: recurringQuery(scope), limit, consistent: true, ...(cursor && { cursor }),
    });
    const data = page.items.map(raw => summary(checked(scope, raw))).filter(row =>
      (!filters.status || row.status === filters.status) && (!filters.source || row.source.id === filters.source) &&
      (!filters.due || (row.status === 'active' && row.next?.draft_on && (filters.due === 'today' ? row.next.draft_on === day : row.next.draft_on < day))));
    nextPage(request, reply, page.next_cursor);
    return { object: 'list' as const, data, has_more: page.has_more, next_cursor: page.next_cursor };
  });
  api.get(path + '/:id', {
    schema: {
      ...spec('retrieveRecurringInvoice', 'Read a schedule and its history', 'Consulta un piano e il suo storico',
        'Review frozen terms, dates and decisions. Each generated draft stays linked even if edited, numbered or deleted. Read the invoice for its fiscal status.', 'read'),
      params, response: { 200: json('Current schedule, calendar and outcomes.', recurring), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, 'read');
    return publicRow(await readSchedule(storage, ctx.scope, request.params.id));
  });
  api.post(path + '/:id/actions', {
    schema: {
      ...spec('changeRecurringInvoice', 'Pause, resume, skip or cancel', 'Sospendi, riprendi, salta o interrompi',
        'Confirm the current version and state hash. A skipped cycle requires its exact next key. Resolve missed dates before resuming. Cancellation is terminal and does not change existing invoices.', 'manage'),
      params, body: changeInput, response: { 200: json('Schedule after the action, or current state on replay.', recurring), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, 'manage');
    return publicRow(await step(storage, readers, ctx, request.params.id, request.body, now(), request.locale!));
  });
  api.post(path + '/:id/drafts', {
    schema: {
      ...spec('draftRecurringInvoice', 'Generate one due draft', 'Genera la bozza in scadenza',
        'Only the current cycle on its Rome date can generate a draft. Send the reviewed key, state proof and total. Runner execution needs draft_only and an explicit company key. Changes to the buyer, profile or fiscal rules stop generation. Same actor and body return the current schedule without duplicating a draft.', 'draft'),
      params, body: draftInput, response: { 200: json('Schedule with the permanent occurrence link in history.', recurring), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, 'draft');
    return publicRow(await step(storage, readers, ctx, request.params.id, request.body, now(), request.locale!));
  });
}

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { todayInRome } from '@openfatture/domain';
import { when } from '@openfatture/storage';
import { keys, stampOf, UnitOfWorkConflict, type Storage } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { digestOf } from './commercial.js';
import { ProblemError } from './errors/problem.js';
import { fenceOwner } from '../repo/owner.js';
import { authority, eligible } from './recurring-authority.js';
import { changed, prepareCycle, type Readers } from './recurring-plan.js';
import { advance, automaticInput, capability, publicRow, recurrenceId, recurring, type Stored } from './recurring-schema.js';
import { readSchedule, save } from './recurring-store.js';
import { json, problemResponses } from './schemas.js';

const path = '/recurring_invoices/:id/automation';
const meta = (operationId: string, summary: string, it: string, description: string) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Invoices'],
  params: z.object({ id: recurrenceId }),
  headers: z.object({ 'openfatture-company': z.string(), 'openfatture-mode': z.enum(['test', 'live']) }),
  'x-openfatture-scopes': [], security: [{ session: [] }] as Record<string, string[]>[],
  description: description + ' Direct company owner session only. API keys cannot grant background access.',
});
const denied = () => new ProblemError('permission_denied');

export function automaticRoutes(app: FastifyInstance, storage: Storage, now: () => Date, enabled: boolean, readers: Readers) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;

  async function owner(request: FastifyRequest, reply: FastifyReply) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    if (ctx.actor.type !== 'user' || ctx.subject.kind !== 'person' || ctx.subject.role !== 'owner') throw denied();
    const member = await repo.companyMember(ctx.scope, ctx.actor.subject);
    if (!member || member.role !== 'owner' || member.scopes || member.access_expires_at) throw denied();
    return { ctx, member };
  }
  async function readiness(ctx: Awaited<ReturnType<typeof owner>>['ctx'], row: Stored, at: Date) {
    if (!enabled) return 'not_configured' as const;
    if (row.release_policy !== 'draft_only') return 'requires_draft_only' as const;
    if (row.status !== 'active' || !row.next?.draft_on) return 'not_active' as const;
    if (row.next.draft_on < todayInRome(at)) return 'overdue' as const;
    if (!eligible(ctx.company, ctx.scope)) return 'activation_required' as const;
    if (ctx.mode === 'live') {
      const bound = await repo.directBinding(ctx.scope);
      if (!bound || bound.company.version !== ctx.company.version || bound.profile.version !== row.profile_version) return 'activation_required' as const;
    }
    return null;
  }

  api.get(path, {
    schema: {
      ...meta('retrieveRecurringInvoiceAutomation', 'Check hosted draft availability', 'Verifica la disponibilità delle bozze automatiche',
        'Check the deployment, policy, dates and production activation. A grant also rechecks the template and current parties.'),
      response: { 200: json('Readiness bound to a specific schedule state.', capability), ...problemResponses },
    },
  }, async (request, reply) => {
    const { ctx } = await owner(request, reply);
    const row = await readSchedule(storage, ctx.scope, request.params.id);
    const reason = await readiness(ctx, row, now());
    return { object: 'recurring_invoice_automation' as const, id: row.id, company: row.company, livemode: row.livemode,
      version: row.version, state_sha256: row.state_sha256, available: !reason, reason };
  });

  api.post(path, {
    schema: {
      ...meta('setRecurringInvoiceAutomation', 'Grant or revoke hosted drafts', 'Autorizza o disattiva le bozze automatiche',
        'Opt into unnumbered drafts on the scheduled Rome dates for reviewed draft_only terms. Disabling leaves the schedule available for explicit requests. No numbering, dispatch or payment.'),
      body: automaticInput, response: { 200: json('Schedule with the current owner grant, or no grant when disabled.', recurring), ...problemResponses },
    },
  }, async (request, reply) => {
    const { ctx, member } = await owner(request, reply);
    const { scope } = ctx;
    const input = request.body;
    const id = request.params.id;
    const row = await readSchedule(storage, scope, id);
    const key = keys.recurrenceStep(scope, id, input.version);
    const fingerprint = digestOf({ owner: member.subject, input });
    async function replay() {
      const claim = await repo.read(scope, key);
      if (!claim || claim.fingerprint !== fingerprint) throw changed();
      return publicRow(await readSchedule(storage, scope, id));
    }
    if (input.version !== row.version) return replay();
    if (row.state_sha256 !== input.state_sha256 || row.review_sha256 !== input.review_sha256 ||
        input.enabled === !!row.automation) throw changed();
    const at = now();
    const unit = repo.unitOfWork(scope, ctx.actor, ctx.company.sandbox_only ? { sandbox: true } : {});
    fenceOwner(unit, scope, member, ctx.company);
    const updated = { actor: { type: 'user' as const, id: member.subject }, at: at.toISOString() };
    const next = { ...row, version: row.version + 1, updated };
    if (input.enabled) {
      requirePermission(ctx.subject, 'drafts.write');
      requirePermission(ctx.subject, 'customers.read');
      if (await readiness(ctx, row, at)) throw changed();
      const { record, sale } = await prepareCycle(readers, ctx, row, todayInRome(at), request.locale!);
      sale.fence(unit);
      unit.check(keys.entity(scope, 'INV', record.id), when.eq('version', record.version), 'source');
      next.automation = { status: 'enabled', reason: null, owner: member.subject, granted_at: updated.at,
        company_version: ctx.company.version, authority_sha256: authority(row, ctx.company, member) };
    } else delete next.automation;
    const result = { ...advance(next), request_sha256: row.request_sha256 };
    save(unit, scope, result);
    unit.put({ ...key, tenant: stampOf(scope), fingerprint }, { when: when.itemAbsent, label: 'step' });
    try {
      await unit.commit({ event: { type: 'recurring_invoice.automation', object: { id } },
        audit: { action: 'recurring_invoice.automation', target: id,
          details: { enabled: input.enabled, version: result.version, review_sha256: row.review_sha256 } } });
      return publicRow(result);
    } catch (error) {
      if (!(error instanceof UnitOfWorkConflict)) throw error;
      return replay();
    }
  });
}

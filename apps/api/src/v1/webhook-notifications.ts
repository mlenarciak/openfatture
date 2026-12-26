import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { when } from '@openfatture/storage';
import { COMPANY_ID, keys, stampOf, UnitOfWorkConflict, type Storage } from '../repo/index.js';
import { fenceOwner } from '../repo/owner.js';
import { alertIndex, currentOwner, history, initial, notification, options, preference, type Preference } from '../repo/webhook-notifications.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { ProblemError } from './errors/problem.js';
import { verifiedMailbox } from './invitation-mail.js';
import { json, problemResponses } from './schemas.js';
import type { SessionOptions } from './session.js';

const path = '/webhook_notifications';
const example = { enabled: true, locale: 'it', version: 0 };
const input = z.strictObject(options).meta({ id: 'WebhookNotificationRequest', examples: [example] });
const view = z.object({
  object: z.literal('webhook_notification'), company: z.string().regex(COMPANY_ID), livemode: z.boolean(),
  ...options, ...history, available: z.boolean(), renewal_required: z.boolean(), updated: z.iso.datetime().nullable(),
}).meta({ id: 'WebhookNotification', examples: [{
  ...example, ...initial, version: 1, object: 'webhook_notification', company: 'cmp_01H00000000000000000000000',
  livemode: false, available: true, renewal_required: false, updated: '2026-12-01T10:00:00.000Z',
}] });
const meta = (operationId: string, summary: string, it: string, description: string) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, tags: ['Events'],
  headers: z.object({ 'openfatture-company': z.string(), 'openfatture-mode': z.enum(['test', 'live']) }),
  'x-openfatture-scopes': [], security: [{ session: [] }] as Record<string, string[]>[],
  description: description + ' Only for the signed-in direct company owner, separately for each mode.',
  response: { 200: json('Personal preference and last alert attempt. Acceptance does not prove delivery.', view), ...problemResponses },
});

export function notificationRoutes(app: FastifyInstance, storage: Storage, now: () => Date, available: boolean, session?: SessionOptions) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;

  async function mine(request: FastifyRequest, reply: FastifyReply) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    if (ctx.actor.type !== 'user' || ctx.subject.kind !== 'person' || ctx.subject.role !== 'owner') throw new ProblemError('permission_denied');
    requirePermission(ctx.subject, 'webhooks.manage');
    const member = await repo.companyMember(ctx.scope, ctx.actor.subject);
    if (!member || member.role !== 'owner' || member.scopes || member.access_expires_at) throw new ProblemError('permission_denied');
    const key = keys.webhookAlerts(ctx.scope, member.subject);
    const row = preference(ctx.scope, key, await repo.read(ctx.scope, key));

    function render(record?: Preference) {
      const current = record && currentOwner(record, member) && (!record.enabled || record.next_check_at) ? record : undefined;
      // Do not expose a prior owner's operational history to a new grant, even for the same subject.
      return view.parse({ ...initial, ...(current ?? {}), available, renewal_required: !!record?.enabled && !current,
        object: 'webhook_notification', company: ctx.scope.company, livemode: ctx.mode === 'live',
        version: record?.version ?? 0, enabled: current?.enabled ?? false, locale: current?.locale ?? request.locale!,
        updated: current?.updated ?? null });
    }
    return { ctx, member, key, row, render };
  }

  api.get(path, { schema: meta('retrieveWebhookNotification', 'Check my webhook alerts', 'Verifica i miei avvisi webhook',
    'Read deployment availability, personal opt-in and the last check or attempt. Version zero means no decision yet.') },
  async (request, reply) => {
    const { row, render } = await mine(request, reply);
    return render(row);
  });

  api.post(path, { schema: {
    ...meta('setWebhookNotification', 'Set my webhook alerts', 'Configura i miei avvisi webhook',
      'Submit the version from GET. Opt-in can send real email even in test, only to the current verified mailbox. Includes existing automatic disables. Turn off to cancel future reservations.'),
    body: input,
  } }, async (request, reply) => {
    const { ctx, member, key, row, render } = await mine(request, reply);
    const { scope } = ctx;
    const { enabled, locale, version } = request.body;
    if (version !== (row?.version ?? 0)) throw new ProblemError('concurrent_modification');
    if (enabled) {
      if (!available) throw new ProblemError('webhook_alerts_unavailable');
      await verifiedMailbox(request, session);
    }
    const before = render(row);
    if (!before.renewal_required && before.enabled === enabled && before.locale === locale) return before;
    const at = now().toISOString();
    const previous = row && currentOwner(row, member) && !before.renewal_required ? row : undefined;
    const next = notification.parse({ ...initial, seen: [], ...previous,
      object: 'webhook_notification', company: scope.company, livemode: ctx.mode === 'live',
      subject: member.subject, joined: member.created, grant: member.version ?? null, enabled, locale, version: version + 1,
      updated: at, alert_revision: randomUUID(), next_check_at: enabled ? (previous?.next_check_at ?? at) : null,
      verification_pending: enabled && !!previous?.verification_pending });
    const unit = repo.unitOfWork(scope, ctx.actor, ctx.company.sandbox_only ? { sandbox: true } : {});
    fenceOwner(unit, scope, member, ctx.company);
    unit.put({ ...key, tenant: stampOf(scope), ...next, ...(next.next_check_at ? alertIndex(key, next.next_check_at) : {}) },
      { when: row ? when.eq('alert_revision', row.alert_revision) : when.itemAbsent, label: 'preference' });
    try {
      await unit.commit({ event: { type: 'webhook_notification.updated', object: { id: scope.company } },
        audit: { action: 'webhook_notification.update', target: scope.company, details: { enabled, locale, version: next.version } } });
    } catch (error) {
      if (!(error instanceof UnitOfWorkConflict)) throw error;
      throw new ProblemError('concurrent_modification');
    }
    return render(next);
  });
}

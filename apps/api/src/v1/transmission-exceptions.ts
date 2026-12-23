import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { archivePair } from './attempt-evidence.js';
import { z } from 'zod';
import { when } from '@openfatture/storage';
import {
  entityOf, INVOICE_ID, INVOICE_STATUSES, invoiceRecordSchema, keys, listQuerySchema, stampOf, transmissionOf,
  exceptionInvoiceQuery, isTransmissionInvoice, transmissionAckKey as keyOf,
  UnitOfWorkConflict, type InvoiceRecord, type Storage, type TenantScope,
} from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { inspectNotice } from './customer-notices-store.js';
import { ProblemError } from './errors/problem.js';
import { casePaging, caseSummary, summaryHeaders } from './review-summary.js';
import { json, problemResponses } from './schemas.js';

const MINUTE = 60_000;
// Operational thresholds for human follow-up, independent of any tax or statutory deadlines.
export const SUBMISSION_DELAY = 30 * MINUTE;
export const OUTCOME_DELAY = 5 * 24 * 60 * MINUTE;
const reason = z.enum(['evidence_conflict', 'unknown_outcome', 'submission_overdue', 'outcome_overdue', 'provider_refused', 'rejected', 'customer_notice']);
type Reason = z.output<typeof reason>;

export function reasonFor(invoice: InvoiceRecord, now: number): Reason | undefined {
  const { sdi, status } = invoice;
  if (!sdi) return;
  if (invoice.fiscal_issuance === 'contested') return 'evidence_conflict';
  if (sdi.phase === 'reconciling' || sdi.uncertain) return 'unknown_outcome';
  if (sdi.operator_alarm) return 'evidence_conflict';
  if (status === 'not_delivered') return 'customer_notice';
  if (status === 'rejected') return 'rejected';
  if (status === 'transmission_failed') return 'provider_refused';
  const entered = Date.parse(sdi.status_at);
  const due = sdi.scheduled_for ? Math.max(Date.parse(sdi.scheduled_for), entered) : entered;
  if (status === 'submitting' && now - due >= SUBMISSION_DELAY) return 'submission_overdue';
  if (status === 'submitted' && now - entered >= OUTCOME_DELAY) return 'outcome_overdue';
  return;
}

const code = /^tex_([0-9A-HJKMNP-TV-Z]{26})_([1-9]\d{0,3})$/;
const identifier = z.string().regex(code);
const idOf = (invoice: string, attempt: number) => 'tex_' + invoice.slice(4) + '_' + attempt;
const reference = z.object({ id: identifier });
const natural = z.int().positive();
const snapshot = z.strictObject({ invoice_version: natural, attempt_version: natural });
const owner = z.object({ type: z.enum(['user', 'api_key']), id: z.string().regex(/^[0-9A-Za-z_-]{1,128}$/) });
const ack = z.object({ owner, acknowledged_at: z.iso.datetime(), reason, ...snapshot.shape });
const status = z.enum(['queued', 'in_flight', 'reconciling', 'submitted', 'delivered', 'not_delivered', 'rejected', 'failed']);
const summary = z.object({
  object: z.literal('transmission_exception'), id: identifier, invoice: z.string().regex(INVOICE_ID),
  number: z.string().nullable(), livemode: z.boolean(), attempt: natural, ...snapshot.shape,
  invoice_status: z.enum(INVOICE_STATUSES), attempt_state: status, fiscal_issuance: z.enum(['not_issued', 'pending', 'issued', 'contested']),
  state: z.enum(['open', 'acknowledged', 'clear']).describe('Acknowledgment assigns follow-up only. Clear means this attempt no longer drives an active exception.'),
  reason: reason.nullable(), since: z.iso.datetime(), age_seconds: z.int().nonnegative(),
  operator_alarm: z.boolean(), file_name: z.string().nullable(), sdi_id: z.string().nullable(),
  notifications: z.array(z.object({ type: z.string(), file_name: z.string() })),
  receipt_link_available: z.boolean().describe('This direct attempt has a receipt reference eligible for the authenticated download route.'),
  customer_notice_version: z.int().nonnegative().optional().describe('MC contact journal head, including zero before any contact report. An acknowledged case still requires contact.'),
  acknowledgment: ack.nullable().describe('Latest acknowledgment, including a previous version if the evidence changed.'),
});
type Case = z.output<typeof summary>;
const suffix = '01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const example: Case = {
  object: 'transmission_exception', id: 'tex_' + suffix + '_1', invoice: 'inv_' + suffix, number: '5', livemode: false, attempt: 1,
  invoice_version: 4, attempt_version: 2, invoice_status: 'submitted', attempt_state: 'submitted', fiscal_issuance: 'pending',
  state: 'open', reason: 'outcome_overdue', since: '2026-12-01T10:00:00.000Z', age_seconds: 432000,
  operator_alarm: false, file_name: 'IT01234567897_00001.xml', sdi_id: '10000001', notifications: [],
  receipt_link_available: false, acknowledgment: null,
};
const view = summary.meta({ id: 'TransmissionException', examples: [example] });
const list = z.object({ object: z.literal('list'), data: z.array(view), has_more: z.boolean(), next_cursor: z.string().nullable() })
  .meta({ id: 'TransmissionExceptionList', examples: [{ object: 'list', data: [example], has_more: false, next_cursor: null }] });
const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const spec = (operationId: string, summary: string, it: string, description: string) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, description, tags: ['Invoices'],
  security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }] as Record<string, string[]>[],
  'x-openfatture-scopes': ['invoices:read'], headers,
});
const missing = () => new ProblemError('resource_not_found');
const raced = () => new ProblemError('concurrent_modification');

export function transmissionExceptionRoutes(app: FastifyInstance, storage: Storage, clock: () => Date) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;

  async function access(request: FastifyRequest, write = false) {
    const current = await companyAccess(request, repo);
    requirePermission(current.subject, 'invoices.read');
    if (write) {
      requirePermission(current.subject, 'transmissions.acknowledge');
      if (current.subject.kind === 'key' && (current.subject.agent || current.subject.scopes === null)) throw new ProblemError('permission_denied');
    }
    return current;
  }

  async function read(scope: TenantScope, id: string, now: number): Promise<Case> {
    const match = code.exec(id);
    if (!match) throw missing();
    const invoice = 'inv_' + match[1];
    const attempt = Number(match[2]);
    for (let retry = 0; retry < 3; retry++) {
      const row = await repo.entity(scope, 'INV', invoice);
      if (!row || row.id !== invoice || row.livemode !== (scope.mode === 'live')) throw missing();
      const record = entityOf(invoiceRecordSchema, row);
      const [tx, saved] = await Promise.all([repo.read(scope, keys.transmission(scope, invoice, attempt)), repo.read(scope, keyOf(scope, id))]);
      if (!tx) throw missing();
      const stored = transmissionOf(tx);
      const detail = stored.attempt;
      if (detail.invoice_id !== invoice || detail.number !== attempt) throw missing();
      const best = record.sdi?.best_attempt === attempt;
      let active = best ? reasonFor(record, now) : undefined;
      const contact = active === 'customer_notice' && detail.state === 'not_delivered'
        ? await inspectNotice(repo, scope, record, stored) : undefined;
      if (active === 'customer_notice') {
        if (!contact || contact.status === 'unavailable') active = 'evidence_conflict';
        else if (contact.status === 'reported') active = undefined;
      }
      // The worker writes the attempt and summary together. A racing receipt cannot produce a mixed snapshot.
      if ((await repo.entity(scope, 'INV', invoice))?.version !== row.version) continue;
      const acknowledgment = saved ? ack.parse(saved) : null;
      const same = acknowledgment && acknowledgment.reason === active && acknowledgment.invoice_version === record.version
        && acknowledgment.attempt_version === stored.version;
      const since = best && active ? record.sdi!.status_at : detail.updated_at;
      return {
        object: 'transmission_exception', id, invoice, number: record.numbering?.number ?? null, livemode: record.livemode,
        attempt, invoice_version: record.version, attempt_version: stored.version, invoice_status: record.status,
        attempt_state: detail.state, fiscal_issuance: record.fiscal_issuance ?? 'not_issued',
        state: active ? same ? 'acknowledged' : 'open' : 'clear', reason: active ?? null, since,
        age_seconds: Math.max(0, Math.floor((now - Date.parse(since)) / 1000)), operator_alarm: record.sdi?.operator_alarm ?? false,
        file_name: detail.file_name ?? null, sdi_id: detail.sdi_id ?? null,
        notifications: detail.notifications.map(({ type, file_name }) => ({ type, file_name })),
        receipt_link_available: scope.mode === 'live' && !!archivePair(detail),
        ...(contact && { customer_notice_version: contact.version }), acknowledgment,
      };
    }
    throw raced();
  }

  api.get('/transmission_exceptions/summary', {
    schema: {
      ...spec('getTransmissionExceptionSummary', 'Count transmission exceptions', 'Conta le anomalie di invio',
        'One page of invoices with transmission history. Each unresolved case has one reason and is either open or already acknowledged. No invoice or actor details. Follow every next_cursor, including pages without exceptions.'),
      querystring: casePaging, 'x-openfatture-default-sort': 'invoice desc',
      'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Current cases and reason counts for one company and mode.', caseSummary), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request);
    const now = clock();
    const result = await repo.list(await storage.cursors(), {
      binding: { list: 'transmission_exception_summary', scope, filters: {} },
      query: exceptionInvoiceQuery(scope), consistent: true, ...request.query,
      keep: item => isTransmissionInvoice(scope, item),
    });
    const page = { invoices_examined: result.items.length, open: 0, acknowledged: 0,
      evidence_conflict: 0, unknown_outcome: 0, submission_overdue: 0, outcome_overdue: 0, provider_refused: 0, rejected: 0, customer_notice: 0 };
    const active = result.items.map(item => entityOf(invoiceRecordSchema, item)).filter(row => reasonFor(row, now.getTime()));
    for (let i = 0; i < active.length; i += 8) {
      await Promise.all(active.slice(i, i + 8).map(async record => {
        const row = await read(scope, idOf(record.id, record.sdi!.best_attempt), now.getTime());
        if (row.invoice_version !== record.version) throw raced();
        if (!row.reason || row.state === 'clear') {
          if (record.status === 'not_delivered' && row.customer_notice_version) return;
          throw raced();
        }
        page[row.reason]++;
        page[row.state]++;
      }));
    }
    summaryHeaders(request, reply, request.query.limit, result.next_cursor);
    return { object: 'transmission_exception_summary' as const, company: scope.company, livemode: scope.mode === 'live',
      observed_at: now.toISOString(), page, has_more: result.has_more, next_cursor: result.next_cursor };
  });

  api.get('/transmission_exceptions', {
    schema: {
      ...spec('listTransmissionExceptions', 'List transmission exceptions', 'Elenca le anomalie di invio',
        'Active follow-up, including acknowledged cases. Includes earlier invoices and MC cases awaiting a separate customer contact report. An acknowledgment alone keeps an MC open. Alerts after 30 minutes awaiting submission or five days awaiting outcome are operational reminders. Follow every next_cursor.'),
      querystring: listQuerySchema.extend({ invoice: z.string().regex(INVOICE_ID).optional(), reason: reason.optional() }),
      'x-openfatture-default-sort': 'invoice desc', 'x-openfatture-response-headers': { 200: ['Link'] },
      response: { 200: json('Unresolved cases for this company and mode.', list), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request);
    const now = clock().getTime();
    const { limit, cursor, ...filters } = request.query;
    // Query only this company's mode partition. No cross-tenant access to the scheduler's OPEN index.
    const result = await repo.list(await storage.cursors(), {
      binding: { list: 'transmission_exceptions', scope, filters },
      query: exceptionInvoiceQuery(scope, filters.invoice),
      consistent: true, limit, ...(cursor ? { cursor } : {}),
      keep: item => {
        if (!isTransmissionInvoice(scope, item)) return false;
        const why = reasonFor(entityOf(invoiceRecordSchema, item), now);
        return !!why && (!filters.reason || why === filters.reason || (why === 'customer_notice' && filters.reason === 'evidence_conflict'));
      },
    });
    const data: Case[] = [];
    for (let i = 0; i < result.items.length; i += 8) {
      const batch = await Promise.all(result.items.slice(i, i + 8).map(item => {
        const record = entityOf(invoiceRecordSchema, item);
        return read(scope, idOf(record.id, record.sdi!.best_attempt), now);
      }));
      for (const row of batch) if (row.reason && (!filters.reason || row.reason === filters.reason)) data.push(row);
    }
    if (result.next_cursor) {
      const next = new URLSearchParams({ ...filters, limit: String(limit), cursor: result.next_cursor });
      reply.header('Link', '</v1/transmission_exceptions?' + next + '>; rel="next"');
    }
    return { object: 'list' as const, data, has_more: result.has_more, next_cursor: result.next_cursor };
  });

  api.get('/transmission_exceptions/:id', {
    schema: {
      ...spec('retrieveTransmissionException', 'Inspect a transmission exception', 'Leggi un’anomalia di invio',
        'Read the original attempt, current invoice status and latest acknowledgment. A later receipt can clear a case independently of who acknowledged it.'),
      params: reference, response: { 200: json('Current evidence for this attempt.', view), ...problemResponses },
    },
  }, async request => read((await access(request)).scope, request.params.id, clock().getTime()));

  api.post('/transmission_exceptions/:id/acknowledge', {
    schema: {
      ...spec('acknowledgeTransmissionException', 'Take responsibility for follow-up', 'Prendi in carico un’anomalia di invio',
        'Requires invoice read access and transmissions:write. Assigns the caller once for the exact versions reviewed. No dispatch, retry, provider decision, alarm dismissal or fiscal change. A changed snapshot or another owner returns 409.'),
      'x-openfatture-scopes': ['invoices:read', 'transmissions:write'], params: reference,
      body: snapshot.meta({ id: 'TransmissionExceptionAcknowledgeRequest', examples: [{ invoice_version: 4, attempt_version: 2 }] }),
      response: { 200: json('Acknowledgment recorded for this evidence.', view), ...problemResponses },
    },
  }, async request => {
    const ctx = await access(request, true);
    const { id } = request.params;
    const { invoice_version, attempt_version } = request.body;
    const { scope, actor } = ctx;
    if (actor.type === 'system') throw new ProblemError('permission_denied');
    const caller = { type: actor.type, id: actor.type === 'user' ? actor.subject : actor.key };
    for (let race = 0; race < 3; race++) {
      const now = clock();
      const current = await read(scope, id, now.getTime());
      if (!current.reason || invoice_version !== current.invoice_version || attempt_version !== current.attempt_version) throw raced();
      if (current.state === 'acknowledged') {
        if (current.acknowledgment?.owner.type !== caller.type || current.acknowledgment.owner.id !== caller.id) throw raced();
        return current;
      }
      const unit = repo.unitOfWork(scope, actor, ctx.company.sandbox_only ? { sandbox: true } : {});
      const acknowledgment = { owner: caller, acknowledged_at: now.toISOString(), reason: current.reason, invoice_version, attempt_version };
      const prior = current.acknowledgment;
      unit.check(keys.entity(scope, 'INV', current.invoice), when.eq('version', invoice_version));
      unit.check(keys.transmission(scope, current.invoice, current.attempt), when.eq('version', attempt_version));
      if (current.customer_notice_version !== undefined) unit.check(keys.customerNoticeHead(scope, current.invoice, current.attempt),
        current.customer_notice_version ? when.eq('version', current.customer_notice_version) : when.itemAbsent, 'contact');
      unit.put({ ...keyOf(scope, id), tenant: stampOf(scope), ...acknowledgment }, {
        when: prior ? when.and(when.eq('invoice_version', prior.invoice_version), when.eq('attempt_version', prior.attempt_version),
          when.eq('reason', prior.reason)) : when.itemAbsent,
      });
      try {
        await unit.commit({
          event: { type: 'transmission_exception.acknowledged', object: { id: current.invoice, version: invoice_version, attempt: current.attempt } },
          audit: { action: 'transmission_exception.acknowledge', target: current.invoice, details: { attempt: current.attempt, reason: current.reason, invoice_version, attempt_version } },
        });
        return { ...current, state: 'acknowledged' as const, acknowledgment };
      } catch (error) {
        if (!(error instanceof UnitOfWorkConflict)) throw error;
      }
    }
    throw raced();
  });
}

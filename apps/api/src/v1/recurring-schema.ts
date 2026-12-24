import { z } from 'zod';
import { addDays, amountSchema, civilDateSchema, type CivilDate } from '@openfatture/domain';
import { cadence, calendar, type Cadence } from '@openfatture/domain/recurrence';
import { COMPANY_ID, CUSTOMER_ID, INVOICE_ID, listQuerySchema } from '../repo/index.js';
import { actorSchema, digestOf } from './commercial.js';
import { digest } from './invoice-files.js';
import { invoiceDocumentShape, EXAMPLE_DOCUMENT } from './invoice-schemas.js';
import { reviewHash } from './invoice-review.js';

export const recurrenceId = z.string().regex(/^rcr_[0-9A-HJKMNP-TV-Z]{26}$/);
const reference = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$/).describe('Unique schedule reference within this company and mode. Never reused. Do not include personal data.');
const invoice = z.string().regex(INVOICE_ID);
const version = z.int().positive();
const source = { id: invoice, version, review_hash: digest };
const policy = z.enum(['review_each', 'draft_only']).describe('Review each run or allow a scoped runner to generate unnumbered drafts. Never numbers or sends.');
const cycle = z.int().min(1).max(120);
const occurrenceKey = z.string().regex(/^rcr_[0-9A-HJKMNP-TV-Z]{26}\/\d{3}$/);
export const keyForCycle = (id: string, n: number) => id + '/' + String(n).padStart(3, '0');
const slot = z.object({
  cycle, month: z.string().regex(/^\d{4}-\d{2}$/), scheduled_on: civilDateSchema.nullable(),
  draft_on: civilDateSchema.nullable(), due_date: civilDateSchema.nullable(),
  adjustment: z.enum(['none', 'short_month', 'weekend', 'short_month_and_weekend', 'missing_day']),
});
export const paymentDate = (date: CivilDate, days: number | null) => days === null ? null : addDays(date, days);
export const dates = (settings: Cadence, days: number | null) => calendar(settings).map(entry => ({
  ...entry, due_date: entry.draft_on ? paymentDate(entry.draft_on, days) : null,
}));
export const template = z.object(invoiceDocumentShape);
const terms = z.object({
  reference, source: z.object(source), cadence: z.object(cadence.shape), release_policy: policy,
  company: z.string().regex(COMPANY_ID), livemode: z.boolean(), source_number: z.string(), source_date: civilDateSchema,
  customer: z.string().regex(CUSTOMER_ID), customer_version: version, profile_version: version,
  payment_days: z.int().min(0).max(366).nullable(), document_total: amountSchema,
  template, calendar: z.array(slot).min(1).max(120),
});
const worker = z.object({ type: z.literal('system'), id: z.literal('recurring-drafts').meta({ pattern: '^recurring-drafts$' }) });
const stamp = z.object({ actor: z.union([actorSchema, worker]), at: z.iso.datetime() });
export const reasons = z.enum(['missed_date', 'owner_changed', 'company_changed', 'terms_changed']);
const automatic = z.object({
  status: z.enum(['enabled', 'held']), owner: actorSchema.shape.id, granted_at: z.iso.datetime(),
  company_version: version, authority_sha256: digest, reason: reasons.nullable(),
}).describe('Explicit owner grant for the hosted draft worker. A hold pauses the plan. Absent when disabled.');
const entry = z.object({
  cycle, occurrence_key: occurrenceKey, outcome: z.enum(['drafted', 'skipped']),
  date: civilDateSchema, invoice: invoice.nullable(), draft_review_hash: digest.nullable(), ...stamp.shape,
});
const state = z.enum(['active', 'paused', 'cancelled', 'completed']);
const heading = {
  object: z.literal('recurring_invoice'), id: recurrenceId, company: terms.shape.company, livemode: z.boolean(),
  reference, version, status: state, created: stamp, updated: stamp,
  source: terms.shape.source, source_number: z.string(), customer: terms.shape.customer,
  release_policy: policy, cadence: terms.shape.cadence, document_total: amountSchema, automation: automatic.optional(),
  next: slot.extend({ occurrence_key: occurrenceKey }).nullable().describe('Next unprocessed slot, including while paused. Only active schedules can draft.'),
  review_sha256: digest,
};
const progress = {
  ...heading, payment_days: terms.shape.payment_days, source_date: civilDateSchema,
  customer_version: version, profile_version: version, template,
  calendar: terms.shape.calendar, history: z.array(entry).max(120),
};
const proof = { state_sha256: digest };
const row = z.object({ ...progress, ...proof });
const header = z.object({ ...heading, ...proof, customer_name: z.string() });
export function summary(value: RecordData) {
  const party = value.template.customer_details;
  return header.parse({ ...value, customer_name: 'name' in party ? party.name : [party.first_name, party.last_name].join(' ') });
}

const ulid = '01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const id = 'rcr_' + ulid;
const customer = 'cus_' + ulid;
const sample = { reference: 'RIN-2027-01', source: { id: 'inv_' + ulid, version: 5, review_hash: 'a'.repeat(64) },
  cadence: { start_date: '2027-01-31', interval: 'monthly', short_month: 'last_day', weekend: 'keep', cycles: 12 },
  release_policy: 'review_each',
} as const;
const document = { ...EXAMPLE_DOCUMENT, customer };
const proposal = terms.parse({ ...sample, company: 'cmp_' + ulid, livemode: false, customer, profile_version: 1, customer_version: 1,
  source_number: '7', source_date: document.date, payment_days: 24, document_total: document.totals.document_total,
  template: { ...document, review_hash: reviewHash(document, false) }, calendar: dates(sample.cadence, 24) });
const review_sha256 = digestOf(proposal);
const created = { actor: { type: 'user', id: 'owner' }, at: '2026-12-07T10:00:00.000Z' };
const initial = { ...proposal, object: 'recurring_invoice', id, version: 1, created, updated: created,
  next: { ...proposal.calendar[0], occurrence_key: keyForCycle(id, 1) }, review_sha256, status: 'active', history: [] };
const example = { ...initial, state_sha256: digestOf(initial) };
const body = { reference, source: z.strictObject(source), cadence, release_policy: policy };
const check = { version: 1, state_sha256: example.state_sha256 };
const guard = { version, ...proof };
export const planInput = z.strictObject(body).meta({ id: 'RecurringInvoicePreviewRequest', examples: [sample] });
export const preview = z.object({
  object: z.literal('recurring_invoice_preview'), ...terms.shape, review_sha256: digest,
}).meta({ id: 'RecurringInvoicePreview', examples: [{ object: 'recurring_invoice_preview', ...proposal, review_sha256 }] });
export const createInput = z.strictObject({ ...body, review_sha256: digest, terms_checked: z.literal(true) })
  .meta({ id: 'RecurringInvoiceCreateRequest', examples: [{ ...sample, review_sha256, terms_checked: true }] });
export const changeInput = z.strictObject({
  ...guard, action: z.enum(['pause', 'resume', 'cancel', 'skip']),
  occurrence_key: occurrenceKey.optional().describe('Required only for skip. Use next.occurrence_key.'), confirmed: z.literal(true),
}).meta({ id: 'RecurringInvoiceChangeRequest', examples: [{ ...check, action: 'pause', confirmed: true }] });
export const draftInput = z.strictObject({
  ...guard, occurrence_key: occurrenceKey, expected_total: amountSchema,
  execution: z.enum(['reviewed', 'runner']), draft_checked: z.literal(true).optional().describe('Required only for reviewed execution.'),
}).meta({ id: 'RecurringInvoiceDraftRequest', examples: [{ ...check, occurrence_key: initial.next.occurrence_key,
  expected_total: initial.document_total, execution: 'reviewed', draft_checked: true }] });
export const automaticInput = z.strictObject({
  ...guard, enabled: z.boolean(), review_sha256: digest, confirmed: z.literal(true),
}).meta({ id: 'RecurringInvoiceAutomationRequest', examples: [{ ...check, review_sha256, enabled: true, confirmed: true }] });
export const capability = z.object({
  object: z.literal('recurring_invoice_automation'), id: recurrenceId, company: terms.shape.company, livemode: z.boolean(),
  ...guard, available: z.boolean(), reason: z.enum(['not_configured', 'requires_draft_only', 'not_active', 'overdue', 'activation_required']).nullable(),
}).meta({ id: 'RecurringInvoiceAutomation', examples: [{ object: 'recurring_invoice_automation', ...check, company: proposal.company,
  livemode: false, id, available: false, reason: 'requires_draft_only' }] });
export type AutomaticInput = z.output<typeof automaticInput>;
export type Reason = z.output<typeof reasons>;
export const recurring = row.meta({ id: 'RecurringInvoice', examples: [example] });
export const list = z.object({
  object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable(), data: z.array(header),
}).meta({ id: 'RecurringInvoiceList', examples: [{ object: 'list', has_more: false, next_cursor: null, data: [summary(row.parse(example))] }] });
export const filter = listQuerySchema.extend({ status: state.optional(), source: invoice.optional(), due: z.enum(['today', 'overdue']).optional() });
export const stored = row.extend({ request_sha256: digest });
export const publicRow = (value: Stored) => row.parse(value);
export const facts = (value: Stored) => terms.parse(value);
export type Preview = z.output<typeof preview>;
export type Plan = z.output<typeof planInput>;
export type Create = z.output<typeof createInput>;
export type Change = z.output<typeof changeInput>;
export type Draft = z.output<typeof draftInput>;
export type Stored = z.output<typeof stored>;
export type RecordData = z.output<typeof row>;
export function advance(data: Omit<RecordData, 'next' | 'state_sha256'>) {
  const available = data.calendar.filter(day => day.draft_on);
  const slot = available[data.history.length];
  const next = slot && !['completed', 'cancelled'].includes(data.status) ? { ...slot, occurrence_key: keyForCycle(data.id, slot.cycle) } : null;
  const current = z.object(progress).parse({ ...data, status: !slot ? 'completed' : data.status, next });
  if (!next) delete current.automation;
  return { ...current, state_sha256: digestOf(current) };
}

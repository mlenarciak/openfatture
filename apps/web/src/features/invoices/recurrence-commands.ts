import { cadence, occurrence } from '@openfatture/domain/recurrence';
import { addMonths, isCivilDate, todayInRome } from '@openfatture/domain/civil-date';
import type { components } from '@/api/v1-schema';
import { unwrap } from '@/api/v1-client';
import { LocalizedError } from '@/i18n';
import { canonical } from '@/lib/checksum';
import type { Commercial, Operator } from './commercial-workspace';
import type { Invoice } from './model';
import { inspectRegister, inspectSchedule, inspectTerms, invalid, validCode, type Proposal, type Scope } from './recurrence-model';
import { earliest, repeatable } from './recurrence-source';

type Request = components['schemas']['RecurringInvoicePreviewRequest'];
type Settings = Request['cadence'];
export type Fields = Omit<Settings, 'cycles'> & { cycles: string; reference: string; release_policy: Request['release_policy'] };
const recheck = () => new LocalizedError('plan.recheck');

export function initial(doc: Invoice, day = todayInRome()): Fields {
  const suggested = isCivilDate(doc.date) && addMonths(doc.date, 1);
  return { reference: '', release_policy: 'review_each', interval: 'monthly', cycles: '12',
    short_month: 'last_day', weekend: 'keep', start_date: suggested && suggested >= earliest(doc, day) ? suggested : '' };
}
export function ready(fields: Fields, doc: Invoice, day = todayInRome()) {
  const { reference, release_policy, cycles, ...settings } = fields;
  const dates = cadence.safeParse({ ...settings, cycles: 1 });
  const first = dates.success && occurrence(dates.data, 1).draft_on;
  return { reference: validCode(reference), policy: release_policy === 'draft_only' || release_policy === 'review_each',
    cycles: /^[1-9]\d{0,2}$/.test(cycles) && Number(cycles) <= 120,
    date: isCivilDate(settings.start_date) && settings.start_date >= day && settings.start_date < '9800-01-01' &&
      !!first && first >= earliest(doc, day) };
}

export function prepare(fields: Fields, doc: Invoice): Request {
  const { reference, release_policy, cycles, ...settings } = fields;
  return {
    reference, release_policy, source: { id: doc.id, version: doc.version, review_hash: doc.review_hash },
    cadence: { ...settings, cycles: Number(cycles) },
  };
}

export async function inspectProposal(result: Proposal, input: Request, doc: Invoice, ctx: Scope, day: string = todayInRome()) {
  const { object, review_sha256, ...terms } = result;
  const { template, reference, release_policy, source, cadence } = terms;
  if (object !== 'recurring_invoice_preview' || canonical(input) !== canonical({ reference, release_policy, source, cadence }) ||
      !repeatable(doc, ctx.live) || source.id !== doc.id || source.version !== doc.version || source.review_hash !== doc.review_hash ||
      terms.source_number !== doc.number || terms.source_date !== doc.date || terms.customer !== doc.customer ||
      terms.document_total !== doc.totals.document_total || template.date !== day || template.tax_regime !== doc.tax_regime ||
      canonical(template.customer_tax_ids) !== canonical(doc.customer_tax_ids)) throw recheck();
  await inspectTerms(terms, review_sha256, ctx);
  return result;
}

export async function loadSource(workspace: Commercial, id: string, signal: AbortSignal) {
  const { api, live, invoiceAt } = workspace;
  const doc = invoiceAt(await unwrap(api.GET('/v1/invoices/{id}', { params: { path: { id } }, signal })), id);
  if (!repeatable(doc, live)) throw new LocalizedError('plan.guide');
  // The API looks up the current source claim in a bounded read for each state.
  // Never page through the full history or start a plan if either lookup is incomplete.
  for (const status of ['active', 'paused'] as const) {
    const found = inspectRegister(await unwrap(api.GET('/v1/recurring_invoices', {
      params: { query: { source: id, status } }, signal,
    })), workspace, status);
    if (found.has_more || found.data.length > 1 || found.data.some(row => row.source.id !== id)) throw invalid();
    if (found.data[0]) return { doc, existing: found.data[0] };
  }
  return { doc };
}

export async function preview(workspace: Commercial, owner: Operator, doc: Invoice, fields: Fields, signal: AbortSignal) {
  if (!Object.values(ready(fields, doc)).every(Boolean)) throw recheck();
  await workspace.operator(signal, owner);
  const body = prepare(fields, doc);
  const result = await unwrap(workspace.api.POST('/v1/recurring_invoices/preview', { body, signal }));
  return inspectProposal(result, body, doc, workspace);
}

export async function save(workspace: Commercial, owner: Operator, doc: Invoice, fields: Fields, review: Proposal, signal: AbortSignal) {
  const input = prepare(fields, doc);
  await inspectProposal(review, input, doc, workspace);
  await workspace.operator(signal, owner);
  if (signal.aborted || review.template.date !== todayInRome()) throw recheck();
  // Identical retries can recover the current record after a lost response. The transaction
  // rechecks the full preview, buyer and source before accepting a new plan.
  const result = await unwrap(workspace.api.POST('/v1/recurring_invoices', {
    body: { ...input, terms_checked: true, review_sha256: review.review_sha256 }, signal,
  }));
  const plan = await inspectSchedule(result, workspace, result.id);
  if (plan.review_sha256 !== review.review_sha256 || plan.created.actor.type !== 'user' ||
      plan.created.actor.id !== owner.subject) throw invalid();
  return plan;
}

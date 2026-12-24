import { todayInRome } from '@openfatture/domain/civil-date';
import type { components } from '@/api/v1-schema';
import { unwrap } from '@/api/v1-client';
import { LocalizedError } from '@/i18n';
import { canonical } from '@/lib/checksum';
import type { Commercial, Operator } from './commercial-workspace';
import { inspectSchedule, invalid, type Schedule } from './recurrence-model';

type Access = Pick<Commercial['rights'], 'owner' | 'manageRecurring' | 'prepareRecurring'>;
type Availability = components['schemas']['RecurringInvoiceAutomation'];
type Management = components['schemas']['RecurringInvoiceChangeRequest']['action'];
export type Command = Management | 'draft' | 'enable' | 'disable';
const stale = () => new LocalizedError('cycles.stale');

export function commands(row: Schedule, rights: Access, day: string = todayInRome()) {
  const active = row.status === 'active';
  const date = row.next?.draft_on;
  const actions: Command[] = [];
  if (!rights.manageRecurring || !date || (!active && row.status !== 'paused')) return actions;
  const running = row.automation?.status === 'enabled';
  if (active && !running && date === day && rights.prepareRecurring) actions.push('draft');
  if (active) actions.push('pause');
  else if (date >= day) actions.push('resume');
  if (!running) actions.push('skip');
  if (rights.owner && row.release_policy === 'draft_only') {
    if (row.automation) actions.push('disable');
    else if (active && date >= day && rights.prepareRecurring) actions.push('enable');
  }
  actions.push('cancel');
  return actions;
}

export function inspectAvailability(data: Availability, row: Schedule) {
  if (data.object !== 'recurring_invoice_automation' || data.company !== row.company || data.livemode !== row.livemode ||
      data.id !== row.id || data.version !== row.version || data.state_sha256 !== row.state_sha256 ||
      data.available !== (data.reason === null) ||
      (data.reason !== null && !['not_configured', 'requires_draft_only', 'not_active', 'overdue', 'activation_required'].includes(data.reason))) throw stale();
  return data;
}

const headers = ({ company, live }: Commercial) =>
  ({ 'OpenFatture-Company': company, 'OpenFatture-Mode': live ? 'live' : 'test' } as const);

export async function availability(workspace: Commercial, owner: Operator, row: Schedule, signal: AbortSignal) {
  if (!commands(row, workspace.rights).includes('enable')) throw stale();
  await workspace.operator(signal, owner);
  const data = await unwrap(workspace.api.GET('/v1/recurring_invoices/{id}/automation', { params: { path: { id: row.id }, header: headers(workspace) }, signal }));
  return inspectAvailability(data, row);
}

export async function readPlan(workspace: Commercial, id: string, signal: AbortSignal) {
  return inspectSchedule(await unwrap(workspace.api.GET('/v1/recurring_invoices/{id}', { params: { path: { id } }, signal })), workspace, id);
}

/** A response can also describe a later state on replay. Never present an unrelated
 * transition as confirmation. Reload the current calendar when the version moves on. */
export function confirmed(before: Schedule, after: Schedule, actor: string, action: Command) {
  const done = action === 'draft' || action === 'skip';
  const status = action === 'cancel' ? 'cancelled' : action === 'pause' ? 'paused' : action === 'resume' ? 'active'
    : done && !after.next ? 'completed' : before.status;
  const item = after.history[before.history.length];
  if (!before.next || after.id !== before.id || after.review_sha256 !== before.review_sha256 ||
      after.version !== before.version + 1 || after.updated.actor.type !== 'user' || after.updated.actor.id !== actor ||
      canonical(before.created) !== canonical(after.created) || after.status !== status ||
      canonical(before.history) !== canonical(after.history.slice(0, before.history.length)) ||
      after.history.length !== before.history.length + Number(done) ||
      (done && (!item || item.occurrence_key !== before.next.occurrence_key || item.outcome !== (action === 'draft' ? 'drafted' : 'skipped') ||
        item.at !== after.updated.at || canonical(item.actor) !== canonical(after.updated.actor))) ||
      (action === 'enable' ? after.automation?.status !== 'enabled' || after.automation.owner !== actor ||
        after.automation.granted_at !== after.updated.at : !!after.automation)) throw invalid();
  return after;
}

export async function apply(workspace: Commercial, owner: Operator, row: Schedule, action: Command, signal: AbortSignal) {
  const { api, rights } = workspace;
  const { id, version, state_sha256, review_sha256, next } = row;
  if (!next?.draft_on || !commands(row, rights).includes(action)) throw stale();
  const current = await readPlan(workspace, id, signal);
  if (current.state_sha256 !== state_sha256) throw stale();
  if (action === 'enable' && !(await availability(workspace, owner, row, signal)).available) throw stale();
  await workspace.operator(signal, owner);
  if (signal.aborted || !commands(row, rights).includes(action)) throw stale();
  const context = { params: { path: { id } }, signal };
  const expected = { version, state_sha256 };
  const occurrence_key = next.occurrence_key;
  const result = action === 'draft'
    ? await unwrap(api.POST('/v1/recurring_invoices/{id}/drafts', { ...context, body: {
      ...expected, occurrence_key, execution: 'reviewed', expected_total: row.document_total, draft_checked: true,
    } }))
    : action === 'enable' || action === 'disable'
      ? await unwrap(api.POST('/v1/recurring_invoices/{id}/automation', { ...context, params: { path: { id }, header: headers(workspace) }, body: {
        ...expected, review_sha256, enabled: action === 'enable', confirmed: true,
      } }))
      : await unwrap(api.POST('/v1/recurring_invoices/{id}/actions', { ...context, body: {
        ...expected, action, confirmed: true, ...(action === 'skip' ? { occurrence_key } : {}),
      } }));
  return confirmed(row, await inspectSchedule(result, workspace, id), owner.subject, action);
}

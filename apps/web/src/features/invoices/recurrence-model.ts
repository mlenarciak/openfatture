import { addDays, isCivilDate, todayInRome } from '@openfatture/domain/civil-date';
import { cadence, calendar, occurrence } from '@openfatture/domain/recurrence';
import type { components } from '@/api/v1-schema';
import { LocalizedError } from '@/i18n';
import { canonical, checksum } from '@/lib/checksum';

export type Schedule = components['schemas']['RecurringInvoice'];
export type Register = components['schemas']['RecurringInvoiceList'];
export type Proposal = components['schemas']['RecurringInvoicePreview'];
export type Terms = Omit<Proposal, 'object' | 'review_sha256'>;
type Header = Register['data'][number];
export type Scope = { company: string; live: boolean };
export const states = ['active', 'paused', 'completed', 'cancelled'] as const;
export type Filter = Schedule['status'] | 'today' | 'overdue' | '';
export const validSchedule = (value: string) => /^rcr_[0-9A-HJKMNP-TV-Z]{26}$/.test(value);
export const validSale = (value: string) => /^inv_[0-9A-HJKMNP-TV-Z]{26}$/.test(value);
export const validCode = (value: string) => /^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$/.test(value);
export const invalid = () => new LocalizedError('recurring.invalid');
const hash = (value: string) => /^[0-9a-f]{64}$/.test(value);
const cycleKey = (id: string, n: number) => id + '/' + String(n).padStart(3, '0');
const same = (left: unknown, right: unknown) => canonical(left) === canonical(right);

function fixed(data: Pick<Terms, 'company' | 'livemode' | 'reference' | 'source' | 'source_number' | 'release_policy' | 'customer' | 'document_total'>, ctx: Scope) {
  if (data.company !== ctx.company || data.livemode !== ctx.live || !validCode(data.reference) ||
      !validSale(data.source.id) || !hash(data.source.review_hash) || !Number.isSafeInteger(data.source.version) || data.source.version < 1 ||
      !data.source_number || !/^cus_[0-9A-HJKMNP-TV-Z]{26}$/.test(data.customer) ||
      !['draft_only', 'review_each'].includes(data.release_policy) || !/^\d+\.\d{2}$/.test(data.document_total)) throw invalid();
}
function header(row: Omit<Header, 'customer_name'>, ctx: Scope) {
  fixed(row, ctx);
  const input = cadence.safeParse(row.cadence);
  const { next, automation } = row;
  if (!input.success || !validSchedule(row.id) || row.object !== 'recurring_invoice' || !states.includes(row.status) ||
      !hash(row.review_sha256) || !hash(row.state_sha256) || !Number.isSafeInteger(row.version) || row.version < 1 ||
      (row.status === 'active' || row.status === 'paused') !== !!next) throw invalid();
  if (next) {
    const { occurrence_key, due_date, ...slot } = next;
    if (!isCivilDate(next.draft_on) || !Number.isSafeInteger(slot.cycle) || slot.cycle < 1 || slot.cycle > input.data.cycles ||
        !same(slot, occurrence(input.data, slot.cycle)) || occurrence_key !== cycleKey(row.id, slot.cycle) ||
        (due_date !== null && (!isCivilDate(due_date) || due_date < next.draft_on))) throw invalid();
  }
  if (automation && (!hash(automation.authority_sha256) || row.release_policy !== 'draft_only' || !automation.owner ||
      (automation.status === 'enabled' ? row.status !== 'active' || automation.reason !== null
        : automation.status !== 'held' || row.status !== 'paused' ||
          !['missed_date', 'company_changed', 'owner_changed', 'terms_changed'].includes(automation.reason ?? '')))) throw invalid();
}

export function inspectRegister(data: Register, ctx: Scope, filter: Filter, cursor?: string, today: string = todayInRome()) {
  if (data.object !== 'list' || new Set(data.data.map(row => row.id)).size !== data.data.length ||
      data.has_more !== !!data.next_cursor || (cursor && data.next_cursor === cursor)) throw invalid();
  for (const row of data.data) {
    header(row, ctx);
    if (!row.customer_name?.trim()) throw invalid();
    if (filter === 'today' || filter === 'overdue') {
      if (row.status !== 'active' || !row.next?.draft_on || (filter === 'today' ? row.next.draft_on !== today : row.next.draft_on >= today)) throw invalid();
    } else if (filter && row.status !== filter) throw invalid();
  }
  return data;
}

/** Rebuild every adjusted date and deadline from the reviewed anchor. The API remains
 * authoritative for fiscal eligibility and validates the current issuer and customer. */
export async function inspectTerms(terms: Terms, digest: string, ctx: Scope) {
  fixed(terms, ctx);
  const input = cadence.safeParse(terms.cadence);
  const { payment_days, template, source_date } = terms;
  if (!input.success || !isCivilDate(source_date) || !isCivilDate(template.date) || source_date > template.date ||
      !terms.calendar[0]?.draft_on || terms.calendar[0].draft_on <= source_date || terms.calendar[0].draft_on < template.date ||
      (payment_days !== null && (!Number.isSafeInteger(payment_days) || payment_days < 0 || payment_days > 366)) ||
      template.customer !== terms.customer || template.document_type !== 'TD01' || template.type !== 'invoice' ||
      !['RF01', 'RF19'].includes(template.tax_regime) || template.totals.document_total !== terms.document_total ||
      !hash(template.review_hash) || !hash(digest) || await checksum(terms) !== digest) throw invalid();
  const dates = calendar(input.data).map(slot => ({
    ...slot, due_date: slot.draft_on && payment_days !== null ? addDays(slot.draft_on, payment_days) : null,
  }));
  if (!same(terms.calendar, dates)) throw invalid();
}

export async function inspectSchedule(row: Schedule, ctx: Scope, id: string) {
  header(row, ctx);
  const { state_sha256, ...state } = row;
  const { automation: _grant, created: _created, updated: _updated, id: _id, object: _object,
    version, history, next, status, review_sha256, ...terms } = state;
  if (row.id !== id || version <= history.length || await checksum(state) !== state_sha256) throw invalid();
  await inspectTerms(terms, review_sha256, ctx);
  const slots = terms.calendar.filter(slot => slot.draft_on);
  const invoices = new Set<string>();
  for (const [index, item] of history.entries()) {
    const slot = slots[index];
    if (!slot || slot.cycle !== item.cycle || slot.draft_on !== item.date || item.occurrence_key !== cycleKey(id, item.cycle)) throw invalid();
    if (item.outcome === 'drafted') {
      if (!item.invoice || !validSale(item.invoice) || item.invoice === row.source.id || invoices.has(item.invoice) ||
          !item.draft_review_hash || !hash(item.draft_review_hash)) throw invalid();
      invoices.add(item.invoice);
    } else if (item.outcome !== 'skipped' || item.invoice !== null || item.draft_review_hash !== null) throw invalid();
  }
  const slot = slots[history.length];
  const expected = slot && status !== 'cancelled' ? { ...slot, occurrence_key: cycleKey(id, slot.cycle) } : null;
  if ((status === 'completed') !== !slot || !same(next, expected)) throw invalid();
  return row;
}

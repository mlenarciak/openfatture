import { when, type Item } from '@openfatture/storage';
import { keys, stampOf, UnitOfWorkConflict, type Storage, type TenantScope, type UnitOfWork } from '../repo/index.js';
import { scheduleIndex } from '../repo/recurring-queue.js';
import type { CompanyAccess } from './auth.js';
import { author, digestOf } from './commercial.js';
import { ulid } from './context.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { fenceOriginal } from './invoice-notes.js';
import { plan, changed, type Readers } from './recurring-plan.js';
import { advance, dates, facts, keyForCycle, recurrenceId, stored, type Create, type Stored } from './recurring-schema.js';

export const damaged = () => new ProblemError('service_unavailable');
export function checked(scope: TenantScope, raw: Item) {
  const result = stored.safeParse(raw);
  if (!result.success) throw damaged();
  const row = result.data;
  if (row.company !== scope.company || row.livemode !== (scope.mode === 'live') || raw.sk !== keys.entity(scope, 'RCR', row.id).sk ||
      raw.record_sha256 !== digestOf(row) || digestOf(facts(row)) !== row.review_sha256 ||
      digestOf(dates(row.cadence, row.payment_days)) !== digestOf(row.calendar) || row.version <= row.history.length ||
      advance(row).state_sha256 !== row.state_sha256 || row.template.customer !== row.customer ||
      row.template.totals.document_total !== row.document_total) throw damaged();
  const slots = row.calendar.filter(day => day.draft_on);
  if (row.history.some((item, index) => {
    const day = slots[index];
    const draft = item.outcome === 'drafted';
    return day?.cycle !== item.cycle || day.draft_on !== item.date || keyForCycle(row.id, item.cycle) !== item.occurrence_key ||
      !!item.invoice !== draft || !!item.draft_review_hash !== draft;
  }) || (row.status === 'completed') !== (row.history.length === slots.length)) throw damaged();
  if (row.automation) {
    if (row.release_policy !== 'draft_only' || !row.next || (row.automation.status === 'enabled'
      ? row.status !== 'active' || row.automation.reason !== null
      : row.status !== 'paused' || !row.automation.reason)) throw damaged();
  }
  const queue = index(scope, row);
  if (raw.gsi2pk !== queue.gsi2pk || raw.gsi2sk !== queue.gsi2sk) throw damaged();
  return row;
}
const index = (scope: TenantScope, row: Stored): { gsi2pk?: string; gsi2sk?: string } =>
  row.automation?.status === 'enabled' && row.status === 'active' && row.next?.draft_on
    ? scheduleIndex(scope, row.id, row.next.draft_on) : {};

export async function readSchedule(storage: Storage, scope: TenantScope, id: string) {
  const raw = await storage.repository.entity(scope, 'RCR', id);
  if (!raw) throw new ProblemError('resource_not_found');
  return checked(scope, raw);
}

export function save(unit: UnitOfWork, scope: TenantScope, row: Stored) {
  const record = stored.parse(row);
  const item = { ...keys.entity(scope, 'RCR', record.id), tenant: stampOf(scope), ...record, ...index(scope, record), record_sha256: digestOf(record) };
  // Leave room for 120 outcomes including a full-length actor, timestamps and hashes.
  if (Buffer.byteLength(JSON.stringify(item)) > (row.version === 1 ? 230 : 340) * 1024) throw new ProblemError('payload_too_large');
  unit.put(item as Item, { when: row.version === 1 ? when.itemAbsent : when.eq('version', record.version - 1), label: 'recurrence' });
  // Only one open schedule per source. After closure do not allow a second draft for the
  // same date under a different schedule ID, even if the first draft was later deleted.
  const source = keys.recurrenceSource(scope, record.source.id);
  if (record.version === 1) {
    unit.put({ ...source, tenant: stampOf(scope), id: record.id }, {
      when: when.or(when.itemAbsent, when.eq('closed', true)), label: 'source',
    });
    unit.check(keys.recurrenceDate(scope, record.source.id, record.calendar[0]!.draft_on!), when.itemAbsent, 'date');
  } else if (record.status === 'cancelled' || record.status === 'completed') {
    // Close by conditional replacement. The scheduled role never needs DeleteItem. A
    // newly reviewed plan can claim the source while the per-date claims stay immutable.
    unit.put({ ...source, tenant: stampOf(scope), id: record.id, closed: true },
      { when: when.eq('id', record.id), label: 'source' });
  } else unit.check(source, when.and(when.eq('id', record.id), when.notExists('closed')), 'source');
}

export async function createSchedule(storage: Storage, readers: Readers, access: CompanyAccess, body: Create, now: Date, locale: Locale) {
  const { scope } = access;
  const repo = storage.repository;
  const actor = author(access);
  const request_sha256 = digestOf({ actor, body });
  const ref = keys.recurrenceReference(scope, digestOf(body.reference));
  const replay = async () => {
    const claim = await repo.read(scope, ref);
    if (!claim) return;
    if (!recurrenceId.safeParse(claim.id).success) throw damaged();
    const row = await readSchedule(storage, scope, String(claim.id));
    if (row.reference !== body.reference) throw damaged();
    if (row.request_sha256 !== request_sha256) throw changed();
    return { row, created: false };
  };
  const existing = await replay();
  if (existing) return existing;
  const { review_sha256, terms_checked: _confirmed, ...input } = body;
  const { record, sale, proposal } = await plan(readers, access, input, now, locale);
  if (review_sha256 !== proposal.review_sha256) throw changed();
  const created = { actor, at: now.toISOString() };
  const id = 'rcr_' + ulid(now.getTime());
  const row = { ...advance({ ...proposal, object: 'recurring_invoice', id, version: 1, created, updated: created,
    status: 'active', history: [] }), request_sha256 };
  const unit = repo.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
  sale.fence(unit);
  fenceOriginal(unit, scope, record);
  save(unit, scope, row);
  unit.put({ ...ref, tenant: stampOf(scope), id }, { when: when.itemAbsent, label: 'reference' });
  try {
    await unit.commit({ event: { type: 'recurring_invoice.created', object: { id } },
      audit: { action: 'recurring_invoice.created', target: id, details: { review_sha256 } } });
    return { row, created: true };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    const winner = await replay();
    if (winner) return winner;
    throw changed();
  }
}

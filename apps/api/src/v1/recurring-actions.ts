import { todayInRome, type CivilDate } from '@openfatture/domain';
import { when } from '@openfatture/storage';
import { keys, stampOf, UnitOfWorkConflict, type Storage, type UnitOfWork } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { author, digestOf } from './commercial.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import type { DraftAccess } from './invoices.js';
import { fenceOriginal } from './invoice-notes.js';
import { changed, prepareCycle, type Readers } from './recurring-plan.js';
import { advance, type Change, type Draft, type Stored } from './recurring-schema.js';
import { damaged, readSchedule, save } from './recurring-store.js';

const events = {
  pause: 'recurring_invoice.paused', resume: 'recurring_invoice.resumed',
  cancel: 'recurring_invoice.cancelled', skip: 'recurring_invoice.skipped',
} as const;

/** A version can be consumed only once. Exact retries return current state including old
 * occurrence links even after a later action, cancellation, draft deletion or number assignment. */
export async function step(storage: Storage, readers: Readers, access: CompanyAccess, id: string, input: Change | Draft,
  now: Date, locale: Locale) {
  const { scope } = access;
  const repo = storage.repository;
  const stamp = { actor: author(access), at: now.toISOString() };
  const key = keys.recurrenceStep(scope, id, input.version);
  const fingerprint = digestOf({ input, actor: stamp.actor });
  const replay = async () => {
    const claim = await repo.read(scope, key);
    if (!claim || claim.fingerprint !== fingerprint) throw changed();
    const current = await readSchedule(storage, scope, id);
    if (current.version <= input.version) throw damaged();
    return current;
  };
  const row = await readSchedule(storage, scope, id);
  if (row.version !== input.version) return replay();
  if (row.state_sha256 !== input.state_sha256 || !row.next || !row.next.draft_on) throw changed();
  const next = row.next;
  const date = row.next.draft_on;
  const current = { ...row, version: row.version + 1, updated: stamp };
  const today = todayInRome(now);
  const occurrence = { cycle: next.cycle, date, occurrence_key: next.occurrence_key, ...stamp };
  const finish = (unit: UnitOfWork, updated: Stored) => {
    save(unit, scope, updated);
    unit.put({ ...key, tenant: stampOf(scope), fingerprint }, { when: when.itemAbsent, label: 'step' });
  };
  try {
    if ('action' in input) {
      const action = input.action;
      if (row.automation?.status === 'enabled' && action !== 'pause' && action !== 'cancel') throw changed();
      // A person who pauses or resolves a hold does not renew the owner's background grant.
      delete current.automation;
      if ((action === 'skip' ? input.occurrence_key !== next.occurrence_key : input.occurrence_key !== undefined) ||
          (action === 'pause' && row.status !== 'active') ||
          (action === 'resume' && (row.status !== 'paused' || date < today))) throw changed();
      const status = action === 'cancel' ? 'cancelled' : action === 'pause' ? 'paused' : action === 'resume' ? 'active' : row.status;
      const history = action === 'skip'
        ? [...row.history, { ...occurrence, outcome: 'skipped' as const, invoice: null, draft_review_hash: null }] : row.history;
      const updated = { ...advance({ ...current, status, history }), request_sha256: row.request_sha256 };
      const unit = repo.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
      finish(unit, updated);
      const event = events[action];
      await unit.commit({ event: { type: event, object: { id } },
        audit: { action: event, target: id, details: { version: updated.version, cycle: next.cycle } } });
      return updated;
    }
    if (row.automation?.status === 'enabled' || row.status !== 'active' || next.occurrence_key !== input.occurrence_key || input.expected_total !== row.document_total ||
        today !== date || (input.execution === 'reviewed' ? !input.draft_checked : input.draft_checked !== undefined)) throw changed();
    if (input.execution === 'runner' && (row.release_policy !== 'draft_only' || access.actor.type !== 'api_key')) {
      throw new ProblemError('permission_denied');
    }
    return await materialize(readers, access, row, today, stamp, locale, finish);
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    return replay();
  }
}

/** Both on-demand and hosted drafts reserve the same date, slot and invoice in one transaction. */
export async function materialize(readers: Readers, access: DraftAccess, row: Stored, today: CivilDate,
  stamp: Stored['updated'], locale: Locale, finish: (unit: UnitOfWork, updated: Stored) => void) {
  const { scope } = access;
  const { next, id } = row;
  if (!next || next.draft_on !== today || row.status !== 'active') throw changed();
  const date = today;
  const current = { ...row, version: row.version + 1, updated: stamp };
  const occurrence = { cycle: next.cycle, date, occurrence_key: next.occurrence_key, ...stamp };
  const { record, sale, draft_review_hash } = await prepareCycle(readers, access, row, today, locale);
  const origin_recurrence = { id, source: record.id, cycle: next.cycle, occurrence_key: next.occurrence_key,
    draft_review_hash, review_sha256: row.review_sha256 };
  const link = (invoice: string) => ({
    ...advance({ ...current, history: [...row.history, { ...occurrence, outcome: 'drafted', invoice, draft_review_hash }] }),
    request_sha256: row.request_sha256,
  });
  const draft = await sale.create({ origin_recurrence }, (unit, created) => {
    if (todayInRome(new Date(created.created)) !== today) throw changed();
    fenceOriginal(unit, scope, record);
    unit.put({ ...keys.recurrenceDate(scope, record.id, date), tenant: stampOf(scope), id, invoice: created.id },
      { when: when.itemAbsent, label: 'date' });
    finish(unit, link(created.id));
  });
  return link(draft.id);
}

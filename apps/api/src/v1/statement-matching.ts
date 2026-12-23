import { when } from '@openfatture/storage';
import { keys, stampOf, UnitOfWorkConflict, type Storage } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { cents, damaged, eur } from './collections-balance.js';
import { sha256 } from './invoice-files.js';
import { adjustment, type AdjustmentInput } from './statement-matching-schema.js';
import { inspectCash } from './statement-payment.js';
import { at, verifyHead } from './statements-review.js';
import { author, conflict, readMovement, reviewed } from './statements-store.js';

/** Each link advances both journals or neither. No posting, invoice, balance or bank submission is modified. */
export async function adjust(storage: Storage, access: CompanyAccess, id: string, input: AdjustmentInput, now: Date) {
  const { scope } = access;
  const repo = storage.repository;
  const actor = author(access);
  const version = input.version + 1;
  async function replay() {
    const row = await at(storage, scope, id, version);
    if (!row) return;
    if (canonical(input) !== canonical(row.request) || canonical(actor) !== canonical(row.actor)) throw conflict();
    return { data: row, created: false };
  }
  async function retry() {
    const existing = await replay();
    if (existing) return existing;
    throw conflict();
  }
  const prior = await replay();
  if (prior) return prior;
  const movement = await readMovement(storage, scope, id);
  if (movement.version !== input.version || movement.review_sha256 !== input.review_sha256) return retry();
  const cash = input.payment ? await inspectCash(storage, scope, input.payment) : undefined;
  const target = cash?.data;
  if (target && target.review_sha256 !== input.payment_review_sha256) return retry();
  await Promise.all([verifyHead(storage, scope, movement), target && verifyHead(storage, scope, target)]);
  const release = input.action === 'release';
  const excluded = input.action === 'exclude';
  const reopen = input.action === 'reopen';
  if ((movement.state === 'excluded') !== reopen || (excluded && movement.state !== 'unmatched')) throw conflict();
  let amount = input.amount ?? null;
  if (release) {
    const original = await at(storage, scope, id, input.releases!);
    if (!original || original.request.action !== 'allocate' || original.request.payment !== input.payment) throw conflict();
    amount = original.amount;
  }
  const delta = amount ? cents(amount) * (release ? -1n : 1n) : 0n;
  const matched = cents(movement.matched) + delta;
  const remaining = cents(movement.amount) - matched;
  const cashMatched = target ? cents(target.matched) + delta : null;
  if (remaining < 0n || matched < 0n || (target && (!target.eligible || target.direction !== movement.direction ||
      cashMatched === null || cashMatched < 0n || cashMatched > cents(target.payment.amount) || target.version >= 999_999_999_999))) throw conflict();
  const record = {
    object: 'statement_adjustment', company: scope.company, livemode: movement.livemode, movement: id, request: input,
    version, previous_sha256: movement.previous_sha256, payment_version: target ? target.version + 1 : null,
    payment_previous_sha256: target?.previous_sha256 ?? null, document: target?.payment.document ?? null, amount,
    matched_after: eur(matched), payment_matched_after: cashMatched === null ? null : eur(cashMatched),
    actor, created: now.toISOString(),
  };
  const entry = adjustment.parse({ ...record, record_sha256: sha256(canonical(record)) });
  const { review_sha256, ...original } = movement;
  const next = reviewed({
    ...original, version, previous_sha256: entry.record_sha256, matched: entry.matched_after, remaining: eur(remaining),
    state: excluded ? 'excluded' : !matched ? 'unmatched' : !remaining ? 'matched' : 'partial',
  });
  const unit = repo.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
  const tenant = stampOf(scope);
  unit.put({ ...keys.entity(scope, 'STM', id), tenant, ...next }, {
    when: when.and(when.eq('version', input.version), when.eq('review_sha256', review_sha256)), label: 'movement',
  });
  unit.put({ ...keys.statementEntry(scope, id, version), tenant, ...entry }, { when: when.itemAbsent, label: 'entry' });
  if (cash) {
    const payment = cash.data.payment.id;
    if (!entry.payment_version || !entry.payment_matched_after) throw damaged();
    cash.fence(unit);
    unit.put({ ...cash.headKey, tenant, payment, version: entry.payment_version,
      matched: entry.payment_matched_after, previous_sha256: entry.record_sha256 }, { when: cash.condition, label: 'cash' });
    unit.put({ ...keys.statementByPayment(scope, payment, entry.payment_version), tenant, payment_version: entry.payment_version,
      movement: id, version, record_sha256: entry.record_sha256 }, { when: when.itemAbsent, label: 'payment-entry' });
  }
  if (release) {
    unit.put({ ...keys.statementRelease(scope, id, input.releases!), tenant, version, record_sha256: entry.record_sha256 },
      { when: when.itemAbsent, label: 'released' });
  }
  try {
    await unit.commit({ event: { type: 'statement.adjusted', object: { id, version } },
      audit: { action: 'statement.adjusted', target: id, details: { action: input.action, version } } });
    return { data: entry, created: true };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    return retry();
  }
}

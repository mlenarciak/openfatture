import { when, type Item } from '@openfatture/storage';
import { todayInRome } from '@openfatture/domain';
import {
  claimGuard, counterKey, counterSchema, formatNumber, keys, seriesCodeKey, stampOf, UnitOfWorkConflict,
  type Repository, type Series, type Storage, type TenantScope, type UnitOfWork,
} from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { ulid } from './context.js';
import { ProblemError } from './errors/problem.js';
import { head } from './history-store.js';
import { findSeries } from './numbering.js';
import { fenceNumber } from './numbering-history.js';
import { inspectPrior } from './numbering-opening-history.js';
import { opening, openingTerms, type Opening, type Proposal, type Approval } from './numbering-opening-schema.js';
import { checksum, issuerDigest, openingId, validReport } from './numbering-report.js';

export const denied = () => new ProblemError('permission_denied');
const stale = () => new ProblemError('numbering_opening_conflict');
const missing = () => new ProblemError('resource_not_found');
const invalid = () => new ProblemError('validation_failed');
const unavailable = () => new ProblemError('service_unavailable');
const imported = () => new ProblemError('numbering_history_conflict');

export type Operator = CompanyAccess & { actor: { type: 'user'; subject: string }; role: 'owner' | 'admin' };
export interface OpeningPorts { storage: Storage; now: () => Date }

export function openingOf(scope: TenantScope, raw: Item) {
  const parsed = opening.safeParse(raw.record);
  if (!parsed.success) throw unavailable();
  const data = parsed.data;
  const { status, review_sha256, approved_by, approved_at, superseded_by, ...terms } = data;
  if (data.company !== scope.company || data.livemode !== (scope.mode === 'live') ||
      keys.numberingOpening(scope, data.id).sk !== raw.sk || checksum(terms) !== review_sha256 ||
      raw.status !== status || raw.review_sha256 !== review_sha256 || raw.record_sha256 !== checksum(data) ||
      (status === 'approved') !== !!approved_by || (status === 'approved') !== !!approved_at ||
      (status === 'superseded') !== !!superseded_by) throw unavailable();
  return data;
}

export async function readOpening(repo: Repository, scope: TenantScope, id: string) {
  const raw = await repo.read(scope, keys.numberingOpening(scope, id));
  if (!raw) throw missing();
  return openingOf(scope, raw);
}

function store(unit: UnitOfWork, scope: TenantScope, record: Opening) {
  const { status, review_sha256 } = record;
  unit.put({ ...keys.numberingOpening(scope, record.id), tenant: stampOf(scope), record, status, review_sha256, record_sha256: checksum(record) },
    { when: status === 'pending' ? when.itemAbsent : when.and(when.eq('status', 'pending'), when.eq('review_sha256', review_sha256)), label: 'opening' });
}

/** Keep start, operator, profile, history and the first free legal number true at the write boundary. */
function guarded(repo: Repository, who: Operator, row: Opening, vat: string) {
  const { scope, actor } = who;
  const unit = repo.unitOfWork(scope, actor, who.company.sandbox_only ? { sandbox: true } : {});
  unit.check(keys.companyMember(scope, actor.subject), when.and(when.eq('subject', actor.subject), when.eq('role', who.role)), 'operator');
  unit.check(keys.profile(scope), when.eq('version', row.profile_version), 'profile');
  unit.check(keys.historyHead(scope), row.history_entries
    ? when.and(when.eq('entries', row.history_entries), when.eq('root_sha256', row.history_sha256)) : when.itemAbsent, 'history');
  unit.check(keys.numberGuard(scope, row.series, row.year, row.next_invoice_number), when.itemAbsent, 'claimed');
  fenceNumber(unit, scope, vat, row.year, row.next_number);
  return unit;
}

async function commit(unit: UnitOfWork, row: Opening, now: () => Date) {
  if (!todayInRome(now()).startsWith(row.year + '-')) throw stale();
  const action = row.status === 'approved' ? 'numbering_opening.approved' : 'numbering_opening.proposed';
  await unit.commit({
    event: { type: action, object: { id: row.id, series: row.series, year: row.year, status: row.status } },
    audit: { action, target: row.id, details: { series: row.series, code: row.code, year: row.year, next_number: row.next_number,
      review_sha256: row.review_sha256, report_sha256: row.report_sha256, supersedes: row.supersedes,
      ...(row.status === 'approved' ? { exclusive_writer: 'openfatture', previous_writer_stopped: true, register_reconciled: true } : {}) } },
  });
}

function failed(error: unknown): never {
  if (!(error instanceof UnitOfWorkConflict)) throw error;
  if (error.labels.includes('operator')) throw denied();
  if (error.labels.includes('imported')) throw imported();
  throw stale();
}

export async function propose({ storage, now }: OpeningPorts, who: Operator, input: Proposal) {
  const { scope, actor } = who;
  const repo = storage.repository;
  const { report, code, not_before, supersedes, separate_reviewer } = input;
  const request = keys.numberingRequest(scope, checksum(input));
  const replay = async () => {
    const marker = await repo.read(scope, request);
    return marker ? { data: await readOpening(repo, scope, openingId.parse(marker.id)), created: false } : undefined;
  };
  const existing = await replay();
  if (existing) return existing;
  const stamp = now();
  const profile = await repo.profile(scope);
  if (!profile) throw unavailable();
  const vat = profile.profile.identity.vat_number;
  const book = report.numbering_series.find(row => row.code === code);
  if (!book || !validReport(report, scope.company, scope.mode === 'live', vat, todayInRome(stamp)) ||
      not_before < book.last_date || !not_before.startsWith(book.year + '-')) throw invalid();
  const { year } = book;
  const previous = supersedes ? await readOpening(repo, scope, supersedes) : null;
  if (previous && (previous.status !== 'pending' || previous.year !== year || previous.code !== code ||
      (previous.separate_reviewer && !separate_reviewer))) throw stale();
  const prior = await inspectPrior(storage, scope, book, vat);
  const known = await findSeries(storage, scope, code);
  if (known?.numbering_authority === 'erp') throw stale();
  if (!known && (code === 'FV' || previous)) throw stale();
  const series: Series = known ?? { object: 'numbering_series', id: `ser_${ulid(stamp.getTime())}`, code,
    default: false, format: book.format, not_before: `${year}-01-01`, start: 1 };
  if ((series.format ?? '{seq}') !== book.format || (series.not_before && not_before < series.not_before) ||
      (previous && series.id !== previous.series)) throw stale();
  const key = counterKey(scope, series.id, year);
  const item = await repo.read(scope, key);
  const counter = item ? counterSchema.parse(item) : undefined;
  // A pre-existing counter with a finalization date might already have allocated a number.
  // Never clear it, even if it happens to point at the proposed sequence.
  if (counter?.opening_pending !== supersedes || counter?.opening_id || counter?.numbered || counter?.last_date ||
      counter?.held_last_date || (counter && book.next_invoice_number < counter.next) || (!counter && previous)) {
    const duplicate = await replay();
    if (duplicate) return duplicate;
    throw stale();
  }
  const id = `nop_${ulid(stamp.getTime())}`;
  const terms = openingTerms.parse({
    object: 'numbering_opening', id, company: scope.company, livemode: scope.mode === 'live',
    ...book, series: series.id, previous_next: counter?.next ?? null, not_before,
    next_number: formatNumber(series, book.next_invoice_number, year), authority: 'openfatture', reset: 'annual', source: report.source,
    manifest_sha256: report.manifest_sha256, report_sha256: report.report_sha256, issuer_sha256: report.issuer_sha256,
    xml_verified: report.counts.xml_verified, profile_version: profile.version,
    history_entries: prior.entries, history_sha256: prior.root_sha256, supersedes: supersedes ?? null,
    separate_reviewer, created_by: actor.subject, created: stamp.toISOString(),
  });
  const row = opening.parse({ ...terms, review_sha256: checksum(terms), status: 'pending', approved_at: null, approved_by: null, superseded_by: null });
  const unit = guarded(repo, who, row, vat);
  const tenant = stampOf(scope);
  if (!known) {
    unit.include(claimGuard(seriesCodeKey(scope, code), series.id, scope), 'code');
    unit.put({ ...keys.entity(scope, 'SER', series.id), tenant, ...series, livemode: row.livemode, created: row.created, updated: row.created, version: 1 },
      { when: when.itemAbsent, label: 'series' });
  }
  // Taking the first number and installing the lock use mutually exclusive conditions, including a race from an absent counter.
  if (counter) {
    unit.update(key, { set: { opening_pending: id } }, {
      when: when.and(when.eq('next', counter.next), when.notExists('opening_id'), when.notExists('numbered'), when.notExists('last_date'),
        when.notExists('held_last_date'), previous ? when.eq('opening_pending', previous.id) : when.notExists('opening_pending')),
      label: 'counter',
    });
  } else {
    unit.put({ ...key, tenant, object: 'series_counter', series: series.id, year, next: 1, opening_pending: id },
      { when: when.itemAbsent, label: 'counter' });
  }
  if (previous) store(unit, scope, { ...previous, status: 'superseded', superseded_by: id });
  store(unit, scope, row);
  unit.put({ ...request, tenant, id }, { when: when.itemAbsent, label: 'request' });
  try {
    await commit(unit, row, now);
    return { data: row, created: true };
  } catch (error) {
    if (error instanceof UnitOfWorkConflict && !error.labels.includes('operator')) {
      const duplicate = await replay();
      if (duplicate) return duplicate;
    }
    return failed(error);
  }
}

export async function approve({ storage, now }: OpeningPorts, who: Operator, id: string, input: Approval) {
  if (who.role !== 'owner') throw denied();
  const { scope, actor } = who;
  const repo = storage.repository;
  const previous = await readOpening(repo, scope, id);
  if (previous.separate_reviewer && actor.subject === previous.created_by) throw denied();
  if (previous.review_sha256 !== input.review_sha256 || previous.next_number !== input.expected_next_number) throw stale();
  if (previous.status === 'approved' && previous.approved_by === actor.subject) return previous;
  if (previous.status !== 'pending') throw stale();
  const [profile, prior] = await Promise.all([repo.profile(scope), head(repo, scope)]);
  if (!profile || profile.version !== previous.profile_version || prior.entries !== previous.history_entries ||
      prior.root_sha256 !== previous.history_sha256 ||
      issuerDigest(scope.company, scope.mode === 'live', profile.profile.identity.vat_number) !== previous.issuer_sha256) throw stale();
  const stamp = now();
  const row: Opening = { ...previous, status: 'approved', approved_at: stamp.toISOString(), approved_by: actor.subject };
  const unit = guarded(repo, who, row, profile.profile.identity.vat_number);
  store(unit, scope, row);
  unit.update(counterKey(scope, row.series, row.year), {
    set: { opening_id: id, opening_not_before: row.not_before, last_date: row.last_date, next: row.next_invoice_number },
    remove: ['opening_pending'],
  }, { when: when.and(when.eq('opening_pending', id), when.eq('next', row.previous_next ?? 1), when.notExists('opening_id'),
    when.notExists('numbered'), when.notExists('last_date'), when.notExists('held_last_date')), label: 'counter' });
  try {
    await commit(unit, row, now);
    return row;
  } catch (error) {
    if (error instanceof UnitOfWorkConflict && !error.labels.includes('operator')) {
      const current = await readOpening(repo, scope, id);
      if (current.status === 'approved' && current.approved_by === actor.subject && current.review_sha256 === input.review_sha256) return current;
    }
    return failed(error);
  }
}

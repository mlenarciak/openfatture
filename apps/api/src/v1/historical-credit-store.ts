import { when, type Item } from '@openfatture/storage';
import { keys, stampOf, UnitOfWorkConflict, type Repository, type TenantScope, type UnitOfWork } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { damaged } from './collections-balance.js';
import { ProblemError } from './errors/problem.js';
import { blocked, changed, reconcile } from './historical-credit-evidence.js';
import { fencePool, inspectPool } from './historical-credit-pool.js';
import { basis, review, type Review, type ReviewCommand } from './historical-credit-schema.js';
import { currentImports } from './history-journal.js';
import { zero } from './history-schema.js';
import { readImport } from './history-store.js';
import { checksum } from './numbering-report.js';
import type { PurchasePorts } from './purchases-files.js';

export function parseReview(scope: TenantScope, hash: string, raw: Item): Review {
  const match = review.safeParse(raw.record);
  if (!match.success) throw damaged();
  const { record_sha256, ...rest } = match.data;
  if (rest.company !== scope.company || rest.livemode !== (scope.mode === 'live') ||
      rest.original_sha256 !== hash || rest.original.original_sha256 !== hash || rest.source !== rest.original.source ||
      keys.historicalCreditAt(scope, hash, rest.sequence).sk !== raw.sk ||
      (rest.sequence === 1) !== (rest.previous_sha256 === zero) || checksum(rest) !== record_sha256) throw damaged();
  return match.data;
}

async function resolve(repo: Repository, scope: TenantScope, hash: string, holder: Item) {
  const n = holder.sequence;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) throw damaged();
  const row = await repo.read(scope, keys.historicalCreditAt(scope, hash, n));
  if (!row) throw damaged();
  const data = parseReview(scope, hash, row);
  if (data.record_sha256 !== holder.sha256) throw damaged();
  return data;
}

export async function latestReview(repo: Repository, scope: TenantScope, hash: string) {
  const head = await repo.read(scope, keys.historicalCreditHead(scope, hash));
  return head ? resolve(repo, scope, hash, head) : null;
}

export function fenceHistory(unit: UnitOfWork, scope: TenantScope, record: Pick<Review, 'history_entries' | 'history_sha256'>) {
  unit.check(keys.historyHead(scope), when.and(when.eq('entries', record.history_entries),
    when.eq('root_sha256', record.history_sha256)), 'history');
}

export async function inspectBasis(ports: PurchasePorts, ctx: CompanyAccess, id: string) {
  const { scope } = ctx;
  const repo = ports.storage.repository;
  const entry = await readImport(repo, scope, id);
  const original_sha256 = entry.files[0]?.sha256;
  if (!original_sha256) throw damaged();
  const [profile, latest, { root, records }] = await Promise.all([
    repo.profile(scope), latestReview(repo, scope, original_sha256), currentImports(ports.storage, scope, changed),
  ]);
  if (!profile || profile.company !== scope.company || profile.livemode !== (scope.mode === 'live')) throw damaged();
  const { identity, tax_regime } = profile.profile;
  const checked = identity.vat_number !== entry.company_vat_number || tax_regime !== 'RF01' ||
      (entry.supplier?.tax_code && identity.tax_code !== entry.supplier.tax_code)
    ? blocked('issuer_changed') : await reconcile(ports, ctx, entry, records);
  const ledger = await inspectPool(repo, scope, original_sha256, checked.available_after_imports);
  if (!checked.blocked_by && !ledger.available) checked.blocked_by = 'excess_credit';
  const snapshot = {
    company: scope.company, livemode: scope.mode === 'live', source: id, original_sha256,
    history_entries: root.entries, history_sha256: root.root_sha256, profile_version: profile.version,
    ...checked,
  };
  const reconciliation_sha256 = checksum(snapshot);
  const approved = latest?.action === 'approve' && latest.reconciliation_sha256 === reconciliation_sha256;
  const view = basis.parse({
    object: 'historical_credit_basis', ...snapshot, latest, external_evidence_verified: false,
    notes: ledger.notes, available_for_new_notes: checked.blocked_by || !approved ? [] : ledger.available ?? [],
    review_token: checksum([reconciliation_sha256, latest?.record_sha256 ?? zero, ledger.version]),
    status: checked.blocked_by ? 'blocked' : approved ? 'approved' : 'review',
  });
  return { view, reconciliation_sha256, poolVersion: ledger.version };
}

export async function decide(ports: PurchasePorts, ctx: CompanyAccess, id: string, command: ReviewCommand) {
  const { scope, actor, subject } = ctx;
  if (actor.type !== 'user' || subject.kind !== 'person' || subject.role !== 'owner') throw new ProblemError('permission_denied');
  const repo = ports.storage.repository;
  const original = await readImport(repo, scope, id);
  const hash = original.files[0]?.sha256;
  if (!hash) throw damaged();
  const marker = keys.historicalCreditCommand(scope, checksum([actor.subject, id, command]));
  const replay = async () => {
    const row = await repo.read(scope, marker);
    if (!row) return;
    const saved = await resolve(repo, scope, hash, row);
    if (saved.reviewed_by !== actor.subject || saved.action !== command.action || saved.source !== id) throw damaged();
    return { data: saved, created: false };
  };
  const prior = await replay();
  if (prior) return prior;
  const unit = repo.unitOfWork(scope, actor, ctx.company.sandbox_only ? { sandbox: true } : {});
  unit.check(keys.companyMember(scope, actor.subject), when.and(when.eq('subject', actor.subject), when.eq('role', 'owner')), 'operator');
  const common = {
    object: 'historical_credit_review', reviewed_at: ports.now().toISOString(), reviewed_by: actor.subject,
    external_evidence_verified: false, action: command.action,
  };
  function seal(fields: object) {
    return review.parse({ ...fields, record_sha256: checksum(fields) });
  }
  let data: Review;
  if (command.action === 'withdraw') {
    // Withdrawal remains possible when a working copy has expired or new imports prevent reinspection.
    const latest = await latestReview(repo, scope, hash);
    if (!latest || latest.source !== id || latest.action !== 'approve' || latest.record_sha256 !== command.record_sha256) {
      const result = await replay();
      if (result) return result;
      throw changed();
    }
    const { record_sha256, ...rest } = latest;
    data = seal({ ...rest, ...common, sequence: latest.sequence + 1, previous_sha256: record_sha256 });
  } else {
    const { view, reconciliation_sha256, poolVersion } = await inspectBasis(ports, ctx, id);
    if (view.status !== 'review' || !view.original || view.review_token !== command.review_token ||
        hash !== command.original_sha256 || checksum(command.expected_prior_credits) !== checksum(view.prior_credits.map(c => c.source)) ||
        [view.original, ...view.prior_credits].some(p => [p.original_sha256, p.receipt_sha256].includes(command.evidence_sha256))) {
      const result = await replay();
      if (result) return result;
      throw changed();
    }
    unit.check(keys.profile(scope), when.eq('version', view.profile_version), 'profile');
    fenceHistory(unit, scope, view);
    fencePool(unit, scope, hash, poolVersion);
    data = seal({
      ...common, company: scope.company, livemode: scope.mode === 'live', source: id, original_sha256: hash,
      sequence: (view.latest?.sequence ?? 0) + 1, previous_sha256: view.latest?.record_sha256 ?? zero,
      history_entries: view.history_entries, history_sha256: view.history_sha256, profile_version: view.profile_version,
      original: view.original, prior_credits: view.prior_credits, available_after_imports: view.available_after_imports,
      evidence_sha256: command.evidence_sha256, reconciliation_sha256,
    });
  }
  const tenant = stampOf(scope);
  const pointer = { tenant, sequence: data.sequence, sha256: data.record_sha256 };
  unit.put({ ...keys.historicalCreditAt(scope, hash, data.sequence), tenant, record: data }, { when: when.itemAbsent, label: 'sequence' });
  unit.put({ ...marker, ...pointer }, { when: when.itemAbsent, label: 'request' });
  unit.put({ ...keys.historicalCreditHead(scope, hash), ...pointer }, {
    when: data.sequence === 1 ? when.itemAbsent : when.and(when.eq('sequence', data.sequence - 1), when.eq('sha256', data.previous_sha256)),
    label: 'review',
  });
  try {
    await unit.commit({
      event: { type: 'historical_credit.reviewed', object: { id, sequence: data.sequence } },
      audit: { action: 'historical_credit.reviewed', target: id,
        details: { action: data.action, sequence: data.sequence, sha256: data.record_sha256 } },
    });
    return { data, created: true };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    if (!error.labels.includes('operator')) {
      const result = await replay();
      if (result) return result;
    }
    throw changed();
  }
}

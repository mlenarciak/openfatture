import { when, type Item } from '@openfatture/storage';
import { todayInRome } from '@openfatture/domain';
import { keys, stampOf, UnitOfWorkConflict, type Repository, type TenantScope, type UnitOfWork } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { damaged } from './collections-balance.js';
import { ProblemError } from './errors/problem.js';
import { issuerFingerprint } from './invoice-notes.js';
import { checksum, issuerDigest } from './numbering-report.js';
import {
  item, policy, record, summary, type ItemView, type ObservationInput, type PolicyInput, type RecordEntry, type Step,
} from './preservation-schema.js';
import { changed, original } from './preservation-source.js';
import type { PurchasePorts } from './purchases-files.js';

const zero = '0'.repeat(64);
const partition = (scope: TenantScope) => ({ company: scope.company, livemode: scope.mode === 'live', preservation_verified: false as const });
const invalid = () => new ProblemError('validation_failed');

export function parseRecord(scope: TenantScope, raw: Item): RecordEntry {
  const match = record.safeParse(raw.record);
  if (!match.success) throw damaged();
  const { record_sha256, ...rest } = match.data;
  if (rest.company !== scope.company || rest.livemode !== (scope.mode === 'live') ||
      keys.preservationAt(scope, rest.sequence).sk !== raw.sk || checksum(rest) !== record_sha256 ||
      (rest.kind === 'policy') !== !!rest.policy || (rest.kind === 'observation') !== !!rest.observation ||
      (rest.policy && rest.policy.sequence !== rest.sequence) || (rest.observation && rest.observation.policy_sequence >= rest.sequence) ||
      (rest.sequence === 1) !== (rest.previous_sha256 === zero)) throw damaged();
  return match.data;
}

async function resolve(repo: Repository, scope: TenantScope, sequence: unknown, digest: unknown) {
  if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 1) throw damaged();
  const raw = await repo.read(scope, keys.preservationAt(scope, sequence));
  if (!raw) throw damaged();
  const entry = parseRecord(scope, raw);
  if (entry.record_sha256 !== digest || sequence !== entry.sequence) throw damaged();
  return entry;
}

export async function inspect(ports: PurchasePorts, scope: TenantScope) {
  const repo = ports.storage.repository;
  const [profile, head] = await Promise.all([repo.profile(scope), repo.read(scope, keys.preservationHead(scope))]);
  if (!profile || profile.company !== scope.company || profile.livemode !== (scope.mode === 'live')) throw damaged();
  const issuer = issuerDigest(scope.company, profile.livemode, profile.profile.identity.vat_number);
  const latest = head && await resolve(repo, scope, head.sequence, head.sha256);
  const active = head && await resolve(repo, scope, head.policy_sequence, head.policy_sha256);
  if (head && (!active?.policy || !latest || active.sequence > latest.sequence ||
      (latest.kind === 'policy' && active.sequence !== latest.sequence))) throw damaged();
  const data = summary.parse({
    ...partition(scope), object: 'preservation', sequence: latest?.sequence ?? 0, root_sha256: latest?.record_sha256 ?? zero,
    policy: active?.policy ?? null, policy_matches_profile: active?.policy?.issuer_sha256 === issuer,
    policy_token: checksum([issuer, profile.version, active?.record_sha256 ?? zero]),
  });
  return { data, issuer, fingerprint: issuerFingerprint(profile.profile), profileVersion: profile.version, policyDigest: active?.record_sha256 };
}

function allowed(last: Step | undefined, eligible: boolean): Step[] {
  if (last === 'submitted') return ['receipt', 'rejected', 'disputed'];
  if (last === 'receipt' || last === 'retrieved' || last === 'retrieval_failed') return ['retrieved', 'retrieval_failed', 'disputed'];
  return eligible ? ['submitted', 'receipt'] : [];
}

export async function inspectItem(ports: PurchasePorts, scope: TenantScope, id: string, known?: Awaited<ReturnType<typeof inspect>>) {
  const repo = ports.storage.repository;
  const [head, { basis, guard, forTransfer }, holder] = await Promise.all([
    known ?? inspect(ports, scope), original(ports, scope, id), repo.read(scope, keys.preservationItem(scope, id)),
  ]);
  const { data } = head;
  const latest = holder ? await resolve(repo, scope, holder.sequence, holder.sha256) : null;
  const prior = latest?.observation;
  if (latest && (!prior || prior.source !== id || prior.original_sha256 !== basis.original_sha256 ||
      prior.source_date !== basis.source_date || prior.direction !== basis.direction || prior.date_basis !== basis.date_basis)) throw damaged();
  if (latest && latest.sequence > data.sequence) throw changed();
  const p = data.policy;
  const date = basis.source_date;
  const coverage: ItemView['coverage'] = !p ? 'no_policy' : !data.policy_matches_profile ? 'issuer_changed'
    : (p.direction !== 'both' && p.direction !== basis.direction) || (p.coverage_through && date > p.coverage_through) ? 'outside'
      : date >= p.coverage_from ? 'included' : p.backfill_from && date >= p.backfill_from ? 'backfill' : 'outside';
  const actions = allowed(prior?.action, coverage === 'included' || coverage === 'backfill');
  // An automatic AdE deposit can first become visible to the operator through an esibizione result.
  // Never use this shortcut to restart a dispute, switch agreements or bypass declared coverage.
  if (!prior && actions.length && p?.provider === 'agenzia_entrate' && todayInRome(ports.now()) >= p.coverage_from) {
    actions.push('retrieved', 'retrieval_failed');
  }
  const view = item.parse({
    ...partition(scope), ...basis, object: 'preservation_item', coverage, latest, policy_sequence: p?.sequence ?? null,
    item_token: checksum([data.policy_token, basis, latest?.record_sha256 ?? zero]), allowed_actions: actions,
  });
  return { view, guard, basis, head, forTransfer };
}

type Command = { kind: 'policy'; input: PolicyInput } | { kind: 'observation'; id: string; input: ObservationInput };
type Journal = Pick<RecordEntry, 'policy' | 'observation'>;

export async function append(ports: PurchasePorts, access: CompanyAccess, command: Command) {
  const { scope, actor, subject } = access;
  if (actor.type !== 'user' || subject.kind !== 'person' ||
      (subject.role !== 'owner' && !(command.kind === 'observation' && subject.role === 'admin'))) {
    throw new ProblemError('permission_denied');
  }
  const repo = ports.storage.repository;
  const marker = keys.preservationCommand(scope, checksum([actor.subject, command]));
  const replay = async () => {
    const row = await repo.read(scope, marker);
    if (!row) return;
    const saved = await resolve(repo, scope, row.sequence, row.sha256);
    if (saved.kind !== command.kind || saved.recorded_by !== actor.subject ||
        (command.kind === 'observation' && saved.observation?.source !== command.id)) throw damaged();
    return { data: saved, created: false };
  };
  async function retry() {
    const saved = await replay();
    if (saved) return saved;
    throw changed();
  }
  const existing = await replay();
  if (existing) return existing;
  const head = await inspect(ports, scope);
  const { data: state } = head;
  const sequence = state.sequence + 1;
  const now = ports.now();
  const today = todayInRome(now);
  let guard: ((unit: UnitOfWork) => void) | undefined;
  let previous: RecordEntry | null = null;
  let payload: Journal;
  if (command.kind === 'policy') {
    const { policy_token, ...terms } = command.input;
    if (policy_token !== state.policy_token) return retry();
    if ((terms.coverage_through && terms.coverage_through < terms.coverage_from) ||
        (terms.backfill_from && terms.backfill_from >= terms.coverage_from)) throw invalid();
    payload = { policy: policy.parse({ ...terms, issuer_sha256: head.issuer, sequence }), observation: null };
  } else {
    let source;
    try { source = await inspectItem(ports, scope, command.id, head); }
    catch (error) { const result = await replay(); if (result) return result; throw error; }
    const { view, basis } = source;
    previous = view.latest;
    guard = source.guard;
    const prior = previous?.observation;
    const { item_token, ...terms } = command.input;
    if (item_token !== view.item_token || !view.allowed_actions.includes(terms.action) ||
        terms.original_sha256 !== basis.original_sha256 || !state.policy) return retry();
    const continuing = prior && prior.action !== 'rejected' && prior.action !== 'disputed';
    const firstResult = !prior && (terms.action === 'retrieved' || terms.action === 'retrieval_failed');
    if ((firstResult && (terms.observed_on < state.policy.coverage_from || terms.evidence_sha256 === state.policy.agreement_sha256)) ||
        (continuing && terms.deposit_reference !== prior.deposit_reference) ||
        (prior?.action === 'rejected' && terms.deposit_reference === prior.deposit_reference) ||
        terms.observed_on > today || terms.observed_on < basis.source_date || (prior && terms.observed_on < prior.observed_on) ||
        (terms.action === 'retrieved' ? terms.retrieved_original_sha256 !== basis.original_sha256 : terms.retrieved_original_sha256 !== null) ||
        terms.evidence_sha256 === basis.original_sha256 || (prior && prior.evidence_sha256 === terms.evidence_sha256)) throw invalid();
    // A distribution package refers to the provider that took the deposit even after a change of provider.
    payload = { policy: null, observation: {
      ...terms, ...basis, policy_sequence: continuing ? prior.policy_sequence : state.policy.sequence,
      prior_observation: previous?.sequence ?? null,
    } };
  }
  const body = { object: 'preservation_record', ...partition(scope), sequence, kind: command.kind, ...payload,
    recorded_by: actor.subject, recorded_at: now.toISOString(), previous_sha256: state.root_sha256 };
  const data = record.parse({ ...body, record_sha256: checksum(body) });
  const unit = repo.unitOfWork(scope, actor, access.company.sandbox_only ? { sandbox: true } : {});
  unit.check(keys.companyMember(scope, actor.subject), when.and(when.eq('subject', actor.subject), when.eq('role', subject.role)), 'operator');
  unit.check(keys.profile(scope), when.eq('version', head.profileVersion), 'profile');
  guard?.(unit);
  const tenant = stampOf(scope);
  const link = { tenant, sequence, sha256: data.record_sha256 };
  unit.put({ ...keys.preservationAt(scope, sequence), tenant, record: data }, { when: when.itemAbsent, label: 'sequence' });
  unit.put({ ...marker, ...link }, { when: when.itemAbsent, label: 'request' });
  unit.put({ ...keys.preservationHead(scope), ...link, policy_sequence: payload.policy ? sequence : state.policy!.sequence,
    policy_sha256: payload.policy ? data.record_sha256 : head.policyDigest! }, {
    when: state.sequence === 0 ? when.itemAbsent : when.and(when.eq('sequence', state.sequence), when.eq('sha256', state.root_sha256)), label: 'journal',
  });
  if (command.kind === 'observation') {
    unit.put({ ...keys.preservationItem(scope, command.id), ...link }, {
      when: previous ? when.and(when.eq('sequence', previous.sequence), when.eq('sha256', previous.record_sha256)) : when.itemAbsent, label: 'item',
    });
  }
  const type = command.kind === 'policy' ? 'preservation.policy' as const : 'preservation.observed' as const;
  const target = command.kind === 'policy' ? scope.company : command.id;
  try {
    await unit.commit({
      event: { type, object: { id: target, sequence } },
      audit: { action: type, target, details: { sequence, sha256: data.record_sha256, action: payload.observation?.action ?? 'policy' } },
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

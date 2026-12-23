import { when, type Item } from '@openfatture/storage';
import { todayInRome } from '@openfatture/domain';
import { directBindingKey, keys, stampOf, UnitOfWorkConflict, type Repository, type TenantScope } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { ProblemError } from './errors/problem.js';
import { checksum } from './numbering-report.js';
import { code, registration, route, type Route, type Registration, type RegistrationInput } from './receiving-route-schema.js';

const stale = () => new ProblemError('receiving_route_changed');
const unavailable = () => new ProblemError('service_unavailable');
const invalid = () => new ProblemError('validation_failed');

export function observed(scope: TenantScope, raw: Item, head = false) {
  const match = registration.safeParse(raw.record);
  if (!match.success || match.data.company !== scope.company || scope.mode !== 'live' || raw.version !== match.data.version ||
      raw.sha256 !== checksum(match.data) || (!head && keys.routeObservation(scope, match.data.version).sk !== raw.sk)) throw unavailable();
  return match.data;
}

async function latest(repo: Repository, scope: TenantScope) {
  const head = await repo.read(scope, keys.routeHead(scope));
  return head && observed(scope, head, true);
}

/** The channel is shared. Only the same active claim used by SdiLedger.receive can make a buyer eligible.
 * A portal observation is deliberately absent from the delivery path and cannot change the binding. */
export async function inspectRoute(repo: Repository, { scope, company }: CompanyAccess, channel?: string) {
  const live = scope.mode === 'live';
  const profile = await repo.profile(scope);
  if (!profile || profile.company !== scope.company || profile.livemode !== live) throw unavailable();
  const vat = profile.profile.identity.vat_number;
  const previous = live ? await latest(repo, scope) : undefined;
  const info: Omit<Route, 'route_token'> = {
    object: 'receiving_route', company: scope.company, livemode: live,
    profile_vat_number: vat, profile_version: profile.version,
    state: live ? 'inactive' : 'simulation',
    effective_vat_number: null, recipient_code: null, verified_at: null, activated_at: null, activation_evidence_recorded: false,
    registration: previous ? 'stale' : live ? 'unknown' : 'not_applicable',
    checked_on: previous?.checked_on ?? null, registration_version: previous?.version ?? 0,
  };
  let revision: string | null = null;
  if (live) {
    const [active, binding] = await Promise.all([repo.directBinding(scope), repo.read(scope, directBindingKey(scope))]);
    if (company.live_status === 'suspended') info.state = 'suspended';
    else if (company.live_status === 'active') info.state = 'unavailable';
    if (active && active.company.version === company.version && active.profile.version === profile.version && active.vat === vat &&
        binding?.vat === vat && binding.state === 'active' && binding.verified_at === company.vat_verification.verified_at &&
        binding.company === scope.company && binding.account === scope.account && typeof binding.updated === 'string') {
      info.verified_at = active.company.vat_verification.verified_at!;
      info.activated_at = binding.updated;
      info.activation_evidence_recorded = typeof binding.evidence_sha256 === 'string' && /^[a-f0-9]{64}$/.test(binding.evidence_sha256);
      const configured = code.safeParse(channel);
      if (configured.success) {
        info.state = 'ready';
        info.effective_vat_number = vat;
        info.recipient_code = configured.data;
        revision = checksum([scope.company, vat, configured.data, binding.updated, info.verified_at, binding.evidence_sha256 ?? null]);
        if (previous?.channel_revision === revision && previous.vat_number === vat && previous.recipient_code === configured.data) {
          info.registration = previous.observation;
        }
      }
    }
  }
  // Test-mode tokens must be independent of real-world activation or changes to shared company metadata.
  const token = checksum([info, revision, live ? company.version : null]);
  return { data: route.parse({ ...info, route_token: token }), revision, previous };
}

export async function recordObservation(repo: Repository, access: CompanyAccess, channel: string | undefined, input: RegistrationInput, now: Date) {
  const { scope, actor, company } = access;
  if (actor.type !== 'user' || access.subject.kind !== 'person' || access.subject.role !== 'owner' || scope.mode !== 'live') {
    throw new ProblemError('permission_denied');
  }
  const { data, revision, previous } = await inspectRoute(repo, access, channel);
  const duplicate = (row?: Registration) => row && row.recorded_by === actor.subject && row.channel_revision === revision &&
    row.route_token === input.route_token && row.observation === input.observation && row.checked_on === input.checked_on &&
    row.vat_number === input.vat_number && row.recipient_code === input.recipient_code && row.evidence_sha256 === input.evidence_sha256;
  if (previous && duplicate(previous)) return { record: previous, created: false };
  if (!revision || !data.activated_at || data.state !== 'ready' || input.route_token !== data.route_token ||
      input.vat_number !== data.effective_vat_number || input.recipient_code !== data.recipient_code) throw stale();
  if (input.checked_on < todayInRome(new Date(data.activated_at)) || input.checked_on > todayInRome(now) ||
      (previous && input.checked_on < previous.checked_on)) throw invalid();
  const record = registration.parse({
    ...input, object: 'receiving_registration', company: scope.company, livemode: true, version: data.registration_version + 1,
    recorded_at: now.toISOString(), recorded_by: actor.subject, channel_revision: revision,
  });
  const unit = repo.unitOfWork(scope, actor);
  unit.check(keys.company(scope), when.eq('version', company.version), 'company');
  unit.check(keys.profile(scope), when.eq('version', data.profile_version), 'profile');
  unit.check(keys.companyMember(scope, actor.subject), when.and(when.eq('subject', actor.subject), when.eq('role', 'owner')), 'owner');
  const item = { record, tenant: stampOf(scope), sha256: checksum(record), version: record.version };
  unit.put({ ...keys.routeHead(scope), ...item }, { when: previous ? when.eq('version', previous.version) : when.itemAbsent, label: 'head' });
  unit.put({ ...keys.routeObservation(scope, record.version), ...item }, { when: when.itemAbsent, label: 'record' });
  try {
    await unit.commit({
      event: { type: 'receiving_route.observed', object: { id: scope.company, version: record.version } },
      audit: { action: 'receiving_route.observed', target: scope.company, details: {
        version: record.version, observation: record.observation, checked_on: record.checked_on, evidence_sha256: record.evidence_sha256,
      } },
    });
    return { record, created: true };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    if (!error.labels.some(label => ['owner', 'profile', 'company'].includes(label))) {
      const current = await latest(repo, scope);
      if (current && duplicate(current)) return { record: current, created: false };
    }
    throw stale();
  }
}

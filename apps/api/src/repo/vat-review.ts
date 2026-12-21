import { z } from 'zod';
import { fingerprint, IDENTITY_NOTICE, identityResult, normalName, providerSession, type IdentityService } from '../identity-check.js';
import { when, type KeyValueStore, type StartKey } from '@openfatture/storage';
import { fileSchema, verificationId, UPLOAD_LIFETIME, REVIEW_LIFETIME, type ReviewFile } from '../review-files.js';
import { companyItem, subject, type Company, type FiscalProfileRecord } from './entities.js';
import { eligibleIdentity, directBindingKey } from './sdi-binding.js';
import { LEGAL_VERSION } from './consents.js';
import { keys, operatorQueue } from './keys.js';
import { stampOf, tenantScope, type TenantScope } from './scope.js';
import type { Repository } from './index.js';
import { VAT_REVIEW_QUEUE, type UnitOfWork } from './unit-of-work.js';

/** One versioned slot per company. The request id changes with every submission. No customer-chosen
 * paths, filenames, ID numbers, copies or manually entered VAT numbers are kept here. */
export const reviewKey = (scope: TenantScope) => keys.verification(scope, scope.company);
export const proofType = z.enum(['certificate', 'manual', 'identity']);
const recordSchema = z.strictObject({
  id: verificationId, owner: subject, state: z.enum(['uploading', 'pending', 'verified', 'rejected', 'withdrawn', 'expired']),
  owner_since: z.iso.datetime(), owner_version: z.int().nonnegative(), privacy_version: z.string().regex(LEGAL_VERSION),
  started: z.iso.datetime(), profile_version: z.int().positive(), company_version: z.int().positive(),
  identity_session: providerSession.optional(), identity_consent: z.literal(IDENTITY_NOTICE).optional(),
  proof: proofType, files: z.array(fileSchema).max(3), attempts: z.int().min(1).max(6),
});
export type ReviewRecord = z.infer<typeof recordSchema>;
export interface CurrentReview { record: ReviewRecord; revision: number }
export interface ReviewTarget { scope: TenantScope; company: Company; profile: FiscalProfileRecord; current?: CurrentReview }
export class ReviewChanged extends Error { override name = 'ReviewChanged'; }
export class TooManyReviews extends Error { override name = 'TooManyReviews'; }
const ensure = (ok: unknown): void => { if (!ok) throw new ReviewChanged(); };

export function validFiles(proof: ReviewRecord['proof'], files: ReviewFile[]) {
  if (proof === 'identity') return files.length === 1 && files[0]?.slot === 'certificate' && files[0].content_type === 'application/pdf';
  const slots = files.map(file => file.slot).sort().join();
  return slots === (proof === 'certificate' ? 'back,certificate,front' : 'back,front')
    && new Set(files.map(file => file.sha256)).size === files.length;
}
export async function readReview(repository: Repository, scope: TenantScope): Promise<CurrentReview | undefined> {
  ensure(scope.mode === 'live');
  const item = await repository.read(scope, reviewKey(scope));
  if (!item) return;
  ensure(item.object === 'vat_review' && (item.tenant as { mode?: string }).mode === 'live');
  const record = recordSchema.parse(item.record);
  ensure((record.proof === 'identity') === !!record.identity_consent);
  if (record.identity_session) ensure(record.proof === 'identity' && record.state === 'pending');
  ensure(record.state === 'uploading' || record.state === 'pending' ? validFiles(record.proof, record.files) : !record.files.length);
  return { record, revision: z.int().positive().parse(item.revision) };
}

export function eligibleOwner(scope: TenantScope, company: Company, fiscal: FiscalProfileRecord) {
  const f = fiscal.profile;
  return eligibleIdentity(scope, company, fiscal) && f.tax_regime === 'RF19' && f.segment === 'forfettario'
    && f.legal_form === 'individual' && f.identity.tax_code.length === 16 && company.live_status === 'inactive' && !company.live_adapter;
}

export function reviewExpiry(record: ReviewRecord) {
  return Date.parse(record.started) + (record.state === 'uploading' ? UPLOAD_LIFETIME : REVIEW_LIFETIME);
}
export function reviewState({ current, company, profile }: ReviewTarget, now: Date) {
  const data = current?.record;
  if (!data) return 'none';
  if (data.state !== 'uploading' && data.state !== 'pending') return data.state;
  if (data.profile_version !== profile.version || data.company_version !== company.version) return 'changed';
  return now.getTime() >= reviewExpiry(data) ? 'expired' : data.state;
}

function fence(unit: UnitOfWork, target: ReviewTarget, owner: string, original?: ReviewRecord) {
  const { scope, profile, company } = target;
  ensure(eligibleOwner(scope, company, profile));
  const role = when.and(when.eq('role', 'owner'), when.eq('subject', owner));
  unit.check(keys.companyMember(scope, owner), original ? when.and(role, when.eq('created', original.owner_since),
    original.owner_version ? when.eq('version', original.owner_version) : when.notExists('version')) : role, 'owner');
  unit.check(keys.profile(scope), when.eq('version', profile.version), 'profile');
}
function writeRecord(unit: UnitOfWork, target: ReviewTarget, data: ReviewRecord) {
  const { scope, current } = target;
  const key = reviewKey(scope);
  const queued = data.state === 'pending' || data.state === 'uploading';
  const set = { record: recordSchema.parse(data), revision: (current?.revision ?? 0) + 1,
    ...(queued ? operatorQueue('verification', new Date(reviewExpiry(data)).toISOString(), key) : {}) };
  if (current) unit.update(key, { set, ...(!queued ? { remove: ['gsi2pk', 'gsi2sk'] } : {}) },
    { when: when.eq('revision', current.revision), label: 'review' });
  else unit.put({ ...key, tenant: stampOf(scope), object: 'vat_review', ...set }, { when: when.itemAbsent, label: 'review' });
}
function setStatus(unit: UnitOfWork, target: ReviewTarget, state: Company['vat_verification']['state'], now: Date) {
  const { scope, company } = target;
  const at = now.toISOString();
  unit.put(companyItem(scope, { ...company, updated: at, version: company.version + 1,
    vat_verification: { state, ...(state !== 'unverified' ? { method: target.current?.record.proof === 'identity' ? 'document_selfie' as const : 'operator_kyc' as const } : {}), ...(state === 'verified' ? { verified_at: at } : {}) },
  }), { when: when.eq('version', company.version), label: 'company' });
}
function commit(unit: UnitOfWork, data: ReviewRecord, action: string, extra: Record<string, string> = {}) {
  // A webhook never carries the slot id, subject, storage location, file descriptors, hash or proof method.
  return unit.commit({
    event: { type: action === 'prepare' || action === 'identity_started' ? 'company.updated' : 'company.vat_verification_changed',
      object: { object: 'company', id: unit.scope.company } },
    audit: { action: 'vat_verification.' + action, target: unit.scope.company,
      details: { request: data.id, profile_version: data.profile_version, proof: data.proof, privacy_version: data.privacy_version, ...(data.identity_consent ? { identity_consent: data.identity_consent } : {}), ...extra } },
  });
}

export async function prepareReview(repository: Repository, target: ReviewTarget, input: Pick<ReviewRecord, 'proof' | 'files' | 'id' | 'owner' | 'privacy_version' | 'identity_consent'>, now: Date) {
  const { scope, company, profile, current } = target;
  ensure((input.proof === 'identity') === (input.identity_consent === IDENTITY_NOTICE));
  const previous = current?.record;
  const status = reviewState(target, now);
  const state = company.vat_verification.state;
  ensure(validFiles(input.proof, input.files) && (state === 'unverified' || state === 'rejected' ||
    (state === 'pending' && previous?.state === 'pending' && (status === 'expired' || status === 'changed'))));
  ensure(status !== 'verified' && status !== 'pending' && status !== 'uploading');
  const started = now.toISOString();
  const attempts = previous && previous.started.slice(0, 10) === started.slice(0, 10) ? previous.attempts + 1 : 1;
  if (attempts > 6) throw new TooManyReviews();
  const unit = repository.unitOfWork(scope, { type: 'user', subject: input.owner }, { administer: 'company' });
  const member = await repository.companyMember(scope, input.owner);
  if (member?.role !== 'owner') throw new ReviewChanged();
  const reset = state !== 'unverified';
  if (reset) setStatus(unit, target, 'unverified', now);
  else unit.check(keys.company(scope), when.eq('version', company.version), 'company');
  const data: ReviewRecord = { ...input, state: 'uploading', profile_version: profile.version,
    owner_since: member.created, owner_version: member.version ?? 0,
    company_version: company.version + Number(reset), started, attempts };
  fence(unit, target, input.owner, data);
  writeRecord(unit, target, data);
  await commit(unit, data, 'prepare');
  return data;
}

export async function ownerDecision(repository: Repository, target: ReviewTarget, actor: string, id: string, action: 'submit' | 'withdraw', now: Date) {
  const { scope, current, company } = target;
  if (!current || current.record.id !== id) throw new ReviewChanged();
  const record = current.record;
  const unit = repository.unitOfWork(scope, { type: 'user', subject: actor }, { administer: 'company' });
  fence(unit, target, actor, action === 'submit' ? record : undefined);
  if (action === 'submit') {
    ensure(record.owner === actor && reviewState(target, now) === 'uploading' && company.vat_verification.state === 'unverified');
    setStatus(unit, target, 'pending', now);
  } else {
    ensure((record.state === 'pending' && company.vat_verification.state === 'pending') ||
      (record.state === 'uploading' && company.vat_verification.state === 'unverified'));
    setStatus(unit, target, 'unverified', now);
  }
  const { identity_session: _discard, ...source } = record;
  const data: ReviewRecord = { ...source, company_version: company.version + 1,
    ...(action === 'submit' ? { state: 'pending' } : { state: 'withdrawn', files: [] }) };
  writeRecord(unit, target, data);
  await commit(unit, data, action);
  return data;
}

/** Only an operator process may call this function. No HTTP handler or application credential can decide.
 * Approval reserves the VAT number. It creates no adapter, mandate, inbound route, invoice or transmission. */
export async function reviewDecision(repository: Repository, target: ReviewTarget,
  decision: { id: string; verdict: 'verified' | 'rejected'; operator: string; evidenceSha256: string }, now: Date) {
  const { scope, current, company } = target;
  if (!current || current.record.id !== decision.id || current.record.proof === 'identity') throw new ReviewChanged();
  const record = current.record;
  ensure(reviewState(target, now) === 'pending' && company.vat_verification.state === 'pending'
    && /^[a-f0-9]{64}$/.test(decision.evidenceSha256) && /^[a-f0-9]{64}$/.test(decision.operator)
    && (decision.verdict === 'verified' || decision.verdict === 'rejected'));
  ensure(!await repository.read(scope, directBindingKey(scope)));
  const unit = repository.unitOfWork(scope, { type: 'system', name: 'vat-review' }, { administer: 'company' });
  fence(unit, target, record.owner, record);
  const approved = decision.verdict === 'verified';
  if (approved) {
    const vat = target.profile.profile.identity.vat_number;
    unit.put({ ...keys.vatClaim(vat), company: scope.company, owner: scope.company }, { when: when.itemAbsent, label: 'vat_claim' });
  }
  setStatus(unit, target, decision.verdict, now);
  const data: ReviewRecord = { ...record, state: decision.verdict, company_version: company.version + 1, files: [] };
  writeRecord(unit, target, data);
  await commit(unit, data, decision.verdict, { operator_sha256: decision.operator, evidence_sha256: decision.evidenceSha256 });
}

/** Only an authenticated worker response may decide a self-service case. A provider URL, query
 * parameter, image or browser-supplied verdict cannot authorize a VAT claim or a channel mandate. */
export class IdentityUnavailable extends Error {}

export async function checkIdentity(repository: Repository, target: ReviewTarget, owner: string,
  service: IdentityService, clock: () => Date): Promise<{ status: 'capture'; url: string } | { status: 'processing' | 'verified' | 'mismatch' }> {
  const { current, profile, scope, company } = target;
  if (!current) throw new ReviewChanged();
  const record = current.record;
  const file = record.files[0];
  const member = await repository.companyMember(scope, owner);
  ensure(file && record.identity_consent === IDENTITY_NOTICE && record.proof === 'identity' && validFiles(record.proof, record.files)
    && owner === record.owner && member?.role === 'owner' && member.created === record.owner_since
    && (member.version ?? 0) === record.owner_version && eligibleOwner(scope, company, profile)
    && reviewState(target, clock()) === 'pending' && company.vat_verification.state === 'pending'
    && company.vat_verification.method === 'document_selfie' && !await repository.read(scope, directBindingKey(scope)));
  const { name, tax_code: code, vat_number: vat } = profile.profile.identity;
  if (!file || !('first_name' in name) || !name.first_name || !name.last_name) throw new ReviewChanged();
  const request = record.id;
  const holder = fingerprint(request, vat, code, normalName(name.last_name), normalName(name.first_name));
  const correlation = fingerprint(request, scope.account, scope.company, owner, String(profile.version), String(company.version),
    record.owner_since, String(record.owner_version), record.privacy_version, IDENTITY_NOTICE, file.sha256, holder);
  const input = { action: 'check' as const, request, holder, correlation, file, expires: new Date(reviewExpiry(record)).toISOString(),
    ...(record.identity_session ? { session: record.identity_session } : {}) };
  const parsed = identityResult.safeParse(await service.check(input).catch(() => { throw new IdentityUnavailable(); }));
  if (!parsed.success) throw new IdentityUnavailable();
  const answer = parsed.data;
  if (answer.request !== request || answer.correlation !== correlation ||
      (record.identity_session ? answer.session !== record.identity_session : !['capture', 'mismatch'].includes(answer.status))) {
    throw new IdentityUnavailable();
  }
  const now = clock();
  ensure(reviewState(target, now) === 'pending');
  const unit = repository.unitOfWork(scope, { type: 'system', name: 'document-selfie' }, { administer: 'company' });
  fence(unit, target, owner, record);
  if (answer.status === 'capture' || answer.status === 'processing') {
    // Bind the provider reference before disclosing a short-lived URL. Concurrent launches share one
    // idempotency key and the losing request must re-read. The URL itself never enters the ledger.
    if (!record.identity_session) {
      unit.check(keys.company(scope), when.eq('version', company.version), 'company');
      const started = { ...record, identity_session: answer.session };
      writeRecord(unit, target, started);
      await commit(unit, started, 'identity_started');
    } else {
      const [latest, role, fiscal, meta] = await Promise.all([readReview(repository, scope), repository.companyMember(scope, owner),
        repository.profile(scope), repository.company(scope)]);
      ensure(latest?.revision === current.revision && latest.record.id === request && role?.role === 'owner' &&
        role.created === record.owner_since && (role.version ?? 0) === record.owner_version &&
        fiscal?.version === profile.version && meta?.version === company.version && reviewState(target, clock()) === 'pending');
    }
    return answer.status === 'capture' ? { status: 'capture', url: answer.url } : { status: 'processing' };
  }
  const approved = answer.status === 'verified';
  if (approved) {
    ensure(!!record.identity_session);
    unit.put({ ...keys.vatClaim(vat), company: scope.company, owner: scope.company }, { when: when.itemAbsent, label: 'vat_claim' });
  }
  const state = approved ? 'verified' : 'rejected';
  setStatus(unit, target, state, now);
  const { identity_session: _discard, ...source } = record;
  const closed: ReviewRecord = { ...source, state, files: [], company_version: company.version + 1 };
  writeRecord(unit, target, closed);
  await commit(unit, closed, state, { evidence_sha256: answer.evidence });
  return { status: answer.status };
}

/** Expire only a due, still-current request. No owner membership is needed for evidence disposal.
 * Both the company and the exact slot revision are fenced against a concurrent decision or replacement. */
export async function expireReview(repository: Repository, target: ReviewTarget, now: Date) {
  const { scope, current, company } = target;
  if (!current || (current.record.state !== 'uploading' && current.record.state !== 'pending')) throw new ReviewChanged();
  const record = current.record;
  const pending = record.state === 'pending';
  ensure(scope.mode === 'live' && now.getTime() >= reviewExpiry(record)
    && company.vat_verification.state === (pending ? 'pending' : 'unverified')
    && company.live_status === 'inactive' && !company.live_adapter);
  const unit = repository.unitOfWork(scope, { type: 'system', name: 'vat-review' }, { administer: 'company' });
  if (pending) setStatus(unit, target, 'unverified', now);
  else unit.check(keys.company(scope), when.eq('version', company.version), 'company');
  const { identity_session: _discard, ...source } = record;
  const data: ReviewRecord = { ...source, state: 'expired', company_version: company.version + Number(pending), files: [] };
  writeRecord(unit, target, data);
  await commit(unit, data, 'expired');
}

/** Private operator process only. The index is eventual and key-only. Read the actual tenant,
 * the exact slot and the current versions again before trusting an index hit. */
export async function* queuedReviews(kv: KeyValueStore, repository: Repository, dueBefore?: Date) {
  let after: StartKey | undefined;
  do {
    const page = await kv.query({ index: 'gsi2', pk: VAT_REVIEW_QUEUE, limit: 50,
      ...(after ? { after } : {}), ...(dueBefore ? { sk: { lt: new Date(dueBefore.getTime() + 1).toISOString() } } : {}) });
    for (const item of page.items) {
      const company = await repository.companyRecord(item.pk.split('#')[1] ?? '');
      if (!company) continue;
      const scope = tenantScope({ account: company.account, company: company.id, mode: 'live' });
      const key = reviewKey(scope);
      if (item.pk !== key.pk || item.sk !== key.sk) continue;
      const [current, profile] = await Promise.all([readReview(repository, scope), repository.profile(scope)]);
      if (!current || !profile || !['uploading', 'pending'].includes(current.record.state)) continue;
      const expiry = new Date(reviewExpiry(current.record));
      if (item.gsi2sk !== operatorQueue('verification', expiry.toISOString(), key).gsi2sk) continue;
      yield { scope, current, company, profile };
    }
    after = page.next;
  } while (after);
}

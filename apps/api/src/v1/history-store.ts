import { when } from '@openfatture/storage';
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import { evidenceKey, type ArtifactStore } from '../artifacts.js';
import { keys, stampOf, UnitOfWorkConflict, type Repository, type TenantScope } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { ulid } from './context.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { collectFiles, historyProblem, inspectHistory } from './history-analysis.js';
import { historyEntry, importId, snapshot, zero, type Evidence, type HistoryEntry, type ImportRequest } from './history-schema.js';
import { digest, sha256 } from './invoice-files.js';

const unavailable = () => new ProblemError('service_unavailable');
const conflict = () => new ProblemError('history_conflict');
const missing = () => new ProblemError('resource_not_found');
const address = (scope: TenantScope, sha256: string) => ({ company: scope.company, livemode: scope.mode === 'live', sha256 });

export async function head(repo: Repository, scope: TenantScope) {
  const item = await repo.read(scope, keys.historyHead(scope));
  if (!item) return { entries: 0, root_sha256: zero };
  if (typeof item.entries !== 'number' || !Number.isSafeInteger(item.entries) || item.entries <= 0 || !digest.safeParse(item.root_sha256).success) throw unavailable();
  return { entries: item.entries, root_sha256: String(item.root_sha256) };
}
export async function readImport(repo: Repository, scope: TenantScope, id: string) {
  const stored = await repo.entity(scope, 'IMP', id);
  if (!stored) throw missing();
  const data = historyEntry.safeParse(stored.record);
  if (!data.success) throw unavailable();
  const { record_sha256, ...rest } = data.data;
  if (rest.id !== id || rest.company !== scope.company || rest.livemode !== (scope.mode === 'live') ||
      sha256(canonical(rest)) !== record_sha256) throw unavailable();
  return data.data;
}
export async function atSequence(repo: Repository, scope: TenantScope, sequence: number) {
  const pointer = await repo.read(scope, keys.historyAt(scope, sequence));
  if (typeof pointer?.id !== 'string') throw unavailable();
  const data = await readImport(repo, scope, pointer.id);
  if (data.sequence !== sequence || data.record_sha256 !== pointer.record_sha256) throw unavailable();
  return data;
}

async function storeFiles(scope: TenantScope, artifacts: ArtifactStore, blobs: Map<string, Buffer>) {
  if (!artifacts.putEvidence || !artifacts.readEvidence) throw unavailable();
  try {
    await Promise.all([...blobs].map(([hash, bytes]) => artifacts.putEvidence!(address(scope, hash), bytes)));
  } catch { throw unavailable(); }
}
export async function readEvidence(scope: TenantScope, artifacts: ArtifactStore, file: Evidence) {
  if (!artifacts.readEvidence) throw unavailable();
  let bytes;
  try { bytes = await artifacts.readEvidence(address(scope, file.sha256)); }
  catch { throw unavailable(); }
  if (!bytes || bytes.length !== file.bytes || sha256(bytes) !== file.sha256) throw new ProblemError('evidence_unavailable');
  return bytes.toString('base64');
}

async function readClaims(repo: Repository, scope: TenantScope, input: ImportRequest, files: Evidence[], requested: string) {
  const ref = sha256(canonical([input.direction, input.source, input.reference]));
  const source = sha256(canonical([input.direction, files[0]!.sha256]));
  const identifiers = new Set([input.sdi_id, ...input.attempts.map(row => row.sdi_id)].filter((value): value is string => !!value));
  const claimKeys = [keys.historyClaim(scope, 'reference', ref), keys.historyClaim(scope, 'source', source),
    ...[...identifiers].map(value => keys.historyClaim(scope, 'sdi', sha256(canonical([input.direction, value]))))];
  const held = await Promise.all(claimKeys.map(key => repo.read(scope, key)));
  // Read the replay marker last. A commit between reference reads can otherwise resemble a conflict.
  const replay = await repo.read(scope, keys.historyClaim(scope, 'request', requested));
  if (replay) return { replay: await readImport(repo, scope, importId.parse(replay.id)) };
  if (held.some(row => row && row.id !== input.revises) || (!!input.revises && (!held[0] || !held[1]))) throw conflict();
  const previous = input.revises ? await readImport(repo, scope, input.revises) : null;
  if (previous && (previous.company_vat_number !== input.company_vat_number || (previous.sdi_id && input.sdi_id !== previous.sdi_id) ||
    previous.files.some((prior, i) => canonical(prior) !== canonical(files[i])) ||
    previous.attempts.some((prior, i) => prior.reference !== input.attempts[i]?.reference ||
      (prior.sdi_id && prior.sdi_id !== input.attempts[i]?.sdi_id)))) throw conflict();
  return { previous, claims: claimKeys.map((key, index) => ({ key, held: !!held[index] })) };
}

type Review = Awaited<ReturnType<typeof inspectHistory>>;
function compareDocuments(review: Review, previous: HistoryEntry | null, id: string, claimed: Map<string, string>) {
  const issues = new Set(review.issues);
  const documents = review.details.documents.map((doc, index) => {
    const key = review.identifiers[index];
    if (!key) return doc;
    const earlier = claimed.get(key);
    if (!earlier) {
      claimed.set(key, id);
      return doc;
    }
    const original = previous?.documents[index];
    if (previous && !original?.duplicate_of && previous.documents.some(known => known.index === doc.index &&
      known.number === doc.number && known.date === doc.date)) return doc;
    issues.add('possible_duplicate');
    return { ...doc, duplicate_of: earlier };
  });
  return { ...review.details, documents, findings: [...issues] };
}

export async function writeImport(repo: Repository, access: CompanyAccess, input: ImportRequest, artifacts: ArtifactStore,
  worker: FatturapaWorker | undefined, now: Date, locale: Locale) {
  const { scope } = access;
  const profile = await repo.profile(scope);
  if (!profile) throw unavailable();
  if (profile.profile.identity.vat_number !== input.company_vat_number) {
    historyProblem(locale, '/company_vat_number', 'wrong_business', 'Select the company that owns these records.', 'Seleziona l’attività a cui appartengono i documenti.');
  }
  const { files, blobs, signature } = collectFiles(input, locale);
  const tenant = stampOf(scope);
  const id = 'imp_' + ulid(now.getTime());
  let review: Review | undefined;
  let stored = false;
  for (let retry = 0; retry < 5; retry++) {
    const known = await readClaims(repo, scope, input, files, signature);
    if (known.replay) {
      // Exact replay also restores an expired working copy. A retained object is never overwritten.
      if (!stored) await storeFiles(scope, artifacts, blobs);
      return { data: known.replay, created: false };
    }
    const { claims, previous } = known;
    review ??= await inspectHistory(access, input, files, worker, now, locale);
    const identifiers = [...new Set(review.identifiers.filter((value): value is string => !!value))];
    const current = await head(repo, scope);
    const held = await Promise.all(identifiers.map(value => repo.read(scope, keys.historyClaim(scope, 'document', value))));
    const owners = new Map<string, string>();
    for (const [index, item] of held.entries()) if (item) owners.set(identifiers[index]!, importId.parse(item.id));
    const data = {
      object: 'invoice_import', id, company: scope.company, livemode: scope.mode === 'live', sequence: current.entries + 1,
      revision: (previous?.revision ?? 0) + 1, revises: previous?.id ?? null, profile_version: profile.version, created: now.toISOString(),
      source: input.source, reference: input.reference, direction: input.direction, company_vat_number: input.company_vat_number,
      sdi_id: input.sdi_id ?? null, dispatch_allowed: false, credit_allowed: false, outcome_verified: false, preservation_verified: false,
      files, attempts: input.attempts, expected: input.expected, ...compareDocuments(review, previous, id, owners),
      previous_sha256: current.root_sha256,
    };
    const record = historyEntry.parse({ ...data, record_sha256: sha256(canonical(data)) });
    if (Buffer.byteLength(JSON.stringify(record)) > 240 * 1024) throw new ProblemError('payload_too_large');
    if (!stored) { await storeFiles(scope, artifacts, blobs); stored = true; }
    const unit = repo.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
    unit.check(keys.profile(scope), when.eq('version', profile.version), 'profile');
    unit.put({ ...keys.historyHead(scope), tenant, entries: record.sequence, root_sha256: record.record_sha256 },
      { when: current.entries ? when.eq('root_sha256', current.root_sha256) : when.itemAbsent, label: 'head' });
    unit.put({ ...keys.entity(scope, 'IMP', id), tenant, record }, { when: when.itemAbsent });
    unit.put({ ...keys.historyAt(scope, record.sequence), tenant, id, record_sha256: record.record_sha256 }, { when: when.itemAbsent });
    unit.put({ ...keys.historyClaim(scope, 'request', signature), tenant, id }, { when: when.itemAbsent });
    for (const claim of claims) unit.put({ ...claim.key, tenant, id }, { when: claim.held ? when.eq('id', previous!.id) : when.itemAbsent });
    for (const [index, hash] of identifiers.entries()) {
      if (!held[index]) unit.put({ ...keys.historyClaim(scope, 'document', hash), tenant, id }, { when: when.itemAbsent });
    }
    try {
      await unit.commit({
        event: { type: 'invoice_import.created', object: { id, revision: record.revision } },
        audit: { action: 'invoice_import.create', target: id, details: { sequence: record.sequence, revision: record.revision, sha256: record.record_sha256 } },
      });
      return { data: record, created: true };
    } catch (error) {
      if (!(error instanceof UnitOfWorkConflict)) throw error;
      if (error.labels.includes('profile')) throw new ProblemError('concurrent_modification');
    }
  }
  throw new ProblemError('concurrent_modification');
}

export async function createSnapshot(repo: Repository, access: CompanyAccess, now: Date) {
  const { scope } = access;
  const current = await head(repo, scope);
  const id = 'exp_' + ulid(now.getTime());
  const record = snapshot.parse({
    object: 'export', kind: 'invoice_imports', id, company: scope.company, livemode: scope.mode === 'live',
    created: now.toISOString(), ...current, version: 1,
  });
  const unit = repo.unitOfWork(scope, access.actor, access.company.sandbox_only ? { sandbox: true } : {});
  unit.put({ ...keys.entity(scope, 'EXP', id), tenant: stampOf(scope), record }, { when: when.itemAbsent });
  await unit.commit({ event: { type: 'export.created', object: { id } },
    audit: { action: 'export.create', target: id, details: { entries: record.entries, sha256: record.root_sha256 } } });
  return record;
}

export async function pageOfManifest(repo: Repository, scope: TenantScope, artifacts: ArtifactStore, id: string, after: number, limit: number) {
  const item = await repo.entity(scope, 'EXP', id);
  if (!item) throw missing();
  const frozen = snapshot.parse(item.record);
  if (frozen.id !== id || frozen.company !== scope.company || frozen.livemode !== (scope.mode === 'live')) throw unavailable();
  if (after > frozen.entries) throw new ProblemError('invalid_cursor');
  const end = Math.min(frozen.entries, after + limit);
  const data = await Promise.all(Array.from({ length: end - after }, (_, i) => atSequence(repo, scope, after + i + 1)));
  let prior = after ? (await atSequence(repo, scope, after)).record_sha256 : zero;
  for (const row of data) {
    if (row.previous_sha256 !== prior) throw unavailable();
    prior = row.record_sha256;
  }
  if (end === frozen.entries && prior !== frozen.root_sha256) throw unavailable();
  const objects = data.flatMap(row => row.files.map(file => ({ id: row.id, index: file.index, sha256: file.sha256 })));
  const unavailableFiles = [];
  for (let i = 0; i < objects.length; i += 12) {
    const group = objects.slice(i, i + 12);
    let exists: boolean[];
    try { exists = await Promise.all(group.map(file => artifacts.exists(evidenceKey(address(scope, file.sha256))))); }
    catch { throw unavailable(); }
    unavailableFiles.push(...group.filter((_, n) => !exists[n]));
  }
  return { object: 'export_page' as const, snapshot: frozen, data, has_more: end < frozen.entries, next_after: end < frozen.entries ? end : null, unavailable: unavailableFiles };
}

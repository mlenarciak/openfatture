import { when, type Item } from '@openfatture/storage';
import { keys, stampOf, UnitOfWorkConflict, type Repository, type TenantScope } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { damaged, notFound } from './collections-balance.js';
import { ProblemError } from './errors/problem.js';
import { sha256 } from './invoice-files.js';
import { classification, classificationInput, type Classification, type ClassificationInput } from './purchase-classification-schema.js';
import { purchase, review, storedDelivery, type Purchase } from './purchases-schema.js';

const conflict = () => new ProblemError('purchase_review_conflict');

export async function approvedPurchase(repo: Repository, scope: TenantScope, id: string) {
  const raw = await repo.entity(scope, 'PUR', id);
  if (!raw || raw.id !== id || raw.company !== scope.company || raw.livemode !== (scope.mode === 'live')) throw notFound();
  const result = purchase.safeParse(raw);
  if (!result.success) throw damaged();
  return result.data;
}

function identifies(source: Purchase, entry: Pick<ClassificationInput, 'review' | 'body_index' | 'source_sha256'>) {
  return entry.review === source.review && entry.body_index === source.body_index && entry.source_sha256 === source.sha256;
}
function requestOf(row: Classification): ClassificationInput {
  const { action, reason, category, source_sha256, body_index, review, previous_sha256, version } = row;
  return { action, reason, category, source_sha256, body_index, review, previous_sha256, version: version - 1 };
}

export function checkedClassification(scope: TenantScope, source: Purchase, item: Item) {
  const result = classification.safeParse(item);
  if (!result.success) throw damaged();
  const row = result.data;
  const { record_sha256, ...body } = row;
  if (row.purchase !== source.id || row.received_invoice !== source.received_invoice || !identifies(source, row) ||
    row.company !== scope.company || source.company !== scope.company || source.livemode !== (scope.mode === 'live') ||
    row.livemode !== source.livemode || item.sk !== keys.purchaseClassification(scope, source.id, row.version).sk ||
    !classificationInput.safeParse(requestOf(row)).success || record_sha256 !== sha256(canonical(body))) throw damaged();
  return row;
}

/** Reopening never unposts an invoice. A reviewer can restore the same category after resolving a question. */
function follows(prior: Classification | undefined, input: ClassificationInput) {
  if (!prior) return input.version === 0 && input.reason === 'initial';
  if (prior.record_sha256 !== input.previous_sha256 || prior.version !== input.version) return false;
  if (prior.category === null) return input.reason === 'reviewed' && input.action === 'assign';
  return input.action === 'reopen' || (['correction', 'reallocation'].includes(input.reason) && input.category !== prior.category);
}

/** Input is the ascending, primary-key order from the accounting journal, across all purchases. */
export function classificationJournal(scope: TenantScope, sources: Map<string, Purchase>, items: Item[]) {
  const latest = new Map<string, Classification>();
  const entries = items.map(raw => {
    const source = typeof raw.purchase === 'string' && sources.get(raw.purchase);
    if (!source) throw damaged();
    const row = checkedClassification(scope, source, raw);
    if (!follows(latest.get(source.id), requestOf(row))) throw damaged();
    latest.set(source.id, row);
    return row;
  });
  return { latest, entries };
}

async function at(repo: Repository, scope: TenantScope, source: Purchase, version: number) {
  if (version === 0) return;
  const item = await repo.read(scope, keys.purchaseClassification(scope, source.id, version));
  if (item) return checkedClassification(scope, source, item);
}

/** Validate the link at the cursor boundary as well as those within a descending page. */
export async function classificationPage(repo: Repository, scope: TenantScope, source: Purchase, items: Item[]) {
  const data = items.map(item => checkedClassification(scope, source, item));
  const oldest = data.at(-1);
  if (!oldest) return data;
  let previous = await at(repo, scope, source, oldest.version - 1);
  for (let i = data.length - 1; i >= 0; i--) {
    const row = data[i]!;
    if (!follows(previous, requestOf(row))) throw damaged();
    previous = row;
  }
  return data;
}

export async function classify(repo: Repository, access: CompanyAccess, id: string, input: ClassificationInput, now: Date) {
  const { scope, actor } = access;
  if (actor.type === 'system') throw new ProblemError('permission_denied');
  const source = await approvedPurchase(repo, scope, id);
  if (!identifies(source, input)) throw conflict();
  const who = { type: actor.type, id: actor.type === 'user' ? actor.subject : actor.key };
  const version = input.version + 1;
  const key = keys.purchaseClassification(scope, id, version);
  const reviewKey = keys.purchaseReview(scope, source.received_invoice, input.body_index);
  const originalKey = keys.entity(scope, 'RIN', source.received_invoice);
  const [prior, decision, file] = await Promise.all([
    at(repo, scope, source, input.version), repo.read(scope, reviewKey), repo.read(scope, originalKey),
  ]);
  if (!follows(prior, input)) throw conflict();
  const approved = review.safeParse(decision);
  const original = storedDelivery.safeParse(file);
  if (!approved.success || approved.data.purchase !== id || approved.data.state !== 'approved' || approved.data.id !== input.review ||
      approved.data.received_invoice !== source.received_invoice || approved.data.body_index !== input.body_index ||
      approved.data.livemode !== source.livemode || approved.data.sha256 !== source.sha256 ||
      !original.success || original.data.id !== source.received_invoice || original.data.sdi_id !== source.sdi_id ||
      original.data.livemode !== source.livemode || original.data.sha256 !== source.sha256 || original.data.file.sha256 !== source.sha256 ||
      original.data.metadata?.sha256 !== source.metadata_sha256) throw damaged();

  // The slot and its predecessor are immutable. Replaying a lost reply after later decisions returns that exact entry.
  const replay = async () => {
    const found = await at(repo, scope, source, version);
    if (!found) return;
    if (canonical(requestOf(found)) !== canonical(input) || canonical(who) !== canonical(found.actor)) throw conflict();
    return { data: found, created: false };
  };
  const existing = await replay();
  if (existing) return existing;
  const body = { ...input, object: 'purchase_classification', purchase: id, received_invoice: source.received_invoice,
    company: scope.company, livemode: source.livemode, actor: who, version, created: now.toISOString() };
  const data = classification.parse({ ...body, record_sha256: sha256(canonical(body)) });
  const unit = repo.unitOfWork(scope, actor, access.company.sandbox_only ? { sandbox: true } : {});
  unit.check(keys.entity(scope, 'PUR', id), when.and(when.eq('sha256', source.sha256), when.eq('review', source.review),
    when.eq('version', source.version)), 'purchase');
  unit.check(reviewKey, when.and(when.eq('id', input.review), when.eq('purchase', id), when.eq('state', 'approved')), 'approval');
  unit.check(originalKey, when.and(when.eq('version', 1), when.eq('sha256', source.sha256)), 'source');
  if (prior) unit.check(keys.purchaseClassification(scope, id, prior.version), when.eq('record_sha256', prior.record_sha256), 'previous');
  unit.put({ ...key, tenant: stampOf(scope), ...data }, { when: when.itemAbsent, label: 'version' });
  try {
    await unit.commit({
      event: { type: 'purchase.classified', object: { id, version, body_index: source.body_index } },
      audit: { action: 'purchase.classify', target: id,
        details: { action: data.action, reason: data.reason, version, record_sha256: data.record_sha256 } },
    });
    return { data, created: true };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    const repeated = await replay();
    if (repeated) return repeated;
    throw conflict();
  }
}

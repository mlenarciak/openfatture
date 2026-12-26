import { decimalToUnits } from '@openfatture/domain';
import { when } from '@openfatture/storage';
import { fenceDirectBinding, keys, stampOf, UnitOfWorkConflict } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { canonical } from './canonical.js';
import { ulid } from './context.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { sha256 } from './invoice-files.js';
import type { PurchasePorts } from './purchases-files.js';
import { inspectDeliveryForPurchase } from './purchases-inspection.js';
import { purchase, review, type DecisionInput } from './purchases-schema.js';

const conflict = () => new ProblemError('purchase_review_conflict');
const state = { approve: 'approved', exclude: 'excluded', reopen: 'pending', hold: 'held' } as const;

export async function decide(ports: PurchasePorts, access: CompanyAccess, id: string, input: DecisionInput, locale: Locale) {
  const { scope, actor } = access;
  if (actor.type === 'system') throw new ProblemError('permission_denied');
  const caller = { type: actor.type, id: actor.type === 'user' ? actor.subject : actor.key };
  const { action, body_index: index, version, expected_amount } = input;
  const { repository } = ports.storage;
  const fingerprint = sha256(canonical({ caller, input }));
  const currentKey = keys.purchaseReview(scope, id, index);
  const retry = async () => {
    const row = await repository.read(scope, currentKey);
    if (!row || row.request_sha256 !== fingerprint) return;
    const saved = review.parse(row);
    if (saved.received_invoice !== id || saved.body_index !== index || saved.sha256 !== input.sha256 || saved.version !== version + 1 ||
        saved.livemode !== (scope.mode === 'live')) throw conflict();
    return saved;
  };
  const replay = await retry();
  if (replay) return replay;
  const { data, profile, binding, claims } = await inspectDeliveryForPurchase(ports, scope, id, locale);
  const body = data.documents.find(row => row.index === index);
  if (input.sha256 !== data.sha256 || (index && !body) || (!index && data.documents.length && action !== 'reopen')) throw conflict();
  const prior = index ? body?.latest : data.file_review;
  if ((prior?.version ?? 0) !== version) {
    const repeated = await retry();
    if (repeated) return repeated;
    throw conflict();
  }
  if (prior?.state === 'approved' || prior?.state === state[action] ||
      (action === 'reopen' && prior?.state !== 'held' && prior?.state !== 'excluded') ||
      (prior?.state === 'excluded' && action !== 'reopen')) throw conflict();
  const now = ports.now();
  const reviewId = 'prv_' + ulid(now.getTime());
  const created = now.toISOString();
  const tenant = stampOf(scope);
  const unit = repository.unitOfWork(scope, actor, access.company.sandbox_only ? { sandbox: true } : {});
  // The RIN itself is never mutated. Decisions are separately versioned and immutable in the history.
  unit.check(keys.entity(scope, 'RIN', id), when.and(when.eq('sha256', data.sha256), when.eq('version', 1)), 'source');
  let posted: string | null = null;
  if (action === 'approve') {
    const claim = claims[index - 1];
    if (!body?.eligible || !body.payable || !data.metadata || !data.supplier || !claim || !expected_amount ||
        decimalToUnits(expected_amount, 'amount') !== decimalToUnits(body.payable, 'amount')) {
      // The independent review and supplier-claim reads can straddle the other approval's commit.
      // An exact repeat recovers that review. A different actor, amount, file or body still conflicts.
      if (body?.possible_duplicate) {
        const repeated = await retry();
        if (repeated) return repeated;
      }
      throw conflict();
    }
    if (scope.mode === 'live') {
      if (!binding) throw conflict();
      fenceDirectBinding(unit, scope, binding);
    } else unit.check(keys.profile(scope), when.eq('version', profile.version), 'profile');
    unit.check(keys.purchaseReview(scope, id, 0), data.file_review ? when.eq('version', data.file_review.version) : when.itemAbsent, 'file');
    posted = 'pur_' + ulid(now.getTime());
    const row = purchase.parse({
      object: 'purchase', id: posted, company: scope.company, livemode: data.livemode, created, received_invoice: id,
      sdi_id: data.sdi_id, body_index: index, sha256: data.sha256, metadata_sha256: data.metadata.sha256,
      supplier: data.supplier, buyer_vat_number: profile.profile.identity.vat_number, document_type: body.document_type,
      number: body.number, date: body.date, currency: body.currency, document_total: body.document_total,
      taxable: body.taxable, tax: body.tax, payable: body.payable, due_date: body.due_date,
      review: reviewId, approved_by: caller, version: 1,
    });
    unit.put({ ...keys.entity(scope, 'PUR', posted), tenant, ...row }, { when: when.itemAbsent });
    unit.put({ ...claim, tenant, id: posted }, { when: when.itemAbsent, label: 'supplier' });
  }
  const decision = review.parse({
    object: 'purchase_review', id: reviewId, livemode: data.livemode, received_invoice: id, sha256: data.sha256, body_index: index,
    version: version + 1, created, actor: caller, action, reason: input.reason ?? null,
    state: state[action], purchase: posted, sdi_changed: false,
  });
  unit.put({ ...currentKey, tenant, ...decision, document_count: data.documents.length, request_sha256: fingerprint },
    { when: version ? when.eq('version', version) : when.itemAbsent, label: 'review' });
  unit.put({ ...keys.purchaseDecision(scope, id, reviewId), tenant, ...decision }, { when: when.itemAbsent });
  try {
    await unit.commit({
      event: [
        { type: 'received_invoice.reviewed', object: { id, body_index: index, version: decision.version, state: decision.state } },
        ...(posted ? [{ type: 'purchase.created' as const, object: { id: posted, received_invoice: id, body_index: index, version: 1 } }] : []),
      ],
      audit: { action: 'purchase_review.' + action, target: id,
        details: { body_index: index, version: decision.version, review: reviewId, purchase: posted, reason: decision.reason } },
    });
    return decision;
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    const repeated = await retry();
    if (repeated) return repeated;
    throw conflict();
  }
}

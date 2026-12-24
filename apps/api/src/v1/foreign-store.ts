import { when, type Item } from '@openfatture/storage';
import { todayInRome } from '@openfatture/domain';
import { gsi1, keys, stampOf, UnitOfWorkConflict, type Storage, type TenantScope } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { author, digestOf } from './commercial.js';
import { ulid } from './context.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { changed, damaged, inspectPurchase, type Services } from './foreign-review.js';
import {
  fromPurchase, publicSource, reviewTerms, sourceId, storedEntry, storedSource,
  type Create,
} from './foreign-schemas.js';

export function checkSource(scope: TenantScope, raw: Item) {
  const result = storedSource.safeParse(raw);
  if (!result.success) throw damaged();
  const row = result.data;
  const needsDraft = row.assessment.result === 'review_document';
  if (row.company !== scope.company || row.livemode !== (scope.mode === 'live') || raw.sk !== keys.entity(scope, 'FPUR', row.id).sk ||
      raw.record_sha256 !== digestOf(row) || digestOf(reviewTerms.parse(row)) !== row.review_sha256 ||
      needsDraft !== !!row.self_invoice || needsDraft !== !!row.example || needsDraft !== !!row.assessment.document_type ||
      row.reviewed_on !== todayInRome(new Date(row.recorded.at))) throw damaged();
  return row;
}
export function checkEntry(scope: TenantScope, raw: Item) {
  const result = storedEntry.safeParse(raw);
  if (!result.success) throw damaged();
  const row = result.data;
  const index = gsi1(scope, 'SINV', [row.date], row.id);
  if (row.company !== scope.company || row.livemode !== (scope.mode === 'live') || raw.sk !== keys.entity(scope, 'SINV', row.id).sk ||
      raw.entry_sha256 !== digestOf(row) || raw.gsi1pk !== index.gsi1pk || raw.gsi1sk !== index.gsi1sk) throw damaged();
  return row;
}

export async function readSource(storage: Storage, scope: TenantScope, id: string) {
  const raw = await storage.repository.entity(scope, 'FPUR', id);
  if (!raw) throw new ProblemError('resource_not_found');
  return checkSource(scope, raw);
}
export async function readDraft(storage: Storage, scope: TenantScope, id: string) {
  const raw = await storage.repository.entity(scope, 'SINV', id);
  if (!raw) throw new ProblemError('resource_not_found');
  const link = checkEntry(scope, raw);
  const primary = await storage.repository.entity(scope, 'FPUR', link.foreign_purchase);
  if (!primary) throw damaged();
  const row = checkSource(scope, primary);
  if (row.self_invoice !== id || row.review_sha256 !== link.review_sha256) throw damaged();
  const draft = fromPurchase(row);
  if (digestOf(storedEntry.parse(draft)) !== raw.entry_sha256) throw damaged();
  return draft;
}

/** A supplier may issue several documents on the same day. Claims cover both a
 * reused original (even if called a different type) and a second copy of the file.
 * Preserve the printed number. Only its comparison key folds case and whitespace. */
export function identity({ supplier, original }: Create['purchase']) {
  return digestOf({
    country: supplier.address.country, supplier: supplier.tax_id.replace(/[.-]/g, ''), year: original.date.slice(0, 4),
    number: original.number.toUpperCase().replace(/ +/g, ' '),
  });
}

export async function recordPurchase(services: Services, ctx: CompanyAccess, body: Create, now: Date, locale: Locale) {
  const { storage } = services;
  const { scope } = ctx;
  const repo = storage.repository;
  const actor = author(ctx);
  const request_sha256 = digestOf({ actor, body });
  const doc = keys.foreignPurchaseDocument(scope, identity(body.purchase));
  const file = keys.foreignPurchaseFile(scope, body.purchase.original.sha256);
  async function replay() {
    const claim = await repo.read(scope, doc);
    if (!claim) return;
    if (!sourceId.safeParse(claim.id).success) throw damaged();
    const row = await readSource(storage, scope, String(claim.id));
    if (identity(row.purchase) !== identity(body.purchase)) throw damaged();
    if (row.request_sha256 !== request_sha256) throw changed();
    if ((await repo.read(scope, file))?.id !== row.id) throw damaged();
    if (row.self_invoice) await readDraft(storage, scope, row.self_invoice);
    return { data: publicSource(row), created: false };
  }
  const existing = await replay();
  if (existing) return existing;
  const preview = await inspectPurchase(services, ctx, body.purchase, now, locale);
  if (preview.review_sha256 !== body.review_sha256 || todayInRome(services.now()) !== preview.reviewed_on) throw changed();
  const id = 'fpu_' + ulid(now.getTime());
  const self_invoice = preview.assessment.document_type ? 'sinv_' + ulid(now.getTime()) : null;
  const row = storedSource.parse({
    ...preview, object: 'foreign_purchase', id, self_invoice, recorded: { actor, at: now.toISOString() },
    classification_checked: body.classification_checked, prior_filing_checked: body.prior_filing_checked, request_sha256,
  });
  const tenant = stampOf(scope);
  const unit = repo.unitOfWork(scope, ctx.actor, ctx.company.sandbox_only ? { sandbox: true } : {});
  // Any live activation decision bumps company META. The exact current profile and
  // activation checked at preview cannot change while this record is committed.
  unit.check(keys.company(scope), when.eq('version', ctx.company.version), 'company');
  unit.check(keys.profile(scope), when.eq('version', row.profile_version), 'profile');
  const fresh = { when: when.itemAbsent, label: 'purchase' };
  const raw = { ...keys.entity(scope, 'FPUR', id), tenant, ...row, record_sha256: digestOf(row) };
  if (Buffer.byteLength(JSON.stringify(raw)) > 250 * 1024) throw new ProblemError('payload_too_large');
  unit.put(raw as Item, fresh);
  unit.put({ ...doc, tenant, id }, fresh);
  unit.put({ ...file, tenant, id }, fresh);
  if (self_invoice) {
    const entry = storedEntry.parse(fromPurchase(row));
    unit.put({ ...keys.entity(scope, 'SINV', self_invoice), ...gsi1(scope, 'SINV', [entry.date], self_invoice),
      tenant, ...entry, entry_sha256: digestOf(entry) } as Item, fresh);
  }
  try {
    await unit.commit({
      event: { type: 'foreign_purchase.recorded', object: { id } },
      audit: { action: 'foreign_purchase.recorded', target: id,
        details: { review_sha256: row.review_sha256, result: row.assessment.result, ...(self_invoice && { self_invoice }) } },
    });
    return { data: publicSource(row), created: true };
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    const winner = await replay();
    if (winner) return winner;
    throw changed();
  }
}

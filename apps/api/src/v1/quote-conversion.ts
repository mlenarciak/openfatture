import { invoiceToInput, todayInRome } from '@openfatture/domain';
import { UnitOfWorkConflict, type Storage } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { author, digestOf, sellerOf, type PrepareSale } from './commercial.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { reviewHash } from './invoice-review.js';
import type { DraftInput, Stored } from './quotes-schema.js';
import { changed, documentOfQuote, readQuote, writeQuote } from './quotes-store.js';

export async function convertQuote(storage: Storage, access: CompanyAccess, id: string, input: DraftInput,
  prepare: PrepareSale, now: Date, locale: Locale) {
  requirePermission(access.subject, 'drafts.write');
  const { scope } = access;
  const row = await readQuote(storage, scope, id);
  const original = documentOfQuote(row);
  if (typeof original.customer === 'string') requirePermission(access.subject, 'customers.read');
  const { terms_checked: _checked, ...fields } = input;
  const facts = { ...fields, actor: author(access) };
  const existing = (current: Stored) => {
    if (!current.conversion) return false;
    const { invoice: _invoice, draft_review_hash: _hash, recorded_at: _at, ...winner } = current.conversion;
    if (digestOf(winner) !== digestOf(facts)) throw changed();
    return true;
  };
  // Return the original link even if the draft has since been edited, issued or deleted.
  if (existing(row)) return row;
  if (row.decision?.action !== 'accept' || row.decision.decision_sha256 !== input.decision_sha256 ||
      input.expected_total !== original.totals.document_total || input.date < row.decision.occurred_on ||
      input.date > todayInRome(now)) throw changed();

  const raw = { ...invoiceToInput(original), date: input.date };
  const sale = await prepare(access, raw, locale);
  // Only the invoice date may differ. Even an address-book edit that leaves the price intact
  // needs a new review. The transaction also fences concurrent customer and issuer updates.
  if (sale.scope.profileVersion !== row.profile_version || sale.buyerVersion !== row.customer_version ||
      digestOf(sellerOf(sale.scope.profile)) !== digestOf(row.issuer) ||
      reviewHash({ ...sale.invoice, date: original.date }, row.livemode) !== reviewHash(original, row.livemode)) throw changed();
  const draft_review_hash = reviewHash(sale.invoice, row.livemode);
  const link = (invoice: string) => ({
    ...row, version: 3, conversion: { ...facts, invoice, draft_review_hash, recorded_at: now.toISOString() },
  });
  try {
    const record = await sale.create({ origin_quote: { id, quote_sha256: row.quote_sha256, draft_review_hash } },
      (unit, created) => writeQuote(unit, scope, link(created.id)));
    return link(record.id);
  } catch (error) {
    if (!(error instanceof UnitOfWorkConflict)) throw error;
    const winner = await readQuote(storage, scope, id);
    if (existing(winner)) return winner;
    if (error.labels.includes('client_reference_id')) throw new ProblemError('duplicate_client_reference');
    throw changed();
  }
}

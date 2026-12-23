import type { components } from '@/api/v1-schema';
import { LocalizedError } from '@/i18n';
import { inspectCounts } from '../invoices/purchase-work-model';
import { rightsFor, type Membership } from './rights';

type Sales = components['schemas']['TransmissionExceptionSummary'];
type Purchases = components['schemas']['PurchaseInboxSummary'];
export type Observation = Sales | Purchases;
export type Resource = Observation['object'];

const invalid = () => new LocalizedError('workList.changed');

export function surface(company: Membership, live: boolean, subject?: string) {
  if (!subject || (company.access_expires_at && !(Date.parse(company.access_expires_at) > Date.now())) ||
      live !== (company.live_status === 'active') || (live && company.sandbox_only !== false)) return;
  const { invoices: sales, received: purchases } = rightsFor(company);
  if (!sales && !purchases) return;
  return { sales, purchases, fingerprint: JSON.stringify([subject, company.account, company.id, live, company.role, company.scopes, company.access_expires_at]) };
}

export const pendingKey = (company: string, live: boolean) => ['v1', company, live ? 'live' : 'test', 'pending_reviews'] as const;

export function checkPage(result: Observation, kind: Resource, company: string, live: boolean, seen: readonly string[]) {
  if (result.company !== company || result.livemode !== live || result.object !== kind ||
      !Number.isFinite(Date.parse(result.observed_at)) || result.has_more !== !!result.next_cursor ||
      (result.next_cursor !== null && (typeof result.next_cursor !== 'string' || !result.next_cursor || seen.includes(result.next_cursor)))) throw invalid();
  if (result.object === 'purchase_inbox_summary') inspectCounts(result.page);
  else {
    const { invoices_examined, open, acknowledged, evidence_conflict, unknown_outcome, submission_overdue,
      outcome_overdue, provider_refused, rejected } = result.page;
    const reasons = [evidence_conflict, unknown_outcome, submission_overdue, outcome_overdue, provider_refused, rejected, result.page.customer_notice ?? 0];
    if (![invoices_examined, open, acknowledged, ...reasons].every(n => Number.isSafeInteger(n) && n >= 0) || invoices_examined > 50 ||
        open + acknowledged > invoices_examined || reasons.reduce((sum, n) => sum + n, 0) !== open + acknowledged) throw invalid();
  }
  return result;
}

export function totals(pages: readonly Observation[]) {
  const sums = { checked: 0, pending: 0, held: 0, missing: 0, categories: 0, incomplete: 0, open: 0, assigned: 0 };
  for (const piece of pages) {
    if (piece.object !== pages[0]?.object || piece.company !== pages[0]?.company || piece.livemode !== pages[0]?.livemode) throw invalid();
    if (piece.object === 'purchase_inbox_summary') {
      const row = piece.page;
      sums.checked += row.files_examined;
      sums.pending += row.pending;
      sums.held += row.held;
      sums.incomplete += row.incomplete_files;
      sums.missing += row.missing_metadata;
      sums.categories += row.reopened + row.unclassified;
    } else {
      sums.checked += piece.page.invoices_examined;
      sums.open += piece.page.open;
      sums.assigned += piece.page.acknowledged;
    }
  }
  return sums;
}

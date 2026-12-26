import type { components } from '@/api/v1-schema';
import { canonical } from '@/lib/checksum';
import type { Payment } from './payment-form';
import { inspectJournal, type Checkpoint } from './statement-balances';
import { inspectPayment, type Candidate, type Entry, type PaymentPage, type Scope } from './statement-matching';
import { changed, inspectMovement } from './statement-model';

export type Continue = { head: string; from: Checkpoint };

export async function inspectTrace(payment: Payment, page: PaymentPage, scope: Scope, previous?: Continue) {
  const header = await inspectPayment(page, scope, payment.id);
  if (canonical(payment) !== canonical(header.payment) || (previous && header.review_sha256 !== previous.head)) throw changed();
  const from = await inspectJournal(header, page, previous?.from);
  return { entries: page.data, header, next: from && { head: header.review_sha256, from } };
}

/** A payment can have allocations in multiple statements. Only present a source after following its own journal
 * back to the same payment and immutable adjustment. Each additional page is a deliberate user action. */
export async function inspectSource(header: Candidate, entry: Entry, page: components['schemas']['StatementAdjustmentList'],
  scope: Scope, previous?: Continue) {
  const row = page.movement;
  await inspectMovement(row, scope.company, scope.live);
  if (row.id !== entry.movement || row.version < entry.version || entry.request.payment !== header.payment.id ||
      row.direction !== header.direction || (previous && row.review_sha256 !== previous.head)) throw changed();
  const from = await inspectJournal(row, page, previous?.from);
  const target = page.data.find(x => x.version === entry.version);
  if (target) {
    if (canonical(target) !== canonical(entry)) throw changed();
    return { row, next: undefined };
  }
  if (!from || from.version < entry.version) throw changed();
  return { row: undefined, next: { head: row.review_sha256, from } };
}

import { keys, type TenantScope } from '../repo/index.js';
import { canonical } from './canonical.js';
import { cents, damaged, eur } from './collections-balance.js';
import type { Payment } from './collections-schema.js';
import { checkPayment } from './collections-store.js';
import { changed } from './period-sources.js';
import type { Report } from './period-schema.js';
import type { allocations } from './statement-export-allocations.js';
import { pointers, type StatementBooks } from './statement-export-journal.js';
import type { PaymentReview } from './statement-matching-schema.js';
import { cashHead, cashReview } from './statement-payment.js';

export function cashAtClose(scope: TenantScope, { PAY, CREV, STCASH }: StatementBooks,
  { byPayment, movements }: ReturnType<typeof allocations>, close: Report) {
  const payments = new Map<string, Payment>();
  const paired = new Map<string, string>();
  const reversals = pointers(CREV);
  const stored = pointers(STCASH);
  const original = new Map(close.payments.map(row => [row.id, row]));
  if (original.size !== close.payments.length) throw damaged();
  for (const raw of PAY) {
    const row = checkPayment(scope, raw);
    if (row.reversed_by || payments.has(row.id) || raw.sk !== keys.entity(scope, 'PAY', row.id).sk) throw damaged();
    payments.set(row.id, row);
    if (row.date <= close.through) {
      if (canonical(original.get(row.id)) !== canonical(row)) throw changed();
      original.delete(row.id);
    }
    if (row.reverses) {
      const marker = reversals.take(keys.paymentReversal(scope, row.reverses));
      if (marker.id !== row.id || marker.document !== row.document) throw damaged();
      paired.set(row.reverses, row.id);
    }
  }
  if (original.size) throw changed();
  reversals.finish();
  const result = new Map<string, PaymentReview>();
  for (const row of payments.values()) {
    const id = row.id;
    const peer = row.reverses ?? paired.get(id);
    const opposite = peer ? payments.get(peer) : undefined;
    if (peer && !opposite) throw damaged();
    const history = byPayment.get(id) ?? [];
    byPayment.delete(id);
    const head = cashHead(scope, id, history.length ? stored.take(keys.statementCash(scope, id)) : undefined);
    const final = cashReview(row, opposite, head);
    history.sort((a, b) => a.payment_version! - b.payment_version!);
    let at = cashHead(scope, id);
    // A real return can be booked before or after a match. Its original stays eligible on both sides
    // of that transition. Clerical corrections can only happen after all original matches were released.
    let known = row.action === 'reverse' ? opposite : undefined;
    for (const entry of history) {
      const r = entry.request;
      let previous = cashReview(row, known, at);
      if (previous.review_sha256 !== r.payment_review_sha256 && !known && opposite?.reason === 'returned') {
        known = opposite;
        previous = cashReview(row, known, at);
      }
      if (!previous.eligible || movements.get(entry.movement)?.direction !== previous.direction || entry.document !== row.document ||
          entry.payment_version !== at.version + 1 || entry.payment_previous_sha256 !== at.previous_sha256 ||
          r.payment_review_sha256 !== previous.review_sha256) throw damaged();
      const matched = cents(at.matched) + (r.action === 'allocate' ? 1n : -1n) * cents(entry.amount!);
      if (matched < 0n || matched > cents(row.amount) || eur(matched) !== entry.payment_matched_after) throw damaged();
      at = { version: entry.payment_version, matched: entry.payment_matched_after, previous_sha256: entry.record_sha256 };
    }
    if (canonical(head) !== canonical(at)) throw damaged();
    result.set(id, final);
  }
  if (byPayment.size) throw damaged();
  stored.finish();
  return result;
}

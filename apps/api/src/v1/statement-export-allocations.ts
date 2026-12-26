import { keys, type TenantScope } from '../repo/index.js';
import { canonical } from './canonical.js';
import { cents, damaged, eur } from './collections-balance.js';
import { sha256 } from './invoice-files.js';
import { pointers, type StatementBooks } from './statement-export-journal.js';
import type { Adjustment } from './statement-matching-schema.js';
import { checkedEntry } from './statements-review.js';
import type { Movement } from './statements-schema.js';
import { checkMovement, reviewed } from './statements-store.js';

export function allocations(scope: TenantScope, { STM, STMREF, STENTRY, STREL, STPAY }: StatementBooks) {
  const movements = new Map<string, Movement>();
  const entries = new Map<string, Adjustment[]>();
  const byPayment = new Map<string, Adjustment[]>();
  const active = new Map<string, Adjustment>();
  const references = pointers(STMREF);
  const releases = pointers(STREL);
  const payments = pointers(STPAY);
  const adjustments = STENTRY.map(raw => checkedEntry(scope, raw));
  for (const row of adjustments) {
    const list = entries.get(row.movement) ?? [];
    list.push(row);
    entries.set(row.movement, list);
    if (!row.request.payment) continue;
    const id = row.request.payment;
    const pointer = payments.take(keys.statementByPayment(scope, id, row.payment_version!));
    if (pointer.version !== row.version || pointer.payment_version !== row.payment_version || pointer.movement !== row.movement ||
        pointer.record_sha256 !== row.record_sha256) throw damaged();
    const links = byPayment.get(id) ?? [];
    links.push(row);
    byPayment.set(id, links);
  }
  for (const raw of STM) {
    const head = checkMovement(scope, raw);
    if (movements.has(head.id)) throw damaged();
    movements.set(head.id, head);
    const ref = sha256(canonical([head.account, head.reference_sha256]));
    if (references.take(keys.statementReference(scope, ref)).id !== head.id) throw damaged();
    const { review_sha256: _, ...original } = head;
    const history = entries.get(head.id) ?? [];
    entries.delete(head.id);
    // Primary sort keys put each movement's versions in ascending order.
    let prior = reviewed({ ...original, version: 0, matched: '0.00', remaining: head.amount, previous_sha256: null, state: 'unmatched' });
    for (const row of history) {
      const r = row.request;
      if (r.version !== prior.version || prior.review_sha256 !== r.review_sha256 || prior.previous_sha256 !== row.previous_sha256 ||
          (prior.state === 'excluded') !== (r.action === 'reopen') || (r.action === 'exclude' && prior.state !== 'unmatched')) throw damaged();
      let matched = cents(prior.matched);
      if (r.action === 'allocate') {
        active.set(keys.statementEntry(scope, head.id, row.version).sk, row);
        matched += cents(row.amount!);
      }
      if (r.action === 'release') {
        const key = keys.statementEntry(scope, head.id, r.releases!).sk;
        const previous = active.get(key);
        const marker = releases.take(keys.statementRelease(scope, head.id, r.releases!));
        if (!previous || previous.request.payment !== r.payment || previous.document !== row.document || previous.amount !== row.amount ||
            marker.version !== row.version || marker.record_sha256 !== row.record_sha256) throw damaged();
        active.delete(key);
        matched -= cents(row.amount!);
      }
      const remaining = cents(head.amount) - matched;
      if (matched < 0n || remaining < 0n || eur(matched) !== row.matched_after) throw damaged();
      prior = reviewed({ ...original, version: row.version, matched: row.matched_after,
        remaining: eur(remaining), previous_sha256: row.record_sha256,
        state: r.action === 'exclude' ? 'excluded' : !matched ? 'unmatched' : !remaining ? 'matched' : 'partial' });
    }
    if (prior.review_sha256 !== head.review_sha256) throw damaged();
  }
  if (entries.size) throw damaged();
  references.finish(); releases.finish(); payments.finish();
  return { movements, adjustments, active: [...active.values()], byPayment };
}

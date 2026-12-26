import { when, type Item } from '@openfatture/storage';
import { keys, type Storage, type TenantScope, type UnitOfWork } from '../repo/index.js';
import { canonical } from './canonical.js';
import { cents, damaged, eur, notFound } from './collections-balance.js';
import { paymentId, type Payment } from './collections-schema.js';
import { checkPayment } from './collections-store.js';
import { digest, sha256 } from './invoice-files.js';
import { type PaymentReview } from './statement-matching-schema.js';
import { statementVersion } from './statements-schema.js';

export function cashHead(scope: TenantScope, payment: string, raw?: Item) {
  if (!raw) return { version: 0, matched: '0.00', previous_sha256: null };
  if (raw.sk !== keys.statementCash(scope, payment).sk || raw.payment !== payment || typeof raw.matched !== 'string' ||
      raw.matched !== eur(cents(raw.matched))) throw damaged();
  return { version: statementVersion.positive().parse(raw.version), matched: raw.matched, previous_sha256: digest.parse(raw.previous_sha256) };
}

export function paired(row: Payment, reverse: Payment) {
  if (row.action !== 'record' || reverse.action !== 'reverse' || reverse.reverses !== row.id || reverse.document !== row.document ||
      row.amount !== reverse.amount || reverse.date < row.date || reverse.method !== row.method || row.version >= reverse.version) throw damaged();
}

export function paymentFacts(row: Payment, opposite?: Payment) {
  if (row.action === 'reverse') {
    if (!opposite) throw damaged();
    paired(opposite, row);
  } else if (opposite) paired(row, opposite);
  const inbound = (row.side === 'receivable') === (row.action === 'record');
  const reversal = row.action === 'record' ? opposite : row;
  return { direction: inbound ? 'credit' as const : 'debit' as const, eligible: !reversal || reversal.reason === 'returned' };
}

export function cashReview(row: Payment, opposite: Payment | undefined, head: ReturnType<typeof cashHead>): PaymentReview {
  const facts = paymentFacts(row, opposite);
  const matched = cents(head.matched);
  if (matched < 0n || matched > cents(row.amount) || (!facts.eligible && matched !== 0n)) throw damaged();
  const fields = {
    payment: row.action === 'record' && opposite ? { ...row, reversed_by: opposite.id } : row,
    ...facts, ...head, remaining: eur(cents(row.amount) - matched),
  };
  return { ...fields, review_sha256: sha256(canonical(fields)) };
}

export async function inspectCash({ repository: repo }: Storage, scope: TenantScope, id: string, listed?: Item) {
  const raw = listed ?? await repo.entity(scope, 'PAY', id);
  if (!raw) throw notFound();
  const row = checkPayment(scope, raw);
  if (row.id !== id || raw.sk !== keys.entity(scope, 'PAY', id).sk || row.reversed_by) throw damaged();
  const original = row.reverses ?? id;
  const markerKey = keys.paymentReversal(scope, original);
  const headKey = keys.statementCash(scope, id);
  const [marker, stored] = await Promise.all([repo.read(scope, markerKey), repo.read(scope, headKey)]);
  const reversedBy = marker ? paymentId.parse(marker.id) : undefined;
  if ((marker && marker.document !== row.document) || (row.reverses && reversedBy !== id)) throw damaged();
  const peer = row.reverses ?? reversedBy;
  let opposite: Payment | undefined;
  if (peer) {
    const other = await repo.entity(scope, 'PAY', peer);
    if (!other) throw damaged();
    opposite = checkPayment(scope, other);
    if (opposite.id !== peer) throw damaged();
  }
  const head = cashHead(scope, id, stored);
  const data = cashReview(row, opposite, head);
  function fence(unit: UnitOfWork) {
    unit.check(keys.entity(scope, 'PAY', id), when.and(when.eq('version', row.version), when.eq('document', row.document),
      when.eq('amount', row.amount)), 'payment');
    unit.check(markerKey, reversedBy ? when.eq('id', reversedBy) : when.itemAbsent, 'reversal');
  }
  return {
    data, fence, headKey, condition: head.previous_sha256 ? when.and(when.eq('version', head.version),
      when.eq('previous_sha256', head.previous_sha256), when.eq('matched', head.matched)) : when.itemAbsent,
  };
}

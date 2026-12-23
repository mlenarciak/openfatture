import { todayInRome } from '@openfatture/domain';
import { keys, type TenantScope } from '../repo/index.js';
import { calculate, cents, damaged } from './collections-balance.js';
import { collectionState, holdEvent, type Payment } from './collections-schema.js';
import { checkPayment } from './collections-store.js';
import type { Balance, Entry, Exception, Report, Totals } from './period-schema.js';
import type { Journal, Range } from './period-sources.js';

type Hold = Report['holds'][number];
type Change = Hold | Payment;
const cash = (r: Payment) => (r.action === 'record' ? 1n : -1n) * cents(r.amount);

/** Reconcile each immutable change to its projection. A version gap is never a zero or an inferred payment. */
function journalOf(scope: TenantScope, { COL, PAY, CHOLD }: Journal) {
  const events = new Map<string, Change[]>();
  function add(row: Change) {
    const rows = events.get(row.document) ?? [];
    rows.push(row);
    events.set(row.document, rows);
  }
  for (const raw of PAY) {
    const row = checkPayment(scope, raw);
    if (keys.entity(scope, 'PAY', row.id).sk !== raw.sk) throw damaged();
    add(row);
  }
  for (const raw of CHOLD) {
    const row = holdEvent.parse(raw);
    if (keys.collectionChange(scope, row.document, row.version).sk !== raw.sk || row.company !== scope.company ||
        row.livemode !== (scope.mode === 'live')) throw damaged();
    add(row);
  }
  const projections = new Set<string>();
  for (const raw of COL) {
    const value = collectionState.parse(raw);
    const rows = events.get(value.document);
    if (!rows || rows.length !== value.version || raw.sk !== keys.entity(scope, 'COL', value.document).sk) throw damaged();
    const recorded = new Map<string, Payment>();
    let net = 0n;
    let active: Hold['reason'] = null;
    rows.sort((a, b) => a.version - b.version);
    for (const [i, row] of rows.entries()) {
      if (row.version !== i + 1) throw damaged();
      if (row.object === 'collection_hold') {
        active = row.reason;
      } else {
        if (row.action === 'record') recorded.set(row.id, row);
        else {
          const prior = row.reverses && recorded.get(row.reverses);
          if (!prior || prior.amount !== row.amount || prior.date > row.date || prior.method !== row.method) throw damaged();
          recorded.delete(prior.id);
        }
        net += cash(row);
        if (net < 0n) throw damaged();
      }
    }
    if (net !== cents(value.paid) || active !== value.hold) throw damaged();
    projections.add(value.document);
  }
  if (projections.size !== events.size) throw damaged();
  return events;
}

export function positions(scope: TenantScope, journal: Journal, { through }: Range, documents: Entry[], reviews: Set<string>, issues: Exception[]) {
  const journalById = journalOf(scope, journal);
  const applied = new Map<string, bigint>();
  const holds: Hold[] = [];
  const payments: Payment[] = [];
  const balances: Balance[] = [];
  for (const row of documents) {
    if (row.kind === 'credit_note' && row.applied_to_balance && row.origin_invoice) {
      applied.set(row.origin_invoice, (applied.get(row.origin_invoice) ?? 0n) + cents(row.payable));
    }
  }
  const effective = (r: Change) => (r.object === 'payment' ? r.date : todayInRome(new Date(r.created))) <= through;
  for (const row of documents) {
    if (row.kind === 'credit_note') continue;
    const entries = (journalById.get(row.id) ?? []).filter(effective);
    journalById.delete(row.id);
    let hold: Hold['reason'] = null;
    let net = 0n;
    for (const event of entries) {
      if (event.object === 'payment') {
        if (event.date < row.date || event.side !== row.side) throw damaged();
        net += cash(event);
        payments.push(event);
      } else {
        hold = event.reason;
        holds.push(event);
      }
    }
    const credit = applied.get(row.id) ?? 0n;
    applied.delete(row.id);
    const sums = calculate(row, net, credit, through);
    const version = entries.at(-1)?.version ?? 0;
    balances.push({ id: row.id, side: row.side, version, ...sums, hold, credit_review: reviews.has(row.id) });
    const details = { id: row.id, version, date: row.date, number: row.number, status: sums.status, body_index: null };
    if (hold) issues.push({ code: 'hold', ...details });
    if (sums.status === 'excess') issues.push({ code: 'overpayment', ...details });
    if (!row.due_date && cents(sums.remaining) > 0n) issues.push({ code: 'missing_due_date', ...details });
  }
  if (applied.size || [...journalById.values()].some(rows => rows.some(effective))) throw damaged();
  return { holds, payments, balances };
}

// Individual invoices have an 11-digit limit. An aggregate across the business need not fit one invoice.
export function amount(n: bigint) {
  const digits = (n < 0n ? -n : n).toString().padStart(3, '0');
  return (n < 0n ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2);
}
const sum = <T>(rows: T[], read: (row: T) => bigint) => rows.reduce((total, row) => total + read(row), 0n);

export function summarize({ start }: Range, documents: Entry[], payments: Payment[], balances: Balance[], exceptions: Exception[]): Totals {
  const monthly = documents.filter(row => row.date >= start);
  const undated = new Set(documents.filter(row => !row.due_date).map(row => row.id));
  const sheet = (kind: Entry['kind']) => {
    const group = monthly.filter(row => row.kind === kind);
    return { count: group.length, taxable: amount(sum(group, row => cents(row.taxable))), tax: amount(sum(group, row => cents(row.tax))),
      document_total: amount(sum(group, row => cents(row.document_total))), payable: amount(sum(group, row => cents(row.payable))) };
  };
  function position(side: Entry['side']) {
    const bills = documents.filter(row => row.side === side && row.applied_to_balance);
    const movements = payments.filter(row => row.side === side);
    const book = balances.filter(row => row.side === side);
    const opening = sum(bills.filter(row => row.date < start), row => (row.kind === 'credit_note' ? -1n : 1n) * cents(row.payable))
      - sum(movements.filter(row => row.date < start), cash);
    const charges = sum(bills.filter(row => row.date >= start && row.kind !== 'credit_note'), row => cents(row.payable));
    const credits = sum(bills.filter(row => row.date >= start && row.kind === 'credit_note'), row => cents(row.payable));
    const moves = (action: Payment['action']) => sum(movements.filter(row => row.date >= start && row.action === action), row => cents(row.amount));
    const posted = moves('record');
    const reversed = moves('reverse');
    const remaining = sum(book, row => cents(row.remaining));
    const excess = sum(book, row => cents(row.excess));
    const closing = opening + charges - credits - posted + reversed;
    if (closing !== remaining - excess) throw damaged();
    const due = (min: number, max = Infinity) => amount(sum(book.filter(row => row.overdue_days >= min && row.overdue_days <= max), row => cents(row.remaining)));
    return {
      opening_net: amount(opening), charges: amount(charges), credit_applied: amount(credits),
      posted: amount(posted), reversed: amount(reversed), closing_net: amount(closing),
      remaining: amount(remaining), excess: amount(excess), overdue: due(1),
      undated: amount(sum(book.filter(row => undated.has(row.id)), row => cents(row.remaining))),
      on_hold: amount(sum(book.filter(row => !!row.hold), row => cents(row.remaining))),
      days_1_30: due(1, 30), days_31_60: due(31, 60), days_61_90: due(61, 90), days_91_plus: due(91),
    };
  }
  return { invoice: sheet('invoice'), debit_note: sheet('debit_note'), credit_note: sheet('credit_note'), purchase: sheet('purchase'),
    receivable: position('receivable'), payable: position('payable'), exceptions: exceptions.length,
    unallocated_credit: amount(sum(monthly.filter(row => row.kind === 'credit_note' && !row.applied_to_balance), row => cents(row.payable))) };
}

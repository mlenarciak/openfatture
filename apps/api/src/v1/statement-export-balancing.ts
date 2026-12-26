import { cents, damaged } from './collections-balance.js';
import type { StatementReport } from './statement-export-schema.js';
import type { Adjustment, PaymentReview } from './statement-matching-schema.js';
import type { Movement } from './statements-schema.js';

type Side = StatementReport['totals']['credit'];
const aggregate = (value: bigint) => (value / 100n).toString() + '.' + (value % 100n).toString().padStart(2, '0');

function group() {
  let count = 0, unmatched_count = 0, partial_count = 0, set_aside_count = 0;
  let amount = 0n, matched = 0n, remaining = 0n, setAside = 0n, previous = 0n;
  return {
    add(prior: boolean, ignored: boolean, gross: string, linked: string) {
      const total = cents(gross);
      const allocated = cents(linked);
      if (allocated > total || allocated < 0n || (ignored && allocated)) throw damaged();
      const left = ignored ? 0n : total - allocated;
      if (prior) { previous += left; return; }
      count++; amount += total; matched += allocated; remaining += left;
      if (ignored) { set_aside_count++; setAside += total; }
      else if (!allocated) unmatched_count++;
      else if (left) partial_count++;
    },
    finish(inPeriod: bigint, cross: bigint) {
      if (amount !== matched + remaining + setAside || matched !== inPeriod + cross) throw damaged();
      return { count, unmatched_count, partial_count, set_aside_count,
        amount: aggregate(amount), matched: aggregate(matched), remaining: aggregate(remaining), set_aside: aggregate(setAside) };
    },
    earlier: () => aggregate(previous),
  };
}

export function totals(period: string, through: string, movements: Map<string, Movement>,
  payments: Map<string, PaymentReview>, active: Adjustment[]): StatementReport['totals'] {
  const start = period + '-01';
  const within = (value: string) => value >= start && value <= through;
  let later_movements = 0, later_payments = 0;
  function side(direction: Movement['direction']): Side {
    const bank = group();
    const cash = group();
    for (const row of movements.values()) {
      if (row.direction !== direction) continue;
      if (row.date > through) { later_movements++; continue; }
      bank.add(row.date < start, row.state === 'excluded', row.amount, row.matched);
    }
    for (const row of payments.values()) {
      if (row.direction !== direction) continue;
      if (row.payment.date > through) { later_payments++; continue; }
      cash.add(row.payment.date < start, !row.eligible, row.payment.amount, row.matched);
    }
    let inside = 0n, otherCash = 0n, otherBank = 0n;
    for (const entry of active) {
      const move = movements.get(entry.movement);
      if (!move || move.direction !== direction) continue;
      const pay = payments.get(entry.request.payment!);
      if (!pay || pay.direction !== direction || !pay.eligible) throw damaged();
      const value = cents(entry.amount!);
      if (within(move.date) && within(pay.payment.date)) inside += value;
      else if (within(move.date)) otherCash += value;
      else if (within(pay.payment.date)) otherBank += value;
    }
    return {
      movements: bank.finish(inside, otherCash), payments: cash.finish(inside, otherBank),
      within_month: aggregate(inside), other_payments: aggregate(otherCash), other_movements: aggregate(otherBank),
      previous_movement_remaining: bank.earlier(), previous_payment_remaining: cash.earlier(),
    };
  }
  const credit = side('credit');
  const debit = side('debit');
  return { credit, debit, later_movements, later_payments };
}

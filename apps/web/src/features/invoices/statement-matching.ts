import { isCivilDate } from '@openfatture/domain/civil-date';
import { decimalToUnits, unitsToDecimal } from '@openfatture/domain/money';
import type { components } from '@/api/v1-schema';
import { checksum } from '@/lib/checksum';
import { changed, paging, type Direction, type Movement } from './statement-model';
import type { Payment } from './payment-form';

export type Entry = components['schemas']['StatementAdjustment'];
export type Adjustment = components['schemas']['StatementAdjustmentRequest'];
export type PaymentPage = components['schemas']['PaymentReconciliation'];
export type CandidatePage = components['schemas']['PaymentReconciliationList'];
export type Candidate = CandidatePage['data'][number];
export type Options = { direction: Direction; period?: string; side?: Payment['side'] };
export type Scope = { company: string; live: boolean };
export const units = (amount: string) => {
  const value = decimalToUnits(amount, 'amount');
  if (value < 0n || decimal(value) !== amount) throw changed();
  return value;
};
export const decimal = (n: bigint) => unitsToDecimal(n, 'amount');
const digest = (s?: string | null) => !!s && /^[a-f0-9]{64}$/.test(s);
const validHead = (n: number, prev: string | null) => Number.isSafeInteger(n) && n >= 0 && (n === 0 ? prev === null : digest(prev));
const paymentId = /^pay_[0-9A-HJKMNP-TV-Z]{26}$/;

export async function inspectCandidate(row: Candidate, scope: Scope) {
  const { review_sha256, ...header } = row;
  const { payment: p, version, previous_sha256, matched, remaining, direction, eligible } = header;
  const original = p.action === 'record';
  const credit = (p.side === 'receivable') === original;
  if (p.object !== 'payment' || p.company !== scope.company || p.livemode !== scope.live || !paymentId.test(p.id) ||
      !['record', 'reverse'].includes(p.action) || !['receivable', 'payable'].includes(p.side) ||
      !/^(inv|pur)_[0-9A-HJKMNP-TV-Z]{26}$/.test(p.document) || (p.side === 'receivable') !== p.document.startsWith('inv_') ||
      !isCivilDate(p.date) || !p.reference || (p.reversed_by && !paymentId.test(p.reversed_by)) ||
      (original ? p.reverses !== null || p.reason !== null || (!eligible && !p.reversed_by)
        : !p.reverses || !paymentId.test(p.reverses) || p.reversed_by || !p.reason || (p.reason === 'returned') !== eligible) ||
      typeof eligible !== 'boolean' || direction !== (credit ? 'credit' : 'debit') || !validHead(version, previous_sha256) ||
      ((!eligible || !version) && matched !== '0.00') || !units(p.amount) || units(matched) + units(remaining) !== units(p.amount) ||
      await checksum(header) !== review_sha256) throw changed();
}
export async function inspectCandidates(response: CandidatePage, scope: Scope, options: Options, cursor?: string) {
  paging(response, cursor);
  const ids = new Set<string>();
  for (const row of response.data) {
    await inspectCandidate(row, scope);
    const { payment } = row;
    if (ids.has(payment.id) || !row.eligible || !units(row.remaining) || row.direction !== options.direction ||
        (options.side && payment.side !== options.side) || (options.period && !payment.date.startsWith(options.period + '-'))) throw changed();
    ids.add(payment.id);
  }
  return response;
}
export async function inspectPayment(page: PaymentPage, scope: Scope, id: string): Promise<Candidate> {
  const { object, has_more, next_cursor, data, ...header } = page;
  if (object !== 'payment_reconciliation' || header.payment.id !== id || !Array.isArray(data) || has_more !== !!next_cursor) throw changed();
  await inspectCandidate(header, scope);
  return header;
}
export function allowance(movement: Movement, payment: Candidate) {
  if (!payment.eligible || payment.direction !== movement.direction || movement.state === 'excluded') throw changed();
  return units(movement.remaining) < units(payment.remaining) ? movement.remaining : payment.remaining;
}

export async function inspectEntry(row: Entry, scope: Scope) {
  const { record_sha256, ...unsigned } = row;
  const { request: r, payment_version, payment_previous_sha256, amount, document } = row;
  if (row.object !== 'statement_adjustment' || row.company !== scope.company || row.livemode !== scope.live ||
      !/^stm_[0-9A-HJKMNP-TV-Z]{26}$/.test(row.movement) || !row.actor?.id || !Number.isFinite(Date.parse(row.created)) ||
      !validHead(r.version, row.previous_sha256) || row.version !== r.version + 1 || !digest(r.review_sha256) ||
      await checksum(unsigned) !== record_sha256) throw changed();
  const after = units(row.matched_after);
  if (r.action === 'allocate' || r.action === 'release') {
    if (!r.payment || !paymentId.test(r.payment) || !digest(r.payment_review_sha256) || !document || !amount || !units(amount) ||
        !payment_version || !validHead(payment_version - 1, payment_previous_sha256) || !row.payment_matched_after) throw changed();
    const cash = units(row.payment_matched_after);
    if (r.action === 'allocate' ? r.amount !== amount || r.releases || r.reason || after < units(amount) || cash < units(amount)
      : r.amount || !r.releases || !Number.isSafeInteger(r.releases) || r.releases < 1 || r.releases > r.version ||
        !['wrong_payment', 'duplicate', 'correction'].includes(r.reason ?? '')) throw changed();
  } else if (document !== null || payment_version !== null || payment_previous_sha256 !== null ||
      row.payment_matched_after !== null || amount !== null || after || r.amount || r.payment || r.payment_review_sha256 || r.releases ||
      (r.action === 'exclude' ? !['duplicate', 'outside_books', 'bad_import'].includes(r.reason ?? '') :
        r.action !== 'reopen' || r.reason !== 'review')) throw changed();
}

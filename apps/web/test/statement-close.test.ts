import { expect, it } from 'vitest';
import { differences, historyPage, snapshot, type Month, type Snapshot, type Supplement } from '../src/features/invoices/statement-close-model';

const suffix = '01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const common = { company: 'cmp_' + suffix, livemode: false, period: '2026-12', through: '2026-12-18' };
const monthly = { ...common, id: 'pex_' + suffix, sha256: 'a'.repeat(64), report: { documents: [{ id: 'doc-one', number: '25/01' }] } } as Month;
const header = {
  ...common, object: 'statement_export', id: 'stx_' + suffix, created: '2026-12-18T12:00:00Z', currency: 'EUR',
  period_export: monthly.id, period_sha256: monthly.sha256, sha256: '7'.repeat(64), bank_coverage_verified: false, bytes: 821,
} as Snapshot;

it('pins each saved version to the exact monthly report and mode', () => {
  expect(snapshot(monthly, header)).toEqual(header);
  for (const change of [{ company: 'cmp_2' }, { livemode: true }, { period_export: 'pex_2' }, { period_sha256: 'c'.repeat(64) },
    { period: '2026-11' }, { through: '2026-12-17' }, { id: 'bad' }, { sha256: 'INVALID' }, { bank_coverage_verified: true },
    { created: 'unknown' }, { bytes: 0 }, { bytes: 3 * 1024 * 1024 + 1 }, { currency: 'USD' }]) {
    expect(() => snapshot(monthly, { ...header, ...change } as Snapshot)).toThrow();
  }
});

it('accepts empty continuation pages and refuses duplicates, missing and repeated cursors', () => {
  const page = { object: 'list' as const, has_more: true, next_cursor: 'p2', data: [] };
  expect(historyPage(monthly, page, 'p1')).toEqual(page);
  expect(() => historyPage(monthly, { ...page, data: [header, header] })).toThrow();
  expect(() => historyPage(monthly, { ...page, next_cursor: null })).toThrow();
  expect(() => historyPage(monthly, { ...page, has_more: false })).toThrow();
  expect(() => historyPage(monthly, page, 'p2')).toThrow();
});

it('keeps earlier residuals, exclusions and cancelled cash visible but leaves out later links and fully matched entries', () => {
  const base = { date: monthly.through, amount: '20.00', direction: 'debit' };
  const movement = { ...base, account: 'main', reference_sha256: 'b'.repeat(64), remaining: '20.00' };
  const payment = { ...base, document: 'doc-one' };
  const file = { report: {
    movements: [
      { ...movement, id: 'm1', state: 'excluded' },
      { ...movement, id: 'm2', state: 'matched', remaining: '0.00' },
      { ...movement, id: 'm3', state: 'partial', remaining: '0.50', date: '2026-11-02' },
      { ...movement, id: 'm4', state: 'partial', date: '2026-12-19' },
    ],
    payments: [
      { payment: { ...payment, id: 'p1' }, eligible: false, remaining: '20.00' },
      { payment: { ...payment, id: 'p2' }, eligible: true, remaining: '0.00' },
      { payment: { ...payment, id: 'p3', date: '2026-12-19' }, eligible: true, remaining: '15.00' },
      { payment: { ...payment, id: 'p4' }, eligible: true, remaining: '20.00', matched: '0.00' },
    ],
  } } as unknown as Supplement;
  expect(differences(monthly, file).map(row => [row.id, row.state, row.label])).toEqual([
    ['p4', 'unmatched', '25/01'], ['p1', 'cancelled', '25/01'], ['m1', 'excluded', 'main · bbbbbbbbbbbb'], ['m3', 'partial', 'main · bbbbbbbbbbbb'],
  ]);
});

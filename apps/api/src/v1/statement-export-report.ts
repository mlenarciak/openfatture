import type { TenantScope } from '../repo/index.js';
import type { downloadPeriod } from './period-store.js';
import { allocations } from './statement-export-allocations.js';
import { totals } from './statement-export-balancing.js';
import type { StatementBooks } from './statement-export-journal.js';
import { cashAtClose } from './statement-export-payments.js';
import { statementReport } from './statement-export-schema.js';

/** Include every entry through the cutoff and only connected history after it. A later real return or split
 * can be essential to verify a payment. Dropping released links would also leave the digest chains incomplete. */
export function buildStatementReport(scope: TenantScope, close: Awaited<ReturnType<typeof downloadPeriod>>, books: StatementBooks) {
  const { period, through } = close;
  const bank = allocations(scope, books);
  const payments = cashAtClose(scope, books, bank, close.report);
  const edges = new Map<string, Set<string>>();
  const covered = new Set<string>();
  function connect(a: string, b: string) {
    for (const [id, peer] of [[a, b], [b, a]] as const) {
      const links = edges.get(id) ?? new Set<string>();
      links.add(peer);
      edges.set(id, links);
    }
  }
  for (const row of bank.movements.values()) if (row.date <= through) covered.add(row.id);
  for (const { payment } of payments.values()) {
    if (payment.date <= through) covered.add(payment.id);
    if (payment.reverses) connect(payment.id, payment.reverses);
  }
  for (const row of bank.adjustments) if (row.request.payment) connect(row.movement, row.request.payment);
  // Set iteration visits newly appended members, with each ID visited once even through cycles.
  for (const id of covered) for (const peer of edges.get(id) ?? []) covered.add(peer);
  for (const id of bank.movements.keys()) if (!covered.has(id)) bank.movements.delete(id);
  for (const id of payments.keys()) if (!covered.has(id)) payments.delete(id);
  return statementReport.parse({
    object: 'statement_report.v1', bank_coverage_verified: false, period_export: close.id, period_sha256: close.sha256,
    company: scope.company, livemode: scope.mode === 'live', currency: 'EUR', period, through, basis: 'cash_at_close_latest_matching',
    movements: [...bank.movements.values()], payments: [...payments.values()],
    adjustments: bank.adjustments.filter(row => covered.has(row.movement)),
    totals: totals(period, through, bank.movements, payments, bank.active),
  });
}

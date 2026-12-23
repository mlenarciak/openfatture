import { verifyStatementClose } from '@openfatture/domain/statement-close';
import type { components } from '@/api/v1-schema';
import { LocalizedError } from '@/i18n';
import { canonical } from '@/lib/checksum';

export type Month = components['schemas']['PeriodExportFile'];
export type Snapshot = components['schemas']['StatementExport'];
export type Supplement = components['schemas']['StatementExportFile'];
type List = components['schemas']['StatementExportList'];
const damaged = () => new LocalizedError('bankClose.damaged');

export function snapshot(month: Month, item: Snapshot) {
  if (!item || item.object !== 'statement_export' || !/^stx_[0-9A-HJKMNP-TV-Z]{26}$/.test(item.id) ||
      item.company !== month.company || item.livemode !== month.livemode || item.currency !== 'EUR' ||
      item.period_export !== month.id || item.period_sha256 !== month.sha256 || item.bank_coverage_verified !== false ||
      item.period !== month.period || item.through !== month.through || !Number.isFinite(Date.parse(item.created)) ||
      !Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > 3 * 1024 * 1024 || !/^[0-9a-f]{64}$/.test(item.sha256)) throw damaged();
  return item;
}
export function historyPage(month: Month, list: List, cursor?: string) {
  if (list?.object !== 'list' || !Array.isArray(list.data) || list.data.length > 6 ||
      (list.has_more !== true && list.has_more !== false) || (list.has_more ?
        typeof list.next_cursor !== 'string' || !list.next_cursor || list.next_cursor === cursor : list.next_cursor !== null)) throw damaged();
  const ids = list.data.map(row => snapshot(month, row).id);
  if (new Set(ids).size !== ids.length) throw damaged();
  return list;
}
export async function inspectSupplement(month: Month, selected: Snapshot, file: Supplement) {
  try {
    const { report: _, ...head } = file;
    if (canonical(snapshot(month, selected)) !== canonical(head)) throw damaged();
    await verifyStatementClose(month, month.sha256, file, selected.sha256);
    return file;
  } catch { throw damaged(); }
}

type Kind = 'movements' | 'payments';
type Detail = {
  source: Kind; id: string; date: string; direction: 'credit' | 'debit'; amount: string; remaining: string;
  state: 'unmatched' | 'partial' | 'excluded' | 'cancelled'; label: string;
};

/** Only show residual and set-aside rows through the cutoff. Linked later rows explain cross-month totals. */
export function differences(month: Month, { report }: Supplement) {
  const documents = new Map(month.report.documents.map(doc => [doc.id, doc.number]));
  const rows: Detail[] = [];
  for (const row of report.movements) {
    if (row.date > month.through || row.state === 'matched') continue;
    const { id, date, direction, amount, remaining, state } = row;
    rows.push({ source: 'movements', id, date, direction, amount, remaining, state,
      label: row.account + ' · ' + row.reference_sha256.slice(0, 12) });
  }
  for (const { payment, direction, remaining, matched, eligible } of report.payments) {
    if (payment.date > month.through || (eligible && remaining === '0.00')) continue;
    const { id, date, amount, document } = payment;
    rows.push({ source: 'payments', id, date, direction, amount, remaining,
      state: !eligible ? 'cancelled' : matched === '0.00' ? 'unmatched' : 'partial', label: documents.get(document) || document });
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}

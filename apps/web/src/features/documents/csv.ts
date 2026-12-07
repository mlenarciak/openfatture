import type { Document as Invoice } from '@openfatture/domain';
import type { I18n } from '@/i18n';

/** Neutralises spreadsheet formulas (CSV injection): a cell that starts with = + @ - tab or CR gets a leading quote. */
export function csvCell(value: unknown): string {
  const raw = String(value);
  const safe = /^[=+@\-\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

/**
 * The documents list as CSV for a spreadsheet: a UTF-8 BOM, `;` separators (Excel's default in Italy), CRLF line
 * ends, headers and states in the current language, and totals in euros with a dot (machine-readable).
 */
export function documentsCsv(documents: Invoice[], { t }: Pick<I18n, 't'>): string {
  const header = [t('documents.csv.number'), t('documents.csv.client'), t('documents.csv.date'), t('documents.csv.dueDate'), t('documents.csv.status'), t('documents.csv.total')];
  const rows = documents.map(doc => [doc.number, doc.clientName, doc.date, doc.dueDate, t(`documentStatus.${doc.status}`), (doc.totalCents / 100).toFixed(2)]);
  return '﻿' + [header, ...rows].map(row => row.map(csvCell).join(';')).join('\r\n');
}

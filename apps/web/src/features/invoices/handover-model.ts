import { todayInRome } from '@openfatture/domain/civil-date';
import { consistentReport, evidence, type HandoverEvidence } from '@openfatture/domain/numbering-report';
import type { components } from '@/api/v1-schema';
import { LocalizedError } from '@/i18n';
import { checksum } from '@/lib/checksum';

export type Report = HandoverEvidence;
export type Opening = components['schemas']['NumberingOpening'];
type Scope = { company: string; livemode: boolean; vat: string };
type Book = Report['numbering_series'][number];

export const firstNumber = (book: Pick<Book, 'next_invoice_number' | 'code' | 'format'>) =>
  String(book.next_invoice_number) + (book.format === '{seq}' ? '' : '/' + book.code);

export async function inspectReport(file: File, scope: Scope, today: string = todayInRome(new Date())): Promise<Report> {
  const invalid = () => new LocalizedError('handover.invalid');
  if (file.size > 64 * 1024) throw invalid();
  let report: Report;
  try {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    report = evidence.parse(JSON.parse(source));
  } catch { throw invalid(); }
  const { report_sha256, ...rest } = report;
  if (!consistentReport(report, today) || await checksum(rest) !== report_sha256) throw invalid();
  if (report.company !== scope.company || report.livemode !== scope.livemode ||
      report.issuer_sha256 !== await checksum(['IT', scope.company, scope.livemode, scope.vat])) {
    throw new LocalizedError('handover.foreign');
  }
  return report;
}

export async function verifyOpening(row: Opening, scope: Pick<Scope, 'company' | 'livemode'>, id?: string): Promise<Opening> {
  const { status, review_sha256, approved_by, approved_at, superseded_by, ...terms } = row;
  if (row.company !== scope.company || row.livemode !== scope.livemode || (id && row.id !== id) ||
      !['pending', 'superseded', 'approved'].includes(status) || (status === 'approved') !== !!approved_by ||
      (status === 'approved') !== !!approved_at || (status === 'superseded') !== !!superseded_by ||
      firstNumber(row) !== row.next_number || await checksum(terms) !== review_sha256) {
    throw new LocalizedError('handover.changed');
  }
  return row;
}

export function matchesReport(row: Opening, report: Report): boolean {
  const book = report.numbering_series.find(item => item.code === row.code);
  return !!book && row.company === report.company && row.livemode === report.livemode && row.year === book.year &&
    row.report_sha256 === report.report_sha256 && row.issuer_sha256 === report.issuer_sha256 &&
    row.manifest_sha256 === report.manifest_sha256 && row.xml_verified === report.counts.xml_verified &&
    row.next_number === firstNumber(book) && row.last_date === book.last_date && row.format === book.format;
}

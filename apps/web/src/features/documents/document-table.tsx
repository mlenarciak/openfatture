import { useMemo, useState } from 'react';
import { ChevronRight, FileText } from 'lucide-react';
import type { Document as Invoice } from '@openfatture/domain';
import { useI18n } from '@/i18n';
import { useWorkspace } from '@/app/workspace';
import { Empty, Status } from '@/components/app-ui';
import { Button } from '@/components/ui/button';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';

const headings = { number: 'document', clientName: 'client', date: 'date', status: 'status', totalCents: 'amount' } as const;
type Column = keyof typeof headings;
type Sort = { column: Column; descending: boolean };

/** A fixed five-column table. Shift adds a secondary sort. A third press restores the original order. */
export function nextSort(previous: Sort[], column: Column, multiple: boolean): Sort[] {
  const firstDescending = column === 'totalCents';
  const current = previous.find(item => item.column === column);
  const rest = multiple ? previous : [];
  if (!current) return [...rest, { column, descending: firstDescending }];
  if (current.descending !== firstDescending) return rest.filter(item => item !== current);
  const reversed = { column, descending: !firstDescending };
  return multiple ? previous.map(item => item === current ? reversed : item) : [reversed];
}

export function ordered<T extends Pick<Invoice, Column>>(documents: T[], sorting: Sort[], locale: string) {
  if (!sorting.length) return documents;
  const text = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  return [...documents].sort((a, b) => {
    for (const { column, descending } of sorting) {
      const by = column === 'totalCents' ? a.totalCents - b.totalCents : text.compare(a[column], b[column]);
      if (by) return descending ? -by : by;
    }
    return 0;
  });
}

export function DocumentTable({ documents, compact = false }: { documents: Invoice[]; compact?: boolean }) {
  const { openDocument } = useWorkspace();
  const { t, date, money, locale } = useI18n();
  const [sorting, setSorting] = useState<Sort[]>([]);
  const rows = useMemo(() => ordered(documents, sorting, locale), [documents, sorting, locale]);
  if (!documents.length) return <Empty title={t('documents.empty.title')} description={t('documents.empty.description')} />;
  return <div className="table-scroll"><Table>
    <TableHeader><TableRow>
      {(Object.keys(headings) as Column[]).filter(key => !compact || key !== 'date').map(column => {
        const sort = sorting.find(item => item.column === column);
        const direction = sort ? (sort.descending ? 'descending' : 'ascending') : undefined;
        return <TableHead scope="col" key={column} aria-sort={sort === sorting[0] ? direction : undefined}>
          <Button className="sort-button" variant="outline" onClick={event => setSorting(nextSort(sorting, column, event.shiftKey))}>
            {t(`documents.table.${headings[column]}`)}{sort ? (sort.descending ? ' ↓' : ' ↑') : ''}
          </Button>
        </TableHead>;
      })}
      <TableHead scope="col" />
    </TableRow></TableHeader>
    <TableBody>{rows.map(row => <TableRow key={row.id}>
      <TableCell><Button className="document-cell" onClick={() => openDocument(row)} variant="ghost">
        <span className="document-icon"><FileText size={17} /></span>
        <span><strong>{row.number}</strong><small>{t(`documentKind.${row.kind}`)}</small></span>
      </Button></TableCell>
      <TableCell><span className="client-name">{row.clientName}</span></TableCell>
      {!compact && <TableCell><span className="table-date">{date(row.date)}</span></TableCell>}
      <TableCell><Status status={row.status} /></TableCell>
      <TableCell><strong className="money">{money(row.totalCents)}</strong></TableCell>
      <TableCell><Button className="icon-button row-action" aria-label={t('documents.table.open', { number: row.number })} onClick={() => openDocument(row)} variant="ghost" size="icon">
        <ChevronRight data-icon="inline-start" />
      </Button></TableCell>
    </TableRow>)}</TableBody>
  </Table></div>;
}

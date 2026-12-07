import { useMemo, useState } from 'react';
import { flexRender, getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState } from '@tanstack/react-table';
import { ChevronRight, FileText } from 'lucide-react';
import type { Document as Invoice } from '@openfatture/domain';
import { useI18n } from '@/i18n';
import { useWorkspace } from '@/app/workspace';
import { Empty, Status } from '@/components/app-ui';
import { Button } from '@/components/ui/button';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';

export function DocumentTable({ documents, compact = false }: { documents: Invoice[]; compact?: boolean }) {
  const { openDocument } = useWorkspace();
  const { t, date, money } = useI18n();
  const [sorting, setSorting] = useState<SortingState>([]);
  const columns = useMemo<ColumnDef<Invoice>[]>(() => [{
    accessorKey: 'number',
    header: t('documents.table.document'),
    cell: ({ row }) => <Button className="document-cell" onClick={() => openDocument(row.original)} variant="ghost"><span className="document-icon"><FileText size={17} /></span><span><strong>{row.original.number}</strong><small>{t(`documentKind.${row.original.kind}`)}</small></span></Button>,
  }, {
    accessorKey: 'clientName',
    header: t('documents.table.client'),
    cell: ({ row }) => <span className="client-name">{row.original.clientName}</span>,
  }, ...(!compact ? [{
    accessorKey: 'date',
    header: t('documents.table.date'),
    cell: ({ row }: { row: { original: Invoice } }) => <span className="table-date">{date(row.original.date)}</span>,
  }] : []), {
    accessorKey: 'status',
    header: t('documents.table.status'),
    cell: ({ row }) => <Status status={row.original.status} />,
  }, {
    accessorKey: 'totalCents',
    header: t('documents.table.amount'),
    cell: ({ row }) => <strong className="money">{money(row.original.totalCents)}</strong>,
  }, {
    id: 'actions',
    header: '',
    cell: ({ row }) => <Button className="icon-button row-action" aria-label={t('documents.table.open', { number: row.original.number })} onClick={() => openDocument(row.original)} variant="ghost" size="icon"><ChevronRight data-icon="inline-start" /></Button>,
  }], [compact, openDocument, t, date, money]);
  const table = useReactTable({ data: documents, columns, state: { sorting }, onSortingChange: setSorting, getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel() });
  if (!documents.length) return <Empty title={t('documents.empty.title')} description={t('documents.empty.description')} />;
  return <div className="table-scroll"><Table><TableHeader>{table.getHeaderGroups().map(group => <TableRow key={group.id}>{group.headers.map(header => <TableHead key={header.id}>{header.isPlaceholder ? null : header.column.getCanSort() ? <Button className="sort-button" onClick={header.column.getToggleSortingHandler()} variant="outline">{flexRender(header.column.columnDef.header, header.getContext())}{header.column.getIsSorted() === 'asc' ? ' ↑' : header.column.getIsSorted() === 'desc' ? ' ↓' : ''}</Button> : flexRender(header.column.columnDef.header, header.getContext())}</TableHead>)}</TableRow>)}</TableHeader><TableBody>{table.getRowModel().rows.map(row => <TableRow key={row.id}>{row.getVisibleCells().map(cell => <TableCell key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</TableCell>)}</TableRow>)}</TableBody></Table></div>;
}

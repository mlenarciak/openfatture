import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownToLine, Plus, Search, ShieldCheck } from 'lucide-react';
import { todayInRome, type Document as Invoice } from '@openfatture/domain';
import { request } from '@/api';
import { useI18n } from '@/i18n';
import { saveBlob } from '@/lib/download';
import { useWorkspace } from '@/app/workspace';
import { ErrorNotice, Loading, PageHeader } from '@/components/app-ui';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Alert } from '@/components/ui/alert';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { DocumentTable } from './document-table';
import { documentsCsv } from './csv';

const filters = [['all', 'documents.filters.all'], ['draft', 'documents.filters.draft'], ['ready', 'documents.filters.ready'], ['paid', 'documents.filters.paid']] as const;

export function Documents() {
  const query = useQuery({ queryKey: ['documents'], queryFn: () => request<Invoice[]>('/api/documents') });
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const { newInvoice, notify } = useWorkspace();
  const i18n = useI18n();
  const { t } = i18n;
  const documents = (query.data ?? []).filter(doc => (filter === 'all' || doc.status === filter) && `${doc.clientName} ${doc.number}`.toLowerCase().includes(search.toLowerCase()));
  function exportCsv() {
    saveBlob(new Blob([documentsCsv(documents, i18n)], { type: 'text/csv;charset=utf-8;' }), t('documents.csv.fileName', { date: todayInRome() }));
    notify(t('documents.csv.downloaded'));
  }
  return <><PageHeader eyebrow={t('documents.eyebrow')} title={t('documents.title')} description={t('documents.description')}><Button className="" onClick={exportCsv} disabled={!documents.length} variant="outline"><ArrowDownToLine data-icon="inline-start" />{t('documents.exportCsv')}</Button><Button className="" onClick={newInvoice} variant="default"><Plus data-icon="inline-start" />{t('documents.new')}</Button></PageHeader><Card className="panel"><div className="list-toolbar"><ToggleGroup type="single" className="tabs" aria-label={t('documents.filters.label')} value={filter} onValueChange={value => { if (value) setFilter(value); }}>{filters.map(([key, label]) => <ToggleGroupItem key={key} value={key}>{t(label)}{key === 'all' && <Badge variant="outline">{query.data?.length ?? 0}</Badge>}</ToggleGroupItem>)}</ToggleGroup><label className="search-field"><Search size={17} /><Input aria-label={t('documents.search.label')} placeholder={t('documents.search.placeholder')} value={search} onChange={e => setSearch(e.target.value)} /></label></div>{query.isPending ? <Loading /> : query.error ? <ErrorNotice error={query.error} retry={() => void query.refetch()} /> : <DocumentTable documents={documents} />}<div className="table-footer"><span>{t('documents.shown', { count: documents.length })}</span><span>{t('documents.amountsIncludeVat')}</span></div></Card><Alert className="inline-info"><ShieldCheck size={18} /><p>{t('documents.readyNotice')}</p></Alert></>;
}

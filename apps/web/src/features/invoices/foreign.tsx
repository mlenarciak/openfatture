import './commercial.css';
import './foreign.css';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, ArrowUpRight, RefreshCw } from 'lucide-react';
import { foreignPurchaseCases } from '@openfatture/domain/foreign-purchase';
import { unwrap } from '@/api/v1-client';
import { SelectField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { useCommercial, type Commercial, type Operator } from './commercial-workspace';
import Entry from './foreign-form';
import { inspectPair, inspectRegister, inspectSource, type Category, validSource } from './foreign-model';
import { Evidence, Review, Treatment } from './foreign-summary';
import { Trials } from './foreign-trials';
import { TestBadge } from './invoice-page';
import { euro } from './money';
import { Pager, usePages } from './pagination';
import { Failure, PageTitle, Pending } from './routes';

function List({ workspace }: { workspace: Commercial }) {
  const { t, date, locale } = useI18n();
  const { api, company, live, keys } = workspace;
  const [filter, setFilter] = useState<Category | ''>('');
  const pages = usePages(filter);
  const page = useQuery({
    queryKey: [...keys.foreign(company), 'list', filter, pages.cursor], gcTime: 0, retry: false,
    queryFn: async ({ signal }) => inspectRegister(await unwrap(api.GET('/v1/foreign_purchases', {
      params: { query: { kind: filter || undefined, cursor: pages.cursor, limit: 20 } }, signal,
    })), workspace, filter, pages.cursor),
  });
  const first = !filter && pages.index === 1 && !page.data?.has_more;
  return <div className="invoice-page trade-work">
    <div className="page-heading">
      <div className="flex flex-wrap items-center gap-3">
        <PageTitle text={t('workspace.foreign')}>{t('workspace.foreign')}</PageTitle>
        {!live && <TestBadge />}
      </div>
      {workspace.rights.recordForeign && <Button asChild>
        <Link to={live ? '/reale/estero/$id' : '/estero/$id'} params={{ id: 'nuovo' }} state={{ workspaceCompany: company }}>
          {t('foreignEntry.add')}
        </Link>
      </Button>}
    </div>
    <p>{t('foreign.lead')}</p>
    <div className="trade-tools" tabIndex={-1} ref={pages.top}>
      <SelectField label={t('foreign.filter')} value={filter} onChange={event => setFilter(event.target.value as Category | '')}>
        <NativeSelectOption value="">{t('foreign.all')}</NativeSelectOption>
        {foreignPurchaseCases.map(kind => <NativeSelectOption key={kind} value={kind}>{t(`foreign.kinds.${kind}`)}</NativeSelectOption>)}
      </SelectField>
      <Button variant="outline" type="button" disabled={page.isFetching} onClick={() => pages.index === 1 ? void page.refetch() : pages.reset()}>
        <RefreshCw aria-hidden="true" size={16} />{t('foreign.refresh')}
      </Button>
    </div>
    {page.isPending ? <Pending /> : page.error ? <Failure error={page.error} retry={() => void page.refetch()} />
      : page.data.data.length ? <ul className="trade-list">
        {page.data.data.map(row => <li key={row.id}>
          <Link to={live ? '/reale/estero/$id' : '/estero/$id'} params={{ id: row.id }} state={{ workspaceCompany: company }}>
            <div><strong>{row.supplier_name}</strong><small>{row.supplier_country} · {t('foreign.reference', { number: row.original.number })}</small></div>
            <div><span>{t(`foreign.kinds.${row.kind}`)}</span><small>{date(row.original.date, 'long')}</small></div>
            <Treatment type={row.assessment.document_type} />
            <strong className="money">{euro(row.assessment.supplier_amount, locale)}</strong>
            <ArrowUpRight aria-hidden="true" size={16} />
          </Link>
        </li>)}
      </ul> : first ? <section className="next-step"><h2>{t('foreign.empty')}</h2><p>{t('foreign.start')}</p></section>
        : <p role="status">{t('foreign.noMatch')}</p>}
    <Pager pages={pages} next={page.data?.next_cursor} />
    <p className="foreign-note">{t('foreign.note')}</p>
  </div>;
}

export async function readPurchase(workspace: Commercial, id: string, signal: AbortSignal) {
  const { api } = workspace;
  const row = await inspectSource(await unwrap(api.GET('/v1/foreign_purchases/{id}', { params: { path: { id } }, signal })), workspace, id);
  const draft = row.self_invoice ? inspectPair(row, await unwrap(api.GET('/v1/self_invoices/{id}', {
    params: { path: { id: row.self_invoice } }, signal,
  }))) : null;
  return { row, draft };
}

function Detail({ workspace, owner, id }: { workspace: Commercial; owner: Operator; id: string }) {
  const { t } = useI18n();
  const { company, live, keys } = workspace;
  const item = useQuery({ queryKey: [...keys.foreign(company), 'item', id, owner], retry: false, gcTime: 0,
    queryFn: ({ signal }) => readPurchase(workspace, id, signal),
  });
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { root.current?.querySelector<HTMLElement>('h1')?.focus(); }, [item.isSuccess]);
  if (item.isPending) return <Pending />;
  if (item.error) return <Failure error={item.error} retry={() => void item.refetch()} />;
  const { row, draft } = item.data;
  return <div ref={root} className="invoice-page trade-work">
    <div className="page-heading">
      <div className="flex flex-wrap items-center gap-3">
        <PageTitle text={row.purchase.supplier.name}>{row.purchase.supplier.name}</PageTitle>
        <Treatment type={row.assessment.document_type} />
        {!live && <TestBadge />}
      </div>
      <Button variant="outline" size="sm" type="button" disabled={item.isFetching} onClick={() => void item.refetch()}>
        <RefreshCw aria-hidden="true" size={16} />{t('foreign.refresh')}
      </Button>
    </div>
    <p className="foreign-note">{t('foreign.note')}</p>
    <Review terms={row} />
    <Evidence terms={row} source={row} />
    {!live && draft && <Trials workspace={workspace} owner={owner} draft={draft} />}
  </div>;
}

export default function Foreign({ company, id }: { company: string; id?: string }) {
  const { t } = useI18n();
  const workspace = useCommercial(company, 'foreign');
  const { live, keys, rights } = workspace;
  const create = id === 'nuovo' && rights.recordForeign;
  const valid = rights.foreign && !!id && (create || validSource(id));
  const owner = useQuery({ queryKey: [...keys.foreign(company), 'access', id], enabled: valid, retry: false, gcTime: 0,
    staleTime: Infinity, queryFn: ({ signal }) => workspace.operator(signal),
  });
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { root.current?.querySelector<HTMLElement>('h1')?.focus(); }, [id]);
  return <div className="trade-work" ref={root}>
    {id && <Link className="trade-back" to={live ? '/reale/estero' : '/estero'} state={{ workspaceCompany: company }}>
      <ArrowLeft size={16} aria-hidden="true" />{t('foreign.back')}
    </Link>}
    {!id && rights.foreign ? <List workspace={workspace} /> : !valid ? <p>{t('foreign.missing')}</p>
      : owner.isPending ? <Pending /> : owner.error ? <Failure error={owner.error} retry={() => void owner.refetch()} />
        : create ? <Entry workspace={workspace} owner={owner.data} />
        : <Detail workspace={workspace} owner={owner.data} id={id} />}
  </div>;
}

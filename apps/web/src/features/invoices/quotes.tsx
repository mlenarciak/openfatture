import './commercial.css';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, ArrowUpRight, FilePlus2, RefreshCw } from 'lucide-react';
import { unwrap } from '@/api/v1-client';
import { SelectField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { useCommercial, type Commercial, type Operator } from './commercial-workspace';
import { Editor } from './editor';
import { TestBadge } from './invoice-page';
import { euro } from './money';
import { Pager, usePages } from './pagination';
import { DocumentView } from './preview';
import { DecisionHistory, QuoteActions } from './quote-actions';
import { inspectList, inspectQuote, states, validQuoteId, type Quote } from './quote-model';
import { QuotePdf } from './quote-pdf';
import { Failure, PageTitle, Pending } from './routes';

const target = (live: boolean) => live ? '/reale/preventivi/$id' : '/preventivi/$id';
function State({ value }: { value: Quote['status'] }) {
  const { t } = useI18n();
  return <Badge variant={value === 'converted' ? 'outline' : 'secondary'} data-quote={value}>{t(`quote.status.${value}`)}</Badge>;
}
function List({ workspace }: { workspace: Commercial }) {
  const { t, date, locale } = useI18n();
  const { api, company, live, rights, keys } = workspace;
  const [status, setStatus] = useState<Quote['status'] | ''>('');
  const pages = usePages(status);
  const items = useQuery({ queryKey: [...keys.quotes(company), 'list', status, pages.cursor], retry: false, gcTime: 0,
    queryFn: async ({ signal }) => inspectList(await unwrap(api.GET('/v1/quotes', {
      params: { query: { status: status || undefined, cursor: pages.cursor, limit: 20 } }, signal,
    })), workspace, status || undefined, pages.cursor),
  });
  const first = !status && pages.index === 1 && !items.data?.has_more;
  return <div className="invoice-page trade-work">
    <div className="page-heading">
      <PageTitle text={t('quote.list')}>{t('quote.list')}</PageTitle>
      {rights.prepareQuote && <Button asChild><Link to={target(live)} params={{ id: 'nuovo' }} state={{ workspaceCompany: company }}>
        <FilePlus2 aria-hidden="true" />{t('quote.create')}
      </Link></Button>}
    </div>
    <p>{t('quote.lead')}</p>
    <div className="trade-tools" tabIndex={-1} ref={pages.top}>
      <SelectField label={t('quote.filter')} value={status} onChange={event => setStatus(event.target.value as typeof status)}>
        <NativeSelectOption value="">{t('quote.all')}</NativeSelectOption>
        {states.map(value => <NativeSelectOption key={value} value={value}>{t(`quote.status.${value}`)}</NativeSelectOption>)}
      </SelectField>
      <Button variant="outline" type="button" disabled={items.isFetching} onClick={() => pages.index === 1 ? void items.refetch() : pages.reset()}>
        <RefreshCw aria-hidden="true" />{t('quote.refresh')}
      </Button>
    </div>
    {items.isPending ? <Pending /> : items.error ? <Failure error={items.error} retry={() => void items.refetch()} />
      : items.data.data.length ? <ul className="trade-list">
        {items.data.data.map(row => <li key={row.id}><Link to={target(live)} params={{ id: row.id }} state={{ workspaceCompany: company }}>
          <div><strong>{row.reference}</strong><span>{row.customer_name}</span></div>
          <div><span>{t('quote.until', { until: date(row.valid_until, 'numeric') })}</span><small>{t('quote.quoteDate', { date: date(row.date, 'numeric') })}</small></div>
          <State value={row.status} />
          <strong className="money">{euro(row.document_total, locale)}</strong>
          <ArrowUpRight aria-hidden="true" size={16} />
        </Link></li>)}
      </ul> : first && rights.prepareQuote ? <section className="next-step"><h2>{t('quote.emptyStart')}</h2><p>{t('quote.emptyGuide')}</p></section>
        : <p>{t('quote.empty')}</p>}
    <Pager pages={pages} next={items.data?.next_cursor} />
  </div>;
}

function Detail({ workspace, owner, id }: { workspace: Commercial; owner: Operator; id: string }) {
  const { t, date } = useI18n();
  const { api, company, keys, live } = workspace;
  const item = useQuery({ queryKey: [...keys.quotes(company), 'detail', owner.subject, id], retry: false, gcTime: 0,
    queryFn: async ({ signal }) => inspectQuote(await unwrap(api.GET('/v1/quotes/{id}', { params: { path: { id } }, signal })), workspace, id),
  });
  if (item.isPending) return <Pending />;
  if (item.error) return <Failure error={item.error} retry={() => void item.refetch()} />;
  const row = item.data;
  const selected = { row, workspace, owner };
  const party = row.offer.customer_details;
  const buyer = row.offer.customer_tax_ids;
  const seller = row.issuer.identity;
  return <div className="invoice-page trade-work">
    <div className="page-heading">
      <PageTitle text={row.reference}>{row.reference}</PageTitle>
      <State value={row.status} />
      {!live && <TestBadge />}
      <Button variant="outline" size="sm" type="button" disabled={item.isFetching} onClick={() => void item.refetch()}>
        <RefreshCw aria-hidden="true" />{t('quote.refresh')}
      </Button>
    </div>
    <div className="trade-grid">
      <section className="trade-sheet">
        <h2>{t('quote.summary')}</h2>
        <p>{t('quote.until', { until: date(row.valid_until, 'long') })}</p>
        <div className="trade-parties">
          <div><strong>{seller.name.denomination ?? [seller.name.first_name, seller.name.last_name].join(' ')}</strong>
            <span>{seller.country} {seller.vat_number}</span></div>
          <div><strong>{'name' in party ? party.name : [party.first_name, party.last_name].join(' ')}</strong>
            <span>{buyer.vat ? buyer.vat.country + ' ' + buyer.vat.id : buyer.tax_code}</span>
            <span>{[party.address?.street, party.address?.street_number, party.address?.city].filter(Boolean).join(' ')}</span></div>
        </div>
        <DocumentView document={row.offer} quote />
        <details><summary>{t('quote.digest')}</summary><code>{row.quote_sha256}</code></details>
      </section>
      <div className="trade-steps">
        <div className="trade-file"><QuotePdf {...selected} /><p className="field-hint">{t('quote.pdfNote')}</p></div>
        <DecisionHistory row={row} />
        <QuoteActions key={row.quote_sha256 + '/' + row.status} {...selected} />
      </div>
    </div>
  </div>;
}

export default function Quotes({ company, id }: { company: string; id?: string }) {
  const { t } = useI18n();
  const workspace = useCommercial(company);
  const { keys, live, rights } = workspace;
  const root = useRef<HTMLDivElement>(null);
  const valid = rights.quotes && !!id && (id === 'nuovo' ? rights.prepareQuote : validQuoteId(id));
  const owner = useQuery({ queryKey: [...keys.quotes(company), 'access', id], enabled: valid, retry: false, gcTime: 0,
    staleTime: Infinity, queryFn: ({ signal }) => workspace.operator(signal),
  });
  useEffect(() => { root.current?.querySelector<HTMLElement>('h1')?.focus(); }, [id, owner.isSuccess]);
  if (!id && rights.quotes) return <List workspace={workspace} />;
  return <div className="trade-work" ref={root}>
    <Link className="trade-back" to={live ? '/reale/preventivi' : '/preventivi'} state={{ workspaceCompany: company }}>
      <ArrowLeft size={16} aria-hidden="true" />{t('quote.back')}
    </Link>
    {!valid ? <p>{t('quote.missing')}</p> : owner.isPending ? <Pending /> : owner.error
      ? <Failure error={owner.error} retry={() => void owner.refetch()} /> : id === 'nuovo'
        ? <Editor company={company} quote={owner.data} />
        : <Detail workspace={workspace} owner={owner.data} id={id!} />}
  </div>;
}

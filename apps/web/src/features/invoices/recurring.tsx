import './commercial.css';
import './recurring.css';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, ArrowUpRight, RefreshCw } from 'lucide-react';
import { todayInRome } from '@openfatture/domain/civil-date';
import { unwrap } from '@/api/v1-client';
import { SelectField } from '@/components/form-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { useCommercial, type Commercial, type Operator } from './commercial-workspace';
import { TestBadge } from './invoice-page';
import { euro } from './money';
import { Pager, usePages } from './pagination';
import { Calendar, planPath, salePath, Template } from './recurrence-calendar';
import { Actions, planKey } from './recurrence-actions';
import { readPlan } from './recurrence-control';
import { Setup } from './recurrence-setup';
import { inspectRegister, states, validSale, validSchedule, type Filter, type Schedule } from './recurrence-model';
import { Failure, PageTitle, Pending } from './routes';

function Status({ state }: { state: Schedule['status'] }) {
  const { t } = useI18n();
  return <Badge variant={state === 'active' ? 'outline' : 'secondary'} data-recurring={state}>{t(`recurring.state.${state}`)}</Badge>;
}

function List({ workspace }: { workspace: Commercial }) {
  const { t, date, locale } = useI18n();
  const { api, company, live, keys } = workspace;
  const [filter, setFilter] = useState<Filter>('');
  const [day, setDay] = useState(() => todayInRome());
  // Server cursors for date filters are bound to one Rome day.
  useEffect(() => {
    const timer = window.setInterval(() => setDay(todayInRome()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const pages = usePages(filter + day);
  const filters = filter === 'today' || filter === 'overdue' ? { due: filter } as const : { status: filter || undefined };
  const page = useQuery({ queryKey: [...keys.recurring(company), 'list', day, filter, pages.cursor], retry: false, gcTime: 0,
    queryFn: async ({ signal }) => inspectRegister(await unwrap(api.GET('/v1/recurring_invoices', {
      params: { query: { ...filters, cursor: pages.cursor, limit: 20 } }, signal,
    })), workspace, filter, pages.cursor, day),
  });
  const first = !filter && pages.index === 1 && !page.data?.has_more;
  return <div className="invoice-page trade-work">
    <div className="page-heading">
      <PageTitle text={t('recurring.title')}>{t('recurring.title')}</PageTitle>
      {!live && <TestBadge />}
    </div>
    <p>{t('recurring.lead')}</p>
    <div className="trade-tools" tabIndex={-1} ref={pages.top}>
      <SelectField label={t('recurring.filter')} value={filter} onChange={event => setFilter(event.target.value as Filter)}>
        <NativeSelectOption value="">{t('recurring.all')}</NativeSelectOption>
        <NativeSelectOption value="today">{t('recurring.today')}</NativeSelectOption>
        <NativeSelectOption value="overdue">{t('recurring.overdue')}</NativeSelectOption>
        {states.map(value => <NativeSelectOption key={value} value={value}>{t(`recurring.state.${value}`)}</NativeSelectOption>)}
      </SelectField>
      <Button variant="outline" type="button" disabled={page.isFetching} onClick={() => pages.index === 1 ? void page.refetch() : pages.reset()}>
        <RefreshCw aria-hidden="true" size={16} />{t('recurring.refresh')}
      </Button>
    </div>
    {page.isPending ? <Pending /> : page.error ? <Failure error={page.error} retry={() => void page.refetch()} />
      : page.data.data.length ? <ul className="trade-list recurring-list">
        {page.data.data.map(row => {
          const dayOfRun = row.next?.draft_on;
          return <li key={row.id}><Link to={planPath(live)} params={{ id: row.id }} state={{ workspaceCompany: company }}>
            <div><strong>{row.customer_name}</strong><small>{row.reference} · {t('recurring.original', { number: row.source_number })}</small></div>
            <div><span className={dayOfRun && dayOfRun < day ? 'field-warning' : undefined}>
              {dayOfRun ? t('recurring.due', { date: date(dayOfRun, 'numeric') }) : t('recurring.last')}
            </span><small>{t(`recurring.interval.${row.cadence.interval}`)}{row.automation && <> · {t(`recurring.runner.${row.automation.status}`)}</>}</small></div>
            <Status state={row.status} />
            <strong className="money">{euro(row.document_total, locale)}</strong>
            <ArrowUpRight aria-hidden="true" size={16} />
          </Link></li>;
        })}
      </ul> : first ? <section className="next-step"><h2>{t('recurring.empty')}</h2><p>{t('recurring.start')}</p>
        {workspace.rights.prepareRecurring && <Link to={live ? '/reale/fatture' : '/fatture'} state={{ workspaceCompany: company }}>{t('plan.find')}</Link>}</section>
        : <p role="status">{t('recurring.noMatch')}</p>}
    <Pager pages={pages} next={page.data?.next_cursor} />
  </div>;
}

function Detail({ workspace, owner, id }: { workspace: Commercial; owner: Operator; id: string }) {
  const { t, date, locale } = useI18n();
  const { company, live } = workspace;
  const item = useQuery({ queryKey: planKey(workspace, owner, id), retry: false, gcTime: 0,
    queryFn: ({ signal }) => readPlan(workspace, id, signal),
  });
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { root.current?.querySelector<HTMLElement>('h1')?.focus(); }, [item.isSuccess]);
  if (item.isPending) return <Pending />;
  if (item.error) return <Failure error={item.error} retry={() => void item.refetch()} />;
  const row = item.data;
  const { next, automation } = row;
  const customer = row.template.customer_details;
  return <div ref={root} className="invoice-page trade-work">
    <div className="page-heading">
      <div className="flex flex-wrap items-center gap-3">
        <PageTitle text={row.reference}>{row.reference}</PageTitle>
        <Status state={row.status} />
        {!live && <TestBadge />}
      </div>
      <Button variant="outline" size="sm" type="button" disabled={item.isFetching} onClick={() => void item.refetch()}>
        <RefreshCw aria-hidden="true" size={16} />{t('recurring.refresh')}
      </Button>
    </div>
    <div className="trade-parties recurring-summary">
      <div><strong>{'name' in customer ? customer.name : [customer.first_name, customer.last_name].join(' ')}</strong>
        <Link to={salePath(live)} params={{ id: row.source.id }} state={{ workspaceCompany: company }}>
          {t('recurring.original', { number: row.source_number })}
        </Link>
      </div>
      <div><strong>{euro(row.document_total, locale)}</strong>
        <span>{t('recurring.amount')} · {t(`recurring.interval.${row.cadence.interval}`)}</span></div>
      <div><strong>{next?.draft_on ? t('recurring.due', { date: date(next.draft_on, 'numeric') }) : t('recurring.last')}</strong>
        {next && <span>{t('recurring.cycle', { cycle: next.cycle, total: row.cadence.cycles })}</span>}</div>
      <div><strong>{t(`recurring.policy.${row.release_policy}`)}</strong>
        {next && row.release_policy === 'draft_only' && <span>{t(`recurring.runner.${automation?.status ?? 'off'}`)}</span>}</div>
    </div>
    {automation?.reason && <div className="field-warning" role="status">{t(`recurring.reason.${automation.reason}`)}</div>}
    <Actions key={owner.subject + id} row={row} workspace={workspace} owner={owner} />
    <div className="trade-grid">
      <Calendar row={row} workspace={workspace} />
      <Template row={row} />
    </div>
  </div>;
}

export default function Recurring({ company, id }: { company: string; id?: string }) {
  const { t } = useI18n();
  const workspace = useCommercial(company, 'recurring');
  const { live, keys, rights } = workspace;
  const create = rights.prepareRecurring && !!id && validSale(id);
  const valid = rights.recurring && !!id && (create || validSchedule(id));
  const owner = useQuery({ queryKey: [...keys.recurring(company), 'access', id], enabled: valid, retry: false, gcTime: 0,
    staleTime: Infinity, queryFn: ({ signal }) => workspace.operator(signal),
  });
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { root.current?.querySelector<HTMLElement>('h1')?.focus(); }, [id]);
  return <div className="trade-work" ref={root}>
    <Link className="trade-back" to={!id ? (live ? '/reale/fatture' : '/fatture') : (live ? '/reale/fatture/ricorrenti' : '/fatture/ricorrenti')} state={{ workspaceCompany: company }}>
      <ArrowLeft size={16} aria-hidden="true" />{t(id ? 'recurring.back' : 'recurring.invoices')}
    </Link>
    {!id && rights.recurring ? <List workspace={workspace} /> : !valid ? <p>{t('recurring.missing')}</p>
      : owner.isPending ? <Pending /> : owner.error ? <Failure error={owner.error} retry={() => void owner.refetch()} />
        : create ? <Setup workspace={workspace} owner={owner.data} id={id} />
        : <Detail workspace={workspace} owner={owner.data} id={id} />}
  </div>;
}

/**
 * The invoice workspace (plan §2.1.4, §7 phase 1; PR-40), loaded as its own chunk when a signed-in user opens it:
 * `/fatture` (the list), `/fatture/nuova` and `/fatture/:id` (the editor for a draft, else the invoice with its
 * status timeline), `/clienti`. The real workspace only mounts its explicitly scoped routes.
 */
import { lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from '@tanstack/react-router';
import { useQuery, type Query } from '@tanstack/react-query';
import { DirectSession, useBilling } from './billing';
import { directDocument, limitedDraft } from './direct-action';
import { FilePlus2, LoaderCircle, RefreshCw } from 'lucide-react';
import { unwrap } from '@/api/v1-client';
import { errorMessage, getI18n, useI18n } from '@/i18n';
import { useRights } from '../access/rights';
import { Button } from '@/components/ui/button';
import { CataloguePage } from './catalogue';
import { CustomersPage } from './customers';
import { PdfDownload } from './download';
import { ReceivedFiles } from './received';
import { docLabel } from './vat-model';
import { ProfilePage } from './profile-page';
import { Editor } from './editor';
import { InvoiceDetail, StatusBadge, TestBadge } from './invoice-page';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { TextField } from '@/components/form-fields';
import { Pager, usePages } from './pagination';
import { canCopy, IN_FLIGHT, nextListRefresh, STATUSES, statusLabel, type Invoice, type InvoiceListItem, type Status } from './model';
import { euro } from './money';

const Deliveries = lazy(() => import('./deliveries'));
const Foreign = lazy(() => import('./foreign'));
const Recurring = lazy(() => import('./recurring'));
const Quotes = lazy(() => import('./quotes'));
const Balances = lazy(() => import('./balances'));

/** A page's title: the page names the tab after it (WCAG 2.4.2), marked as a test in test mode; InvoiceRoutes moves focus to it on a new page. */
export function PageTitle({ children, text }: { children: ReactNode; text: string }) {
  const live = !!useContext(DirectSession);
  useEffect(() => {
    document.title = `${getI18n().t(live ? 'direct.title' : 'workspace.test.tab')} ${text} · OpenFatture`;
    return () => { document.title = getI18n().t('meta.title'); };
  }, [text, live]);
  return <h1 tabIndex={-1}>{children}</h1>;
}

export function Failure({ error, retry }: { error: Error; retry?: () => void }) {
  const i18n = useI18n();
  return <div className="form-failure" role="alert"><p><strong>{i18n.t('common.loadFailed')}</strong></p><p>{errorMessage(error, i18n)}</p>{retry && <Button variant="outline" size="sm" onClick={retry}>{i18n.t('common.retry')}</Button>}</div>;
}
export function Pending() {
  const { t } = useI18n();
  return <p role="status" className="signed-in-status"><LoaderCircle className="spin" aria-hidden="true" /> {t('invoices.loading')}</p>;
}

/**
 * The page a path shows. Focus moves to its title when the page changes (UX-11), from here, which stays mounted:
 * not from `/fatture/nuova` to the draft it just saved (the same editor), and not on the first load unless the link
 * that led here is gone.
 */
export function InvoiceRoutes({ company, path }: { company: string; path: string }) {
  const rights = useRights();
  const root = useRef<HTMLDivElement>(null);
  const [area, item, sub] = path.split('/').filter(Boolean);
  const schedules = area === 'fatture' && item === 'ricorrenti';
  const id = schedules ? sub : item;
  const page = area === 'estero' ? 'foreign' : schedules ? 'recurring' : area === 'ddt' ? 'deliveries' : area === 'preventivi' ? 'quotes' : area === 'scadenziario' ? 'balances' : area === 'ricevute' ? 'received' : area === 'catalogo' ? 'products' : area === 'profilo' ? 'profile' : area === 'clienti' ? 'customers' : id ? 'invoice' : 'list';
  const shown = useRef<string>(undefined);
  const current = page === 'foreign' ? 'foreign:' + (id ?? 'list') : schedules ? 'recurring:' + (id ?? 'list') : page === 'deliveries' ? 'delivery:' + (id ?? 'list') : page === 'quotes' ? 'quotes:' + (id ?? 'list') : page === 'invoice' ? `invoice:${id}` : page;
  useEffect(() => {
    const previous = shown.current;
    shown.current = current;
    if (previous === current || (previous === 'invoice:nuova' && current.startsWith('invoice:'))) return;
    if (previous === undefined && document.activeElement && document.activeElement !== document.body) return;
    root.current?.querySelector<HTMLElement>('h1')?.focus();
  }, [current]);
  return <div ref={root} className="invoice-workspace" data-page={page}>
    {page === 'foreign' ? <Suspense fallback={<Pending />}><Foreign key={company + '/' + current} company={company} id={id} /></Suspense>
      : page === 'recurring' ? <Suspense fallback={<Pending />}><Recurring key={company + '/' + current} company={company} id={id} /></Suspense>
      : page === 'deliveries' ? <Suspense fallback={<Pending />}><Deliveries key={company + '/' + current} company={company} id={id} /></Suspense>
      : page === 'quotes' ? <Suspense fallback={<Pending />}><Quotes key={company + '/' + current} company={company} id={id} /></Suspense>
      : page === 'balances' ? <Suspense fallback={<Pending />}><Balances company={company} /></Suspense>
      : page === 'received' ? <ReceivedFiles company={company} />
      : page === 'profile' ? <ProfilePage company={company} writable={rights.editProfile} invoices={rights.invoices} />
      : page === 'products' ? <CataloguePage company={company} />
        : page === 'customers' ? <CustomersPage company={company} writable={rights.editCustomers} />
          : page === 'invoice' ? <InvoiceRoute company={company} writable={rights.draft} id={id === 'nuova' ? undefined : id!} />
            : <InvoiceList company={company} writable={rights.draft} />}
  </div>;
}

/**
 * While SdI has not answered, the invoice is read again: every 1.5 s at first (the sandbox answers in seconds), then
 * less often (5 s, 15 s, then every minute), and not before a send scheduled later.
 */
export function pollEvery(query: Query<Invoice, Error, Invoice, readonly unknown[]>, now = Date.now()): number | false {
  const invoice = query.state.data;
  if (!invoice || !IN_FLIGHT.includes(invoice.status)) return false;
  const reads = query.state.dataUpdateCount;
  const every = reads < 20 ? 1500 : reads < 40 ? 5000 : reads < 60 ? 15_000 : 60_000;
  const scheduled = Date.parse(invoice.sdi?.scheduled_for ?? '') - now;
  return scheduled > every ? Math.min(scheduled, 60_000) : every;
}

/** One position for the editor of a new invoice and of the draft it becomes once saved, so the form is not reset. */
function InvoiceRoute({ company, id, writable }: { company: string; id?: string; writable: boolean }) {
  const { t } = useI18n();
  if (!id && !writable) return <PageTitle text={t('invoices.readOnly')}>{t('invoices.readOnly')}</PageTitle>;
  return <InvoiceScreen company={company} id={id} writable={writable} />;
}

function InvoiceScreen({ company, id, writable }: { company: string; id?: string; writable: boolean }) {
  const rights = useRights();
  const { t } = useI18n();
  const { api, live, session, keys, invoiceAt } = useBilling(company);
  // Practice copy actions do not cross into live mode.
  const source = useLocation({ select: value => live ? undefined : value.state.copyInvoice });
  const readId = id ?? source;
  const formId = id ?? (source ? 'copy-' + source : 'new');
  // A draft being edited is not read again behind the form (a window focus or a reconnect): the editor holds it.
  const invoice = useQuery({
    queryKey: keys.invoice(company, readId ?? 'new'),
    queryFn: async () => invoiceAt(await unwrap(api.GET('/v1/invoices/{id}', { params: { path: { id: readId! } } })), readId!),
    enabled: readId !== undefined,
    refetchInterval: id ? pollEvery : false, refetchOnWindowFocus: query => query.state.data?.status !== 'draft', refetchOnReconnect: query => query.state.data?.status !== 'draft',
  });
  const root = useRef<HTMLDivElement>(null);
  const editing = !id || invoice.data === undefined || invoice.data.status === 'draft';
  // One editor per invoice: another ID (a history jump, "Nuova fattura") is a new form, except the new draft the
  // editor itself just saved, which carries on in the same form.
  // The adoption is one-shot and only from the editor that created it (a slow save of an editor since replaced is not).
  const identity = useRef(formId);
  const adopted = useRef<string>(undefined);
  const generation = useRef(0);
  if (identity.current !== formId) {
    const carry = id !== undefined && adopted.current === id;
    adopted.current = undefined;
    if (!carry) generation.current += 1;
    identity.current = formId;
  }
  const mine = generation.current;
  // A new form (another invoice reached by a history jump) takes the focus, as a new page does.
  const shownGeneration = useRef(mine);
  useEffect(() => {
    if (shownGeneration.current !== mine) root.current?.querySelector<HTMLElement>('h1')?.focus();
    shownGeneration.current = mine;
  }, [mine]);
  // Finalized from the editor, reopened from the invoice page, or loaded after its placeholder: the view is replaced,
  // and its title takes the focus.
  const loaded = readId === undefined || !invoice.isPending;
  const shown = useRef(`${editing}:${loaded}`);
  useEffect(() => {
    const now = `${editing}:${loaded}`;
    if (shown.current !== now && loaded) root.current?.querySelector<HTMLElement>('h1')?.focus();
    shown.current = now;
  }, [editing, loaded]);
  if (readId !== undefined && invoice.isPending) return <div ref={root}><PageTitle text={t('invoices.page.loading')}>{t('invoices.page.loading')}</PageTitle><Pending /></div>;
  // A failed first read hides nothing; a failed (or paused, offline) re-read keeps the page and says so.
  if (invoice.error && !invoice.data) return <div ref={root}><PageTitle text={t('invoices.page.loading')}>{t('invoices.page.loading')}</PageTitle><Failure error={invoice.error} retry={() => void invoice.refetch()} /></div>;
  if (!id && invoice.data && !canCopy(invoice.data)) return <PageTitle text={t('invoices.tools.unsupported')}>{t('invoices.tools.unsupported')}</PageTitle>;
  const refresh = invoice.fetchStatus === 'paused' ? t('invoices.explain.offline') : invoice.error ? t('invoices.explain.retrying') : undefined;
  const editable = writable && (!invoice.data?.origin_deliveries || rights.customers) && (!invoice.data?.origin_invoice || rights.send) &&
    (!invoice.data?.origin_import || (rights.manages && rights.send));
  const supported = !live || !invoice.data || (session?.opened.fiscal ? directDocument(invoice.data, session.opened.fiscal) : limitedDraft(invoice.data));
  return <div ref={root}>{id && invoice.data && (!editable || invoice.data.status !== 'draft' || !supported) ? <InvoiceDetail key={invoice.data.id + '/' + String(editing)} company={company} invoice={invoice.data} refresh={refresh} /> : <Editor key={mine} company={company} source={id ? undefined : invoice.data} invoice={id ? invoice.data : undefined} onCreated={created => { if (mine === generation.current) adopted.current = created; }} />}</div>;
}

const History = lazy(() => import('./history'));
const CompareXml = lazy(() => import('./compare-xml'));
const TestMail = lazy(async () => ({ default: (await import('./activity')).TestMail }));
const Exceptions = lazy(() => import('./exceptions'));

function InvoiceList({ company, writable }: { company: string; writable: boolean }) {
  const { api, live, keys, check } = useBilling(company);
  const target = live ? '/reale/fatture/$id' : '/fatture/$id';
  const { compare, history, communications, recurring } = useRights();
  const fromStudio = useLocation({ select: item => item.state.workspaceCompany === company && item.state.reviewQueue === 'transmission_exception_summary' });
  const [tool, setTool] = useState<'exceptions' | 'compare' | 'history' | 'mailbox' | undefined>(fromStudio ? 'exceptions' : undefined);
  const toggle = (name: typeof tool) => setTool(tool === name ? undefined : name);
  const { t, locale, date } = useI18n();
  const [status, setStatus] = useState<Status | ''>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const invalid = !!from && !!to && from > to;
  const pages = usePages(JSON.stringify([company, status, from, to]));
  const query = { limit: 25, cursor: pages.cursor, status: status || undefined, date_from: from || undefined, date_to: to || undefined };
  const list = useQuery({
    queryKey: [...keys.lists(company), query], enabled: !invalid,
    queryFn: async ({ signal }) => {
      const result = await unwrap(api.GET('/v1/invoices', { params: { query }, signal }));
      result.data.forEach(check);
      return result;
    },
    refetchOnMount: 'always', refetchOnWindowFocus: live ? 'always' : true, refetchOnReconnect: live ? 'always' : true,
    refetchInterval: live ? query => nextListRefresh(query.state) : false,
    refetchIntervalInBackground: false,
  });
  const filtered = !!(status || from || to);
  const next = list.data?.next_cursor;
  const title = t('invoices.list.title');
  // The status is inside the link, so the link's name says it; a voided invoice has no number and is not a draft.
  const row = (item: InvoiceListItem) => <li key={item.id} className="invoice-entry">
    <Link to={target} state={{ workspaceCompany: company }} params={{ id: item.id }} className="invoice-row">
      <strong>{item.document_type !== 'TD01' && `${t(docLabel(item.document_type))} · `}{item.number ? t('invoices.number', { number: item.number }) : t(item.status === 'voided' ? 'invoices.status.voided' : 'invoices.list.draft')}</strong>
      <span>{item.customer_name}</span>
      <span>{date(item.date, 'long')}</span>
      <span className="money">{euro(item.totals.document_total, locale)}</span>
      <StatusBadge status={item.status} livemode={item.livemode} />
    </Link>
    <PdfDownload company={company} invoice={item} customer={item.customer_name} />
  </li>;
  const filters = <div className="invoice-filters">
      <div className="text-field">
        <label htmlFor="invoice-status">{t('invoices.list.status')}</label>
        <NativeSelect id="invoice-status" value={status} onChange={event => setStatus(event.target.value as Status | '')}>
          <NativeSelectOption value="">{t('invoices.list.all')}</NativeSelectOption>
          {STATUSES.map(value => <NativeSelectOption key={value} value={value}>{t(statusLabel(value, live))}</NativeSelectOption>)}
        </NativeSelect>
      </div>
      <TextField type="date" label={t('invoices.list.from')} value={from} onChange={event => setFrom(event.target.value)} />
      <TextField type="date" label={t('invoices.list.to')} value={to} onChange={event => setTo(event.target.value)} error={invalid ? t('invoices.list.invalidDates') : undefined} />
      <Button variant="outline" disabled={!filtered && pages.index === 1} onClick={() => { setStatus(''); setFrom(''); setTo(''); pages.reset(); }}>{t('invoices.list.clear')}</Button>
    </div>;
  return <div className="invoice-page">
    <div className="page-heading"><PageTitle text={title}>{title}</PageTitle>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" aria-expanded={tool === 'exceptions'} onClick={() => toggle('exceptions')}>{t('exceptions.title')}</Button>
        {!live && communications && <Button variant="outline" aria-expanded={tool === 'mailbox'} onClick={() => toggle('mailbox')}>{t('activity.mailbox')}</Button>}
        {recurring && <Button variant="outline" asChild><Link to={live ? '/reale/fatture/ricorrenti' : '/fatture/ricorrenti'} state={{ workspaceCompany: company }}>
          {t('recurring.title')}
        </Link></Button>}
        {history && <Button variant="outline" aria-expanded={tool === 'history'} onClick={() => toggle('history')}>{t('archive.title')}</Button>}
        {compare && <Button variant="outline" aria-expanded={tool === 'compare'} onClick={() => toggle('compare')}>{t('files.compare')}</Button>}
        {live && <Button variant="outline" disabled={invalid || list.isFetching} onClick={() => void list.refetch()}>
          <RefreshCw aria-hidden="true" size={16} />{t('received.refresh')}
        </Button>}
        {writable && <Button asChild><Link to={target} state={{ workspaceCompany: company }} params={{ id: 'nuova' }}><FilePlus2 data-icon="inline-start" aria-hidden="true" />{t('invoices.list.new')}</Link></Button>}
      </div>
    </div>
    <p className="onboarding-lead">{t(live ? 'direct.list' : 'invoices.list.lead')}</p>
    {!live && communications && tool === 'mailbox' && <Suspense fallback={<Pending />}><TestMail key={company} company={company} /></Suspense>}
    {history && tool === 'history' && <Suspense fallback={<Pending />}><History key={company + live} company={company} /></Suspense>}
    {compare && tool === 'compare' && <Suspense fallback={<Pending />}><CompareXml key={company + live} company={company} /></Suspense>}
    {tool === 'exceptions' && <Suspense fallback={<Pending />}><Exceptions key={company + live} company={company} /></Suspense>}
    {live ? <details className="invoice-filter-panel">
      <summary>{t(filtered ? 'direct.filtersActive' : 'direct.filters')}</summary>
      {filters}
    </details> : filters}
    <div ref={pages.top} tabIndex={-1} aria-busy={list.isFetching} className="list-results">
      {!invalid && (list.isPending ? <Pending /> : list.error ? <Failure error={list.error} retry={() => void list.refetch()} />
        : list.data.data.length ? <ul className="invoice-list">{list.data.data.map(row)}</ul>
          : filtered || next || pages.index > 1 ? <p role="status">{t(next ? 'invoices.list.nonePage' : 'invoices.list.none')}</p>
            : <div className="next-step"><h2>{t('invoices.list.empty')}</h2><p>{t(live ? 'direct.empty' : 'invoices.list.emptyLead')}</p>{!live && <p><TestBadge /></p>}</div>)}
      {!invalid && <Pager pages={pages} next={next} />}
    </div>
  </div>;
}

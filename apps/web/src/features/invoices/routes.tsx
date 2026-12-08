/**
 * The invoice workspace (plan §2.1.4, §7 phase 1; PR-40), loaded as its own chunk when a signed-in user opens it:
 * `/fatture` (the list), `/fatture/nuova` and `/fatture/:id` (the editor for a draft, else the invoice with its
 * status timeline), `/clienti`. Every call goes through the `/v1` client, in test mode.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, type Query } from '@tanstack/react-query';
import { selectedMode } from '@/api';
import { FilePlus2, LoaderCircle } from 'lucide-react';
import { unwrap, v1 } from '@/api/v1-client';
import { errorMessage, getI18n, useI18n } from '@/i18n';
import { Button } from '@/components/ui/button';
import { CustomersPage } from './customers';
import { Editor } from './editor';
import { InvoiceDetail, StatusBadge, TestBadge } from './invoice-page';
import { IN_FLIGHT, keys, type Invoice, type InvoiceListItem } from './model';
import { euro } from './money';

/** A page's title: the page names the tab after it (WCAG 2.4.2), marked as a test in test mode; InvoiceRoutes moves focus to it on a new page. */
export function PageTitle({ children, text }: { children: ReactNode; text: string }) {
  useEffect(() => {
    document.title = `${selectedMode() === 'live' ? '' : `${getI18n().t('workspace.test.tab')} `}${text} · OpenFatture`;
    return () => { document.title = getI18n().t('meta.title'); };
  }, [text]);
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
  const root = useRef<HTMLDivElement>(null);
  const [area, id] = path.split('/').filter(Boolean);
  const page = area === 'clienti' ? 'customers' : id ? 'invoice' : 'list';
  const shown = useRef<string>(undefined);
  const current = page === 'invoice' ? `invoice:${id}` : page;
  useEffect(() => {
    const previous = shown.current;
    shown.current = current;
    if (previous === current || (previous === 'invoice:nuova' && current.startsWith('invoice:'))) return;
    if (previous === undefined && document.activeElement && document.activeElement !== document.body) return;
    root.current?.querySelector<HTMLElement>('h1')?.focus();
  }, [current]);
  return <div ref={root} className="invoice-workspace" data-page={page}>
    {page === 'customers' ? <CustomersPage company={company} /> : page === 'invoice' ? <InvoiceRoute company={company} id={id === 'nuova' ? undefined : id!} /> : <InvoiceList company={company} />}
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
function InvoiceRoute({ company, id }: { company: string; id?: string }) {
  const { t } = useI18n();
  // A draft being edited is not read again behind the form (a window focus or a reconnect): the editor holds it.
  const invoice = useQuery({
    queryKey: keys.invoice(company, id ?? 'new'), queryFn: () => unwrap(v1().GET('/v1/invoices/{id}', { params: { path: { id: id! } } })), enabled: id !== undefined,
    refetchInterval: pollEvery, refetchOnWindowFocus: query => query.state.data?.status !== 'draft', refetchOnReconnect: query => query.state.data?.status !== 'draft',
  });
  const root = useRef<HTMLDivElement>(null);
  const editing = invoice.data === undefined || invoice.data.status === 'draft';
  // One editor per invoice: another ID (a history jump, "Nuova fattura") is a new form, except the new draft the
  // editor itself just saved, which carries on in the same form.
  // The adoption is one-shot and only from the editor that created it (a slow save of an editor since replaced is not).
  const identity = useRef(id ?? 'new');
  const adopted = useRef<string>(undefined);
  const generation = useRef(0);
  if (identity.current !== (id ?? 'new')) {
    const carry = identity.current === 'new' && adopted.current === id;
    adopted.current = undefined;
    if (!carry) generation.current += 1;
    identity.current = id ?? 'new';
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
  const loaded = id === undefined || !invoice.isPending;
  const shown = useRef(`${editing}:${loaded}`);
  useEffect(() => {
    const now = `${editing}:${loaded}`;
    if (shown.current !== now && loaded) root.current?.querySelector<HTMLElement>('h1')?.focus();
    shown.current = now;
  }, [editing, loaded]);
  if (id !== undefined && invoice.isPending) return <div ref={root}><PageTitle text={t('invoices.page.loading')}>{t('invoices.page.loading')}</PageTitle><Pending /></div>;
  // A failed first read hides nothing; a failed (or paused, offline) re-read keeps the page and says so.
  if (invoice.error && !invoice.data) return <div ref={root}><PageTitle text={t('invoices.page.loading')}>{t('invoices.page.loading')}</PageTitle><Failure error={invoice.error} retry={() => void invoice.refetch()} /></div>;
  const refresh = invoice.fetchStatus === 'paused' ? t('invoices.explain.offline') : invoice.error ? t('invoices.explain.retrying') : undefined;
  return <div ref={root}>{invoice.data && invoice.data.status !== 'draft' ? <InvoiceDetail company={company} invoice={invoice.data} refresh={refresh} /> : <Editor key={mine} company={company} invoice={invoice.data} onCreated={created => { if (mine === generation.current) adopted.current = created; }} />}</div>;
}

function InvoiceList({ company }: { company: string }) {
  const { t, locale, date } = useI18n();
  const list = useQuery({ queryKey: keys.invoices(company), queryFn: () => unwrap(v1().GET('/v1/invoices', { params: { query: { limit: 100 } } })) });
  const title = t('invoices.list.title');
  // The status is inside the link, so the link's name says it; a voided invoice has no number and is not a draft.
  const row = (item: InvoiceListItem) => <li key={item.id}>
    <Link to="/fatture/$id" params={{ id: item.id }} className="invoice-row">
      <strong>{item.number ? t('invoices.number', { number: item.number }) : t(item.status === 'voided' ? 'invoices.status.voided' : 'invoices.list.draft')}</strong>
      <span>{item.customer_name}</span>
      <span>{date(item.date, 'long')}</span>
      <span className="money">{euro(item.totals.document_total, locale)}</span>
      <StatusBadge status={item.status} livemode={item.livemode} />
    </Link>
  </li>;
  return <div className="invoice-page">
    <div className="page-heading"><PageTitle text={title}>{title}</PageTitle><Button asChild><Link to="/fatture/$id" params={{ id: 'nuova' }}><FilePlus2 data-icon="inline-start" aria-hidden="true" />{t('invoices.list.new')}</Link></Button></div>
    <p className="onboarding-lead">{t('invoices.list.lead')}</p>
    {list.isPending ? <Pending /> : list.error ? <Failure error={list.error} retry={() => void list.refetch()} />
      : list.data.data.length ? <><ul className="invoice-list">{list.data.data.map(row)}</ul>{list.data.has_more && <p className="field-hint">{t('invoices.list.more')}</p>}</>
        : <div className="next-step"><h2>{t('invoices.list.empty')}</h2><p>{t('invoices.list.emptyLead')}</p><p><TestBadge /></p></div>}
  </div>;
}

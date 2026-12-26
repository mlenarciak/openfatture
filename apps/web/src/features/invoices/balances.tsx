import { PaymentTrace, StatementPanel } from './statement-panel';
import { PreservationPanel } from './preservation-panel';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { RefreshCw } from 'lucide-react';
import { unwrap, V1ProblemError } from '@/api/v1-client';
import { SelectField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { LocalizedError, useI18n } from '@/i18n';
import { useRights } from '../access/rights';
import { Problem } from '../access/shared';
import { assertCurrent, useBilling } from './billing';
import { euro } from './money';
import { Pager, usePages } from './pagination';
import { PaymentForm, type Change, type Intent, type Item } from './payment-form';
import { Failure, PageTitle, Pending } from './routes';

const Periods = lazy(() => import('./periods'));

const filters = ['all', 'open', 'overdue', 'review', 'settled'] as const;
const changed = () => new LocalizedError('direct.changed');

function History({ company, row, reverse }: { company: string; row: Item; reverse?: (entry: Intent) => void }) {
  const { t, date, locale } = useI18n();
  const { api, keys, session, check } = useBilling(company);
  const pages = usePages(row.balance_token);
  const path = row.side === 'receivable' ? '/v1/invoices/{id}/payments' : '/v1/purchases/{id}/payments';
  const query = { limit: 10, cursor: pages.cursor };
  const history = useQuery({
    queryKey: [...keys.balances(company), 'history', row.id, row.version, query], retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      if (session) await assertCurrent(session, signal);
      const result = await unwrap(api.GET(path, { params: { path: { id: row.id }, query }, signal }));
      if (result.data.some(payment => check(payment).company !== company || payment.document !== row.id || payment.side !== row.side)) throw changed();
      return result;
    },
  });
  return <div ref={pages.top} tabIndex={-1} aria-busy={history.isFetching} className="grid gap-2 min-w-0">
    <strong>{t('cash.history')}</strong>
    {history.isPending ? <Pending /> : history.error ? <Failure error={history.error} retry={() => void history.refetch()} /> :
      history.data.data.length ? history.data.data.map(payment => <div key={payment.id} className="cash-entry">
        <div>
          <div>{date(payment.date, 'long')} · {t(`cash.methods.${payment.method === 'other' ? 'different' : payment.method}`)}</div>
          <code>{payment.reference}</code>
          {payment.reason && <p>{t('cash.reversal')} · {t(`cash.why.${payment.reason}`)}</p>}
          {payment.reversed_by && <p>{t('cash.reversed')}</p>}
        </div>
        <strong>{payment.action === 'reverse' && '−'}{euro(payment.amount, locale)}</strong>
        {payment.action === 'record' && !payment.reversed_by && reverse &&
          <Button size="sm" variant="outline" type="button" onClick={() => reverse(payment)}>{t('cash.reverse')}</Button>}
        <PaymentTrace payment={payment} />
      </div>) : <p>{t('cash.none')}</p>}
    {!history.error && <Pager pages={pages} next={history.data?.next_cursor} />}
  </div>;
}

function Summary({ row }: { row: Item }) {
  const { locale, t } = useI18n();
  return <>
    <dl className="cash-sums">
      <div><dt>{t('cash.payableAmount')}</dt><dd>{euro(row.payable, locale)}</dd></div>
      {row.side === 'receivable' && <div><dt>{t('cash.credited')}</dt><dd>{euro(row.credited, locale)}</dd></div>}
      <div><dt>{t(row.side === 'receivable' ? 'cash.in' : 'cash.out')}</dt><dd>{euro(row.paid, locale)}</dd></div>
      {row.status === 'excess' ? <div><dt>{t('cash.excess')}</dt><dd>{euro(row.excess, locale)}</dd></div>
        : <div><dt>{t('cash.remaining')}</dt><dd>{euro(row.remaining, locale)}</dd></div>}
    </dl>
    {row.credits.map(note => <p key={note.id}>{t('cash.credit', { number: note.number })} · {euro(note.amount, locale)}
      {' · '}{t(note.applied ? 'cash.applied' : 'cash.pending')}</p>)}
    {row.credit_review && <p role="status">{t('cash.review')}</p>}
    {row.hold && <p role="status">{t('cash.paused', { reason: t(`cash.pause.${row.hold}`) })}</p>}
    {row.reminder_eligible && <p>{t('cash.eligible')}</p>}
  </>;
}

export function DocumentBalance({ company, id, inline = false }: { company: string; id: string; inline?: boolean }) {
  const { t, locale } = useI18n();
  const { api, keys, session, check, live } = useBilling(company);
  const { recordCash } = useRights();
  const cache = useQueryClient();
  const request = useRef<AbortController | null>(null);
  const [form, setForm] = useState<{ token: string; intent: Intent }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  useEffect(() => () => request.current?.abort(), []);
  const path = { id };
  const query = useQuery({
    queryKey: [...keys.balances(company), id], retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      if (session) await assertCurrent(session, signal);
      const result = check(await unwrap(api.GET('/v1/open_items/{id}', { params: { path }, signal })));
      if (result.id !== id || result.company !== company || result.side !== (id.startsWith('inv_') ? 'receivable' : 'payable')) throw changed();
      return result;
    },
  });
  if (query.isPending) return <Pending />;
  if (query.error) return <Failure error={query.error} retry={() => void query.refetch()} />;
  const row = query.data;
  function open(intent?: Intent) {
    setForm(intent && { intent, token: row.balance_token });
    setSaved(false);
    setError(undefined);
  }
  async function save(body: Change) {
    if (request.current || body.balance_token !== row.balance_token || !recordCash) return;
    const { signal } = request.current = new AbortController();
    setBusy(true);
    setError(undefined);
    try {
      if (session) await assertCurrent(session, signal);
      const result = 'action' in body
        ? await unwrap(api.POST(row.side === 'receivable' ? '/v1/invoices/{id}/payments' : '/v1/purchases/{id}/payments', {
          params: { path }, signal, body,
        }))
        : await unwrap(api.POST('/v1/open_items/{id}/holds', { params: { path }, signal, body }));
      if (check(result).company !== company || result.document !== id) throw changed();
      setForm(undefined);
      setSaved(true);
      await cache.invalidateQueries({ queryKey: keys.balances(company) });
    } catch (issue) {
      if (signal.aborted) return;
      if (issue instanceof V1ProblemError && issue.status === 409) {
        setError(new LocalizedError('cash.stale'));
        setForm(undefined);
        await cache.invalidateQueries({ queryKey: keys.balances(company) });
      } else setError(issue);
    } finally { request.current = null; setBusy(false); }
  }
  const remaining = row.status === 'partial' || row.status === 'unpaid';
  return <section className="cash-panel" aria-label={t('cash.source', { number: row.number })} aria-busy={busy}>
    {inline && <h2>{t('workspace.balances')} · {t(`cash.status.${row.status}`)}</h2>}
    <Summary row={row} />
    {!inline && row.side === 'receivable' && <Link to={live ? '/reale/fatture/$id' : '/fatture/$id'} params={{ id }}
      state={{ workspaceCompany: company }}>{t('cash.seeSales')}</Link>}
    {saved && <p role="status">{t('cash.saveDone')}</p>}
    {error !== undefined && <Problem error={error} />}
    {recordCash && (form ? form.token !== row.balance_token
      ? <div role="alert">{t('cash.stale')} <Button variant="outline" onClick={() => open()}>{t('cash.cancel')}</Button></div>
      : <PaymentForm key={locale} item={row} intent={form.intent} busy={busy} save={input => void save(input)} cancel={() => open()} />
      : <div className="flex flex-wrap gap-2">
        {remaining && !row.credit_review && !row.hold && <Button disabled={busy} onClick={() => open('record')}>
          {t(row.side === 'receivable' ? 'cash.record' : 'cash.pay')}</Button>}
        {(remaining || row.hold) && <Button disabled={busy} variant="outline" onClick={() => open(row.hold ? 'resume' : 'hold')}>
          {t(row.hold ? 'cash.resume' : 'cash.hold')}</Button>}
      </div>)}
    <History company={company} row={row} {...(recordCash && !form && !busy && { reverse: open })} />
  </section>;
}

export default function Balances({ company }: { company: string }) {
  const { t, date, locale } = useI18n();
  const { api, keys, check, session, mode } = useBilling(company);
  const { invoices, received, history, collections } = useRights();
  const [reports, setReports] = useState(false);
  const [selected, setSelected] = useState<Item['side']>('receivable');
  const side = !invoices ? 'payable' : !received ? 'receivable' : selected;
  const [state, setState] = useState<typeof filters[number]>('all');
  const [opened, setOpened] = useState<string>();
  const pages = usePages([company, mode, state, side].join('/'));
  const params = { side, state, limit: 15, cursor: pages.cursor };
  const list = useQuery({
    queryKey: [...keys.balances(company), 'list', params], gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      if (session) await assertCurrent(session, signal);
      const result = await unwrap(api.GET('/v1/open_items', { params: { query: params }, signal }));
      if (result.data.some(row => check(row).company !== company || row.side !== side)) throw changed();
      return result;
    },
  });
  const title = t('workspace.balances');
  return <div className="invoice-page cash">
    <div className="page-heading">
      <PageTitle text={title}>{title}</PageTitle>
      <Button variant="outline" type="button" disabled={list.isFetching} onClick={() => { setOpened(undefined); void list.refetch(); }}>
        <RefreshCw aria-hidden="true" data-icon="inline-start" />{t('received.refresh')}
      </Button>
    </div>
    <p className="onboarding-lead">{t('cash.lead')} <a href={`/docs/${locale}/api/collections/`}>{t('cash.docs')}</a></p>
    <StatementPanel key={company + mode} company={company} />
    {history && invoices && received && collections && <details className="period-fold" onToggle={event => setReports(event.currentTarget.open)}>
      <summary>{t('periods.name')}</summary>
      {reports && <Suspense fallback={<Pending />}><Periods company={company} /></Suspense>}
    </details>}
    <PreservationPanel company={company} />
    <div className="cash-tools">
      <div className="flex flex-wrap gap-2">
        {(['receivable', 'payable'] as const).filter(key => key === 'receivable' ? invoices : received).map(key =>
          <Button type="button" key={key} aria-pressed={side === key} variant={side === key ? 'default' : 'outline'}
            onClick={() => { setOpened(undefined); setSelected(key); }}>{t(`cash.${key}`)}</Button>)}
      </div>
      <SelectField label={t('cash.filter')} value={state} onChange={event => {
        setOpened(undefined); setState(event.target.value as typeof state);
      }}>
        {filters.map(key => <option value={key} key={key}>{t(`cash.filters.${key}`)}</option>)}
      </SelectField>
    </div>
    <div ref={pages.top} tabIndex={-1} aria-busy={list.isFetching} className="list-results">
      {list.isPending ? <Pending /> : list.error ? <Failure error={list.error} retry={() => void list.refetch()} /> :
        !list.data.data.length ? <p className="next-step">{t('cash.empty')}</p> : <ul className="cash-list">
          {list.data.data.map(row => <li key={row.id}>
            <div className="cash-entry">
              <div>
                <strong>{row.counterparty}</strong>
                <p>{t('cash.source', { number: row.number })} · {date(row.date, 'long')}</p>
                <p>{row.due_date ? t('cash.due', { date: date(row.due_date, 'long') }) : t('cash.undated')}
                  {row.overdue_days > 0 && ' · ' + t('cash.late', { days: row.overdue_days })}</p>
              </div>
              <div>
                <strong>{euro(row.status === 'excess' ? row.excess : row.remaining, locale)}</strong>
                <p>{t(`cash.status.${row.status}`)}{(row.hold || row.credit_review) && ' · ' + t('cash.filters.review')}</p>
              </div>
              <Button variant="outline" size="sm" type="button" aria-expanded={opened === row.id}
                onClick={() => setOpened(opened === row.id ? undefined : row.id)}>{t(opened === row.id ? 'cash.close' : 'cash.detail')}</Button>
            </div>
            {opened === row.id && <DocumentBalance company={company} id={row.id} />}
          </li>)}
        </ul>}
      {!list.error && <Pager pages={pages} next={list.data?.next_cursor} />}
    </div>
  </div>;
}

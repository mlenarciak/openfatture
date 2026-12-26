import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { todayInRome } from '@openfatture/domain/civil-date';
import { unwrap } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { LocalizedError, useI18n } from '@/i18n';
import { canonical } from '@/lib/checksum';
import { saveBlob } from '@/lib/download';
import { Loading, Problem, Time } from '../access/shared';
import { useRights } from '../access/rights';
import { assertCurrent, useBilling } from './billing';
import { categoryLabel, inspectReport } from './purchase-work-model';
import { euro } from './money';
import { Pager, usePages } from './pagination';

type Header = components['schemas']['PeriodExport'];
type File = components['schemas']['PeriodExportFile'];
const PurchaseReview = lazy(() => import('./purchase-review'));
const StatementClose = lazy(() => import('./statement-close'));
const mismatch = () => new LocalizedError('periods.damaged');

async function verify(file: File, header: Header) {
  const { report, ...item } = file;
  if (canonical(item) !== canonical(header) || report.object !== 'period_report.v1' ||
      report.company !== header.company || report.livemode !== header.livemode ||
      report.period !== header.period || report.through !== header.through || canonical(report.totals) !== canonical(header.totals) ||
      [...report.payments, ...report.holds].some(row => row.company !== header.company || row.livemode !== header.livemode)) throw mismatch();
  const bytes = new TextEncoder().encode(canonical(report));
  if (bytes.length !== header.bytes) throw mismatch();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(digest, n => n.toString(16).padStart(2, '0')).join('') !== header.sha256) throw mismatch();
  await inspectReport(file.report);
  return file;
}

function Statement({ file }: { file: File }) {
  const { t, date, locale } = useI18n();
  const { totals, report, company, livemode } = file;
  const { statements, history } = useRights();
  const [matches, showMatches] = useState(false);
  const costs = new Map(report.classifications?.map(row => [row.purchase, row]));
  const [selected, setSelected] = useState<string>();
  const [visible, setVisible] = useState(10);
  const [docs, setDocs] = useState(10);
  const source = report.received.find(item => item.id === selected);
  const linked = (id: string, receipt?: string | null) => id.startsWith('inv_') ?
    <Link to={livemode ? '/reale/fatture/$id' : '/fatture/$id'} params={{ id }} state={{ workspaceCompany: company }}>{t('cash.seeSales')}</Link>
    : receipt ? <Button type="button" size="sm" variant="outline" aria-pressed={selected === receipt}
      onClick={() => setSelected(receipt === selected ? undefined : receipt)}>{t('purchases.inspect')}</Button> : null;
  const inspect = (id: string) => id.startsWith('rin_') ? id : report.documents.find(item => item.id === id)?.received_invoice;
  const value = (text: string) => euro(text, locale);
  return <section className="cash-panel period-report" aria-label={t('periods.view')}>
    <p>{t('periods.through', { date: date(file.through, 'long') })} · <Time value={file.created} /></p>
    <p>{t('periods.scope')}</p>
    <strong>{t('periods.results')}</strong>
    <dl className="cash-sums">{(['invoice', 'debit_note', 'credit_note', 'purchase'] as const).map(kind =>
      <div key={kind}><dt>{t(`periods.${kind}`)} · {totals[kind].count}</dt><dd>{value(totals[kind].document_total)}</dd></div>)}</dl>
    {totals.unallocated_credit !== '0.00' && <p>{t('periods.unallocated')} · {value(totals.unallocated_credit)}</p>}
    <strong>{t('periods.changes')}</strong>
    <div className="period-columns">
      {(['receivable', 'payable'] as const).map(side => {
        const book = totals[side];
        return <div key={side} className="period-book">
          <strong>{t(`cash.${side}`)}</strong>
          <dl>{([
            ['opening', 'opening_net'], ['charges', 'charges'], ['credits', 'credit_applied'], ['recorded', 'posted'],
            ['reversed', 'reversed'], ['closing', 'closing_net'], ['overdue', 'overdue'], ['unknown', 'undated'], ['held', 'on_hold'],
          ] as const).map(([label, key]) => <div key={key}><dt>{t(`periods.${label}`)}</dt><dd>{value(book[key])}</dd></div>)}</dl>
          <details>
            <summary>{t('periods.months')}</summary>
            <dl>{([['1–30', book.days_1_30], ['31–60', book.days_31_60], ['61–90', book.days_61_90], ['91+', book.days_91_plus]] as const)
              .map(([days, amount]) => <div key={days}><dt>{days}</dt><dd>{value(amount)}</dd></div>)}</dl>
          </details>
        </div>;
      })}
    </div>
    <div>
      <strong>{t('periods.questions', { count: totals.exceptions })}</strong>
      {!!report.exceptions.length && <p>{t('periods.review')}</p>}
      {report.exceptions.slice(0, visible).map((question, index) => <div key={index} className="cash-entry">
        <div>
          <strong>{t(`periods.descriptions.${question.code}`)}</strong>
          <p>{date(question.date, 'long')} · {question.number ?? question.id}
            {!!question.body_index && ' · ' + t('purchases.body', { number: question.body_index })}</p>
        </div>
        {linked(question.id, inspect(question.id))}
      </div>)}
      {report.exceptions.length > visible && <Button variant="outline" onClick={() => setVisible(x => x + 20)}>{t('periods.more')}</Button>}
    </div>
    {statements && history && <details className="statement-close" onToggle={event => showMatches(event.currentTarget.open)}>
      <summary>{t('bankClose.title')}</summary>
      {matches && <Suspense fallback={<Loading />}><StatementClose key={file.sha256} month={file} /></Suspense>}
    </details>}
    <details>
      <summary>{t('periods.list', { date: date(file.through, 'long') })}</summary>
      {report.documents.slice(0, docs).map(row => <div key={row.id} className="cash-entry">
        <div><strong>{row.counterparty}</strong><p>{row.document_type} · {row.number} · {date(row.date, 'long')}</p>
          {row.kind === 'purchase' && <p>{t('purchaseWork.snapshot')} · {t(categoryLabel(costs.get(row.id)?.category ??
            (costs.has(row.id) ? 'reopened' : 'unclassified')))}</p>}</div>
        <strong>{value(row.document_total)}</strong>{linked(row.id, row.received_invoice)}
      </div>)}
      {report.documents.length > docs && <Button variant="outline" onClick={() => setDocs(x => x + 20)}>{t('periods.more')}</Button>}
    </details>
    {source && <Suspense fallback={<Loading />}><PurchaseReview readOnly key={source.id} company={company} id={source.id} digest={source.sha256} /></Suspense>}
    <div>
      <p>{t('periods.checksum')}</p><code>{file.sha256}</code>
      <p>{t('periods.privacy')}</p>
    </div>
    <Button className="justify-self-start" onClick={() => saveBlob(new Blob([JSON.stringify(file)], { type: 'application/json' }),
      `openfatture-${file.livemode ? 'live' : 'test'}-${file.period}-${file.id}.json`)}>{t('periods.download')}</Button>
  </section>;
}

function Month({ company, month }: { company: string; month: string }) {
  const { t, date } = useI18n();
  const { api, session, mode, check } = useBilling(company);
  const pages = usePages([company, mode, month].join('/'));
  const [selected, setSelected] = useState<Header>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  const cache = useQueryClient();
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  const key = ['v1', company, mode, 'period_exports', month];
  function validate(header: Header) {
    if (check(header).company !== company || header.period !== month || !/^pex_[0-9A-HJKMNP-TV-Z]{26}$/.test(header.id)) throw mismatch();
    return header;
  }
  const list = useQuery({
    queryKey: [...key, 'list', pages.cursor], retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      if (session) await assertCurrent(session, signal);
      const results = await unwrap(api.GET('/v1/period_exports', { params: { query: { period: month, limit: 6, cursor: pages.cursor } }, signal }));
      results.data.forEach(validate);
      return results;
    },
  });
  const detail = useQuery({
    queryKey: [...key, selected?.id, selected?.sha256], enabled: !!selected, gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      if (!selected) throw mismatch();
      if (session) await assertCurrent(session, signal);
      return verify(await unwrap(api.GET('/v1/period_exports/{id}', { params: { path: { id: selected.id } }, signal })), selected);
    },
  });
  async function prepare() {
    if (current.current) return;
    const { signal } = current.current = new AbortController();
    setBusy(true);
    setError(undefined);
    setSaved(false);
    setSelected(undefined);
    try {
      if (session) await assertCurrent(session, signal);
      const item = validate(await unwrap(api.POST('/v1/period_exports', { body: { period: month }, signal })));
      if (signal.aborted) return;
      pages.reset();
      setSelected(item);
      setSaved(true);
      await cache.invalidateQueries({ queryKey: [...key, 'list'] });
    } catch (issue) { if (!signal.aborted) setError(issue); }
    finally { current.current = null; if (!signal.aborted) setBusy(false); }
  }
  return <div className="grid gap-3 min-w-0" aria-busy={busy}>
    <Button className="justify-self-start" type="button" disabled={busy} onClick={() => void prepare()}>{t('periods.make')}</Button>
    {error !== undefined && <Problem error={error} />}
    {saved && <p role="status">{t('periods.saved')}</p>}
    <div ref={pages.top} tabIndex={-1} className="min-w-0">
      {list.isPending ? <Loading /> : list.error ? <Problem error={list.error} retry={() => void list.refetch()} /> :
        !list.data.data.length ? <p>{t('periods.empty')}</p> : list.data.data.map(row => <div className="cash-entry" key={row.id}>
          <div>
            <strong>{t('periods.through', { date: date(row.through, 'long') })}</strong> · <Time value={row.created} />
            <p>{t('periods.questions', { count: row.totals.exceptions })} · <code>{row.sha256.slice(0, 12)}</code></p>
          </div>
          <Button type="button" variant="outline" size="sm" disabled={busy} aria-expanded={row.id === selected?.id}
            onClick={() => { setSelected(row.id === selected?.id ? undefined : row); setSaved(false); setError(undefined); }}>
            {t(row.id === selected?.id ? 'cash.close' : 'periods.view')}</Button>
        </div>)}
      {!list.error && <Pager pages={pages} next={list.data?.next_cursor} />}
    </div>
    {selected && (detail.isPending ? <Loading /> : detail.error ? <Problem error={detail.error} retry={() => void detail.refetch()} /> :
      <Statement key={selected.id} file={detail.data} />)}
  </div>;
}

export default function Periods({ company }: { company: string }) {
  const { t, locale } = useI18n();
  const now = todayInRome().slice(0, 7);
  const [month, setMonth] = useState(now);
  return <div className="period-tools grid min-w-0 gap-3">
    <p>{t('periods.intro')} <a href={`/docs/${locale}/api/period-exports/`}>{t('periods.docs')}</a></p>
    <TextField className="max-w-60" label={t('periods.month')} required type="month" min="2000-01" max={now}
      value={month} onChange={event => setMonth(event.target.value)} />
    {/^2\d{3}-(?:0[1-9]|1[0-2])$/.test(month) && month <= now && <Month key={company + month} month={month} company={company} />}
  </div>;
}

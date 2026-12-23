import { lazy, Suspense, useState } from 'react';
import { useLocation } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRights } from '../access/rights';
import { Problem, Time } from '../access/shared';
import { FileText, RefreshCw } from 'lucide-react';
import { unwrap } from '@/api/v1-client';
import { Button } from '@/components/ui/button';
import { INTL_LOCALE, LocalizedError, ROME_TIME_ZONE, useI18n } from '@/i18n';
import { assertCurrent, useBilling } from './billing';
import type { Transmission } from './model';
import { Pager, usePages } from './pagination';
import { PrivateDownload } from './download';
import { receiptFile, receivedFile, transmittedFile } from './received-file';
import { Failure, PageTitle, Pending } from './routes';

export function AttemptEvidence({ company, attempt }: { company: string; attempt: Transmission }) {
  const { t } = useI18n();
  const notice = receiptFile(attempt);
  const original = transmittedFile(attempt);
  const info = attempt.evidence;
  const pair = notice && original && info?.files;
  if (!info && !notice) return null;
  return <div className="attempt-evidence">
    {info && <details>
      <summary>{t('proof.details')}</summary>
      <dl>
        <dt>{t('proof.queued')}</dt><dd><Time value={attempt.created} /></dd>
        {info.dispatch_started_at && <><dt>{t('proof.dispatch')}</dt><dd><Time value={info.dispatch_started_at} /></dd></>}
        {info.provider_accepted_at && <><dt>{t('proof.accepted')}</dt><dd><Time value={info.provider_accepted_at} /></dd></>}
        {info.sdi_acknowledged_at && <><dt>{t('proof.ack')}</dt><dd><Time value={info.sdi_acknowledged_at} /></dd></>}
        {info.outcome_observed_at && <><dt>{t('proof.outcome')}</dt><dd><Time value={info.outcome_observed_at} /></dd></>}
      </dl>
      {!info.sdi_acknowledged_at && !!attempt.notifications.length && <p>{t('proof.noAck')}</p>}
      {pair && <div className="grid gap-2 min-w-0">
        <p>{t('proof.verify')}</p>
        {(['invoice', 'receipt'] as const).map(key => <div key={key} className="grid gap-1 min-w-0">
          <strong>{pair[key].file_name} · {t('proof.size', { bytes: pair[key].bytes })}</strong>
          <code>{pair[key].sha256}</code>
        </div>)}
      </div>}
    </details>}
    {original && original.kind === 'invoice' && <PrivateDownload key={original.name} company={company} file={original} />}
    {notice && notice.kind === 'receipt' && <PrivateDownload key={notice.name} company={company} file={notice} />}
  </div>;
}

const PurchaseWork = lazy(() => import('./purchase-work'));
const ReceivingRoute = lazy(() => import('./receiving-route'));
const PurchaseReview = lazy(() => import('./purchase-review'));

export function ReceivedFiles({ company }: { company: string }) {
  const { api, keys, session, mode, check } = useBilling(company);
  const { reviewPurchases, profile } = useRights();
  const [route, setRoute] = useState(false);
  const fromStudio = useLocation({ select: item => item.state.workspaceCompany === company && item.state.reviewQueue === 'purchase_inbox_summary' });
  const [search, setSearch] = useState(fromStudio);
  const [opened, setOpened] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const cache = useQueryClient();
  const { t, locale, date } = useI18n();
  const time = new Intl.DateTimeFormat(INTL_LOCALE[locale], { hour: '2-digit', minute: '2-digit', timeZone: ROME_TIME_ZONE });
  const pages = usePages(company + mode);
  const query = { limit: 25, cursor: pages.cursor };
  const list = useQuery({
    queryKey: [...keys.received(company), query], enabled: !search,
    retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!session) {
        const result = await unwrap(api.GET('/v1/test_helpers/received_invoices', { params: { query }, signal }));
        if (result.data.some(row => check(row).livemode !== false)) throw new LocalizedError('direct.changed');
        return result;
      }
      await assertCurrent(session, signal);
      const result = await unwrap(api.GET('/v1/received_invoices', { params: { query }, signal }));
      if (!result.data.every(receivedFile)) throw new LocalizedError('personalReview.mismatch');
      return result;
    },
  });
  async function simulate() {
    if (busy || session) return;
    setBusy(true);
    setError(undefined);
    try {
      const id = String(100000000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 900000000);
      const row = check(await unwrap(api.POST('/v1/test_helpers/received_invoices', { body: {
        sdi_id: id, file_name: 'TEST_' + id + '.xml', sample: 'domestic',
      } })));
      pages.reset();
      await cache.invalidateQueries({ queryKey: keys.received(company) });
      setOpened(row.id);
    } catch (issue) { setError(issue); }
    finally { setBusy(false); }
  }
  const title = t('received.title');
  const next = list.data?.next_cursor;
  return <div className="invoice-page received-files">
    <div className="page-heading">
      <PageTitle text={title}>{title}</PageTitle>
      <div className="flex flex-wrap gap-2">
      <Button variant="outline" type="button" aria-pressed={search} disabled={busy} onClick={() => {
        setSearch(!search); setOpened(undefined); setError(undefined);
      }}>{t(search ? 'purchaseWork.back' : 'purchaseWork.open')}</Button>
      {!search && !session && reviewPurchases && <Button disabled={busy} onClick={() => void simulate()}>{t('purchases.sample')}</Button>}
      {!search && <Button variant="outline" type="button" onClick={() => { if (pages.index === 1) void list.refetch(); else pages.reset(); }} disabled={list.isFetching}>
        <RefreshCw aria-hidden="true" data-icon="inline-start" />{t('received.refresh')}
      </Button>}
      </div>
    </div>
    <p className="onboarding-lead">{t(session ? 'received.lead' : 'purchases.sandbox')}</p>
    {profile && <details className="summary-section min-w-0" open={route} onToggle={event => setRoute(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">{t('receiving.title')}</summary>
      {route && <Suspense fallback={<Pending />}><ReceivingRoute key={company + mode} company={company} /></Suspense>}
    </details>}
    {error !== undefined && <Problem error={error} />}
    {search ? <Suspense fallback={<Pending />}><PurchaseWork key={company + mode} company={company} /></Suspense> :
    <div ref={pages.top} tabIndex={-1} aria-busy={list.isFetching} className="list-results">
      {list.isPending ? <Pending /> : list.error ? <Failure error={list.error} retry={() => void list.refetch()} />
        : list.data.data.length ? <ul className="invoice-list">{list.data.data.map(row => <li key={row.id}>
          <FileText size={20} aria-hidden="true" />
          <div>
            <strong>{row.file_name}</strong>
            <p><time dateTime={row.received_at}>{date(row.received_at, 'long')} · {time.format(new Date(row.received_at))}</time> · {t('received.identifier', { id: row.sdi_id })}</p>
            <details><summary>{t('received.checksum')}</summary><code>{row.sha256}</code></details>
          </div>
          <div className="received-actions">
            {row.livemode && <PrivateDownload company={company} file={{ kind: 'received', row }} />}
            <Button size="sm" variant="outline" aria-expanded={opened === row.id}
              onClick={() => setOpened(opened === row.id ? undefined : row.id)}>{t('purchases.inspect')}</Button>
          </div>
          {opened === row.id && <div className="received-review">
            <Suspense fallback={<Pending />}><PurchaseReview key={row.id} company={company} id={row.id} digest={row.sha256} /></Suspense>
          </div>}
        </li>)}</ul> : <div className="next-step"><h2>{t('received.empty')}</h2>{session && <p>{t('received.help')}</p>}</div>}
      {!list.error && <Pager pages={pages} next={next} />}
    </div>}
  </div>;
}

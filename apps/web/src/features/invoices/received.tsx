import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, FileText, LoaderCircle, RefreshCw } from 'lucide-react';
import { unwrap } from '@/api/v1-client';
import { Button } from '@/components/ui/button';
import { INTL_LOCALE, LocalizedError, ROME_TIME_ZONE, useI18n } from '@/i18n';
import { assertCurrent, useBilling } from './billing';
import type { Transmission } from './model';
import { Pager, usePages } from './pagination';
import { archiveUrl, receiptFile, receivedFile, type SdIFile } from './received-file';
import { Failure, PageTitle, Pending } from './routes';

/** Signed URLs are one-click capabilities. Never put them in the query cache, markup or errors. */
function PrivateDownload({ company, file }: { company: string; file: SdIFile }) {
  const { t } = useI18n();
  const { api, session } = useBilling(company);
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  if (!session) return null;
  const label = t(file.kind === 'received' ? 'received.file' : 'received.notice');
  const name = file.kind === 'received' ? file.row.file_name : file.name;
  async function download() {
    if (!session || pending.current) return;
    const controller = pending.current = new AbortController();
    const { signal } = controller;
    setState('busy');
    try {
      await assertCurrent(session, signal);
      const link = file.kind === 'received'
        ? await unwrap(api.GET('/v1/received_invoices/{id}/xml', { params: { path: { id: file.row.id } }, signal }))
        : await unwrap(api.GET('/v1/invoices/{id}/transmissions/{attempt}/files/{kind}', {
          params: { path: { id: file.attempt.invoice, attempt: file.attempt.number, kind: 'receipt' } }, signal,
        }));
      if (signal.aborted) return;
      const url = archiveUrl(company, file, link, Date.now());
      if (!url) { setState('failed'); return; }
      const a = document.createElement('a');
      a.rel = 'noreferrer noopener';
      a.referrerPolicy = 'no-referrer';
      a.download = name;
      a.href = url.href;
      a.click();
      setState('idle');
    } catch { if (!signal.aborted) setState('failed'); }
    finally { pending.current = null; }
  }
  return <div className="private-download">
    <Button size="sm" variant="outline" type="button" aria-label={label + ' · ' + name} disabled={state === 'busy'} onClick={() => void download()}>
      {state === 'busy' ? <LoaderCircle aria-hidden="true" className="spin" /> : <Download aria-hidden="true" />}{label}
    </Button>
    {state === 'failed' && <p role="alert">{t('received.failure')}</p>}
  </div>;
}

export function ReceiptDownload({ company, attempt }: { company: string; attempt: Transmission }) {
  const file = receiptFile(attempt);
  return file && file.kind === 'receipt' ? <PrivateDownload key={file.name} company={company} file={file} /> : null;
}

export function ReceivedFiles({ company }: { company: string }) {
  const { api, keys, session } = useBilling(company);
  const { t, locale, date } = useI18n();
  const time = new Intl.DateTimeFormat(INTL_LOCALE[locale], { hour: '2-digit', minute: '2-digit', timeZone: ROME_TIME_ZONE });
  const pages = usePages(company);
  const query = { limit: 25, cursor: pages.cursor };
  const list = useQuery({
    queryKey: [...keys.received(company), query],
    enabled: !!session, retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!session) throw new LocalizedError('direct.changed');
      await assertCurrent(session, signal);
      const result = await unwrap(api.GET('/v1/received_invoices', { params: { query }, signal }));
      if (!result.data.every(receivedFile)) throw new LocalizedError('personalReview.mismatch');
      return result;
    },
  });
  if (!session) return null;
  const title = t('received.title');
  const next = list.data?.next_cursor;
  return <div className="invoice-page received-files">
    <div className="page-heading">
      <PageTitle text={title}>{title}</PageTitle>
      <Button variant="outline" type="button" onClick={() => { if (pages.index === 1) void list.refetch(); else pages.reset(); }} disabled={list.isFetching}>
        <RefreshCw aria-hidden="true" data-icon="inline-start" />{t('received.refresh')}
      </Button>
    </div>
    <p className="onboarding-lead">{t('received.lead')}</p>
    <div ref={pages.top} tabIndex={-1} aria-busy={list.isFetching} className="list-results">
      {list.isPending ? <Pending /> : list.error ? <Failure error={list.error} retry={() => void list.refetch()} />
        : list.data.data.length ? <ul className="invoice-list">{list.data.data.map(row => <li key={row.id}>
          <FileText size={20} aria-hidden="true" />
          <div>
            <strong>{row.file_name}</strong>
            <p><time dateTime={row.received_at}>{date(row.received_at, 'long')} · {time.format(new Date(row.received_at))}</time> · {t('received.identifier', { id: row.sdi_id })}</p>
            <details><summary>{t('received.checksum')}</summary><code>{row.sha256}</code></details>
          </div>
          <PrivateDownload company={company} file={{ kind: 'received', row }} />
        </li>)}</ul> : <div className="next-step"><h2>{t('received.empty')}</h2><p>{t('received.help')}</p></div>}
      {!list.error && <Pager pages={pages} next={next} />}
    </div>
  </div>;
}

import { useQuery } from '@tanstack/react-query';
import { FileText, RefreshCw } from 'lucide-react';
import { unwrap } from '@/api/v1-client';
import { Button } from '@/components/ui/button';
import { INTL_LOCALE, LocalizedError, ROME_TIME_ZONE, useI18n } from '@/i18n';
import { assertCurrent, useBilling } from './billing';
import type { Transmission } from './model';
import { Pager, usePages } from './pagination';
import { PrivateDownload } from './download';
import { receiptFile, receivedFile } from './received-file';
import { Failure, PageTitle, Pending } from './routes';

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

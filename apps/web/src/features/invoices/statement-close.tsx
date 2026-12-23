import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { unwrap, V1ProblemError } from '@/api/v1-client';
import { CheckField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { LocalizedError, useI18n } from '@/i18n';
import { saveBlob } from '@/lib/download';
import { Loading, Problem, Time } from '../access/shared';
import { Pager, usePages } from './pagination';
import { type Operator, type StatementContext, useStatements } from './statement-context';
import { historyPage, inspectSupplement, snapshot, type Month, type Snapshot, type Supplement } from './statement-close-model';
import CloseTotals from './statement-close-totals';

const policy = { retry: false, gcTime: 0, refetchOnWindowFocus: false } as const;

function Review({ month, ctx, who }: { month: Month; ctx: StatementContext; who: Operator }) {
  const { t, date, locale } = useI18n();
  const { api, operator, prefix } = ctx;
  const [selected, select] = useState<Snapshot>();
  const [busy, setBusy] = useState(false);
  const [confirmed, confirm] = useState(false);
  const [issue, fail] = useState<unknown>();
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  const cache = useQueryClient();
  const pages = usePages(month.id);
  const key = [...prefix, 'statement_exports', who.subject, who.grant, month.id, month.sha256];
  const history = useQuery({
    ...policy, queryKey: [...key, 'list', pages.cursor],
    queryFn: async ({ signal }) => {
      await operator(signal, who);
      const query = { period_export: month.id, cursor: pages.cursor, limit: 6 };
      const list = await unwrap(api.GET('/v1/statement_exports', { params: { query }, signal }));
      await operator(signal, who);
      return historyPage(month, list, pages.cursor);
    },
  });
  const selectedFile = useQuery({
    ...policy, queryKey: [...key, 'file', selected?.id, selected?.sha256], enabled: !!selected,
    queryFn: async ({ signal }) => {
      if (!selected) throw new LocalizedError('bankClose.damaged');
      await operator(signal, who);
      const file = await unwrap(api.GET('/v1/statement_exports/{id}', { params: { path: { id: selected.id } }, signal }));
      await inspectSupplement(month, selected, file);
      await operator(signal, who);
      return file;
    },
  });
  function focus(row?: Snapshot) {
    fail(undefined);
    confirm(false);
    select(row);
  }
  async function act(download?: Supplement) {
    if (task.current || (!download && !confirmed)) return;
    const { signal } = task.current = new AbortController();
    if (!download) focus();
    setBusy(true);
    fail(undefined);
    try {
      await operator(signal, who);
      if (download) {
        if (signal.aborted || download.id !== selected?.id || download.sha256 !== selected.sha256) return;
        saveBlob(new Blob([JSON.stringify(download)], { type: 'application/json' }),
          `openfatture-${download.livemode ? 'live' : 'test'}-${download.period}-${download.id}.json`);
        return;
      }
      const body = { period_export: month.id, period_sha256: month.sha256 };
      const header = snapshot(month, await unwrap(api.POST('/v1/statement_exports', { body, signal })));
      await operator(signal, who);
      if (signal.aborted) return;
      pages.reset();
      focus(header);
      await cache.invalidateQueries({ queryKey: [...key, 'list'] });
    } catch (error) {
      if (!signal.aborted) {
        focus();
        fail(error instanceof V1ProblemError && error.code === 'period_changed' ? new LocalizedError('bankClose.stale') : error);
      }
    } finally {
      task.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }
  const file = selected && !selectedFile.error && !selectedFile.isFetching ? selectedFile.data : undefined;
  return <div className="grid gap-3 min-w-0 pt-3" aria-busy={busy}>
    <p>{t('bankClose.help')} <a href={`/docs/${locale}/api/statement-exports/`}>{t('bankClose.guide')}</a></p>
    <p>{t('bankClose.coverage')}</p>
    <CheckField disabled={busy} checked={confirmed} onChange={event => confirm(event.target.checked)}>
      {t('bankClose.confirm', { date: date(month.through, 'long') })} · <code>{month.sha256.slice(0, 12)}</code>
    </CheckField>
    <Button className="justify-self-start" type="button" disabled={busy || !confirmed}
      onClick={() => void act()}>{t('bankClose.prepare')}</Button>
    {issue !== undefined && <Problem error={issue} />}
    <div ref={pages.top} tabIndex={-1} className="min-w-0">
      {history.isPending ? <Loading /> : history.error ? <Problem error={history.error} retry={() => void history.refetch()} /> :
        !history.data.data.length ? <p>{t(history.data.has_more || pages.index > 1 ? 'bankClose.emptyPage' : 'bankClose.empty')}</p> :
          history.data.data.map(row => <div className="cash-entry" key={row.id}>
            <div><Time value={row.created} /><p><code>{row.sha256.slice(0, 12)}</code></p></div>
            <Button type="button" variant="outline" size="sm" disabled={busy} aria-expanded={row.id === selected?.id}
              onClick={() => focus(row.id === selected?.id ? undefined : row)}>
              {t(row.id === selected?.id ? 'bankClose.hide' : 'bankClose.show')}</Button>
          </div>)}
      {!busy && !history.error && <Pager pages={pages} next={history.data?.next_cursor} />}
    </div>
    {selected && (selectedFile.error ? <Problem error={selectedFile.error} retry={() => void selectedFile.refetch()} /> : !file ?
      <Loading /> : <section key={file.id} className="bank-close-report grid gap-4 min-w-0" aria-label={t('bankClose.verified')}>
        <div><strong>{t('bankClose.verified')}</strong> · <Time value={file.created} />
          <p>{t('bankClose.at', { date: date(file.through, 'long') })}</p></div>
        <CloseTotals month={month} file={file} />
        <div><p>{t('periods.checksum')}</p><code>{file.sha256}</code>
          <p>{t('bankClose.private')}</p></div>
        <Button type="button" className="justify-self-start" disabled={busy} onClick={() => void act(file)}>{t('bankClose.save')}</Button>
      </section>)}
  </div>;
}

export default function StatementClose({ month }: { month: Month }) {
  const ctx = useStatements(month.company);
  const identity = useQuery({
    ...policy, queryKey: [...ctx.prefix, 'close-operator', month.id, month.sha256],
    queryFn: ({ signal }) => ctx.operator(signal),
  });
  return identity.isPending ? <Loading /> : identity.error ? <Problem error={identity.error} retry={() => void identity.refetch()} /> :
    <Review key={identity.data.subject + identity.data.grant} ctx={ctx} month={month} who={identity.data} />;
}

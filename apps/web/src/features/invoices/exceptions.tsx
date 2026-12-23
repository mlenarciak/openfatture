import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import type { components } from '@/api/v1-schema';
import { unwrap } from '@/api/v1-client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { Loading, Problem, Time } from '../access/shared';
import { useRights } from '../access/rights';
import { useBilling } from './billing';
import { Pager, usePages } from './pagination';

type Case = components['schemas']['TransmissionException'];

function Age({ seconds }: { seconds: number }) {
  const { t } = useI18n();
  const hours = Math.floor(seconds / 3600);
  return hours >= 24 ? t('exceptions.days', { days: Math.floor(hours / 24), hours: hours % 24 })
    : t('exceptions.hours', { hours, minutes: Math.floor(seconds / 60) % 60 });
}

export default function Exceptions({ company }: { company: string }) {
  const { api, mode, check, keys } = useBilling(company);
  const { t } = useI18n();
  const rights = useRights();
  const pages = usePages(company + mode);
  const target = mode === 'live' ? '/reale/fatture/$id' : '/fatture/$id';
  const cache = useQueryClient();
  const key = ['v1', company, mode, 'exceptions'];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const cases = useQuery({
    queryKey: [...key, pages.cursor],
    queryFn: async ({ signal }) => {
      const result = await unwrap(api.GET('/v1/transmission_exceptions', { params: { query: { cursor: pages.cursor, limit: 10 } }, signal }));
      result.data.forEach(check);
      return result;
    },
    refetchOnWindowFocus: 'always', refetchInterval: query => query.state.data?.data.length ? 60_000 : false,
  });
  async function refresh() {
    await Promise.all([cache.invalidateQueries({ queryKey: key }), cache.invalidateQueries({ queryKey: keys.lists(company) })]);
  }
  async function take(row: Case) {
    if (busy) return;
    setError(undefined);
    setBusy(true);
    try {
      check(await unwrap(api.POST('/v1/transmission_exceptions/{id}/acknowledge', {
        params: { path: { id: row.id } }, body: { invoice_version: row.invoice_version, attempt_version: row.attempt_version },
      })));
    } catch (issue) { setError(issue); }
    finally { await refresh(); setBusy(false); }
  }
  return <section className="access-page border p-4" aria-labelledby="exception-heading" ref={pages.top} tabIndex={-1}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="exception-heading">{t('exceptions.heading')}</h2>
      <Button size="sm" variant="outline" onClick={() => { setError(undefined); void refresh(); }} disabled={cases.isFetching || busy}>
        <RefreshCw aria-hidden="true" size={14} />{t('exceptions.refresh')}
      </Button>
    </div>
    <p>{t('exceptions.lead')}</p>
    {error !== undefined && <Problem error={error} />}
    {cases.isPending ? <Loading /> : cases.error ? <Problem error={cases.error} retry={() => void refresh()} /> : <>
      {!cases.data.data.length && <p role="status">{t(cases.data.next_cursor || pages.index > 1 ? 'exceptions.emptyPage' : 'exceptions.empty')}</p>}
      <ul className="access-list">{cases.data.data.map(row => <li className="access-row" key={row.id}>
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Link className="add-company" to={target} state={{ workspaceCompany: company }} params={{ id: row.invoice }}>
              {row.number ? t('invoices.number', { number: row.number }) : row.invoice}<ArrowUpRight size={14} aria-hidden="true" />
            </Link>
            <Badge variant={row.state === 'acknowledged' ? 'secondary' : 'outline'}>{t(`exceptions.${row.state}`)}</Badge>
            <span>{t('exceptions.attempt', { number: row.attempt })}</span>
          </div>
          {row.reason && <strong>{t(`exceptions.reasons.${row.reason}`)}</strong>}
          <div><Time value={row.since} /> · <Age seconds={row.age_seconds} /></div>
          {(row.file_name || row.sdi_id) && <div className="text-sm">{row.file_name && <code>{row.file_name}</code>}
            {row.sdi_id && <> · {t('invoices.attempts.sdiId')} <code>{row.sdi_id}</code></>}</div>}
          {row.acknowledgment && <p>{t(row.state === 'acknowledged' ? 'exceptions.owner' : 'exceptions.previous')} <code>{row.acknowledgment.owner.id}</code>
            {' · '}<Time value={row.acknowledgment.acknowledged_at} /></p>}
        </div>
        {row.state === 'open' && rights.acknowledge &&
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void take(row)}>{t('exceptions.take')}</Button>}
      </li>)}</ul>
      <Pager pages={pages} next={cases.data.next_cursor} />
    </>}
  </section>;
}

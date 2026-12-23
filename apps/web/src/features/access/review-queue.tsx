import './review-queue.css';
import { type ReactNode, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight, RefreshCw } from 'lucide-react';
import { boundV1, unwrap } from '@/api/v1-client';
import { Button } from '@/components/ui/button';
import { LocalizedError, useI18n } from '@/i18n';
import { Loading, Problem, Time } from './shared';
import { currentWorkspace } from './live-grant';
import { checkPage, pendingKey, surface, totals, type Resource } from './review-queue-model';
import type { Membership } from './rights';

type Input = { company: Membership; live: boolean; subject: string };
type Cursor = { cursor?: string; seen: string[] };
const changed = () => new LocalizedError('workList.changed');

function Counts({ company, live, subject, kind, revision, refresh }: Input & { kind: Resource; revision: string; refresh: number }) {
  const { t } = useI18n();
  const purchases = kind === 'purchase_inbox_summary';
  const api = boundV1(company.id, live ? 'live' : 'test');
  const request = useInfiniteQuery({
    queryKey: [...pendingKey(company.id, live), subject, revision, refresh, kind],
    retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
    initialPageParam: { seen: [] } as Cursor,
    queryFn: async ({ signal, pageParam }) => {
      if (!surface(company, live, subject)) throw changed();
      const { cursor, seen } = pageParam;
      if (live && cursor) {
        const grant = await unwrap(api.GET('/v1/live_workspace', { signal }));
        if (revision !== grant.revision || !currentWorkspace(company, subject, grant)) throw changed();
      }
      const result = purchases
        ? await unwrap(api.GET('/v1/purchase_inbox/summary', { signal, params: { query: { cursor, limit: 20 } } }))
        : await unwrap(api.GET('/v1/transmission_exceptions/summary', { signal, params: { query: { cursor, limit: 50 } } }));
      return checkPage(result, kind, company.id, live, seen);
    },
    getNextPageParam: (last, _all, previous) => last.next_cursor
      ? { cursor: last.next_cursor, seen: [...previous.seen, last.next_cursor] } : undefined,
  });
  const result = request.data?.pages;
  const last = result?.at(-1);
  const sum = totals(result ?? []);
  const to = purchases ? live ? '/reale/ricevute' : '/ricevute' : live ? '/reale/fatture' : '/fatture';
  const state = { workspaceCompany: company.id, reviewQueue: kind };
  const labels = purchases ? ['pending', 'held', 'categories', 'missing'] as const : ['open', 'assigned'] as const;
  return <section className="work-observation" data-work={purchases ? 'purchases' : 'sales'} aria-busy={request.isFetching}>
    <Link to={to} state={state}>{t(purchases ? 'workList.purchases' : 'workList.sales')}
      <span className="sr-only"> {company.display_name}</span><ArrowUpRight size={15} aria-hidden="true" /></Link>
    {request.error ? <Problem error={request.error} retry={() => void request.refetch()} /> : !last ? <Loading /> : <>
      <div className="work-figures">
        {labels.map(label => <span key={label} data-attention={sum[label] > 0}>
          {t(`workList.${label}`)} <strong>{sum[label]}</strong>
        </span>)}
      </div>
      <div className="work-hint">
        <p>{t(purchases ? 'workList.files' : 'workList.records', { count: sum.checked })} · <Time value={last.observed_at} /></p>
        {!!sum.incomplete && <p className="field-warning">{t('workList.incomplete', { count: sum.incomplete })}</p>}
        {request.hasNextPage && <div>
          <strong>{t('workList.partial')}</strong>
          <Button size="sm" type="button" variant="outline" disabled={request.isFetching} onClick={() => void request.fetchNextPage()}>
            {t('workList.more')}<span className="sr-only"> {t(purchases ? 'workList.purchases' : 'workList.sales')} · {company.display_name}</span>
          </Button>
        </div>}
      </div>
    </>}
  </section>;
}

/** A colleague must explicitly choose each additional production business. The grant check
 * discloses neither the fiscal profile nor details about transactions or suppliers. */
function Observation({ company, subject, live, children }: Input & { children?: ReactNode }) {
  const { t } = useI18n();
  const current = surface(company, live, subject);
  const [refresh, setRefresh] = useState(0);
  const grant = useQuery({
    queryKey: [...pendingKey(company.id, live), current?.fingerprint, 'grant', refresh],
    enabled: live && !!current, retry: false, gcTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const row = await unwrap(boundV1(company.id, 'live').GET('/v1/live_workspace', { signal }));
      if (!currentWorkspace(company, subject, row)) throw changed();
      return row.revision;
    },
  });
  if (!current) return null;
  if (live && grant.error) return <Problem error={grant.error} retry={() => void grant.refetch()} />;
  if (live && (!grant.data || grant.isFetching)) return <Loading />;
  const args = { company, subject, live, refresh, revision: grant.data ?? current.fingerprint };
  return <>
    {children}
    <div className="work-observations" key={refresh}>
      <div className="work-heading">
        <strong>{t(live ? 'workList.live' : 'workList.test')}</strong>
        <Button type="button" size="sm" variant="ghost" onClick={() => setRefresh(previous => previous + 1)}>
          <RefreshCw size={14} aria-hidden="true" />{t('workList.refresh')}<span className="sr-only"> {company.display_name}</span>
        </Button>
      </div>
      {current.sales && <Counts {...args} kind="transmission_exception_summary" />}
      {current.purchases && <Counts {...args} kind="purchase_inbox_summary" />}
    </div>
  </>;
}

export default function ReviewQueue({ company, subject, live, confirm = false, children }: Input & { confirm?: boolean; children?: ReactNode }) {
  const { t } = useI18n();
  const [approved, setApproved] = useState<string>();
  const current = surface(company, live, subject);
  if (!current) return null;
  if (live && confirm && approved !== current.fingerprint) return <Button type="button" size="sm" variant="outline"
    className="justify-self-start" onClick={() => setApproved(current.fingerprint)}>
    {t('workList.show')}<span className="sr-only"> {company.display_name}</span>
  </Button>;
  return <Observation key={current.fingerprint} company={company} subject={subject} live={live}>{children}</Observation>;
}

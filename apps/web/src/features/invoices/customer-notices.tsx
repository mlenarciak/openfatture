import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { boundV1, unwrap } from '@/api/v1-client';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { canonical } from '@/lib/checksum';
import { pendingKey } from '../access/review-queue-model';
import { rightsFor, useRights } from '../access/rights';
import { Loading } from '../access/shared';
import { assertCurrent, useBilling } from './billing';
import { Declaration, HistoryList } from './customer-notices-forms';
import { changed, inspectPage, inspectResult, type Input, type Next, type Source } from './customer-notices-model';

const route = '/v1/invoices/{id}/transmissions/{attempt}/customer_notices';

export default function Contacts({ company, invoice }: { company: string; invoice: Source }) {
  const { t } = useI18n();
  const { acknowledge, prepareMessage } = useRights();
  const write = acknowledge && prepareMessage;
  const { api, live, mode, session } = useBilling(company);
  const path = { id: invoice.id, attempt: String(invoice.sdi.best_attempt) };
  const cache = useQueryClient();
  const [revision, reset] = useState(0);
  const [failed, fail] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function operator(signal: AbortSignal) {
    if (session) await assertCurrent(session, signal);
    const me = await unwrap(boundV1().GET('/v1/me', { signal }));
    const current = me.memberships?.companies.find(grant => grant.id === company);
    if (!current || !me.user?.subject || me.credential.type !== 'session' || (session && session.subject !== me.user.subject) ||
        live !== invoice.livemode || (live && current.sandbox_only !== false)) throw changed();
    const effective = rightsFor(current);
    if (!effective.communications || effective.acknowledge !== acknowledge || effective.prepareMessage !== prepareMessage) throw changed();
    return { subject: me.user.subject, access: canonical(current) };
  }

  const query = useInfiniteQuery({
    queryKey: ['v1', company, mode, 'contact', invoice.id, invoice.version, path.attempt, session?.subject, write, revision],
    initialPageParam: undefined as Next | undefined, retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async ({ signal, pageParam }) => {
      const who = await operator(signal);
      const page = await unwrap(api.GET(route, { signal, params: { path, query: { cursor: pageParam?.cursor, limit: 5 } } }));
      const next = await inspectPage(page, company, invoice, pageParam);
      return { who, page, next };
    },
    getNextPageParam: last => last.next,
  });
  const pages = query.data?.pages ?? [];
  const first = pages[0];

  function reload() { reset(value => value + 1); fail(false); }
  async function save(body: Input) {
    if (!write || !first || request.current || query.isFetching || failed) return;
    const { signal } = request.current = new AbortController();
    setBusy(true);
    try {
      const fresh = await unwrap(api.GET(route, { signal, params: { path, query: { limit: 1 } } }));
      await inspectPage(fresh, company, invoice);
      if (fresh.review_sha256 !== body.review_sha256 || !fresh.review_sha256 ||
          canonical(await operator(signal)) !== canonical(first.who) || signal.aborted) throw changed();
      const entry = await unwrap(api.POST(route, { signal, params: { path }, body }));
      await inspectResult(entry, invoice, first.who.subject, fresh, body);
      if (!signal.aborted) reload();
    } catch { if (!signal.aborted) fail(true); }
    finally {
      void cache.invalidateQueries({ queryKey: ['v1', company, mode, 'exceptions'] });
      void cache.invalidateQueries({ queryKey: pendingKey(company, live) });
      request.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  if (query.isError || failed || pages.some(row => canonical(row.who) !== canonical(first?.who))) {
    return <div className="activity-content">
      <p role="alert" className="form-failure">{t('mcContact.failure')}</p>
      <Button type="button" onClick={reload}>{t('mcContact.reload')}</Button>
    </div>;
  }
  if (!first) return <Loading />;
  const { page } = first;
  const disabled = busy || query.isFetching;
  return <div aria-busy={disabled} className="activity-content mt-3">
    <strong role="status">{t(`mcContact.status.${page.status}`)}</strong>
    {page.sdi_id && page.available_at && <p>{t('mcContact.attempt', { attempt: page.attempt, sdi: page.sdi_id, date: page.available_at })}</p>}
    {page.status === 'needed' && <p>{t('mcContact.explain')}</p>}
    {!live && <p>{t('mcContact.test')}</p>}
    <p className="field-hint">{t('mcContact.boundary')}</p>
    {page.status === 'unavailable' ? <p>{t('mcContact.unavailable')}</p> : !write ? <p>{t('mcContact.readOnly')}</p> :
      <Declaration key={page.review_sha256} page={page} busy={disabled} onSave={input => void save(input)} />}
    <HistoryList rows={pages.flatMap(item => item.page.data)} />
    <div className="flex flex-wrap gap-2">
      {query.hasNextPage && <Button disabled={disabled} type="button" variant="outline"
        onClick={() => void query.fetchNextPage()}>{t('mcContact.older')}</Button>}
      <Button type="button" variant="outline" disabled={disabled} onClick={reload}>{t('mcContact.reload')}</Button>
    </div>
  </div>;
}

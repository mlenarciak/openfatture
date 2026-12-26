import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { unwrap } from '@/api/v1-client';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { Loading } from '../access/shared';
import type { Payment } from './payment-form';
import { useStatements, type Operator, type StatementContext } from './statement-context';
import { CashFacts, Journal } from './statement-journal';
import { inspectSource, inspectTrace, type Continue } from './statement-links';
import type { Candidate, Entry } from './statement-matching';
import { MovementSummary } from './statement-summary';
import './statement.css';

function Source({ ctx, who, header, entry }: { ctx: StatementContext; who: Operator; header: Candidate; entry: Entry }) {
  const { t } = useI18n();
  const [open, expand] = useState(false);
  const query = useInfiniteQuery({
    queryKey: [...ctx.prefix, 'payment-journal', header.payment.id, header.review_sha256, who.subject, entry.record_sha256],
    enabled: open, initialPageParam: undefined as Continue | undefined, retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async ({ signal, pageParam }) => {
      await ctx.operator(signal, who);
      const page = await unwrap(ctx.api.GET('/v1/statement_movements/{id}/adjustments', {
        params: { path: { id: entry.movement }, query: { limit: 20, cursor: pageParam?.from.cursor } }, signal,
      }));
      return inspectSource(header, entry, page, ctx, pageParam);
    },
    getNextPageParam: page => page.next,
  });
  const row = query.data?.pages.at(-1)?.row;
  return <div className="bank-source">
    <Button type="button" variant="outline" aria-expanded={open} onClick={() => expand(!open)}>
      {t(open ? 'match.hideSource' : 'match.showSource')}
    </Button>
    {open && (query.isError ? <p role="alert">{t('match.stale')}</p> : query.isFetching ? <Loading /> : row ? <>
      <strong>{t('match.verified', { version: entry.version })}</strong>
      <MovementSummary row={row} />
    </> : query.hasNextPage && <Button type="button" variant="outline" onClick={() => void query.fetchNextPage()}>
      {t('match.continue')}
    </Button>)}
  </div>;
}

export default function Trace({ payment }: { payment: Payment }) {
  const { t } = useI18n();
  const ctx = useStatements(payment.company);
  const journal = useInfiniteQuery({
    queryKey: [...ctx.prefix, 'payment-journal', payment.id, payment.reversed_by ?? null],
    initialPageParam: undefined as (Continue & { who: Operator }) | undefined, retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async ({ signal, pageParam }) => {
      const who = await ctx.operator(signal, pageParam?.who);
      const page = await unwrap(ctx.api.GET('/v1/payments/{id}/reconciliation', {
        params: { path: { id: payment.id }, query: { cursor: pageParam?.from.cursor, limit: 5 } }, signal,
      }));
      const { header, entries, next } = await inspectTrace(payment, page, ctx, pageParam);
      return { header, entries, who, next: next && { ...next, who } };
    },
    getNextPageParam: page => page.next,
  });
  if (journal.isPending || (journal.isFetching && !journal.isFetchingNextPage)) return <Loading />;
  if (journal.isError) return <p role="alert">{t('match.stale')}</p>;
  const { header, who } = journal.data.pages[0]!;
  return <div className="bank-work">
    <CashFacts header={header} />
    <Journal entries={journal.data.pages.flatMap(page => page.entries)} waiting={journal.isFetching}
      older={journal.hasNextPage ? () => void journal.fetchNextPage() : undefined}
      source={entry => <Source ctx={ctx} who={who} header={header} entry={entry} />} />
    <Button type="button" variant="outline" disabled={journal.isFetching} onClick={() => void journal.refetch()}>{t('match.reload')}</Button>
  </div>;
}

import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { Loading } from '../access/shared';
import type { Checkpoint } from './statement-balances';
import { movementJournal, saveDecision, type Decision, type Selection, type Work } from './statement-changes';
import { Confirmation, LinkEditor } from './statement-editor';
import { Journal } from './statement-journal';
import type { Entry } from './statement-matching';
import { Pick } from './statement-pick';

type Action = 'pick' | 'exclude' | 'reopen' | Selection;

export default function Detail({ work, done, close }: {
  work: Work; done: (saved?: Entry) => void; close: () => void;
}) {
  const { ctx, who, row } = work;
  const { t } = useI18n();
  const [action, choose] = useState<Action>();
  const [busy, sending] = useState(false);
  const [uncertain, failed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const history = useInfiniteQuery({
    queryKey: [...ctx.prefix, 'journal', who.subject, row.id, row.review_sha256],
    initialPageParam: undefined as Checkpoint | undefined, retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async ({ pageParam, signal }) => {
      await ctx.operator(signal, who);
      return movementJournal(work, signal, pageParam);
    },
    getNextPageParam: page => page.next,
  });
  async function send(decision: Decision) {
    if (pending.current || uncertain || !ctx.matchStatements || !history.isSuccess) return;
    const { signal } = pending.current = new AbortController();
    sending(true);
    try {
      const row = await saveDecision(work, decision, signal);
      if (!signal.aborted) done(row);
    } catch {
      if (!signal.aborted) { failed(true); sending(false); }
    }
  }
  if (history.isPending) return <Loading />;
  if (history.isError || uncertain) return <>
    <p role="alert" className="form-failure">{t(uncertain ? 'match.unknown' : 'match.stale')}</p>
    <Button type="button" variant="outline" onClick={() => done()}>{t('bank.refresh')}</Button>
  </>;
  const controls = { work, busy, save: (decision: Decision) => void send(decision), cancel: () => choose(undefined) };
  const writer = ctx.matchStatements;
  if (writer && action === 'pick') return <Pick work={work} cancel={controls.cancel} select={allocation => choose({ allocation })} />;
  if (writer && typeof action === 'object') return <LinkEditor {...controls} selected={action} />;
  if (writer && (action === 'exclude' || action === 'reopen')) return <Confirmation {...controls} action={action} />;
  return <div className="bank-detail">
    {writer && <>
      <p className="field-hint">{t('match.noMoney')}</p>
      <div className="flex flex-wrap gap-2">
        {(row.state === 'unmatched' || row.state === 'partial') &&
          <Button type="button" onClick={() => choose('pick')}>{t('match.pick')}</Button>}
        {row.state === 'unmatched' && <Button type="button" variant="outline" onClick={() => choose('exclude')}>{t('match.exclude')}</Button>}
        {row.state === 'excluded' && <Button type="button" onClick={() => choose('reopen')}>{t('match.reopen')}</Button>}
      </div>
    </>}
    <Journal entries={history.data.pages.flatMap(page => page.entries)}
      release={writer ? release => choose({ release }) : undefined}
      waiting={history.isFetching} older={history.hasNextPage ? () => void history.fetchNextPage() : undefined} />
    <Button variant="outline" type="button" onClick={close}>{t('cash.close')}</Button>
  </div>;
}

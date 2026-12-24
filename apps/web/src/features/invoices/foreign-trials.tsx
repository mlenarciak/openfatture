import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { SelectField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { type Commercial, type Operator, useReviewedWrite } from './commercial-workspace';
import { Attachment } from './download';
import type { Draft } from './foreign-model';
import { download, load, outcomes, simulate, type Outcome } from './foreign-simulation';
import { Failure, Pending } from './routes';

export function Trials({ workspace, owner, draft }: { workspace: Commercial; owner: Operator; draft: Draft }) {
  const { t } = useI18n();
  const { company, live, keys, rights } = workspace;
  const [choice, setChoice] = useState<{ attempt: number; outcome: Outcome }>();
  const [last, setLast] = useState<number>();
  const { run, busy, failure, clear } = useReviewedWrite();
  const cache = useQueryClient();
  const key = [...keys.foreign(company), 'simulations', owner, draft.id, draft.review_sha256];
  const available = !live && !draft.livemode && rights.foreign && company === draft.company;
  const state = useQuery({ queryKey: key, enabled: available, gcTime: 0, retry: false,
    refetchOnWindowFocus: false, refetchOnReconnect: false, queryFn: ({ signal }) => load(workspace, draft, signal),
  });
  if (!available) return null;
  if (state.isPending) return <Pending />;
  if (state.error) return <Failure error={state.error} retry={() => void state.refetch()} />;
  const history = state.data;
  const next = history.next_attempt;
  const locked = busy || state.isFetching;
  const active = choice && choice.attempt === next ? choice.outcome : undefined;
  async function submit(signal: AbortSignal) {
    if (!active || !next || !rights.recordForeign) return;
    const updated = await simulate(workspace, owner, draft, history, active, signal);
    if (signal.aborted) return;
    cache.setQueryData(key, updated);
    setChoice(undefined);
    setLast(next);
  }
  return <section className="trade-sheet foreign-trials">
    <div className="trade-tools">
      <h2>{t(rights.recordForeign ? 'foreignTrials.title' : 'foreignTrials.past')}</h2>
      <Button size="sm" type="button" variant="outline" disabled={locked} onClick={() => {
        setChoice(undefined); setLast(undefined); clear(); void state.refetch();
      }}>
        <RefreshCw size={15} aria-hidden="true" />{t('foreign.refresh')}
      </Button>
    </div>
    <p>{t('foreignTrials.lead')}</p>
    {rights.recordForeign && next !== null && <form className="trade-tools" onSubmit={event => {
      event.preventDefault();
      if (!locked && active) void run(submit);
    }}>
      <SelectField label={t('foreignTrials.pick')} name="outcome" value={active ?? ''} disabled={locked} onChange={event => {
        const outcome = event.target.value as Outcome;
        clear();
        setLast(undefined);
        setChoice(outcomes.includes(outcome) ? { attempt: next, outcome } : undefined);
      }}>
        <NativeSelectOption value="">{t('foreignTrials.select')}</NativeSelectOption>
        {outcomes.map(code => <NativeSelectOption key={code} value={code}>{t(`foreignTrials.outcome.${code}`)}</NativeSelectOption>)}
      </SelectField>
      <Button type="submit" disabled={!active || locked}>{t('foreignTrials.run', { number: next })}</Button>
    </form>}
    {next === null && <p>{t('foreignTrials.cap')}</p>}
    {failure && <div><Failure error={failure} /><p>{t('foreignTrials.hint')}</p></div>}
    {last && <p role="status">{t('foreignTrials.done', { number: last })}</p>}
    {history.data.length === 0 ? <p>{t('foreignTrials.noTests')}</p> : <ol aria-label={t('foreignTrials.past')}>
      {[...history.data].reverse().map(trial => <li key={trial.simulation_sha256}>
        <div>
          <strong>{t('foreignTrials.attempt', { number: trial.attempt })} · {t(`foreignTrials.outcome.${trial.outcome}`)}</strong>
          <span>{trial.test_number} · {trial.test_year}</span>
          <details>
            <summary>{t('foreign.sha')}</summary>
            <code>{trial.xml.sha256}</code>
          </details>
        </div>
        <Attachment label={t('foreignTrials.file')} description={t('foreignTrials.which', { number: trial.attempt })}
          failure="foreignTrials.failed" fetchFile={signal => download(workspace, owner, draft, trial, signal)} />
      </li>)}
    </ol>}
  </section>;
}

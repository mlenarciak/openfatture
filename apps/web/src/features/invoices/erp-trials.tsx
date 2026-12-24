import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { NativeSelectOption as Option } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import type { Commercial, Operator } from './commercial-workspace';
import { Attachment } from './download';
import { approvedTerms, downloadTrial, loadPage, outcomes, validReference, type Choice, type Selection, type Trial } from './erp-model';
import { AmountField, type Amount } from './money';
import { Pager, usePages } from './pagination';
import { Failure, Pending } from './routes';

export function TryERP({ selection, busy, onRun }: {
  selection: Selection; busy: boolean; onRun: (reference: string, outcome: Choice) => void;
}) {
  const { t, date } = useI18n();
  const { previous, review } = selection;
  const [outcome, setOutcome] = useState<Choice | ''>('');
  const [confirmed, setConfirmed] = useState(false);
  const [reference, setReference] = useState(previous?.client_reference_id ?? '');
  const [number, setNumber] = useState('');
  const [amount, setAmount] = useState<Amount>({ text: '' });
  const expected = approvedTerms(review, previous);
  if (!expected) return <p className="field-hint">{t('erpTrial.unsupported')}</p>;
  const match = number === expected.number && amount.value === expected.document_total;
  const ready = !!outcome && validReference(reference) && match;
  const bad = !!number && !!amount.text && !match;
  return <form className="grid min-w-0 gap-3 border-t pt-4" aria-labelledby="erp-confirm-heading"
    onSubmit={event => { event.preventDefault(); if (!busy && ready && confirmed) onRun(reference, outcome); }}>
    <h3 id="erp-confirm-heading">{t('erpTrial.title')}</h3>
    <p>{t(previous ? 'erpTrial.held' : 'erpTrial.info', { number: expected.number })}</p>
    <div className="erp-grid" inert={busy} onChange={() => setConfirmed(false)}>
      <TextField name="erp_reference" label={t('erpTrial.reference')} value={reference} hint={t('erpTrial.referenceHint')}
        readOnly={!!previous} maxLength={96} required autoComplete="off" onChange={event => setReference(event.target.value)}
        error={reference && !validReference(reference) ? t('erpTrial.badReference') : undefined} />
      <TextField name="erp_number" label={t('erpTrial.number')} value={number} maxLength={20} autoComplete="off"
        onChange={event => setNumber(event.target.value)} required />
      <AmountField name="erp_total" label={t('erpTrial.amount')} kind="price" amount={amount}
        onAmount={setAmount} required error={bad ? t('erpTrial.mismatch') : undefined} />
      <SelectField name="erp_outcome" label={t('foreignTrials.pick')} value={outcome} required
        onChange={event => setOutcome(outcomes.find(choice => choice === event.target.value) ?? '')}>
        <Option value="">{t('foreignTrials.select')}</Option>
        {outcomes.map(choice => <Option value={choice} key={choice}>{t(`foreignTrials.outcome.${choice}`)}</Option>)}
      </SelectField>
    </div>
    <CheckField checked={confirmed} disabled={busy || !ready} onChange={event => setConfirmed(event.target.checked)}>
      {t('erpTrial.confirm', { vat: expected.buyer_vat_number, date: date(expected.date, 'numeric') })}
    </CheckField>
    <Button className="justify-self-start" disabled={busy || !ready || !confirmed} type="submit">{t('erpTrial.run')}</Button>
  </form>;
}

export function Receipt({ workspace, owner, row, correct, busy }: {
  workspace: Commercial; owner: Operator; row: Trial; correct?: (row: Trial) => void; busy: boolean;
}) {
  const { t, date } = useI18n();
  return <article className="grid min-w-0 gap-2 border-t pt-3 [overflow-wrap:anywhere]">
    <strong>{row.number} · {t(`foreignTrials.outcome.${row.outcome}`)}</strong>
    <p>{t('erpTrial.attempt', { number: row.attempt, date: date(row.date, 'numeric') })} · {row.client_reference_id}</p>
    <details>
      <summary>{t('erpTrial.proof')}</summary>
      <dl className="grid gap-1">
        <dt>{t('erpTrial.identifier')}</dt><dd><code>{row.id}</code></dd>
        {row.corrects && <><dt>{t('erpTrial.previous')}</dt><dd><code>{row.corrects}</code></dd></>}
        <dt>{t('erpTrial.digest')}</dt><dd><code>{row.source_sha256}</code></dd>
        <dt>{t('files.digest')}</dt><dd><code>{row.review_sha256}</code></dd>
      </dl>
    </details>
    <div className="flex flex-wrap gap-2">
      <Attachment compact label={t('erpTrial.download')} fetchFile={signal => downloadTrial(workspace, owner, row, signal)}
        failure="erpTrial.fileError" />
      {correct && !workspace.live && workspace.rights.issue && row.outcome === 'NS' &&
        <Button type="button" className="justify-self-start" variant="outline" size="sm" disabled={busy}
          onClick={() => correct(row)}>{t('erpTrial.correct')}</Button>}
    </div>
  </article>;
}

export function TrialHistory({ workspace, correct, busy }: {
  workspace: Commercial; correct: (row: Trial) => void; busy: boolean;
}) {
  const { t } = useI18n();
  const { company, keys, live, rights } = workspace;
  const pages = usePages(company);
  // A correction is immutable and can appear on a newer page than its rejection.
  const [corrected, setCorrected] = useState<ReadonlySet<string>>(new Set());
  const key = [...keys.series(company), 'erp', pages.cursor ?? ''];
  const state = useQuery({ queryKey: key, enabled: !live && rights.compare, retry: false, gcTime: 0,
    refetchOnWindowFocus: false, refetchOnReconnect: false, queryFn: ({ signal }) => loadPage(workspace, signal, pages.cursor),
  });
  if (live || !rights.compare) return null;
  if (state.error) return <Failure error={state.error} retry={() => void state.refetch()} />;
  if (!state.data || state.isFetching) return <Pending />;
  const { page, owner } = state.data;
  const superseded = new Set(corrected);
  for (const row of page.data) if (row.corrects) superseded.add(row.corrects);
  function next(cursor: string) {
    setCorrected(superseded);
    pages.next(cursor);
  }
  return <div ref={pages.top} tabIndex={-1} className="grid min-w-0 gap-4">
    {!page.data.length && <p>{t('erpTrial.empty')}</p>}
    {page.data.map(row => <Receipt key={row.id} workspace={workspace} owner={owner} row={row}
      correct={superseded.has(row.id) ? undefined : correct} busy={busy} />)}
    <Pager pages={{ ...pages, next }} next={page.next_cursor} />
  </div>;
}

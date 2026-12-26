import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { todayInRome } from '@openfatture/domain/civil-date';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { useRights } from '../access/rights';
import { Loading, Problem, Time } from '../access/shared';
import { Choice, Compose, Content, Observation } from './activity-forms';
import { useActivity, type ActivityData } from './activity-data';
import { changed, chronology, type Entry, type Kind, type Message } from './activity-model';
import { transmittedFile } from './received-file';
import { euro } from './money';
import type { Invoice, Transmission } from './model';

function Correspondence({ row, state }: { row: Message; state: ActivityData }) {
  const { t } = useI18n();
  const download = state.canWrite && state.live && row.actor.type === 'user' && row.actor.id === state.who?.subject &&
    row.status === 'prepared' && row.day === todayInRome();
  return <div className="activity-message">
    <strong>{t(`activity.kinds.${row.kind}`)} · {t('activity.created')}</strong>
    <p>{t('activity.current')} · {t(`activity.state.${row.status}`)}</p>
    <details>
      <summary>{t('activity.read')}</summary>
      <Content content={row.content} />
      <p>{t('preservation.who')} · <code>{row.actor.id}</code></p>
      <code>{row.id}</code>
    </details>
    {download && <div>
      <p className="field-hint">{t('activity.beforeSend')}</p>
      <Button type="button" disabled={state.busy} variant="outline" onClick={() => void state.run({ type: 'draft', row })}>
        {t('activity.getDraft')}
      </Button>
    </div>}
    {state.canWrite && <Observation key={row.version} row={row} state={state} />}
  </div>;
}

function EventDetail({ entry, state }: { entry: Entry; state: ActivityData }) {
  const { t, date, locale } = useI18n();
  const { message, payment, observation, attempt, step } = entry;
  if (message && observation) return <>
    <strong>{t(`activity.kinds.${message.kind}`)} · {t(`activity.state.${observation.status}`)}</strong>
    <details>
      <summary>{t('activity.observed')} · {date(observation.observed_on, 'long')}</summary>
      <p>{t('preservation.who')} · <code>{observation.actor.id}</code></p>
      <code>{message.id}</code>
      {observation.evidence_sha256 && <p>{t('activity.proof')} · <code>{observation.evidence_sha256}</code></p>}
    </details>
  </>;
  if (message) return <Correspondence state={state} row={message} />;
  if (payment) return <>
    <strong>{t(payment.action === 'record' ? 'activity.payment' : 'activity.reversal')} · {euro(payment.amount, locale)}</strong>
    <p>{date(payment.date, 'long')} · <code>{payment.reference}</code></p>
  </>;
  if (!attempt) return <strong>{t('invoices.timeline.finalized')}</strong>;
  return <>
    <strong>{t(`proof.${step as 'queued' | 'dispatch' | 'accepted' | 'ack' | 'outcome'}`)} · {t('exceptions.attempt', { number: attempt.number })}</strong>
    {step === 'outcome' && <p>{t(`invoices.attempts.state.${attempt.state}`)} · {attempt.notifications[0]?.type}</p>}
    {(step === 'outcome' || (step === 'queued' && !attempt.evidence?.outcome_observed_at)) && transmittedFile(attempt) &&
      <Button type="button" size="sm" variant="link" onClick={() => document.getElementById('transmission-' + attempt.number)?.focus()}>
        {t('activity.files')}
      </Button>}
  </>;
}

function Controls({ state }: { state: ActivityData }) {
  const { t } = useI18n();
  return <div className="flex flex-wrap gap-2">
    {state.query.hasNextPage && <Button type="button" variant="outline" disabled={state.busy || state.query.isFetching}
      onClick={() => void state.query.fetchNextPage()}>{t('activity.more')}</Button>}
    <Button type="button" variant="outline" disabled={state.busy || state.query.isFetching}
      onClick={() => { state.reset(); void state.query.refetch(); }}>{t('access.refresh')}</Button>
  </div>;
}

export default function Activity({ company, invoice, attempts }: { company: string; invoice: Invoice; attempts?: Transmission[] }) {
  const { t } = useI18n();
  const state = useActivity(company, invoice.id, invoice.type === 'credit_note');
  const { query, rows } = state;
  if (query.isPending) return <Loading />;
  if (!rows || query.error) return <Problem error={query.error ?? changed()} retry={() => void query.refetch()} />;
  const entries = chronology(invoice, attempts ?? [], rows.messages, rows.payments);
  return <div aria-busy={state.busy || query.isFetching} className="activity-content">
    <p>{t(state.live ? 'activity.live' : 'activity.test')}</p>
    {state.canWrite && <Compose state={state} />}
    {state.error !== undefined && <Problem error={state.error} />}
    {state.feedback && <p role="status">{t(`activity.feedback.${state.feedback}`)}</p>}
    <h3>{t('activity.history')}</h3>
    <p className="field-hint">{t('activity.separate')}</p>
    {!attempts && <p>{t('activity.missing')}</p>}
    {query.hasNextPage && <p>{t('activity.partial')}</p>}
    <ol className="activity-feed">{entries.map(entry => <li key={entry.key} data-step={entry.step}>
      <Time value={entry.at} />
      <EventDetail state={state} entry={entry} />
    </li>)}</ol>
    <Controls state={state} />
  </div>;
}

export function TestMail({ company }: { company: string }) {
  const { t } = useI18n();
  const { collections } = useRights();
  const [kind, setKind] = useState<Kind>('courtesy');
  const state = useActivity(company, undefined, false, kind);
  const { rows, query } = state;
  if (state.live) return null;
  return <section className="invoice-fold activity-fold activity-content" aria-busy={query.isFetching}>
    <h2>{t('activity.mailbox')}</h2>
    <p>{t('activity.test')}</p>
    {collections && <Choice value={kind} update={setKind} />}
    {query.isPending ? <Loading /> : !rows || query.error ? <Problem error={query.error ?? changed()} retry={() => void query.refetch()} /> :
      rows.messages.length === 0 ? <p>{t('activity.empty')}</p> : <ol className="activity-feed">
        {rows.messages.map(row => <li key={row.id} data-step="message">
          <Time value={row.created} />
          <Correspondence row={row} state={state} />
          <Link to="/fatture/$id" params={{ id: row.invoice }} state={{ workspaceCompany: company }}>{t('activity.open', { number: row.number })}</Link>
        </li>)}
      </ol>}
    <Controls state={state} />
  </section>;
}

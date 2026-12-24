import { Link } from '@tanstack/react-router';
import { ArrowUpRight, Check, Pause, SkipForward } from 'lucide-react';
import { useI18n } from '@/i18n';
import { DocumentView } from './preview';
import type { Proposal, Schedule, Scope } from './recurrence-model';

export const salePath = (live: boolean) => live ? '/reale/fatture/$id' : '/fatture/$id';
export const planPath = (live: boolean) => live ? '/reale/fatture/ricorrenti/$id' : '/fatture/ricorrenti/$id';

export function Calendar({ row, workspace }: { row: Schedule | Proposal; workspace: Scope }) {
  const { t, date } = useI18n();
  const schedule = row.object === 'recurring_invoice' ? row : undefined;
  const outcomes = new Map(schedule?.history.map(entry => [entry.cycle, entry]));
  return <section className="trade-sheet recurring-calendar">
    <h2>{t('recurring.details')}</h2>
    <p className="field-hint">{t('recurring.dates')}</p>
    <ol aria-label={t('recurring.details')}>
      {row.calendar.map(slot => {
        const { cycle } = slot;
        const done = outcomes.get(cycle);
        const current = schedule?.next?.cycle === cycle;
        const missed = !slot.draft_on || done?.outcome === 'skipped';
        const closed = schedule?.status === 'cancelled';
        const label = done?.invoice ? undefined : missed ? 'skipped' : closed ? 'stopped' : current ? 'next' : 'scheduled';
        return <li key={cycle} aria-current={current ? 'step' : undefined}>
          <div className="cycle-number">{done?.invoice ? <Check aria-hidden="true" size={16} /> : missed ? <SkipForward aria-hidden="true" size={15} />
            : current && schedule?.status === 'paused' ? <Pause aria-hidden="true" size={14} /> : null}<span>{cycle}</span></div>
          <div>
            <strong>{slot.draft_on ? date(slot.draft_on, 'long') : date(slot.month, 'monthYear')}</strong>
            {slot.adjustment !== 'none' && <small>{t(`recurring.adjustment.${slot.adjustment}`)}</small>}
            {slot.due_date && !missed && (!closed || done) && <small>{t('recurring.payment', { date: date(slot.due_date, 'numeric') })}</small>}
          </div>
          <div className="cycle-result">
            {label ? <span>{t(`recurring.${label}`)}</span> : <Link to={salePath(workspace.live)} params={{ id: done!.invoice! }} state={{ workspaceCompany: workspace.company }}>
              {t('recurring.open', { cycle })}<ArrowUpRight size={14} aria-hidden="true" />
            </Link>}
            {done?.actor.type === 'system' && <small>{t('recurring.automatic')}</small>}
            {done && <details><summary>{t('recurring.key')}</summary><code>{done.occurrence_key}</code></details>}
          </div>
        </li>;
      })}
    </ol>
    {schedule && schedule.history.some(item => item.invoice) && <p className="field-hint">{t('recurring.trail')}</p>}
  </section>;
}

export function Template({ row }: { row: Schedule | Proposal }) {
  const { t } = useI18n();
  return <section className="trade-sheet">
    <h2>{t('recurring.template')}</h2>
    <p>{t('recurring.templateHint')}</p>
    <DocumentView document={row.template} />
    <details>
      <summary>{t('recurring.proof')}</summary>
      {row.object === 'recurring_invoice' && <p>{t('recurring.revision', { version: row.version })}</p>}
      <code>{row.review_sha256}</code>
    </details>
  </section>;
}

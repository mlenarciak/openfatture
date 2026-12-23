import { useEffect, useRef, useState } from 'react';
import { TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { LocalizedError, useI18n } from '@/i18n';
import { saveBlob } from '@/lib/download';
import { Loading, Problem, Time } from '../access/shared';
import { review, reviewer, type Filter } from './usage-review-model';

type Completed = Awaited<ReturnType<typeof review>>;

export default function UsageReview({ filter }: { filter: Filter }) {
  const { t, date } = useI18n();
  const [checked, set] = useState<Completed>();
  const [progress, update] = useState<{ read: number; total: number }>();
  const [failure, fail] = useState<unknown>();
  const [busy, working] = useState(false);
  const [target, choose] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const summary = checked?.report.summary;
  const counts = summary?.totals;
  const threshold = /^[1-9]\d{0,7}$/.test(target) ? Number(target) : 0;
  async function run(download?: Completed) {
    if (controller.current) return;
    const { signal } = controller.current = new AbortController();
    working(true); update(undefined); fail(undefined);
    try {
      if (download) {
        if (download.actor !== await reviewer(filter, signal)) throw new LocalizedError('meter.changed');
        if (signal.aborted) return;
        const { period, livemode, records_sha256 } = download.report.summary;
        saveBlob(new Blob([JSON.stringify(download.report)], { type: 'application/json' }),
          `openfatture-${livemode ? 'live' : 'test'}-usage-${period}-${records_sha256.slice(0, 12)}.json`);
      } else {
        set(undefined);
        const result = await review(filter, signal, (read, total) => { if (!signal.aborted) update({ read, total }); });
        if (!signal.aborted) set(result);
      }
    } catch (error) {
      if (!signal.aborted) { set(undefined); fail(error); }
    } finally { controller.current = null; if (!signal.aborted) working(false); }
  }
  return <div className="dev-month grid gap-3 min-w-0" aria-busy={busy}>
    <Button variant="outline" type="button" disabled={busy} onClick={() => void run()}>{t('meter.review')}</Button>
    {busy && (!progress ? <Loading /> : <p role="status">{t('meter.progress', progress)}</p>)}
    {failure !== undefined && <Problem error={failure} />}
    {checked && counts && summary && <section className="grid gap-3 min-w-0" aria-label={t('meter.title')}>
      <div><strong>{t('meter.title')} · {summary.period}</strong><p><Time value={summary.observed_at} /></p></div>
      <dl className="grid gap-1">
        {(['records', 'units', 'outbound_queued', 'inbound_received', 'via_installation', 'direct'] as const).map(field =>
          <div className="dev-row" key={field}><dt>{t(`meter.${field}`)}</dt><dd>{counts[field]}</dd></div>)}
      </dl>
      <p className="field-hint">{t(filter.livemode ? 'meter.live' : 'meter.test')}</p>
      <details>
        <summary>{t('meter.days')}</summary>
        {summary.days.length === 0 && <p>{t('meter.none')}</p>}
        {summary.days.map(day => <div key={day.date} className="dev-key">
          <strong>{date(day.date, 'long')}</strong>
          <p>{t('meter.split', { sent: day.outbound_queued, received: day.inbound_received, units: day.units })}</p>
        </div>)}
      </details>
      <details>
        <summary>{t('meter.limit')}</summary>
        <TextField type="text" inputMode="numeric" maxLength={8} label={t('meter.target')}
          value={target} onChange={event => choose(event.target.value)} error={target && !threshold ? t('meter.invalid') : undefined} />
        {threshold > 0 && <p role="status">{counts.units === threshold ? t('meter.reached') :
          t(counts.units < threshold ? 'meter.left' : 'meter.over', { units: Math.abs(threshold - counts.units) })}</p>}
        <p className="field-hint">{t('meter.hint')}</p>
      </details>
      <details>
        <summary>{t('meter.digest')}</summary><code className="break-all">{summary.records_sha256}</code>
      </details>
      <p className="field-hint">{t('meter.privacy')}</p>
      <Button type="button" disabled={busy} onClick={() => void run(checked)}>{t('meter.save')}</Button>
    </section>}
  </div>;
}

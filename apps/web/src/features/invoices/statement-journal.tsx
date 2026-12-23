import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { INTL_LOCALE, ROME_TIME_ZONE, useI18n } from '@/i18n';
import { euro } from './money';
import { linkKey } from './statement-balances';
import type { Candidate, Entry } from './statement-matching';

export function CashFacts({ header }: { header: Candidate }) {
  const { t, date, locale } = useI18n();
  const p = header.payment;
  return <div className="bank-facts">
    <strong>{t(`cash.${p.side}`)} · {date(p.date, 'long')}</strong>
    <div>{t(`cash.methods.${p.method === 'other' ? 'different' : p.method}`)} · <bdi>{p.reference}</bdi></div>
    {p.action === 'reverse' && p.reason && <p>{t('cash.reversal')} · {t(`cash.why.${p.reason}`)}</p>}
    {p.reversed_by && <p>{t('cash.reversed')}</p>}
    <dl className="cash-sums">
      <div><dt>{t(`bank.direction.${header.direction}`)}</dt><dd>{euro(p.amount, locale)}</dd></div>
      <div><dt>{t('bank.matched')}</dt><dd>{euro(header.matched, locale)}</dd></div>
      {header.eligible && <div><dt>{t('bank.remaining')}</dt><dd>{euro(header.remaining, locale)}</dd></div>}
    </dl>
    {!header.eligible && <p>{t('match.cancelled')}</p>}
  </div>;
}

export function Journal({ entries, older, waiting, release, source }: {
  entries: Entry[]; older?: () => void; waiting: boolean; release?: (row: Entry) => void; source?: (row: Entry) => ReactNode;
}) {
  const { t, locale } = useI18n();
  const stamp = new Intl.DateTimeFormat(INTL_LOCALE[locale], { dateStyle: 'medium', timeStyle: 'short', timeZone: ROME_TIME_ZONE });
  const undone = new Set(entries.filter(row => row.request.action === 'release').map(row => linkKey(row, row.request.releases)));
  return <section className="bank-journal" aria-label={t('match.history')}>
    <strong>{t('match.history')}</strong>
    {entries.length === 0 && <p className="field-hint">{t('match.none')}</p>}
    {entries.map(row => {
      const r = row.request;
      const linked = r.action === 'allocate' && !undone.has(linkKey(row));
      return <div key={row.record_sha256} className="bank-note">
        <div className="bank-heading">
          <strong>{t(`match.action.${r.action}`)} · {t('match.version', { version: row.version })}</strong>
          {row.amount && <strong>{euro(row.amount, locale)}</strong>}
        </div>
        {r.reason && <div>{t(`match.reason.${r.reason}`)} {r.releases && <>· {t('match.forVersion', { version: r.releases })}</>}</div>}
        {r.action === 'allocate' && !linked && <span className="bank-state">{t('match.released')}</span>}
        <div className="field-hint"><time dateTime={row.created}>{stamp.format(new Date(row.created))}</time> · <bdi>{row.actor.id}</bdi></div>
        <details className="bank-origin"><summary>{t('match.evidence')}</summary>
          <dl>
            <dt>{t('bank.identifier')}</dt><dd><code>{row.movement}</code></dd>
            {r.payment && <>
              <dt>{t('match.payment')}</dt><dd><code>{r.payment}</code></dd>
              <dt>{t('match.document')}</dt><dd><code>{row.document}</code></dd>
              <dt>{t('match.afterCash')}</dt><dd>{euro(row.payment_matched_after!, locale)}</dd>
            </>}
            <dt>{t('match.after')}</dt><dd>{euro(row.matched_after, locale)}</dd>
            <dt>{t('match.digest')}</dt><dd><code>{row.record_sha256}</code></dd>
          </dl>
        </details>
        {source?.(row)}
        {linked && release && <Button variant="outline" type="button" onClick={() => release(row)}>{t('match.release')}</Button>}
      </div>;
    })}
    {older && <Button type="button" variant="outline" disabled={waiting} onClick={older}>{t('match.older')}</Button>}
  </section>;
}

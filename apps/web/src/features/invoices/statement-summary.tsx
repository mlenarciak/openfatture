import { INTL_LOCALE, ROME_TIME_ZONE, useI18n } from '@/i18n';
import { euro } from './money';
import type { Movement } from './statement-model';

export function MovementSummary({ row }: { row: Movement }) {
  const { t, locale } = useI18n();
  const stamp = new Intl.DateTimeFormat(INTL_LOCALE[locale], { dateStyle: 'medium', timeStyle: 'short', timeZone: ROME_TIME_ZONE });
  return <div className="bank-summary">
    <div className="bank-heading">
      <span>{row.account} · <time dateTime={row.date}>{row.date}</time></span>
      <span className="bank-state">{t(`bank.state.${row.state}`)}</span>
    </div>
    <dl className="cash-sums">
      <div><dt>{t(`bank.direction.${row.direction}`)}</dt><dd>{euro(row.amount, locale)}</dd></div>
      <div><dt>{t('bank.matched')}</dt><dd>{euro(row.matched, locale)}</dd></div>
      <div><dt>{t('bank.remaining')}</dt><dd>{euro(row.remaining, locale)}</dd></div>
    </dl>
    <details className="bank-origin"><summary>{t('bank.identify')} · <code>{row.reference_sha256.slice(0, 12)}</code></summary>
      <dl>
        <dt>{t('bank.identifier')}</dt><dd><code>{row.id}</code></dd>
        <dt>{t('bank.reference')}</dt><dd><code>{row.reference_sha256}</code></dd>
        <dt>{t('bank.evidence')}</dt><dd><code>{row.evidence_sha256}</code></dd>
        <dt>{t('bank.by')}</dt><dd><bdi>{row.actor.id}</bdi> · <time dateTime={row.created}>{stamp.format(new Date(row.created))}</time></dd>
      </dl>
    </details>
  </div>;
}

import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { euro } from './money';
import { differences, type Month, type Supplement } from './statement-close-model';

type Side = Supplement['totals']['debit'];

function Flow({ side }: { side: Side }) {
  const { t, locale } = useI18n();
  const money = (s: string) => euro(s, locale);
  if (side.movements.count === 0 && side.payments.count === 0 &&
      side.previous_movement_remaining === '0.00' && side.previous_payment_remaining === '0.00') return <p>{t('bankClose.noRows')}</p>;
  return <div className="period-columns">
    {(['movements', 'payments'] as const).map(kind => {
      const row = side[kind];
      return <div key={kind} className="period-book">
        <strong>{t(`bankClose.${kind}`)} · {row.count}</strong>
        <dl>
          <div><dt>{t('bankClose.total')}</dt><dd>{money(row.amount)}</dd></div>
          <div><dt>{t('bank.matched')}</dt><dd>{money(row.matched)}</dd></div>
          <div><dt>{t(kind === 'movements' ? 'bankClose.excluded' : 'bankClose.cancelled')} · {row.set_aside_count}</dt>
            <dd>{money(row.set_aside)}</dd></div>
          <div><dt>{t('bank.state.unmatched')}</dt><dd>{row.unmatched_count}</dd></div>
          <div><dt>{t('bank.state.partial')}</dt><dd>{row.partial_count}</dd></div>
          <div><dt>{t('bankClose.remaining')}</dt><dd>{money(row.remaining)}</dd></div>
          <div><dt>{t('bankClose.previous')}</dt>
            <dd>{money(kind === 'movements' ? side.previous_movement_remaining : side.previous_payment_remaining)}</dd></div>
        </dl>
      </div>;
    })}
    <div className="period-book">
      <strong>{t('bankClose.links')}</strong>
      <dl>
        <div><dt>{t('bankClose.within')}</dt><dd>{money(side.within_month)}</dd></div>
        <div><dt>{t('bankClose.outsideCash')}</dt><dd>{money(side.other_payments)}</dd></div>
        <div><dt>{t('bankClose.outsideBank')}</dt><dd>{money(side.other_movements)}</dd></div>
      </dl>
    </div>
  </div>;
}

export default function CloseTotals({ month, file }: { month: Month; file: Supplement }) {
  const { t, locale, date } = useI18n();
  const [limit, setLimit] = useState(8);
  const rows = useMemo(() => differences(month, file), [month, file]);
  return <>
    {(['credit', 'debit'] as const).map(direction => <div key={direction} className="grid gap-3 min-w-0">
      <strong className="text-lg">{t(`bank.direction.${direction}`)} · {file.period}</strong>
      <Flow side={file.totals[direction]} />
    </div>)}
    {file.totals.later_movements + file.totals.later_payments > 0 &&
      <p>{t('bankClose.later', { movements: file.totals.later_movements, payments: file.totals.later_payments })}</p>}
    <details className="bank-differences">
      <summary>{t('bankClose.items', { date: date(file.through, 'long') })} · {rows.length}</summary>
      {rows.slice(0, limit).map(row => {
        const excluded = row.state === 'cancelled' || row.state === 'excluded';
        return <div key={row.id} className="cash-entry">
          <div>
            <strong>{t(`bankClose.${row.source}`)} · {row.label}</strong>
            <p>{date(row.date, 'long')} · {t(`bank.direction.${row.direction}`)} · {euro(row.amount, locale)}</p>
            <p>{row.state === 'cancelled' ? t('bankClose.cancelled') : t(`bank.state.${row.state}`)}</p>
            <code>{row.id}</code>
          </div>
          {!excluded && <strong>{t('bank.remaining')} · {euro(row.remaining, locale)}</strong>}
        </div>;
      })}
      {rows.length > limit && <Button variant="outline" type="button" onClick={() => setLimit(n => n + 20)}>{t('periods.more')}</Button>}
    </details>
  </>;
}

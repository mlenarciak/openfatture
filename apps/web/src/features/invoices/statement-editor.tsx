import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { parseLocalizedDecimal } from '@openfatture/domain/money';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { Loading } from '../access/shared';
import { euro, formatAmount } from './money';
import { type Decision, type Link, type Selection, type Work, reviewPayment } from './statement-changes';
import { CashFacts } from './statement-journal';
import { decimal, units, type Adjustment } from './statement-matching';

type Controls = { work: Work; busy: boolean; cancel: () => void; save: (decision: Decision) => void };
type Reason = NonNullable<Adjustment['reason']>;
const reasons: Record<'exclude' | 'release', Reason[]> = {
  exclude: ['outside_books', 'duplicate', 'bad_import'], release: ['wrong_payment', 'duplicate', 'correction'],
};

export function Confirmation({ work: { ctx, row }, action, link, busy, cancel, save }: Controls & {
  action: Adjustment['action']; link?: Link;
}) {
  const { t, date, locale } = useI18n();
  const [checked, check] = useState(false);
  const [reason, explain] = useState<Reason | ''>(action === 'reopen' ? 'review' : '');
  const [value, edit] = useState('');
  const parsed = parseLocalizedDecimal(value, 'amount', locale);
  const amount = action === 'allocate' && link && parsed.ok && !parsed.value.startsWith('-') && units(parsed.value) > 0n && units(parsed.value) <= units(link.ceiling)
    ? parsed.value : undefined;
  const ready = !busy && checked && (action === 'allocate' ? !!amount : !!reason);
  const delta = amount ? units(amount) : link?.release ? -units(link.release.amount!) : 0n;
  const options = action === 'exclude' || action === 'release' ? reasons[action] : undefined;
  function submit() {
    if (!ready) return;
    const input: Adjustment = { action, version: row.version, review_sha256: row.review_sha256 };
    if (link) {
      input.payment = link.header.payment.id;
      input.payment_review_sha256 = link.header.review_sha256;
      if (link.release) input.releases = link.release.version;
    }
    if (amount) input.amount = amount;
    if (reason) input.reason = reason;
    save({ input, link });
  }
  return <form className="bank-confirm" onSubmit={event => { event.preventDefault(); submit(); }}>
    <fieldset className="grid gap-3 min-w-0" disabled={busy}>
      <strong>{t(`match.submit.${action}`)} · {t(ctx.live ? 'match.live' : 'match.test')}</strong>
      <p>{row.account} · {date(row.date, 'long')} · {t(`bank.direction.${row.direction}`)} · {euro(row.amount, locale)}</p>
      {link && <>
        <CashFacts header={link.header} />
        <p><bdi>{link.item.counterparty}</bdi> · {t('cash.source', { number: link.item.number })} · {date(link.item.date, 'long')}</p>
        <details className="bank-origin"><summary>{t('match.ids')}</summary>
          <code>{link.header.payment.id}</code><br /><code>{link.item.id}</code>
        </details>
        {link.release ? <p>{t('match.releaseFull', { amount: euro(link.release.amount!, locale), version: link.release.version })}</p> :
          <TextField label={t('match.amount')} name="match-value" required inputMode="decimal" autoComplete="off" value={value}
            error={value && !amount ? t('match.amountError') : undefined}
            hint={t('match.maximum', { amount: euro(link.ceiling, locale) })}
            onChange={event => { check(false); edit(event.target.value); }} />}
        {!link.release && <Button type="button" variant="outline" onClick={() => {
          check(false); edit(formatAmount(link.ceiling, locale, 'price'));
        }}>{t('match.full', { amount: euro(link.ceiling, locale) })}</Button>}
        {!!delta && <dl className="cash-sums">
          <div><dt>{t('match.left')}</dt><dd>{euro(decimal(units(row.remaining) - delta), locale)}</dd></div>
          <div><dt>{t('match.leftCash')}</dt><dd>{euro(decimal(units(link.header.remaining) - delta), locale)}</dd></div>
        </dl>}
      </>}
      {options && <SelectField required label={t('match.explain')} value={reason}
        onChange={event => { check(false); explain(event.target.value as Reason); }}>
        <option value="">{t('purchases.choose')}</option>
        {options.map(why => <option key={why} value={why}>{t(`match.reason.${why}`)}</option>)}
      </SelectField>}
      <CheckField checked={checked} disabled={action === 'allocate' ? !amount : !reason} onChange={event => check(event.target.checked)}>
        {t(link ? 'match.confirm' : 'match.confirmState')}
      </CheckField>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!ready}>{t(`match.submit.${action}`)}</Button>
        <Button type="button" variant="outline" onClick={cancel}>{t('cash.cancel')}</Button>
      </div>
    </fieldset>
  </form>;
}

export function LinkEditor({ selected, ...controls }: Controls & { selected: Selection }) {
  const { t } = useI18n();
  const { work, cancel } = controls;
  const { row, ctx, who } = work;
  const id = 'allocation' in selected ? selected.allocation.review_sha256 : selected.release.record_sha256;
  const link = useQuery({
    queryKey: [...ctx.prefix, 'check', who.subject, row.review_sha256, id],
    gcTime: 0, staleTime: Infinity, retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      await ctx.operator(signal, who);
      return reviewPayment(work, selected, signal);
    },
  });
  if (link.isPending) return <Loading />;
  if (link.isError) return <>
    <p role="alert">{t('match.stale')}</p>
    <Button type="button" variant="outline" onClick={cancel}>{t('cash.cancel')}</Button>
  </>;
  return <Confirmation key={link.data.header.review_sha256 + link.data.item.balance_token}
    {...controls} action={link.data.release ? 'release' : 'allocate'} link={link.data} />;
}

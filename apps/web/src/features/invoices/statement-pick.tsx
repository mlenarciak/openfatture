import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { unwrap } from '@/api/v1-client';
import { SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { Loading } from '../access/shared';
import { Pager, usePages } from './pagination';
import type { Work } from './statement-changes';
import { CashFacts } from './statement-journal';
import { inspectCandidates, type Candidate, type Options } from './statement-matching';

export function Pick({ work: { ctx, row, who }, select, cancel }: {
  work: Work; select: (header: Candidate) => void; cancel: () => void;
}) {
  const { t } = useI18n();
  const [period, month] = useState('');
  const [side, setSide] = useState<Options['side']>();
  const valid = !period || /^2\d{3}-(0[1-9]|1[0-2])$/.test(period);
  const filters = { direction: row.direction, period: period || undefined, side };
  const pages = usePages(JSON.stringify(filters));
  const query = { ...filters, limit: 10, state: 'available' as const, cursor: pages.cursor };
  const result = useQuery({
    queryKey: [...ctx.prefix, 'available', who.subject, row.review_sha256, query],
    retry: false, gcTime: 0, refetchOnWindowFocus: false, enabled: valid,
    queryFn: async ({ signal }) => {
      await ctx.operator(signal, who);
      const response = await unwrap(ctx.api.GET('/v1/payment_reconciliations', { params: { query }, signal }));
      return inspectCandidates(response, ctx, filters, pages.cursor);
    },
  });
  return <section className="bank-pick" aria-label={t('match.pick')}>
    <strong>{t('match.pick')} · {t(`bank.direction.${row.direction}`)}</strong>
    <p className="field-hint">{t('match.pickHint')}</p>
    <div className="bank-inputs">
      <TextField name="payment-month" type="month" label={t('match.month')} min="2000-01" max="2999-12" value={period}
        error={!valid ? t('match.invalidMonth') : undefined} onChange={event => month(event.target.value)} />
      <SelectField label={t('match.side')} value={side ?? ''} onChange={event => setSide(event.target.value as Options['side'] || undefined)}>
        <option value="">{t('bank.all')}</option>
        <option value="receivable">{t('cash.receivable')}</option>
        <option value="payable">{t('cash.payable')}</option>
      </SelectField>
    </div>
    {valid && <div ref={pages.top} tabIndex={-1} aria-busy={result.isFetching} className="bank-rows">
      {result.isPending ? <Loading /> : result.isError ? <p role="alert">{t('bank.changed')}</p> : <>
        {!result.data.data.length && <p>{t(result.data.has_more ? 'bank.next' : 'match.noPayments')}</p>}
        {result.data.data.map(header => <div className="bank-choice" key={header.payment.id}>
          <CashFacts header={header} />
          <Button type="button" disabled={result.isFetching} onClick={() => select(header)}>{t('match.inspect')}</Button>
        </div>)}
        <Pager pages={pages} next={result.data.next_cursor} />
      </>}
    </div>}
    <Button type="button" variant="outline" onClick={cancel}>{t('cash.cancel')}</Button>
  </section>;
}

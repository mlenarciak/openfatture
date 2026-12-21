import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Calculator, LoaderCircle } from 'lucide-react';
import { parseLocalizedDecimal } from '@openfatture/domain/money';
import type { components } from '@/api/v1-schema';
import { useBilling } from './billing';
import { unwrap, V1ProblemError } from '@/api/v1-client';
import { TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { errorMessage, useI18n } from '@/i18n';
import { euro, formatAmount } from './money';

type Props = { company: string; body: components['schemas']['InvoiceCreateRequest']; apply: (price: string) => void };

/** A dry run of the same draft. No rounding of the agreed total, no changes until the user applies the price. */
export function CalculatePrice({ company, body, apply }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button type="button" size="sm" variant="ghost">
      <Calculator data-icon="inline-start" aria-hidden="true" />{t('calculator.title')}
    </Button></DialogTrigger>
    <DialogContent className="catalogue-dialog">
      <DialogHeader>
        <DialogTitle>{t('calculator.title')}</DialogTitle>
        <DialogDescription>{t('calculator.lead')}</DialogDescription>
      </DialogHeader>
      {open && <Calculation company={company} body={body} apply={value => { apply(value); setOpen(false); }} />}
    </DialogContent>
  </Dialog>;
}

function Calculation({ company, body, apply }: Props) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const [text, setText] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const target = parseLocalizedDecimal(text, 'amount', locale);
  const total = target.ok && !target.value.startsWith('-') && target.value !== '0.00' ? target.value : undefined;
  const { api, check } = useBilling(company);
  const solve = useMutation({
    mutationFn: async (target_total: string) => check(await unwrap(api.POST('/v1/invoices/preview', {
      // The input schema needs a price even though the solver replaces it.
      body: { ...body, target_total, lines: [{ ...body.lines[0]!, unit_price: '0.00' }] },
    }))),
  });
  const result = solve.data;
  const price = result?.target_total?.unit_price;
  const detail = solve.error instanceof V1ProblemError ? solve.error.problem.errors?.[0]?.detail : undefined;
  return <form className="grid gap-4" noValidate onSubmit={event => {
    event.preventDefault();
    setSubmitted(true);
    if (!total || solve.isPending || price) return;
    setText(formatAmount(total, locale, 'price'));
    solve.mutate(total);
  }}>
    <TextField name="target" label={t('calculator.total')} inputMode="decimal" autoComplete="off" required
      value={text} readOnly={solve.isPending} error={submitted && !total ? t('calculator.invalid') : undefined}
      onChange={event => { setText(event.target.value); setSubmitted(false); solve.reset(); }} />
    {solve.error && <p role="alert" className="form-failure">{detail ?? errorMessage(solve.error, i18n)}</p>}
    <div role="status" aria-live="polite">
      {solve.isPending ? t('invoices.preview.loading') : price && result && <dl className="document-totals">
        <dt>{t('invoices.editor.line.price')}</dt><dd className="money"><strong>{formatAmount(price, locale, 'price')}</strong></dd>
        <dt>{t('invoices.totals.lines')}</dt><dd className="money">{euro(result.totals.lines, locale)}</dd>
        <dt>{t('invoices.totals.socialSecurity')}</dt><dd className="money">{euro(result.totals.social_security, locale)}</dd>
        <dt>{t('invoices.totals.stampRecharge')}</dt><dd className="money">{euro(result.totals.stamp_duty_recharge, locale)}</dd>
        <dt>{t('invoices.totals.document')}</dt><dd className="money"><strong>{euro(result.totals.document_total, locale)}</strong></dd>
      </dl>}
    </div>
    <div className="flex flex-wrap justify-end gap-2">
      <DialogClose asChild><Button variant="outline" type="button">{t('common.cancel')}</Button></DialogClose>
      {price ? <Button type="button" onClick={() => apply(price)}>{t('calculator.apply')}</Button> :
        <Button type="submit" disabled={solve.isPending}>{solve.isPending && <LoaderCircle aria-hidden="true" className="spin" />}{t('calculator.calculate')}</Button>}
    </div>
  </form>;
}

import { useState } from 'react';
import { todayInRome } from '@openfatture/domain/civil-date';
import { decimalToUnits, parseLocalizedDecimal } from '@openfatture/domain/money';
import type { components } from '@/api/v1-schema';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { euro, formatAmount } from './money';

type Posting = components['schemas']['PaymentRequest'];
export type Hold = components['schemas']['CollectionHoldRequest'];
export type Change = Posting | Hold;
export type Payment = components['schemas']['Payment'];
export type Item = components['schemas']['OpenItem'];
export type Intent = 'record' | 'hold' | 'resume' | Payment;
const methods: Payment['method'][] = ['transfer', 'card', 'cash', 'direct_debit', 'other'];
const pauses: NonNullable<Hold['reason']>[] = ['dispute', 'missing_evidence', 'agreed_pause', 'review'];
const reasons: NonNullable<Payment['reason']>[] = ['duplicate', 'returned', 'wrong_document', 'correction'];

export function PaymentForm({ item, intent, busy, save, cancel }: {
  item: Item; intent: Intent; busy: boolean; save: (change: Change) => void; cancel: () => void;
}) {
  const { t, locale } = useI18n();
  const [reference, setReference] = useState<string>(() => crypto.randomUUID());
  const [date, setDate] = useState<string>(() => todayInRome());
  const [amount, setAmount] = useState(() => formatAmount(item.remaining, locale, 'price'));
  const [checked, setChecked] = useState(false);
  const [method, setMethod] = useState<Payment['method']>('transfer');
  const [pause, setPause] = useState<Hold['reason']>(null);
  const [reason, setReason] = useState<Payment['reason']>(null);
  const parsed = parseLocalizedDecimal(amount, 'amount', locale);
  const valid = parsed.ok && decimalToUnits(parsed.value, 'amount') > 0n &&
    decimalToUnits(parsed.value, 'amount') <= decimalToUnits(item.remaining, 'amount');
  const balance_token = item.balance_token;
  const reverse = typeof intent === 'object';
  const cash = reverse || intent === 'record';
  const ready = cash ? checked && (reverse ? !!reason : valid) : intent === 'resume' || !!pause;
  function submit() {
    if (!ready || busy) return;
    if (typeof intent === 'object' && reason) save({ balance_token, date, reference, action: 'reverse', reason, reverses: intent.id });
    if (intent === 'record' && parsed.ok) save({ balance_token, date, reference, action: 'record', method, amount: parsed.value });
    if (intent === 'hold' || intent === 'resume') save({ balance_token, reason: intent === 'resume' ? null : pause });
  }
  return <form onSubmit={event => { event.preventDefault(); submit(); }}>
    <fieldset className="grid gap-3 min-w-0" disabled={busy} onChange={() => { if (checked) setChecked(false); }}>
      {intent === 'hold' && <SelectField required label={t('cash.holdReason')} value={pause ?? ''}
        onChange={event => setPause(event.target.value as Hold['reason'])}>
        <option value="">{t('purchases.choose')}</option>
        {pauses.map(value => <option key={value} value={value}>{t(`cash.pause.${value}`)}</option>)}
      </SelectField>}
      {intent === 'record' && <>
        <TextField label={t('cash.amount')} required inputMode="decimal" autoComplete="off" value={amount}
          error={valid ? undefined : t('cash.badAmount', { amount: euro(item.remaining, locale) })}
          onChange={event => setAmount(event.target.value)} />
        <SelectField label={t('cash.method')} value={method} onChange={event => setMethod(event.target.value as Payment['method'])}>
          {methods.map(value => <option key={value} value={value}>{t(`cash.methods.${value === 'other' ? 'different' : value}`)}</option>)}
        </SelectField>
      </>}
      {reverse && <>
        <p className="field-hint">{t('match.reversalHint')}</p>
        <p>{t('cash.reverseOnly', { amount: euro(intent.amount, locale) })} <code>{intent.reference}</code></p>
        <SelectField label={t('cash.reason')} required value={reason ?? ''} onChange={event => setReason(event.target.value as Payment['reason'])}>
          <option value="">{t('purchases.choose')}</option>
          {reasons.map(value => <option key={value} value={value}>{t(`cash.why.${value}`)}</option>)}
        </SelectField>
      </>}
      {cash && <>
        <TextField label={t('cash.date')} type="date" required min={reverse ? intent.date : item.date} max={todayInRome()}
          value={date} onChange={event => setDate(event.target.value)} />
        <TextField label={t('cash.reference')} hint={t('cash.referenceHint')} required maxLength={96} pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{0,95}"
          autoComplete="off" spellCheck={false} value={reference} onChange={event => setReference(event.target.value)} />
        <CheckField checked={checked} onChange={event => setChecked(event.target.checked)}>{t('cash.cashOnly')}</CheckField>
      </>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!ready}>{t(intent === 'resume' ? 'cash.resume' : intent === 'hold' ? 'cash.hold' : 'cash.save')}</Button>
        <Button type="button" variant="outline" onClick={cancel}>{t('cash.cancel')}</Button>
      </div>
    </fieldset>
  </form>;
}

import { useState } from 'react';
import { todayInRome } from '@openfatture/domain/civil-date';
import { CheckField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { CustomerForm } from './customers';
import { proposed, type Basis, type Command, type Draft, type Review, type Sale } from './historical-credit-model';
import { LocalFile } from './local-file';
import { euro } from './money';

type FormProps = { busy: boolean; save: (command: Command) => void };

export function Approve({ basis, busy, save }: FormProps & { basis: Basis }) {
  const { t } = useI18n();
  const [digest, setDigest] = useState('');
  const [evidence, setEvidence] = useState(false);
  const [register, setRegister] = useState(false);
  const [stopped, setStopped] = useState(false);
  const repeated = [basis.original, ...basis.prior_credits].some(p => p &&
    (digest === p.original_sha256 || digest === p.receipt_sha256));
  const ready = !!digest && !repeated && evidence && register && stopped;
  return <form onSubmit={event => {
    event.preventDefault();
    if (busy || !ready) return;
    save({ action: 'approve', review_token: basis.review_token, original_sha256: basis.original_sha256,
      expected_prior_credits: basis.prior_credits.map(p => p.source), evidence_sha256: digest,
      originals_and_receipts_checked: true, full_credit_register_reconciled: true, previous_writer_stopped: true });
  }}>
    <fieldset className="grid gap-3 min-w-0" disabled={busy}>
      <legend>{t('historical.approval')}</legend>
      <LocalFile label={t('historical.proof')} name="credit-evidence" value={digest}
        change={value => { setDigest(value); setEvidence(false); setRegister(false); setStopped(false); }} />
      {repeated && <p role="alert">{t('historical.separate')}</p>}
      <CheckField checked={evidence} onChange={event => setEvidence(event.target.checked)}>{t('historical.evidence')}</CheckField>
      <CheckField checked={register} onChange={event => setRegister(event.target.checked)}>
        {t('historical.all', { count: basis.prior_credits.length })}</CheckField>
      <CheckField checked={stopped} onChange={event => setStopped(event.target.checked)}>{t('historical.stopped')}</CheckField>
      <Button className="justify-self-start" type="submit" disabled={!ready}>{t('historical.approve')}</Button>
    </fieldset>
  </form>;
}

export function Withdraw({ latest, busy, save }: FormProps & { latest: Review }) {
  const { t } = useI18n();
  const [confirm, setConfirm] = useState(false);
  return <details>
    <summary>{t('historical.withdraw')}</summary>
    <div className="grid gap-2 min-w-0">
      <CheckField checked={confirm} disabled={busy} onChange={e => setConfirm(e.target.checked)}>{t('historical.withdrawHint')}</CheckField>
      <Button type="button" className="justify-self-start" variant="outline" disabled={busy || !confirm}
        onClick={() => save({ action: 'withdraw', record_sha256: latest.record_sha256 })}>{t('historical.withdraw')}</Button>
    </div>
  </details>;
}

export function Correction({ sale, basis, busy, create }: {
  sale: Sale; basis: Basis; busy: boolean; create: (command: Draft, key: string) => void;
}) {
  const { t, locale } = useI18n();
  const [start, setStart] = useState(false);
  const [buyer, setBuyer] = useState<Draft['customer']>();
  const [date, setDate] = useState<string>(todayInRome());
  const [description, setDescription] = useState('');
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [series, setSeries] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [intent] = useState(() => crypto.randomUUID());
  const original = basis.original;
  const decision = basis.latest;
  const who = sale.buyer;
  const bands = basis.available_for_new_notes ?? [];
  if (!original || !decision || !who?.name || !who.vat_number || basis.status !== 'approved') return null;
  if (!bands.some(v => v.taxable !== '0.00')) return <p>{t('historical.exhausted')}</p>;
  if (!start) return <Button className="justify-self-start" type="button" variant="outline" disabled={busy}
    onClick={() => setStart(true)}>{t('historical.start')}</Button>;
  const reset = () => { setConfirmed(false); setBuyer(undefined); };
  if (!buyer) return <div className="grid gap-2 min-w-0">
    <p>{t('historical.inline')}</p>
    <CustomerForm company={sale.company} fixedIdentity inline prefill={{ type: 'it_business', name: who.name,
      vat_number: who.vat_number, tax_code: who.tax_code ?? '' }}
      onRecipient={party => { if (party.type === 'it_business') setBuyer(party); }}
      onCancel={() => { reset(); setStart(false); }} onSaved={() => undefined} />
  </div>;
  const calculation = proposed(bands, amounts, description, locale);
  const channel = buyer.delivery;
  return <form onSubmit={event => {
    event.preventDefault();
    if (!calculation || !description.trim() || !confirmed || busy || !date) return;
    create({ date, customer: buyer, buyer_and_reason_checked: true, review_sha256: decision.record_sha256,
      client_reference_id: 'credit-' + intent, lines: calculation.lines, expected_total: calculation.total,
      ...(series && { series }) }, intent);
  }}>
    <fieldset className="grid gap-3 min-w-0" disabled={busy} onChange={e => {
      if (!(e.target instanceof HTMLInputElement && e.target.type === 'checkbox')) setConfirmed(false);
    }}>
      <legend>{t('historical.start')}</legend>
      <div>
        <strong>{buyer.name} · {buyer.vat_number}</strong>
        <p>{[buyer.address.street, buyer.address.street_number, buyer.address.postal_code, buyer.address.city, buyer.address.province].filter(Boolean).join(' ')}</p>
        <p>{channel?.recipient_code ?? channel?.pec ?? t('customers.delivery.none')}</p>
        <Button type="button" variant="outline" size="sm" onClick={reset}>{t('historical.edit')}</Button>
      </div>
      <TextField name="credit-date" label={t('historical.date')} type="date" min={original.date} max={todayInRome()} required
        value={date} onChange={e => setDate(e.target.value)} />
      <TextField name="credit-series" label={t('historical.series')} maxLength={10} pattern="[A-Z0-9][A-Z0-9_\x2D]{0,9}"
        value={series} onChange={e => setSeries(e.target.value.toUpperCase())} />
      <TextField name="credit-description" label={t('historical.description')} required maxLength={1000}
        value={description} onChange={e => setDescription(e.target.value)} />
      {bands.filter(v => v.taxable !== '0.00').map(v =>
        <TextField key={v.rate} inputMode="decimal" label={t('historical.enter', { rate: String(Number(v.rate)) })}
          hint={t('historical.maximum', { amount: euro(v.taxable, locale) })}
          value={amounts[v.rate] ?? ''} onChange={e => setAmounts({ ...amounts, [v.rate]: e.target.value })} />)}
      {calculation ? <p role="status">{t('historical.breakdown', { net: euro(calculation.net, locale), tax: euro(calculation.tax, locale),
        total: euro(calculation.total, locale) })}</p> : <p>{t('historical.rounding')}</p>}
      <CheckField checked={confirmed} onChange={e => setConfirmed(e.target.checked)}>{t('historical.confirm')}</CheckField>
      <Button type="submit" disabled={!confirmed || !calculation || !description.trim() || !date} className="justify-self-start">
        {t('historical.create')}</Button>
    </fieldset>
  </form>;
}

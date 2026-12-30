import { useState } from 'react';
import { todayInRome } from '@openfatture/domain/civil-date';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { NativeSelectOption as Option } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { LocalFile } from './local-file';
import { adeDates, validReference, type Head, type Item, type Proof, type Terms } from './preservation-model';

const providers = ['agenzia_entrate', 'external', 'in_house'] as const;
const directions = ['both', 'issued', 'received'] as const;
export function Agreement({ head, busy, save }: {
  head: Head; busy: boolean; save: (terms: Terms) => void;
}) {
  const { t, date } = useI18n();
  const today = todayInRome();
  const [joined, setJoined] = useState('');
  const dates = joined <= today ? adeDates(joined) : null;
  const [provider, setProvider] = useState<Terms['provider'] | ''>('');
  const [direction, setDirection] = useState<Terms['direction'] | ''>('');
  const [reference, setReference] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [backfill, setBackfill] = useState('');
  const [digest, setDigest] = useState('');
  const [checked, setChecked] = useState(false);
  const invalidBackfill = backfill && dates && (backfill < dates.earliest || backfill > dates.latest);
  const eligible = provider && direction && validReference(reference) && start && (!end || end >= start) &&
    (!joined || dates) && !invalidBackfill && (!backfill || backfill < start) && !!digest;
  return <details>
    <summary>{t(head.policy ? 'preservation.replace' : 'preservation.add')}</summary>
    <form onSubmit={event => {
      event.preventDefault();
      if (busy || !provider || !direction || !eligible || !checked) return;
      save({ policy_token: head.policy_token, provider, direction, provider_reference: reference, coverage_from: start,
        coverage_through: end || null, backfill_from: backfill || null, agreement_sha256: digest, responsibility_reviewed: true });
    }}>
      <fieldset disabled={busy}>
        <legend className="sr-only">{t('preservation.add')}</legend>
        {head.policy && <p>{t('preservation.version')}</p>}
        <SelectField required label={t('preservation.provider')} value={provider} onChange={event => {
          setProvider(providers.find(p => p === event.target.value) ?? '');
          setJoined(''); setStart(''); setEnd(''); setBackfill(''); setDirection(''); setReference(''); setDigest(''); setChecked(false);
        }}>
          <Option value="">{t('receiving.choose')}</Option>
          {providers.map(key => <Option value={key} key={key}>{t(`preservation.providerName.${key}`)}</Option>)}
        </SelectField>
        {provider === 'agenzia_entrate' && <div className="preservation-facts">
          <TextField type="date" max={today} label={t('preservation.ade.joined')} hint={t('preservation.ade.optional')}
            value={joined} error={joined && !dates ? t('preservation.ade.check') : undefined}
            onChange={event => {
              if (start === dates?.automatic) setStart('');
              setJoined(event.target.value); setChecked(false);
            }} />
          {dates && <>
            <p>{t('preservation.ade.dates', { automatic: date(dates.automatic, 'long'), earliest: date(dates.earliest, 'long'),
              joined: date(joined, 'long') })}</p>
            <Button type="button" variant="outline" onClick={() => { setStart(dates.automatic); setChecked(false); }}>
              {t('preservation.ade.apply', { day: date(dates.automatic, 'long') })}
            </Button>
          </>}
        </div>}
        <TextField required maxLength={96} label={t('preservation.reference')} hint={t('preservation.code')}
          value={reference} error={reference && !validReference(reference) ? t('preservation.badCode') : undefined}
          onChange={event => { setReference(event.target.value); setChecked(false); }} />
        <SelectField required label={t('preservation.direction')} value={direction} onChange={event => {
          setDirection(directions.find(d => d === event.target.value) ?? ''); setChecked(false);
        }}>
          <Option value="">{t('receiving.choose')}</Option>
          {directions.map(key => <Option value={key} key={key}>{t(`preservation.directions.${key}`)}</Option>)}
        </SelectField>
        <TextField required type="date" label={t('preservation.start')} value={start}
          onChange={event => { setStart(event.target.value); setChecked(false); }} />
        <TextField type="date" label={t('preservation.end')} min={start} value={end}
          error={end && end < start ? t('preservation.dateError') : undefined}
          onChange={event => { setEnd(event.target.value); setChecked(false); }} />
        <TextField type="date" label={t('preservation.backfill')} value={backfill} min={dates?.earliest} max={dates?.latest}
          hint={t('preservation.backfillHelp')} error={invalidBackfill ? t('preservation.ade.range')
            : start && backfill >= start ? t('preservation.dateError') : undefined}
          onChange={event => { setBackfill(event.target.value); setChecked(false); }} />
        <LocalFile key={provider} label={t('preservation.agreement')} name="agreement" value={digest}
          change={hash => { setDigest(hash); setChecked(false); }} />
        <CheckField checked={checked} disabled={!eligible} onChange={event => setChecked(event.target.checked)}>
          {t('preservation.responsibility')}
        </CheckField>
        <Button type="submit" disabled={!eligible || !checked}>{t('preservation.save')}</Button>
      </fieldset>
    </form>
  </details>;
}

export function Evidence({ item, policy, busy, save }: {
  item: Item; policy: Head['policy']; busy: boolean; save: (proof: Proof) => void;
}) {
  const { t } = useI18n();
  const [step, setStep] = useState<Proof['action'] | ''>('');
  const previous = item.latest?.observation;
  const fixed = previous && !['rejected', 'disputed'].includes(previous.action) ? previous.deposit_reference : '';
  const [reference, setReference] = useState(fixed);
  const [day, setDay] = useState<string>(todayInRome());
  const agency = !previous && policy?.provider === 'agenzia_entrate' && item.allowed_actions.includes('retrieved');
  const request = agency && (step === 'retrieved' || step === 'retrieval_failed');
  const first = request && policy.coverage_from > item.source_date ? policy.coverage_from : previous?.observed_on ?? item.source_date;
  const [digest, setDigest] = useState('');
  const [original, setOriginal] = useState('');
  const [checked, setChecked] = useState(false);
  const wrong = !!original && original !== item.original_sha256;
  const duplicate = !!digest && ([item.original_sha256, previous?.evidence_sha256].includes(digest) ||
    (request && digest === policy.agreement_sha256));
  const rejected = previous?.action === 'rejected' && reference === previous.deposit_reference;
  const eligible = !!step && validReference(reference) && !rejected && day >= first && day <= todayInRome() &&
    !!digest && !duplicate && (step !== 'retrieved' || (!!original && !wrong));
  return <form onSubmit={event => {
    event.preventDefault();
    if (busy || !eligible || !step || !checked) return;
    save({ action: step, item_token: item.item_token, original_sha256: item.original_sha256, evidence_sha256: digest,
      retrieved_original_sha256: step === 'retrieved' ? original : null, observed_on: day,
      deposit_reference: reference, evidence_reviewed: true });
  }}>
    <fieldset disabled={busy}>
      <legend>{t('preservation.observe')}</legend>
      {agency && <p>{t('preservation.ade.outcome')}</p>}
      <SelectField required value={step} label={t('preservation.step')} onChange={event => {
        setStep(item.allowed_actions.find(action => action === event.target.value) ?? '');
        setReference(fixed); setDigest(''); setOriginal(''); setChecked(false);
      }}>
        <Option value="">{t('receiving.choose')}</Option>
        {item.allowed_actions.map(action => <Option key={action} value={action}>{t(`preservation.actions.${action}`)}</Option>)}
      </SelectField>
      {step && <>
        <TextField required readOnly={!!fixed} maxLength={96} label={t(request ? 'preservation.ade.reference' : 'preservation.deposit')} value={reference}
          hint={fixed ? t('preservation.keeping', { sequence: previous!.policy_sequence }) : t('preservation.code')}
          error={rejected ? t('preservation.rejected') : reference && !validReference(reference) ? t('preservation.badCode') : undefined}
          onChange={event => { setReference(event.target.value); setChecked(false); }} />
        <TextField type="date" required min={first} max={todayInRome()} value={day} label={t('preservation.observed')}
          onChange={event => { setDay(event.target.value); setChecked(false); }} />
        <LocalFile key={step} name="evidence" label={t(step === 'retrieved' ? 'preservation.package' : request ? 'preservation.ade.notice' : 'preservation.evidence')}
          value={digest} change={hash => { setDigest(hash); setChecked(false); }} />
        {duplicate && <p className="field-error" role="alert">{t(request ? 'preservation.ade.distinct' : 'preservation.duplicate')}</p>}
        {step === 'retrieved' && <>
          <LocalFile name="original" label={t('preservation.original')} value={original}
            change={hash => { setOriginal(hash); setChecked(false); }} />
          {wrong && <p role="alert" className="field-error">{t('preservation.different')}</p>}
          {original && !wrong && <p role="status">{t('preservation.same')}</p>}
        </>}
        <CheckField checked={checked} disabled={!eligible} onChange={event => setChecked(event.target.checked)}>
          {t('preservation.attest')}
        </CheckField>
        <Button type="submit" disabled={!eligible || !checked}>{t('preservation.record')}</Button>
      </>}
    </fieldset>
  </form>;
}

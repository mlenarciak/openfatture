import { useState } from 'react';
import { isCivilDate, todayInRome } from '@openfatture/domain/civil-date';
import { Button } from '@/components/ui/button';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { NativeSelectOption as Option } from '@/components/ui/native-select';
import { INTL_LOCALE, useI18n } from '@/i18n';
import { LocalFile } from './local-file';
import type { History, Input, RecordEntry } from './customer-notices-model';

const methodKey = (name: NonNullable<Input['method']>) => `mcContact.methods.${name === 'other' ? 'alternative' : name}` as const;

export function Declaration({ page, busy, onSave }: {
  page: History; busy: boolean; onSave: (input: Input) => void;
}) {
  const { t } = useI18n();
  const [method, setMethod] = useState<Input['method']>(null);
  const [reason, setReason] = useState<Input['reason']>(null);
  const [date, setDate] = useState<string>(() => todayInRome());
  const [proof, setProof] = useState('');
  const [checked, setChecked] = useState(false);
  const { version, previous_sha256, review_sha256, available_at } = page;
  if (!review_sha256 || !available_at) return null;
  const report = page.status === 'needed';
  const ready = checked && (report ? method && isCivilDate(date) && date >= available_at && date <= todayInRome() && !!proof : !!reason);
  const header = { version, previous_sha256, review_sha256 };
  return <form onSubmit={event => {
    event.preventDefault();
    if (busy || !ready) return;
    onSave(report
      ? { ...header, action: 'record', method, notified_on: date, evidence_sha256: proof, reason: null, availability_explained: true }
      : { ...header, action: 'withdraw', reason, method: null, notified_on: null, evidence_sha256: null, availability_explained: false });
  }}>
    <fieldset disabled={busy}>
      {report ? <>
        <SelectField label={t('mcContact.method')} required value={method ?? ''}
          onChange={event => { setMethod(event.target.value as Input['method']); setChecked(false); }}>
          <Option value="">{t('mcContact.choose')}</Option>
          {(['email', 'pec', 'phone', 'paper', 'other'] as const).map(x => <Option value={x} key={x}>{t(methodKey(x))}</Option>)}
        </SelectField>
        <TextField name="notified_on" label={t('mcContact.day')} type="date" min={available_at} max={todayInRome()} required
          value={date} onChange={event => { setDate(event.target.value); setChecked(false); }} />
        <LocalFile label={t('mcContact.proof')} name="contact-proof" value={proof} change={value => { setProof(value); setChecked(false); }} />
      </> : <SelectField label={t('mcContact.reason')} required value={reason ?? ''}
        onChange={event => { setReason(event.target.value as Input['reason']); setChecked(false); }}>
        <Option value="">{t('mcContact.choose')}</Option>
        {(['wrong_recipient', 'not_reached', 'incorrect_record'] as const).map(x =>
          <Option value={x} key={x}>{t(`mcContact.reasons.${x}`)}</Option>)}
      </SelectField>}
      <CheckField checked={checked} disabled={report ? !proof : !reason} onChange={event => setChecked(event.target.checked)}>
        {t(report ? 'mcContact.check' : 'mcContact.withdrawCheck')}
      </CheckField>
      <Button type="submit" variant={report ? 'default' : 'outline'} disabled={!ready || busy}>
        {t(report ? 'mcContact.record' : 'mcContact.withdraw')}
      </Button>
    </fieldset>
  </form>;
}

export function HistoryList({ rows }: { rows: RecordEntry[] }) {
  const { t, locale } = useI18n();
  const stamp = new Intl.DateTimeFormat(INTL_LOCALE[locale], { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Rome' });
  if (!rows.length) return null;
  return <>
    <h3>{t('mcContact.journal')}</h3>
    <ol className="activity-feed">{rows.map(row => <li key={row.version} data-step="observed">
      <strong>{t(row.action === 'record' ? 'mcContact.recorded' : 'mcContact.withdrawn')}</strong>
      {row.method && <span>{row.notified_on} · {t(methodKey(row.method))}</span>}
      {row.reason && <span>{t(`mcContact.reasons.${row.reason}`)}</span>}
      <span>{t('mcContact.entry', { version: row.version, timestamp: stamp.format(new Date(row.created)) })}</span>
      <span>{t(row.actor.type === 'user' ? 'mcContact.human' : 'mcContact.key')} · <bdi>{row.actor.id}</bdi></span>
      {row.evidence_sha256 && <details><summary>{t('mcContact.proofHash')}</summary><code>{row.evidence_sha256}</code></details>}
    </li>)}</ol>
  </>;
}

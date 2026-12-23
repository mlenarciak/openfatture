import { useState } from 'react';
import { todayInRome } from '@openfatture/domain/civil-date';
import { Button } from '@/components/ui/button';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { NativeSelectOption as Option } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { LocalFile } from './local-file';
import { nextSteps, type Kind, type Message, type Outcome, type Preview, type Selection } from './activity-model';
import type { ActivityData } from './activity-data';

export function Content({ content }: { content: Message['content'] }) {
  const { t } = useI18n();
  return <div className="activity-copy">
    <strong>{content.subject}</strong>
    <p>{t('activity.recipient')} · <bdi>{content.recipient}</bdi></p>
    <div>{content.body}</div>
    {content.attach_pdf && <strong>{t('activity.attachment')}</strong>}
  </div>;
}

export function Choice({ value, update }: { value: Kind; update: (value: Kind) => void }) {
  const { t } = useI18n();
  return <SelectField label={t('activity.kind')} value={value} onChange={event => update(event.target.value as Kind)}>
    {(['courtesy', 'reminder'] as const).map(kind => <Option key={kind} value={kind}>{t(`activity.kinds.${kind}`)}</Option>)}
  </SelectField>;
}

function Confirm({ state, preview }: { state: ActivityData; preview: Preview }) {
  const { t } = useI18n();
  const [recipient, setRecipient] = useState(false);
  const [content, setContent] = useState(false);
  if (!preview.content || !preview.review_token) return null;
  return <div className="grid gap-3 min-w-0">
    <Content content={preview.content} />
    <CheckField checked={recipient} onChange={event => setRecipient(event.target.checked)}>{t('activity.checkRecipient')}</CheckField>
    <CheckField checked={content} onChange={event => setContent(event.target.checked)}>{t('activity.checkContent')}</CheckField>
    <p className="field-hint">{t('activity.daily')}</p>
    <Button type="button" disabled={!content || !recipient} onClick={() => void state.run({ type: 'prepare', review: preview })}>
      {t(state.live ? 'activity.prepare' : 'activity.capture')}
    </Button>
  </div>;
}

export function Compose({ state }: { state: ActivityData }) {
  const { t, locale } = useI18n();
  const [kind, setKind] = useState<Kind>('courtesy');
  const [language, setLanguage] = useState<Selection['language']>(locale);
  const { review, reset } = state;
  return <fieldset className="activity-compose" disabled={state.busy}>
    <legend>{t('activity.compose')}</legend>
    {state.money ? <Choice value={kind} update={value => { setKind(value); reset(); }} /> : <strong>{t('activity.kinds.courtesy')}</strong>}
    <SelectField label={t('activity.language')} value={language} onChange={event => { setLanguage(event.target.value as Selection['language']); reset(); }}>
      {(['it', 'en'] as const).map(lang => <Option key={lang} value={lang}>{t(`locale.${lang}`)}</Option>)}
    </SelectField>
    <Button type="button" variant="outline" onClick={() => void state.run({ type: 'preview', selection: { kind, language } })}>{t('activity.preview')}</Button>
    {review?.blocked ? <p role="status">{t(`activity.blocked.${review.blocked}`)}</p> :
      review && <Confirm key={review.review_token} state={state} preview={review} />}
  </fieldset>;
}

export function Observation({ row, state }: { row: Message; state: ActivityData }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<Outcome>();
  const [on, setOn] = useState<string>(() => todayInRome());
  const [proof, setProof] = useState('');
  const [checked, setChecked] = useState(false);
  const choices = nextSteps(row.status);
  const minimum = row.observations.at(-1)?.observed_on ?? row.day;
  const cancel = status === 'cancelled';
  const allowed = status && choices.includes(status) && on >= minimum && on <= todayInRome() &&
    (cancel || /^[a-f0-9]{64}$/.test(proof)) && checked;
  if (!choices.length) return null;
  return <details>
    <summary>{t(state.live ? 'activity.report' : 'activity.simulate')}</summary>
    <form onSubmit={event => {
      event.preventDefault();
      if (allowed && status) void state.run({ type: 'report', row, input: {
        status, version: row.version, observed_on: on, evidence_reviewed: true, evidence_sha256: cancel ? null : proof,
      } });
    }}>
      <fieldset disabled={state.busy} className="grid gap-3 min-w-0">
        <SelectField label={t('activity.outcome')} value={status ?? ''} required onChange={event => {
          setStatus(event.target.value as Outcome); setProof(''); setChecked(false);
        }}>
          <Option value="" disabled>{t('activity.choose')}</Option>
          {choices.map(step => <Option value={step} key={step}>{t(`activity.state.${step}`)}</Option>)}
        </SelectField>
        {status && <>
          <TextField type="date" label={t('activity.observed')} value={on} min={minimum} max={todayInRome()} required
            onChange={event => { setOn(event.target.value); setChecked(false); }} />
          {!cancel && <LocalFile key={status} name="message-proof" label={t('activity.proof')} value={proof}
            change={hash => { setProof(hash); setChecked(false); }} />}
          {(status === 'complaint' || status === 'bounced') && <p role="status">{t('activity.suppress')}</p>}
          <CheckField checked={checked} onChange={event => setChecked(event.target.checked)}>{t(cancel ? 'activity.cancelled' : 'activity.reviewed')}</CheckField>
          <Button type="submit" disabled={!allowed}>{t('activity.record')}</Button>
        </>}
      </fieldset>
    </form>
  </details>;
}

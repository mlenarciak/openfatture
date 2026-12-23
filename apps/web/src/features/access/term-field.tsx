import { useState } from 'react';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { useDeadline } from './access-clock';
import { TermStamp } from './shared';
import { initialTerm, romeInstant, termDecision, type Term } from './term';

export function useTerm(locked: boolean, existing?: string) {
  const [term, setTerm] = useState<Term>(() => initialTerm(existing));
  const cutoff = useDeadline([existing, term.kind === 'fixed' ? romeInstant(term.wall) : undefined]);
  const decision = termDecision(term, existing, locked, cutoff);
  return { term, setTerm, decision, locked, existing };
}

export function TermField({ term, setTerm, decision, existing, locked }: ReturnType<typeof useTerm>) {
  const { t } = useI18n();
  const { problem, end, confirm } = decision;
  if (locked && !existing && term.kind === 'ongoing') return null;
  return <div className="team-term">
    {existing && <TermStamp value={existing} />}
    <SelectField label={t('teamTerm.duration')} value={term.kind}
      onChange={event => setTerm({ ...term, kind: event.target.value as Term['kind'], confirmed: false })}>
      {existing && <NativeSelectOption value="keep">{t('teamTerm.keep')}</NativeSelectOption>}
      <NativeSelectOption value="ongoing">{t('teamTerm.ongoing')}</NativeSelectOption>
      <NativeSelectOption value="fixed" disabled={locked}>{t('teamTerm.fixed')}</NativeSelectOption>
    </SelectField>
    {term.kind === 'fixed' && !locked && <>
      <TextField type="datetime-local" value={term.wall} label={t('teamTerm.wall')} required
        onChange={event => setTerm({ ...term, wall: event.target.value })} hint={t('teamTerm.choice')} />
      {end && !problem && <TermStamp value={end} />}
    </>}
    {problem && (problem !== 'invalid' || term.wall) && <p className="field-error" role="alert">{t(`teamTerm.error.${problem}`)}</p>}
    {confirm && <CheckField checked={term.confirmed} onChange={event => setTerm({ ...term, confirmed: event.target.checked })}>
      {t('teamTerm.becomesPermanent')}
    </CheckField>}
  </div>;
}

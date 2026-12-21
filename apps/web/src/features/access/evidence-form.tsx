import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useBlocker } from '@tanstack/react-router';
import { AlertCircle, ArrowRight, CheckCircle2, FileText, IdCard, LoaderCircle, LockKeyhole, Upload, X } from 'lucide-react';
import { markUnsaved } from '@/api';
import { V1ProblemError } from '@/api/v1-client';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { INTL_LOCALE, LocalizedError, ROME_TIME_ZONE, useI18n, type MessageKey } from '@/i18n';
import { changeReview, transferEvidence, type Evidence, type ReviewState, type Slot, type TransferStep } from './review-upload';
import type { PersonalStatus } from './personal-status';

function FilePicker({ slot, file, select }: { slot: Slot; file?: File; select: (file?: File) => void }) {
  const { t } = useI18n();
  const id = 'vat-review-' + slot;
  const title = t(`personalReview.slots.${slot}`);
  const Icon = file ? CheckCircle2 : slot === 'certificate' ? FileText : IdCard;
  const input = useRef<HTMLInputElement>(null);
  return <Field className="review-picker" data-selected={!!file}>
    <FieldLabel htmlFor={id} className="review-picker-label">
      <Icon aria-hidden="true" />
      <span>{title}<span className="review-picker-detail">{file
        ? t('personalReview.selected', { kb: String(Math.max(1, Math.round(file.size / 1024))) })
        : t('personalReview.select')}</span></span>
      <input ref={input} type="file" id={id} className="sr-only" accept="image/jpeg,image/png,application/pdf"
        aria-label={title} aria-describedby="review-formats" required onChange={event => select(event.target.files?.[0])} />
    </FieldLabel>
    {file && <Button variant="ghost" size="icon-sm" type="button" className="review-remove"
      aria-label={t('personalReview.remove', { title })} onClick={() => { if (input.current) input.current.value = ''; select(); input.current?.focus(); }}>
      <X aria-hidden="true" />
    </Button>}
  </Field>;
}

function problemKey(error: unknown): MessageKey {
  if (error instanceof LocalizedError) return error.key;
  if (error instanceof V1ProblemError) {
    if (error.code === 'verified_email_required') return 'personalReview.emailRequired';
    if (error.code === 'legal_version_outdated') return 'personalReview.noticeChanged';
    if (error.status === 429) return 'errors.rateLimited';
    if (error.status === 401 || error.status === 403 || error.status === 404) return 'personalReview.noAccess';
    if (error.status === 409) return 'personalReview.mismatch';
  }
  return 'personalReview.interrupted';
}

type Props = { status: PersonalStatus; review: ReviewState; refresh: () => void; onDirty: (dirty: boolean) => void };
/** Only this form writes. Opening the page or choosing a file never starts a transfer. */
export function EvidenceForm({ status, review, refresh, onDirty }: Props) {
  const { t, locale } = useI18n();
  const [proof, setProof] = useState<'manual' | 'certificate'>('certificate');
  const [vat, setVat] = useState('');
  const [files, setFiles] = useState<Evidence>({});
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<MessageKey>();
  const [step, setStep] = useState<TransferStep | 'withdraw'>();
  const [confirm, setConfirm] = useState(false);
  const active = useRef<AbortController | null>(null);
  const busy = !!step;
  const dirty = Object.values(files).some(Boolean) || !!vat || busy;
  useEffect(() => () => { active.current?.abort(); }, []);
  useEffect(() => { onDirty(dirty); markUnsaved(dirty); return () => markUnsaved(false); }, [dirty, onDirty]);
  useBlocker({ shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && dirty && !window.confirm(t('personalReview.leave')), enableBeforeUnload: () => dirty });
  const manual = proof === 'manual';
  const mismatch = manual && vat !== status.fiscal.profile.identity.vat_number;
  const select = (slot: Slot) => (file?: File) => {
    setError(undefined);
    setFiles(previous => ({ ...previous, [slot]: file }));
  };
  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (active.current) return;
    const issue: MessageKey | undefined = !files.front || !files.back || (!manual && !files.certificate)
      ? 'personalReview.missingFiles' : mismatch ? 'personalReview.numberMismatch' : !accepted ? 'personalReview.ackRequired' : undefined;
    if (event && issue) { setError(issue); return; }
    const task = new AbortController();
    active.current = task;
    setError(undefined);
    try {
      if (event) {
        await transferEvidence({ company: status.company.id, version: status.fiscal.version, evidence: files,
          ...(manual ? { vat } : {}) }, task.signal, setStep);
      } else {
        if (!review.id || !confirm) return;
        setStep('withdraw');
        await changeReview(status.company.id, review.id, 'withdraw', task.signal);
      }
      if (!task.signal.aborted) refresh();
    } catch (failure) {
      if (task.signal.aborted) return;
      if (failure instanceof V1ProblemError && [401, 403, 404].includes(failure.status) && failure.code !== 'verified_email_required') { refresh(); return; }
      setError(problemKey(failure));
    } finally {
      if (!task.signal.aborted) { active.current = null; setStep(undefined); }
    }
  };
  const feedback = error && <Alert variant="destructive">
    <AlertCircle aria-hidden="true" /><AlertTitle>{t('personalReview.problem')}</AlertTitle>
    <AlertDescription>{t(error)}</AlertDescription>
  </Alert>;
  if (review.can_withdraw || review.status === 'pending' || review.status === 'uploading') {
    const date = review.expires_at && new Intl.DateTimeFormat(INTL_LOCALE[locale], {
      dateStyle: 'medium', timeStyle: 'short', timeZone: ROME_TIME_ZONE,
    }).format(new Date(review.expires_at));
    const pending = review.status === 'pending';
    return <div className="review-handoff">
      <p role="status">{t(pending ? 'personalReview.received' : review.status === 'uploading' ? 'personalReview.incomplete' : 'personalReview.obsolete')}</p>
      {date && <p>{t('personalReview.until', { date })}</p>}
      {confirm ? <>
        <strong>{t('personalReview.confirmWithdraw')}</strong>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy} onClick={() => void submit()}>{t('personalReview.withdrawNow')}</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirm(false)}>{t('common.cancel')}</Button>
        </div></> : <Button type="button" variant="outline" onClick={() => setConfirm(true)}>
        {t(pending ? 'personalReview.withdraw' : 'personalReview.restart')}
      </Button>}
      {feedback}
    </div>;
  }
  return <form className="evidence-form" onSubmit={submit} aria-busy={busy} noValidate>
    <FieldGroup>
      <FieldSet disabled={busy}>
        <FieldLegend>{t('personalReview.identityTitle')}</FieldLegend>
        <FieldDescription id="review-formats">{t('personalReview.formats')}</FieldDescription>
        <div className="review-sides">
          <FilePicker slot="front" file={files.front} select={select('front')} />
          <FilePicker slot="back" file={files.back} select={select('back')} />
        </div>
      </FieldSet>
      <FieldSet disabled={busy}>
        <FieldLegend>{t('personalReview.vatTitle')}</FieldLegend>
        <ToggleGroup type="single" variant="outline" spacing={0} value={proof} aria-label={t('personalReview.vatTitle')}
          onValueChange={value => {
            if (value !== 'manual' && value !== 'certificate') return;
            setProof(value); setVat(''); select('certificate')(); setAccepted(false);
          }}>
          <ToggleGroupItem value="certificate">{t('personalReview.attach')}</ToggleGroupItem>
          <ToggleGroupItem value="manual">{t('personalReview.enter')}</ToggleGroupItem>
        </ToggleGroup>
        {manual ? <Field data-invalid={mismatch && vat.length === 11}>
          <FieldLabel htmlFor="review-number">{t('personalReview.vat')}</FieldLabel>
          <Input id="review-number" value={vat} onChange={e => { setVat(e.target.value.trim()); setError(undefined); }}
            inputMode="numeric" autoComplete="off" maxLength={11} pattern="[0-9]{11}" required
            aria-invalid={mismatch && vat.length === 11} aria-describedby="review-number-help" />
          <FieldDescription id="review-number-help">{t('personalReview.manualHelp')}</FieldDescription>
          {mismatch && vat.length === 11 && <FieldError>{t('personalReview.numberMismatch')}</FieldError>}
        </Field> : <FilePicker slot="certificate" file={files.certificate} select={select('certificate')} />}
      </FieldSet>
      <FieldSet disabled={busy}>
        <FieldDescription className="review-privacy"><LockKeyhole aria-hidden="true" />
          <span>{t('personalReview.privacy')} <a href="/privacy" target="_blank" rel="noopener noreferrer">{t('personalReview.notice')}</a></span>
        </FieldDescription>
        <Field orientation="horizontal">
          <input type="checkbox" required checked={accepted} id="review-ack" onChange={e => { setAccepted(e.target.checked); setError(undefined); }} />
          <FieldLabel htmlFor="review-ack">{t('personalReview.ack')}</FieldLabel>
        </Field>
        {feedback}
        <Button type="submit" disabled={busy || (mismatch && vat.length === 11)}>
          {busy ? <LoaderCircle aria-hidden="true" data-icon="inline-start" className="animate-spin" /> : <Upload data-icon="inline-start" aria-hidden="true" />}
          <span aria-live="polite">{step ? t(`personalReview.progress.${step}`) : t('personalReview.submit')}</span>
          {!busy && <ArrowRight data-icon="inline-end" aria-hidden="true" />}
        </Button>
        <FieldDescription>{t('personalReview.noActivation')}</FieldDescription>
      </FieldSet>
    </FieldGroup>
  </form>;
}

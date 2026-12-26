import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LoaderCircle } from 'lucide-react';
import { ROME_TIME_ZONE, useI18n, type MessageKey } from '@/i18n';
import { boundV1, unwrap, V1ProblemError } from '@/api/v1-client';
import { CheckField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ifMatch } from '../invoices/model';
import { Problem, Time } from '../access/shared';
import { Editor } from './editor';
import { Copy, Grants, ModeLabel } from './examples';
import { defaults, firstSaleSettings, hasLive, needsConfirmation, prepare, type Change, type Issued, type Policy, type Target } from './policy';

type Props = { target: Target; change: Change; close: () => void; changed: () => void };

export function ChangeDialog({ change, target, close, changed }: Props) {
  const { t } = useI18n();
  const [trigger] = useState(() => document.activeElement);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const fields = useRef<HTMLFieldSetElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  const app = target.installation;
  const [settings, setSettings] = useState<typeof defaults>(() => app ? { ...defaults, name: app.name, permissions: [...app.scopes],
    mode: app.livemode ? 'live' : 'test', expiry: app.expires_at ? 'grant' : '90' }
    : change.action === 'create' && change.starter ? firstSaleSettings(target, t('starter.keyName')) : defaults);
  const [review, setReview] = useState<Policy>();
  const [confirm, setConfirm] = useState(false);
  const [overlap, setOverlap] = useState('0');
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<MessageKey>();
  const [error, setError] = useState<Error>();
  // The secret stays in this dialog only. Do not retain it in a mutation cache, history or browser storage.
  const [issued, setIssued] = useState<Issued>();
  const retry = useRef<{ payload: string; id: string } | null>(null);
  const { action } = change;
  const revoke = action === 'revoke';
  const editing = action === 'create' && !review;
  const presented = action === 'create' ? review : change.item;
  const risky = review && needsConfirmation(target, review);
  const title = issued ? 'issued' : review ? 'review' : action;
  const submitLabel = editing ? 'review' : action;

  useEffect(() => {
    window.addEventListener('pagehide', close);
    return () => window.removeEventListener('pagehide', close);
  }, [close]);
  useEffect(() => {
    titleRef.current?.focus();
    fields.current?.scrollTo(0, 0);
  }, [title]);
  useEffect(() => { if (issue || error) notice.current?.focus(); }, [issue, error]);
  function once(body: unknown) {
    const payload = JSON.stringify(body);
    if (!retry.current || retry.current.payload !== payload) retry.current = { payload, id: crypto.randomUUID() };
    return { 'Idempotency-Key': retry.current.id };
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || (risky && !confirm)) return;
    if (issued) { close(); return; }
    setError(undefined); setIssue(undefined);
    if (editing) {
      const prepared = prepare(settings, target, Date.now());
      if (typeof prepared === 'string') setIssue(`developers.${prepared}`);
      else setReview(prepared);
      return;
    }
    const api = boundV1(target.company);
    const query = { owner: target.owner };
    setBusy(true);
    try {
      if (change.action === 'create') {
        if (!review) return;
        if (review.expires_at && Date.parse(review.expires_at) <= Date.now()) {
          setIssue('developers.dateError'); return;
        }
        setIssued(await unwrap(api.POST('/v1/api_keys', { params: { query, header: once(review) }, body: review })));
      } else {
        const path = { key: change.item.id };
        const header = ifMatch(change.item.version);
        if (revoke) {
          await unwrap(api.DELETE('/v1/api_keys/{key}', { params: { query, path, header } }));
          close();
        } else {
          const body = { overlap_hours: Number(overlap) };
          setIssued(await unwrap(api.POST('/v1/api_keys/{key}/roll', {
            params: { query, path, header: { ...header, ...once(body) } }, body,
          })));
        }
      }
      changed();
    } catch (failure) {
      if (failure instanceof V1ProblemError && failure.code === 'secret_already_issued') setIssue('developers.lost');
      else setError(failure as Error);
    } finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent className="access-dialog dev-dialog" showCloseButton={!busy}
      onInteractOutside={event => { if (issued || busy) event.preventDefault(); }}
      onCloseAutoFocus={event => {
        if (trigger instanceof HTMLElement && trigger.isConnected) { event.preventDefault(); trigger.focus(); }
      }}>
      <DialogHeader>
        <DialogTitle ref={titleRef} tabIndex={-1}>{t(`developers.${title}`)}</DialogTitle>
        <DialogDescription>{app && <>{app.publisher} · {app.name} · </>}{t(`developers.${target.owner}`)} · {target.name}</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => void submit(event)}>
        <fieldset ref={fields} disabled={busy} key={title}>
          {issued ? <Secret issued={issued} /> : <>
            {target.owner === 'account' && <p className="access-notice">{t('developers.accountHint', { name: target.name })}</p>}
            {editing && <Editor target={target} value={settings} update={value => { setSettings(value); setIssue(undefined); }} />}
            {presented && <>
              <div className="dev-line"><h3>{presented.name}</h3><ModeLabel policy={presented} />
                {change.action !== 'create' && <code>•••• {change.item.last4}</code>}
              </div>
              <p><code>{target.id}</code>{change.action !== 'create' && <> · <code>{change.item.id}</code></>}</p>
              <Grants policy={presented} />
              <p>{t('developers.expires')} · {presented.expires_at ? <><Time value={presented.expires_at} /> ({ROME_TIME_ZONE})</> : t('developers.never')}</p>
            </>}
            {review && <>
              {review.kind === 'management' && <p>{t('developers.managementHint')}</p>}
              {hasLive(review) && <p className="field-warning">{t('developers.liveHint')}</p>}
              {!review.expires_at && <p className="field-warning">{t('developers.permanent')}</p>}
              {risky && <CheckField checked={confirm} onChange={event => setConfirm(event.target.checked)}>{t('developers.confirm')}</CheckField>}
            </>}
            {change.action === 'rotate' && <>
              <p>{t('developers.rotateHint')}</p>
              <TextField type="number" label={t('developers.overlap')} hint={t('developers.overlapHint')} required min={0} max={168} step={1}
                value={overlap} onChange={event => setOverlap(event.target.value)} />
            </>}
            {change.action === 'revoke' && <div className="field-warning">
              <p>{t('developers.revokeHint')}</p>
              {change.item.kind === 'management' && <p>{t('developers.revokeParent')}</p>}
            </div>}
            {(error || issue) && <div tabIndex={-1} ref={notice}>
              {issue ? <p className="form-failure" role="alert">{t(issue)}</p> : <Problem error={error} />}
            </div>}
          </>}
        </fieldset>
        <DialogFooter>
          {issued ? <Button type="submit">{t('developers.saved')}</Button> : <>
            <Button type="button" disabled={busy} variant="outline" onClick={() => {
              if (!review) close();
              else { setReview(undefined); setConfirm(false); setError(undefined); setIssue(undefined); }
            }}>{t(review ? 'onboarding.back' : 'common.cancel')}</Button>
            <Button type="submit" disabled={busy || (risky && !confirm) || issue === 'developers.lost'} variant={revoke ? 'destructive' : 'default'}>
              {busy && <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" />}{t(`developers.${submitLabel}`)}
            </Button>
          </>}
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

function Secret({ issued }: { issued: Issued }) {
  const { t } = useI18n();
  const [show, setShow] = useState(false);
  return <>
    <div className="dev-line"><h3>{issued.key.name}</h3><ModeLabel policy={issued.key} /><code>•••• {issued.key.last4}</code></div>
    <p>{t('developers.once')}</p>
    <div className="dev-line">
      <Copy label={t('developers.copySecret')} secret value={issued.secret} fallback={() => setShow(true)} />
      <Button variant="outline" type="button" onClick={() => setShow(!show)} aria-expanded={show}>{t(show ? 'developers.hide' : 'developers.show')}</Button>
    </div>
    {show && <code className="dev-reveal" translate="no" dir="ltr">{issued.secret}</code>}
    {issued.key.previous_expires_at && <p>{t('developers.previous')} <Time value={issued.key.previous_expires_at} /></p>}
  </>;
}

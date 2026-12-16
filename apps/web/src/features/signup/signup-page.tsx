/**
 * The sign-up entry, /signup (plan §2.1.1, PR-30): the invite code, the email and the password, the legal acceptance
 * with the onerous clauses approved by a separate control (PR-24), then the 6-digit email code, then sign-in through
 * managed login in the page's language. The pilot terms and the legal links are on screen before any field.
 */
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode, type RefObject } from 'react';
import { ArrowRight, Eye, EyeOff, LoaderCircle, MailCheck, ShieldCheck } from 'lucide-react';
import { getConfig, SIGN_UP_PENDING_KEY, signIn } from '@/auth';
import { LEGAL_PATHS } from '@/features/legal/documents';
import { errorMessage, useI18n, type MessageKey } from '@/i18n';
import { Trans } from '@/i18n/trans';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { CheckField, TextField, useFocusFirstError } from '@/components/form-fields';
import { confirmSignUp, passwordEdgeSpaces, passwordLongEnough, resendCode, signUp, SignUpError, validEmail } from './cognito';

/** The address waiting for its code (this tab only), so a reload or a later visit goes back to the code step. */
const PENDING_KEY = SIGN_UP_PENDING_KEY;
type Pending = { email: string; confirmed?: boolean };
function readPending(): Pending | undefined {
  try { const value = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null') as Pending | null; return value && typeof value.email === 'string' ? value : undefined; }
  catch { return undefined; }
}
function writePending(value: Pending | undefined) {
  try { if (value) sessionStorage.setItem(PENDING_KEY, JSON.stringify(value)); else sessionStorage.removeItem(PENDING_KEY); } catch { /* the code step then asks for the email */ }
}

/** A link to a legal text in a new tab, so the form keeps what was typed; the new tab is announced. */
function LegalLink({ to, children }: { to: keyof typeof LEGAL_PATHS; children?: ReactNode }) {
  const { t } = useI18n();
  return <a href={LEGAL_PATHS[to]} target="_blank" rel="noopener">{children}<span className="sr-only"> {t('signup.newTab')}</span></a>;
}
const legalLinks = { privacy: <LegalLink to="privacy" />, terms: <LegalLink to="terms" />, dpa: <LegalLink to="dpa" /> };

/** Moves focus to a step's title when the step changes, so screen readers announce where the user is. */
function useStepFocus<T extends HTMLElement>(step: unknown) {
  const ref = useRef<T>(null);
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } ref.current?.focus(); }, [step]);
  return ref;
}

export function SignUpPage() {
  const { t, locale } = useI18n();
  const [pending, setPending] = useState(readPending);
  const [step, setStep] = useState<'form' | 'verify' | 'confirmed'>(() => pending?.confirmed ? 'confirmed' : pending ? 'verify' : 'form');
  const title = useStepFocus<HTMLHeadingElement>(step);
  // Each step names the page (WCAG 2.4.2): "Controlla la tua email · Crea il tuo account · OpenFatture".
  useEffect(() => {
    document.title = `${title.current?.textContent ?? ''} · ${t('signup.intro.title')} · OpenFatture`;
    return () => { document.title = t('meta.title'); };
  }, [step, locale, title, t]);
  const go = (next: typeof step, value?: Pending) => { writePending(value); setPending(value); setStep(next); };
  return <main className="login-entry signup-page" id="public-content">
    <div className="login-intro">
      <Badge variant="outline">{t('signup.intro.badge')}</Badge>
      <h1>{t('signup.intro.title')}</h1>
      <p>{t('signup.intro.lead')}</p>
      <p className="pilot-note"><ShieldCheck size={18} aria-hidden="true" /><strong>{t('signup.intro.pilot')}</strong></p>
      <ol className="signup-steps">{(['account', 'email', 'company'] as const).map(key => <li key={key} aria-current={(step === 'form' && key === 'account') || (step === 'verify' && key === 'email') || (step === 'confirmed' && key === 'company') ? 'step' : undefined}>{t(`signup.intro.steps.${key}`)}</li>)}</ol>
    </div>
    <Card className="login-card signup-card">
      {!getConfig().auth.signUpEndpoint && step !== 'confirmed' && <CardContent><p role="status">{t('signup.errors.notConfigured')}</p><a className="link-button" href="/login">{t('signup.form.signIn')}</a></CardContent>}
      {getConfig().auth.signUpEndpoint && step === 'form' && <SignUpForm title={title}
        onCreated={(email, confirmed) => go(confirmed ? 'confirmed' : 'verify', { email, confirmed })}
        onHaveCode={email => go('verify', email ? { email } : undefined)} />}
      {getConfig().auth.signUpEndpoint && step === 'verify' && <VerifyStep title={title} email={pending?.email} onConfirmed={email => go('confirmed', { email, confirmed: true })} onRestart={() => go('form')} />}
      {step === 'confirmed' && <ConfirmedStep title={title} />}
    </Card>
  </main>;
}

type StepProps = { title: RefObject<HTMLHeadingElement | null> };

function SignUpForm({ title, onCreated, onHaveCode }: StepProps & { onCreated: (email: string, confirmed?: boolean) => void; onHaveCode: (email?: string) => void }) {
  const { t } = useI18n();
  const [values, setValues] = useState({ invite: '', email: '', password: '' });
  const [accepted, setAccepted] = useState({ terms: false, onerous: false });
  const [shown, setShown] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SignUpError | null>(null);
  const { form, focusFirstError } = useFocusFirstError();
  const email = values.email.trim();
  const errors: Partial<Record<'invite' | 'email' | 'password' | 'terms' | 'onerous', MessageKey>> = {
    ...(!values.invite.trim() ? { invite: 'signup.form.errors.invite' } : {}),
    ...(!validEmail(email) ? { email: 'signup.form.errors.email' } : {}),
    ...(!passwordLongEnough(values.password) ? { password: 'signup.form.errors.password' } : passwordEdgeSpaces(values.password) ? { password: 'signup.form.errors.passwordSpaces' } : {}),
    ...(!accepted.terms ? { terms: 'signup.form.errors.terms' } : {}),
    ...(!accepted.onerous ? { onerous: 'signup.form.errors.onerous' } : {}),
  };
  const shownError = (field: keyof typeof errors) => (submitted || touched[field]) && errors[field] ? t(errors[field]!) : undefined;
  const set = (field: keyof typeof values) => (event: ChangeEvent<HTMLInputElement>) => setValues(current => ({ ...current, [field]: event.target.value }));
  const blur = (field: string) => () => setTouched(current => ({ ...current, [field]: true }));
  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitted(true); setFailure(null);
    if (Object.keys(errors).length) { focusFirstError(); return; }
    setBusy(true);
    try { const result = await signUp({ email, password: values.password, inviteCode: values.invite.trim() }); onCreated(email, result.UserConfirmed); }
    catch (error) { setFailure(error instanceof SignUpError ? error : new SignUpError('unknown', 'signup.errors.generic')); setBusy(false); }
  }
  return <>
    <CardHeader><h2 className="signup-step-title" ref={title} tabIndex={-1}>{t('signup.form.title')}</h2><p className="signup-step-lead"><Trans k="signup.form.description" components={legalLinks} /></p></CardHeader>
    <CardContent>
      <form ref={form} className="signup-form" noValidate onSubmit={event => void submit(event)}>
        {submitted && Object.keys(errors).length > 0 && <p className="form-summary" role="alert">{t('signup.form.errors.summary')}</p>}
        <TextField label={t('signup.form.invite.label')} hint={t('signup.form.invite.hint')} error={shownError('invite')} value={values.invite} onChange={set('invite')} onBlur={blur('invite')} autoComplete="off" autoCapitalize="characters" spellCheck={false} required />
        <TextField label={t('signup.form.email.label')} hint={t('signup.form.email.hint')} error={shownError('email')} value={values.email} onChange={set('email')} onBlur={blur('email')} type="email" autoComplete="email" inputMode="email" required />
        <div className="password-field">
          <TextField label={t('signup.form.password.label')} hint={t('signup.form.password.hint')} error={shownError('password')} value={values.password} onChange={set('password')} onBlur={blur('password')} type={shown ? 'text' : 'password'} autoComplete="new-password" minLength={12} required />
          <Button type="button" variant="ghost" size="sm" aria-pressed={shown} onClick={() => setShown(value => !value)}>{shown ? <EyeOff data-icon="inline-start" aria-hidden="true" /> : <Eye data-icon="inline-start" aria-hidden="true" />}{t('signup.form.password.show')}</Button>
        </div>
        <CheckField checked={accepted.terms} onChange={event => setAccepted(current => ({ ...current, terms: event.target.checked }))} error={shownError('terms')} required><Trans k="signup.form.terms" components={legalLinks} /></CheckField>
        <CheckField checked={accepted.onerous} onChange={event => setAccepted(current => ({ ...current, onerous: event.target.checked }))} error={shownError('onerous')} required><Trans k="signup.form.onerous" components={legalLinks} /></CheckField>
        <p className="field-hint">{t('signup.form.onerousWhy')}</p>
        {failure && <SignUpFailure error={failure} onHaveCode={() => onHaveCode(validEmail(email) ? email : undefined)} />}
        <Button type="submit" size="lg" className="w-full" disabled={busy}>{busy ? <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" /> : null}{busy ? t('signup.form.submitting') : t('signup.form.submit')}{!busy && <ArrowRight data-icon="inline-end" aria-hidden="true" />}</Button>
      </form>
      <p className="signup-aside">{t('signup.form.haveAccount')} <a href="/login">{t('signup.form.signIn')}</a></p>
      {failure?.type !== 'UsernameExistsException' && <p className="signup-aside">{t('signup.form.haveCode')} <button type="button" className="link-button" disabled={busy} onClick={() => onHaveCode(validEmail(email) ? email : undefined)}>{t('signup.form.enterCode')}</button></p>}
    </CardContent>
  </>;
}

/** A refused sign-up: the reason in the page's language; for an existing account, the two ways forward. */
function SignUpFailure({ error, onHaveCode }: { error: SignUpError; onHaveCode: () => void }) {
  const i18n = useI18n();
  return <div className="form-failure" role="alert"><p>{errorMessage(error, i18n)}</p>{error.type === 'UsernameExistsException' && <p className="failure-actions"><button type="button" className="link-button" onClick={onHaveCode}>{i18n.t('signup.form.enterCode')}</button><a href="/login">{i18n.t('signup.form.signIn')}</a></p>}</div>;
}

function VerifyStep({ title, email: known, onConfirmed, onRestart }: StepProps & { email?: string; onConfirmed: (email: string) => void; onRestart: () => void }) {
  const { t } = useI18n();
  const [email, setEmail] = useState(known ?? '');
  const [code, setCode] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState<'confirm' | 'resend' | null>(null);
  const [failure, setFailure] = useState<SignUpError | null>(null);
  const [resent, setResent] = useState(false);
  const { form, focusFirstError } = useFocusFirstError();
  const address = email.trim(), digits = code.replace(/\s+/g, '');
  const errors = { email: !validEmail(address) ? t('signup.form.errors.email') : undefined, code: !/^\d{6}$/.test(digits) ? t('signup.verify.code.error') : undefined };
  async function confirm(event: FormEvent) {
    event.preventDefault();
    setSubmitted(true); setFailure(null); setResent(false);
    if (errors.email || errors.code) { focusFirstError(); return; }
    setBusy('confirm');
    try { await confirmSignUp(address, digits); onConfirmed(address); }
    catch (error) {
      // Confirmed already (another tab, or a second click): the account is ready.
      if (error instanceof SignUpError && error.key === 'signup.errors.alreadyConfirmed') { onConfirmed(address); return; }
      setFailure(error instanceof SignUpError ? error : new SignUpError('unknown', 'signup.errors.generic')); setBusy(null);
    }
  }
  async function resend() {
    setFailure(null); setResent(false);
    if (errors.email) { setSubmitted(true); focusFirstError(); return; }
    setBusy('resend');
    try { await resendCode(address); setResent(true); }
    catch (error) {
      if (error instanceof SignUpError && error.key === 'signup.errors.alreadyConfirmed') { onConfirmed(address); return; }
      setFailure(error instanceof SignUpError ? error : new SignUpError('unknown', 'signup.errors.generic'));
    } finally { setBusy(null); }
  }
  return <>
    <CardHeader><div className="login-card-icon"><MailCheck size={24} aria-hidden="true" /></div><h2 className="signup-step-title" ref={title} tabIndex={-1}>{t('signup.verify.title')}</h2><p className="signup-step-lead">{known ? <Trans k="signup.verify.description" params={{ email: known }} components={{ strong: <strong /> }} /> : t('signup.verify.descriptionNoEmail')}</p></CardHeader>
    <CardContent>
      <form ref={form} className="signup-form" noValidate onSubmit={event => void confirm(event)}>
        {!known && <TextField label={t('signup.form.email.label')} error={submitted ? errors.email : undefined} value={email} onChange={event => setEmail(event.target.value)} type="email" autoComplete="email" required />}
        <TextField label={t('signup.verify.code.label')} hint={t('signup.verify.code.hint')} error={submitted ? errors.code : undefined} value={code} onChange={event => setCode(event.target.value.replace(/\s+/g, ''))} inputMode="numeric" autoComplete="one-time-code" className="code-field" required />
        {failure && <div className="form-failure" role="alert"><p>{errorMessage(failure)}</p></div>}
        {resent && <p className="form-status" role="status">{t('signup.verify.resent')}</p>}
        <Button type="submit" size="lg" className="w-full" disabled={busy !== null}>{busy === 'confirm' && <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" />}{busy === 'confirm' ? t('signup.verify.submitting') : t('signup.verify.submit')}</Button>
      </form>
      <p className="signup-aside">{t('signup.verify.resendIntro')} <button type="button" className="link-button" onClick={() => void resend()} disabled={busy !== null}>{t('signup.verify.resend')}</button></p>
      <p className="signup-aside"><button type="button" className="link-button" disabled={busy !== null} onClick={onRestart}>{t('signup.verify.restart')}</button></p>
    </CardContent>
  </>;
}

function ConfirmedStep({ title }: StepProps) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function enter() {
    setBusy(true); setFailed(false);
    // Keep the address until a session actually starts. Cancelling managed login must not lose this step.
    try { await signIn(); }
    catch { setFailed(true); setBusy(false); }
  }
  return <>
    <CardHeader><div className="login-card-icon"><ShieldCheck size={24} aria-hidden="true" /></div><h2 className="signup-step-title" ref={title} tabIndex={-1}>{t('signup.confirmed.title')}</h2><p className="signup-step-lead">{t('signup.confirmed.description')}</p></CardHeader>
    <CardContent>
      <Button size="lg" className="w-full" onClick={() => void enter()} disabled={busy}>{busy && <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" />}{t('signup.confirmed.signIn')}<ArrowRight data-icon="inline-end" aria-hidden="true" /></Button>
      {failed && <p className="form-failure" role="alert">{t('public.login.failed')}</p>}
    </CardContent>
  </>;
}

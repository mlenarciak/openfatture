/** Choose an individual, limited company or developer workspace. */
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, LoaderCircle } from 'lucide-react';
import { PILOT_CONTACT } from '@/lib/pilot-contact';
import { sessionEmail } from '@/auth';
import { selectCompany } from '@/api';
import { unwrap, v1, V1ProblemError } from '@/api/v1-client';
import { flag } from '@/flags';
import { errorMessage, getI18n, useI18n, type MessageKey } from '@/i18n';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { CheckField, ChoiceField, TextField, useFocusFirstError, Why } from '@/components/form-fields';
import {
  cassaRate, cassaRateApplies, clearDraft, uncertain, fieldOf, healthCassa, idempotencyKey, identityErrors, IDENTITY_FIELDS, invoicingErrors, INVOICING_FIELDS, loadDraft,
  emptyAnswers, italianVat, nameMismatch, pathFRequest, PRESETS, rechargeApplies, resumeAt, saveDraft, screenOf, withAnswer, type CompanyCreateRequest, type Draft, type PathFAnswers, type PathFField, type Preset,
} from './draft';
import type { Me } from '@/app/signed-in';

const CompanyWizard = lazy(() => import('./company'));
export const STEPS = ['start', 'identity', 'invoicing', 'summary', 'company', 'billing', 'review', 'done', 'developer', 'sandboxes'] as const;
export type Step = (typeof STEPS)[number];
/** Where waitlist requests go (the product domain's mailbox; roadmap §2.1.2 side doors). */
export const WAITLIST = PILOT_CONTACT;

function useDraft(me: Me) {
  const subject = me.user?.subject ?? '';
  const [draft, setDraft] = useState(() => loadDraft(subject, sessionEmail()));
  const [stored, setStored] = useState(true);
  const latest = useRef(draft);
  const update = (change: (draft: Draft) => Draft) => {
    latest.current = change(latest.current);
    setStored(saveDraft(latest.current));
    setDraft(latest.current);
  };
  /** Once the company exists, the answers (personal data) leave the tab. */
  const reset = useCallback(() => {
    clearDraft();
    latest.current = loadDraft(subject, sessionEmail());
    setDraft(latest.current);
    setStored(true);
  }, [subject]);
  return [draft, update, reset, stored] as const;
}

/** A step's title; Onboarding moves focus to it when the step changes, so a screen reader starts there (UX-11). */
export const StepTitle = ({ children }: { children: ReactNode }) => <h1 tabIndex={-1}>{children}</h1>;

export function Onboarding({ me, step: requested, onCreated }: { me: Me; step: string; onCreated: () => Promise<unknown> }) {
  const navigate = useNavigate();
  const { locale, t } = useI18n();
  const [draft, update, reset, stored] = useDraft(me);
  const [sandboxes, setSandboxes] = useState<Created[]>([]);
  const [company, setCompany] = useState<string>();
  // The API's refusals by field: shown on the field until its answer changes ("Correggi" opens its screen).
  const [serverIssues, setServerIssues] = useState<Partial<Record<PathFField, string>>>({});
  const step: Step = (STEPS as readonly string[]).includes(requested) ? requested as Step : 'start';
  const resume = resumeAt(draft.f);
  const defaults = emptyAnswers(sessionEmail());
  const resumeCompany = flag('onboarding.pathS') && draft.last === 'S' && draft.s;
  const started = [...IDENTITY_FIELDS, ...INVOICING_FIELDS].some(field => draft.f[field] !== defaults[field]);
  const finished = step === 'done' && company === undefined;
  const outOfOrder = (step === 'summary' && resume !== 'summary') || (step === 'invoicing' && resume === 'identity');
  // A copied completion URL must never announce success or start an invoice in a different business.
  useEffect(() => {
    if (finished && me.memberships?.companies.length) void navigate({ to: '/', replace: true });
    else if (finished || (!company && outOfOrder)) void navigate({ to: '/onboarding/$step', params: { step: finished ? 'start' : resume }, replace: true });
  }, [finished, me, company, outOfOrder, navigate, resume]);
  // Onboarding stays mounted while the steps change (each step is a new component), so it moves the focus: to the
  // field "Correggi" names, else to the step's title, where a screen reader starts (UX-11).
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef(step);
  const fix = useRef<PathFField>(undefined);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    const field = fix.current;
    fix.current = undefined;
    (field && (root.current?.querySelector<HTMLElement>(`[name="${field}"]:checked`) ?? root.current?.querySelector<HTMLElement>(`[name="${field}"]`)) || root.current?.querySelector<HTMLElement>('h1'))?.focus();
  }, [step]);
  // Each step names the page (WCAG 2.4.2).
  useEffect(() => {
    document.title = `${root.current?.querySelector('h1')?.textContent ?? ''} · OpenFatture`;
    return () => { document.title = getI18n().t('meta.title'); };
  }, [step, locale]);
  // Once the company or the sandboxes exist, the answers (personal data) leave the tab.
  const created = (step === 'done' && company !== undefined) || (step === 'sandboxes' && sandboxes.length > 0);
  useEffect(() => { if (created) { reset(); setServerIssues({}); } }, [created, reset]);
  const go = (next: Step) => void navigate({ to: '/onboarding/$step', params: { step: next } });
  const set = (field: PathFField, value: string) => {
    const changed = withAnswer(draft.f, field, value);
    update(current => ({ ...current, f: changed, last: 'F' }));
    setServerIssues(current => Object.fromEntries(Object.entries(current).filter(([key]) => changed[key as PathFField] === draft.f[key as PathFField])));
  };
  const screen = { answers: draft.f, set, serverIssues };
  // After the creation, Back lands on Done, never on an emptied summary that could create a second company.
  const current: Step = company !== undefined && (step === 'identity' || step === 'invoicing' || step === 'summary' || step === 'company' || step === 'billing' || step === 'review') ? 'done' : step;
  const choose = (path: 'D' | 'F' | 'S') => {
    if (path !== 'D') update(current => ({ ...current, last: path }));
    go(path === 'D' ? 'developer' : path === 'S' ? 'company' : 'identity');
  };
  const complete = async (id: string) => { selectCompany(id); setCompany(id); reset(); await onCreated(); go('done'); };
  const srl = (current === 'company' || current === 'billing' || current === 'review') && (flag('onboarding.pathS')
    ? <Suspense fallback={<p role="status">{t('common.loadingWorkspaceEllipsis')}</p>}><CompanyWizard step={current} me={me} draft={draft} update={update} go={go} onCreated={complete} /></Suspense>
    : <Fork onChoose={choose} />);
  const screens: Record<Step, ReactNode> = {
    start: <Fork onChoose={choose} resume={resumeCompany ? () => go('review') : started ? () => go(resume) : undefined}
      discard={() => { if (window.confirm(t('onboarding.f.discardConfirm'))) { reset(); setServerIssues({}); } }} />,
    identity: <IdentityScreen {...screen} onBack={() => go('start')} onNext={() => go('invoicing')} />,
    invoicing: <InvoicingScreen {...screen} onBack={() => go('identity')} onNext={() => go('summary')} />,
    summary: <Summary me={me} draft={draft} update={update} go={go} onFix={field => { fix.current = field; go(screenOf(field)); }} onRefused={setServerIssues} onCreated={complete} />,
    company: srl, billing: srl, review: srl,
    done: <Done company={company} />,
    developer: flag('onboarding.pathD') ? <Developer me={me} draft={draft} update={update} onBack={() => go('start')} onDone={async created => { setSandboxes(created); await onCreated(); go('sandboxes'); }} /> : <Fork onChoose={choose} />,
    sandboxes: flag('onboarding.pathD') && sandboxes.length > 0 ? <Sandboxes created={sandboxes} /> : <Fork onChoose={choose} />,
  };
  return <div ref={root} className="onboarding" data-step={current}>
    {!stored && <p className="form-failure" role="alert">{t('onboarding.f.noStorage')}</p>}
    {finished || (!company && outOfOrder) ? <p role="status">{t('common.loadingWorkspaceEllipsis')}</p> : screens[current]}
  </div>;
}

export function Actions({ onBack, next, busy = false, nextLabel }: { onBack?: () => void; next: string; busy?: boolean; nextLabel?: ReactNode }) {
  const { t } = useI18n();
  return <div className="onboarding-actions">
    {onBack && <Button type="button" variant="outline" disabled={busy} onClick={onBack}><ArrowLeft data-icon="inline-start" aria-hidden="true" />{t('onboarding.back')}</Button>}
    <Button type="submit" disabled={busy}>{busy && <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" />}{nextLabel ?? next}{!busy && <ArrowRight data-icon="inline-end" aria-hidden="true" />}</Button>
  </div>;
}

export function Progress({ index }: { index: 1 | 2 | 3 }) {
  const { t } = useI18n();
  return <div className="onboarding-progress">
    <span className="sr-only">{t('onboarding.f.progress', { index, total: 3 })}</span>
    <ol>{(['identity', 'invoicing', 'summary'] as const).map((part, i) =>
      <li key={part} aria-current={index === i + 1 ? 'step' : undefined} data-complete={i + 1 < index || undefined}>
        <span aria-hidden="true">{i + 1 < index ? <Check size={14} /> : i + 1}</span>{t(`onboarding.f.steps.${part}`)}
      </li>)}</ol>
  </div>;
}

// --- The fork -------------------------------------------------------------------------------------------------------

function Fork({ onChoose, resume, discard }: { onChoose: (path: 'F' | 'D' | 'S') => void; resume?: () => void; discard?: () => void }) {
  const { t, locale } = useI18n();
  const [path, setPath] = useState<'F' | 'O' | 'S' | 'D' | ''>('');
  const [error, setError] = useState(false);
  const { form, focusFirstError } = useFocusFirstError();
  const soon = t('onboarding.fork.soon');
  const options = [
    { value: 'F' as const, label: t('onboarding.fork.f.label'), description: t('onboarding.fork.f.description') },
    { value: 'O' as const, label: t('onboarding.fork.o.label'), description: t('onboarding.fork.o.description'), ...(flag('onboarding.pathO') ? {} : { badge: soon }) },
    { value: 'S' as const, label: t('onboarding.fork.s.label'), description: t('onboarding.fork.s.description'), ...(flag('onboarding.pathS') ? {} : { badge: soon }) },
    { value: 'D' as const, label: t('onboarding.fork.d.label'), description: t('onboarding.fork.d.description'), ...(flag('onboarding.pathD') ? {} : { badge: soon }) },
  ];
  function submit(event: FormEvent) {
    event.preventDefault();
    if (path === 'F' || path === 'D' || (path === 'S' && flag('onboarding.pathS'))) onChoose(path);
    else { setError(true); focusFirstError(); }
  }
  return <form ref={form} noValidate onSubmit={submit}>
    <StepTitle>{t('onboarding.fork.title')}</StepTitle>
    <p className="onboarding-lead">{t('onboarding.fork.lead')}</p>
    {resume ? <section className="next-step" aria-labelledby="resume-title">
      <h2 id="resume-title">{t('onboarding.f.resumeTitle')}</h2>
      <p>{t('onboarding.f.local')}</p>
      <div className="setup-links">
        <Button type="button" onClick={resume}>{t('onboarding.f.resume')}<ArrowRight data-icon="inline-end" aria-hidden="true" /></Button>
        <Button type="button" variant="outline" onClick={discard}>{t('onboarding.f.discard')}</Button>
      </div>
    </section> : <section className="setup-tip" aria-labelledby="prep-title">
      <h2 id="prep-title">{t('onboarding.fork.prepare')}</h2>
      <p>{t(path === 'S' ? 'srl.ready' : 'onboarding.fork.ready')}</p>
      <a href={`/docs/${locale}/${path === 'S' ? 'guides/srl' : 'guides/forfettario'}/`} target="_blank" rel="noopener">{t(path === 'S' ? 'srl.companyGuide' : 'onboarding.fork.guide')} <span className="sr-only">{t('signup.newTab')}</span></a>
    </section>}
    {error && <p className="form-summary" role="alert">{t('onboarding.f.errors.summary')}</p>}
    <ChoiceField name="path" legend={t('onboarding.fork.legend')} value={path} options={options} onChange={value => { setPath(value); setError(false); }} error={error ? t('onboarding.f.errors.choose') : undefined} className="fork-cards" />
    <Actions next={t('onboarding.continue')} />
    <section className="side-doors" aria-labelledby="side-doors-title">
      <h2 id="side-doors-title">{t('onboarding.fork.sideDoors')}</h2>
      <Why summary={t('onboarding.fork.unsure.title')}><ul>{(['forfettario', 'vat', 'company'] as const).map(key => <li key={key}>{t(`onboarding.fork.unsure.${key}`)}</li>)}</ul><p>{t('onboarding.fork.unsure.ask')}</p></Why>
      <Why summary={t('onboarding.fork.otherRegime.title')}><p>{t('onboarding.fork.otherRegime.body')}</p><Waitlist subject={t('onboarding.fork.otherRegime.subject')} /></Why>
      <Why summary={t('onboarding.fork.noVat.title')}><p>{t('onboarding.fork.noVat.body')}</p><p>{t('onboarding.fork.noVat.later')}</p></Why>
      <Why summary={t('onboarding.fork.accountant.title')}><p>{t('onboarding.fork.accountant.body')}</p></Why>
    </section>
  </form>;
}

function Waitlist({ subject }: { subject: string }) {
  const { t } = useI18n();
  return <p><a href={`mailto:${WAITLIST}?subject=${encodeURIComponent(subject)}`}>{t('onboarding.fork.waitlist', { address: WAITLIST })}</a></p>;
}

// --- Path F, Screen 1 ------------------------------------------------------------------------------------------------

type ScreenProps = { answers: PathFAnswers; set: (field: PathFField, value: string) => void; serverIssues: Partial<Record<PathFField, string>>; onBack: () => void; onNext: () => void };

/**
 * Errors show once a field was left or the screen submitted, the API's refusal of an unchanged answer at once; on
 * submit, focus goes to the first wrong field.
 */
export function useScreenErrors<Field extends string>(errors: Partial<Record<Field, MessageKey>>, order: readonly Field[], serverIssues: Partial<Record<Field, string>>) {
  const { t } = useI18n();
  const [touched, setTouched] = useState<Partial<Record<Field, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const { form, focusFirstError } = useFocusFirstError();
  const shown = (field: Field) => (submitted || touched[field]) && errors[field] ? t(errors[field]!) : serverIssues[field];
  const leave = (field: Field) => () => setTouched(current => ({ ...current, [field]: true }));
  function check(event: FormEvent): boolean {
    event.preventDefault();
    setSubmitted(true);
    if (!order.some(field => errors[field])) return true;
    focusFirstError();
    return false;
  }
  return { form, shown, leave, check, focusFirstError, summary: submitted && order.some(field => errors[field]) };
}

type SharedFields = Pick<ScreenProps, 'answers' | 'set'> & Pick<ReturnType<typeof useScreenErrors<PathFField>>, 'shown' | 'leave'>;

function IdentityScreen({ answers, set, serverIssues, onBack, onNext }: ScreenProps) {
  const { t } = useI18n();
  const errors = identityErrors(answers);
  const { form, shown, leave, check, summary } = useScreenErrors<PathFField>(errors, IDENTITY_FIELDS, serverIssues);
  return <form ref={form} noValidate onSubmit={event => { if (check(event)) onNext(); }}>
    <StepTitle>{t('onboarding.f.identity.title')}</StepTitle>
    <Progress index={1} />
    <p className="onboarding-lead">{t('onboarding.f.identity.lead')}</p>
    <p className="field-hint">{t('onboarding.f.local')}</p>
    {summary && <p className="form-summary" role="alert">{t('onboarding.f.errors.summary')}</p>}
    <IdentityFields answers={answers} set={set} shown={shown} leave={leave} />
    <Actions onBack={onBack} next={t('onboarding.continue')} />
  </form>;
}

type InputField = { name: string; value: string; onChange: (event: ChangeEvent<HTMLInputElement>) => void; onBlur: () => void; error?: string };
export function AddressFields({ field, company }: { field: (name: 'street' | 'street_number' | 'postal_code' | 'city' | 'province') => InputField; company?: boolean }) {
  const { t } = useI18n();
  return <fieldset className="address-fields">
      <legend>{t(company ? 'srl.seat' : 'onboarding.f.identity.address.legend')}</legend>
      {!company && <p className="field-hint">{t('onboarding.f.identity.address.hint')}</p>}
      <div className="field-grid">
        <TextField className="wide" label={t('onboarding.f.identity.address.street')} autoComplete="address-line1" {...field('street')} />
        <TextField label={t('onboarding.f.identity.address.number')} hint={t('onboarding.f.optional')} autoComplete="off" {...field('street_number')} />
        <TextField label={t('onboarding.f.identity.address.postalCode')} inputMode="numeric" autoComplete="postal-code" maxLength={5} {...field('postal_code')} />
        <TextField label={t('onboarding.f.identity.address.city')} autoComplete="address-level2" {...field('city')} />
        <TextField label={t('onboarding.f.identity.address.province')} hint={t('onboarding.f.identity.address.provinceHint')} autoComplete="off" autoCapitalize="characters" maxLength={2} {...field('province')} />
      </div>
    </fieldset>;
}

export function IdentityFields({ answers, set, shown, leave, fixedIdentity = false }: SharedFields & { fixedIdentity?: boolean }) {
  const { t } = useI18n();
  const field = (name: PathFField) => ({ name, value: answers[name], onChange: (event: ChangeEvent<HTMLInputElement>) => set(name, event.target.value), onBlur: leave(name), error: shown(name) });
  return <>
    <div className="field-grid">
      <TextField label={t('onboarding.f.identity.vatNumber.label')} hint={t('onboarding.f.identity.vatNumber.hint')} inputMode="numeric" autoComplete="off" readOnly={fixedIdentity} {...field('vat_number')} onBlur={() => { set('vat_number', italianVat(answers.vat_number)); leave('vat_number')(); }} />
      <TextField label={t('onboarding.f.identity.taxCode.label')} hint={nameMismatch(answers) ? <span className="field-warning">{t('onboarding.f.identity.taxCode.mismatch')}</span> : t('onboarding.f.identity.taxCode.hint')} autoComplete="off" autoCapitalize="characters" spellCheck={false} readOnly={fixedIdentity} {...field('tax_code')} />
      <TextField label={t('onboarding.f.identity.firstName')} autoComplete="given-name" readOnly={fixedIdentity} {...field('first_name')} />
      <TextField label={t('onboarding.f.identity.lastName')} autoComplete="family-name" readOnly={fixedIdentity} {...field('last_name')} />
    </div>
    <p className="field-hint">{t('onboarding.f.identity.nameHint')}</p>
    <AddressFields field={field} />
    <ChoiceField name="activity_kind" legend={t('onboarding.f.identity.activity.legend')} value={answers.activity_kind} onChange={value => set('activity_kind', value)} error={shown('activity_kind')} options={[
      { value: 'professional', label: t('onboarding.f.identity.activity.professional'), description: t('onboarding.f.identity.activity.professionalHint') },
      { value: 'business', label: t('onboarding.f.identity.activity.business'), description: t('onboarding.f.identity.activity.businessHint') },
    ]} />
    <Why summary={t('onboarding.why')} context={t('onboarding.f.identity.activity.legend')}><p>{t('onboarding.f.identity.activity.why')}</p></Why>
    <TextField label={t('onboarding.f.identity.email.label')} hint={t('onboarding.f.identity.email.hint')} type="email" autoComplete="email" {...field('email')} />
  </>;
}

// --- Path F, Screen 2 ------------------------------------------------------------------------------------------------

type CodeList = { entries: { code: string; label: { it: string; en: string } }[] };
const tipoCassaQuery = { queryKey: ['v1', 'codes', 'tipo_cassa'], queryFn: () => unwrap(v1().GET('/v1/meta/codes/{list}', { params: { path: { list: 'tipo_cassa' } } })) as Promise<CodeList>, staleTime: Infinity };
/** Not a freelancer's own pension fund: INPS (TC22), ENASARCO (TC07), the employees' fund (TC13), ONAOSI (TC15), CASAGIT (TC16). */
const NOT_A_CASSA = new Set(['TC07', 'TC13', 'TC15', 'TC16', 'TC22']);
/** The funds whose Italian name is an acronym: the page adds the profession (the domain's English labels say it). */
const PROFESSIONS = ['TC08', 'TC09', 'TC10', 'TC11', 'TC12', 'TC14', 'TC17', 'TC18', 'TC19', 'TC20', 'TC21'] as const;
function useCassaName() {
  const { t, locale } = useI18n();
  return (entry: CodeList['entries'][number]) => {
    const profession = (PROFESSIONS as readonly string[]).includes(entry.code) ? entry.code as (typeof PROFESSIONS)[number] : undefined;
    return locale === 'it' && profession ? `${entry.label.it} (${t(`onboarding.f.invoicing.cassa.profession.${profession}`)})` : entry.label[locale];
  };
}
/** The professional funds a forfettario can name: the domain's TipoCassa list, without the funds of NOT_A_CASSA. */
function CassaPicker({ value, onChange, error }: { value: string; onChange: (value: string) => void; error?: string }) {
  const { t } = useI18n();
  const name = useCassaName();
  const list = useQuery(tipoCassaQuery);
  if (list.isPending) return <p className="field-hint" role="status">{t('onboarding.f.invoicing.cassa.loading')}</p>;
  if (list.error) return <div className="form-failure" role="alert"><p>{errorMessage(list.error)}</p><Button type="button" variant="outline" size="sm" onClick={() => void list.refetch()}>{t('common.retry')}</Button></div>;
  const id = 'cassa-picker';
  return <div className="text-field" data-invalid={error ? true : undefined}>
    <label htmlFor={id}>{t('onboarding.f.invoicing.cassa.label')}</label>
    <NativeSelect id={id} name="cassa" value={value} onChange={event => onChange(event.target.value)} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}>
      <NativeSelectOption value="">{t('onboarding.f.invoicing.cassa.placeholder')}</NativeSelectOption>
      {list.data.entries.filter(entry => !NOT_A_CASSA.has(entry.code)).map(entry => <NativeSelectOption key={entry.code} value={entry.code}>{name(entry)}</NativeSelectOption>)}
    </NativeSelect>
    {error && <p id={`${id}-error`} className="field-error">{error}</p>}
  </div>;
}

function InvoicingScreen({ answers, set, serverIssues, onBack, onNext }: ScreenProps) {
  const { t } = useI18n();
  const errors = invoicingErrors(answers);
  const { form, shown, leave, check, summary } = useScreenErrors<PathFField>(errors, INVOICING_FIELDS, serverIssues);
  return <form ref={form} noValidate onSubmit={event => { if (check(event)) onNext(); }}>
    <StepTitle>{t('onboarding.f.invoicing.title')}</StepTitle>
    <Progress index={2} />
    <p className="onboarding-lead">{t('onboarding.f.invoicing.lead')}</p>
    {summary && <p className="form-summary" role="alert">{t('onboarding.f.errors.summary')}</p>}
    <InvoicingFields answers={answers} set={set} shown={shown} leave={leave} />
    <Actions onBack={onBack} next={t('onboarding.continue')} />
  </form>;
}

export function InvoicingFields({ answers, set, shown, leave, managing = false, bankLocked = false }: SharedFields & { managing?: boolean; bankLocked?: boolean }) {
  const { t } = useI18n();
  const field = (name: PathFField) => ({ name, value: answers[name], onChange: (event: ChangeEvent<HTMLInputElement>) => set(name, event.target.value), onBlur: leave(name), error: shown(name) });
  const yesNo = (key: 'health' | 'recharge') => [
    { value: 'yes' as const, label: t(`onboarding.f.invoicing.${key}.yes`), description: t(`onboarding.f.invoicing.${key}.yesHint`) },
    { value: 'no' as const, label: t(`onboarding.f.invoicing.${key}.no`), description: t(`onboarding.f.invoicing.${key}.noHint`) },
  ];
  return <>
    <ChoiceField name="scheme" legend={t('onboarding.f.invoicing.scheme.legend')} value={answers.scheme} onChange={value => set('scheme', value)} error={shown('scheme')} options={(['gestione_separata', 'cassa', 'artigiani_commercianti', 'unknown'] as const).map(value => ({ value, label: t(`onboarding.f.invoicing.scheme.${value}`), description: t(`onboarding.f.invoicing.scheme.${value}Hint`) }))} />
    <Why summary={t('onboarding.why')} context={t('onboarding.f.invoicing.scheme.legend')}><p>{t('onboarding.f.invoicing.scheme.why')}</p></Why>
    {answers.scheme === 'cassa' && <CassaPicker value={answers.cassa} onChange={value => set('cassa', value)} error={shown('cassa')} />}
    {cassaRateApplies(answers) && <><TextField label={t('onboarding.f.invoicing.cassaRate.label')} hint={t('onboarding.f.invoicing.cassaRate.hint')} inputMode="decimal" autoComplete="off" {...field('cassa_rate')} /><Why summary={t('onboarding.why')} context={t('onboarding.f.invoicing.cassaRate.label')}><p>{t('onboarding.f.invoicing.cassaRate.why')}</p></Why></>}
    {(healthCassa(answers) || managing) && <><ChoiceField name="health_professional" legend={t('onboarding.f.invoicing.health.legend')} value={answers.health_professional} onChange={value => set('health_professional', value)} error={shown('health_professional')} options={yesNo('health')} /><Why summary={t('onboarding.why')} context={t('onboarding.f.invoicing.health.legend')}><p>{t('onboarding.f.invoicing.health.why')}</p></Why></>}
    {rechargeApplies(answers) && <><ChoiceField name="inps_recharge" legend={t('onboarding.f.invoicing.recharge.legend')} value={answers.inps_recharge} onChange={value => set('inps_recharge', value)} error={shown('inps_recharge')} options={yesNo('recharge')} /><Why summary={t('onboarding.why')} context={t('onboarding.f.invoicing.recharge.legend')}><p>{t('onboarding.f.invoicing.recharge.why')}</p></Why></>}
    <ChoiceField name="stamp_duty_policy" legend={t('onboarding.f.invoicing.stamp.legend')} hint={t('onboarding.f.invoicing.stamp.hint')} value={answers.stamp_duty_policy} onChange={value => set('stamp_duty_policy', value)} error={shown('stamp_duty_policy')} options={(['charge_customer', 'absorb'] as const).map(value => ({ value, label: t(`onboarding.f.invoicing.stamp.${value}`), description: t(`onboarding.f.invoicing.stamp.${value}Hint`) }))} />
    <Why summary={t('onboarding.why')} context={t('onboarding.f.invoicing.stamp.legend')}><p>{t('onboarding.f.invoicing.stamp.why')}</p></Why>
    {!managing && <><TextField label={t('onboarding.f.invoicing.nextNumber.label')} hint={t('onboarding.f.invoicing.nextNumber.hint')} inputMode="numeric" autoComplete="off" {...field('next_invoice_number')} />
    <Why summary={t('onboarding.why')} context={t('onboarding.f.invoicing.nextNumber.label')}><p>{t('onboarding.f.invoicing.nextNumber.why')}</p></Why></>}
    <TextField label={t('onboarding.f.invoicing.iban.label')} hint={t(bankLocked ? 'profile.bankLocked' : 'onboarding.f.invoicing.iban.hint')} readOnly={bankLocked} autoComplete="off" autoCapitalize="characters" spellCheck={false} {...field('iban')} />
  </>;
}

// --- Path F, summary and creation -----------------------------------------------------------------------------------

export function ProfileDetails({ answers, next, busy, go }: { answers: PathFAnswers; next?: string; busy?: boolean; go?: (step: Step) => void }) {
  const { t } = useI18n();
  const value = (text: string) => text.trim() || t('onboarding.f.summary.none');
  const scheme = answers.scheme ? t(`onboarding.f.invoicing.scheme.${answers.scheme}`) : '';
  const codes = useQuery({ ...tipoCassaQuery, enabled: answers.scheme === 'cassa' });
  const name = useCassaName();
  const cassaLabel = (code: string) => { const entry = codes.data?.entries.find(item => item.code === code); return entry ? name(entry) : code; };
  return <>
    <section className="summary-section" aria-labelledby="summary-identity">
      <div className="summary-heading"><h2 id="summary-identity">{t('onboarding.f.identity.title')}</h2>{go && <button type="button" disabled={busy} className="link-button" onClick={() => go('identity')}>{t('onboarding.f.summary.edit')}<span className="sr-only"> {t('onboarding.f.identity.title')}</span></button>}</div>
      <dl>
        <dt>{t('onboarding.f.identity.vatNumber.label')}</dt><dd>{value(italianVat(answers.vat_number))}</dd>
        <dt>{t('onboarding.f.identity.taxCode.label')}</dt><dd>{value(answers.tax_code.toUpperCase())}</dd>
        <dt>{t('onboarding.f.summary.name')}</dt><dd>{value(`${answers.first_name.trim()} ${answers.last_name.trim()}`)}</dd>
        <dt>{t('onboarding.f.identity.address.legend')}</dt><dd>{value([`${answers.street.trim()} ${answers.street_number.trim()}`.trim(), `${answers.postal_code.trim()} ${answers.city.trim()} (${answers.province.trim().toUpperCase()})`].join(', '))}</dd>
        <dt>{t('onboarding.f.identity.activity.legend')}</dt><dd>{answers.activity_kind ? t(`onboarding.f.identity.activity.${answers.activity_kind}`) : value('')}</dd>
        <dt>{t('onboarding.f.identity.email.label')}</dt><dd>{value(answers.email)}</dd>
      </dl>
    </section>
    <section className="summary-section" aria-labelledby="summary-invoicing">
      <div className="summary-heading"><h2 id="summary-invoicing">{t('onboarding.f.invoicing.title')}</h2>{go && <button type="button" disabled={busy} className="link-button" onClick={() => go('invoicing')}>{t('onboarding.f.summary.edit')}<span className="sr-only"> {t('onboarding.f.invoicing.title')}</span></button>}</div>
      <dl>
        <dt>{t('onboarding.f.invoicing.scheme.legend')}</dt><dd>{value(scheme)}{answers.scheme === 'cassa' && answers.cassa ? ` · ${cassaLabel(answers.cassa)}` : ''}</dd>
        {cassaRateApplies(answers) && <><dt>{t('onboarding.f.summary.cassaRate')}</dt><dd>{cassaRate(answers.cassa_rate) ? `${cassaRate(answers.cassa_rate)}%` : t('onboarding.f.summary.none')}</dd></>}
        {(answers.health_professional || healthCassa(answers)) && <><dt>{t('onboarding.f.summary.health')}</dt><dd>{answers.health_professional === 'yes' ? t('onboarding.f.summary.healthYes') : answers.health_professional === 'no' ? t('onboarding.f.invoicing.health.no') : value('')}</dd></>}
        <dt>{t('onboarding.f.summary.recharge')}</dt><dd>{rechargeApplies(answers) && answers.inps_recharge === 'yes' ? t('onboarding.f.summary.rechargeYes') : t('onboarding.f.summary.rechargeNo')}</dd>
        <dt>{t('onboarding.f.summary.stamp')}</dt><dd>{t(`onboarding.f.invoicing.stamp.${answers.stamp_duty_policy}`)}</dd>
        {next && <><dt>{t('onboarding.f.invoicing.nextNumber.label')}</dt><dd>{value(next)}</dd></>}
        <dt>{t('onboarding.f.invoicing.iban.label')}</dt><dd>{value(answers.iban.replace(/\s+/g, '').toUpperCase())}</dd>
      </dl>
    </section>
  </>;
}

function Summary({ go, ...props }: ReviewProps & {
  onFix: (field: PathFField) => void; onRefused: (issues: Partial<Record<PathFField, string>>) => void;
}) {
  const { t } = useI18n();
  const answers = props.draft.f;
  const local = { ...identityErrors(answers), ...invoicingErrors(answers) };
  const next = /^\d{1,9}$/.test(answers.next_invoice_number.trim()) ? String(Number(answers.next_invoice_number)) : answers.next_invoice_number;
  return <CompanyReview {...props} request={account => pathFRequest(answers, account)} fieldOf={fieldOf} fieldLabel={fieldLabel} local={local}
    onBack={() => go('invoicing')} lead={t('onboarding.f.summary.lead')}>{busy => <>
    <ProfileDetails answers={answers} next={next} busy={busy} go={go} />
    <section className="summary-section defaults" aria-labelledby="summary-defaults">
      <h2 id="summary-defaults">{t('onboarding.f.summary.defaults.title')}</h2>
      <ul>{(['regime', 'vat', 'withholding', 'stamp', 'numbering', 'test'] as const).map(key => <li key={key}><Check size={16} aria-hidden="true" /><div><strong>{t(`onboarding.f.summary.defaults.${key}.title`)}</strong><p>{t(`onboarding.f.summary.defaults.${key}.body`, { number: next.trim() || '1' })}</p></div></li>)}</ul>
    </section>
    <section className="summary-section" aria-labelledby="summary-uncertain">
      <h2 id="summary-uncertain">{t('onboarding.f.summary.uncertain.title')}</h2>
      <p className="field-hint">{t('onboarding.f.summary.uncertain.lead')}</p>
      <ul className="consent-documents">{uncertain(answers).map(id => <li key={id}>{t(`onboarding.f.summary.uncertain.${id}`)}</li>)}</ul>
    </section>
  </>}</CompanyReview>;
}

export type ReviewProps = {
  me: Me; draft: Draft; update: (change: (draft: Draft) => Draft) => void; go: (step: Step) => void;
  onCreated: (company: string) => Promise<unknown>;
};

/** One creation path for both fiscal profiles, including account selection and safe retries. */
export function CompanyReview<Field extends string>({ me, draft, update, onCreated, onRefused, onFix, onBack, request, fieldOf, fieldLabel, local, lead, children }: Omit<ReviewProps, 'go'> & {
  onRefused: (issues: Partial<Record<Field, string>>) => void; onFix: (field: Field) => void; onBack: () => void;
  request: (account?: string) => CompanyCreateRequest; fieldOf: (pointer?: string) => Field | undefined;
  fieldLabel: (field: Field) => MessageKey; local: Partial<Record<Field, MessageKey>>; lead: string; children: (busy: boolean) => ReactNode;
}) {
  type Issue = { field?: Field; text: string };
  const i18n = useI18n();
  const { t } = i18n;
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<Issue[]>([]);
  const owned = me.memberships?.accounts.filter(account => account.role === 'account_owner') ?? [];
  const account = owned.find(item => item.id === draft.account);
  const accountField = useRef<HTMLSelectElement>(null);
  const [missingAccount, setMissingAccount] = useState(false);
  const errorList = useRef<HTMLDivElement>(null);
  const localIssues: Issue[] = (Object.entries(local) as [Field, MessageKey][]).map(([field, key]) => ({ field, text: `${t(fieldLabel(field))}: ${t(key)}` }));
  const shownIssues = localIssues.length ? localIssues : issues;
  useEffect(() => { if (issues.length) errorList.current?.focus(); }, [issues]);
  async function create(event: FormEvent) {
    event.preventDefault();
    if (localIssues.length) { errorList.current?.focus(); return; }
    if (busy) return;
    if (owned.length > 1 && !account) { setMissingAccount(true); accountField.current?.focus(); return; }
    const body = request(account?.id);
    const keyed = idempotencyKey(draft, body);
    update(() => keyed.draft);
    setBusy(true); setIssues([]);
    try {
      const company = await unwrap(v1().POST('/v1/companies', { body, params: { header: { 'Idempotency-Key': keyed.key } } }));
      await onCreated(company.id);
    } catch (error) {
      const problem = error instanceof V1ProblemError ? error.problem : undefined;
      const items = problem?.errors?.map(item => ({ field: fieldOf(item.pointer), text: item.detail ?? problem.detail ?? '' })) ?? [];
      onRefused(Object.fromEntries(items.flatMap(item => item.field ? [[item.field, item.text]] : [])) as Partial<Record<Field, string>>);
      setIssues(items.length ? items.map(item => item.field ? { ...item, text: `${t(fieldLabel(item.field))}: ${item.text}` } : item) : [{ text: errorMessage(error, i18n) }]);
      setBusy(false);
    }
  }
  return <form noValidate onSubmit={event => void create(event)}>
    <StepTitle>{t('onboarding.f.summary.title')}</StepTitle>
    <Progress index={3} />
    <p className="onboarding-lead">{lead}</p>
    {owned.length > 1 && <div className="text-field" data-invalid={missingAccount || undefined}>
      <label htmlFor="account">{t('onboarding.f.summary.account')}</label>
      <NativeSelect id="account" ref={accountField} value={account?.id ?? ''} disabled={busy} required
        aria-invalid={missingAccount || undefined} aria-describedby={missingAccount ? 'account-error' : undefined}
        onChange={event => { update(current => ({ ...current, account: event.target.value })); setMissingAccount(false); }}>
        <NativeSelectOption value="">{t('onboarding.f.summary.chooseAccount')}</NativeSelectOption>
        {owned.map(item => <NativeSelectOption key={item.id} value={item.id}>{item.name} · {item.id.slice(-6)}</NativeSelectOption>)}
      </NativeSelect>
      {missingAccount && <p className="field-error" id="account-error" role="alert">{t('onboarding.f.summary.chooseAccount')}</p>}
    </div>}
    {shownIssues.length > 0 && <div ref={errorList} tabIndex={-1} className="form-failure" role="alert"><p>{t('onboarding.f.summary.issues')}</p><ul>{shownIssues.map((issue, index) => <li key={index}>{issue.text}{issue.field && <> <button type="button" className="link-button" onClick={() => onFix(issue.field!)}>{t('onboarding.f.summary.fix')}<span className="sr-only"> {t(fieldLabel(issue.field))}</span></button></>}</li>)}</ul></div>}
    {children(busy)}
    <Actions onBack={onBack} next={t('onboarding.f.summary.create')} busy={busy} nextLabel={busy ? t('onboarding.f.summary.creating') : undefined} />
  </form>;
}

export const LABELS: Record<PathFField, MessageKey> = {
  vat_number: 'onboarding.f.identity.vatNumber.label', tax_code: 'onboarding.f.identity.taxCode.label', first_name: 'onboarding.f.identity.firstName', last_name: 'onboarding.f.identity.lastName',
  street: 'onboarding.f.identity.address.street', street_number: 'onboarding.f.identity.address.number', postal_code: 'onboarding.f.identity.address.postalCode', city: 'onboarding.f.identity.address.city', province: 'onboarding.f.identity.address.province',
  activity_kind: 'onboarding.f.identity.activity.legend', email: 'onboarding.f.identity.email.label', scheme: 'onboarding.f.invoicing.scheme.legend', cassa: 'onboarding.f.invoicing.cassa.label', cassa_rate: 'onboarding.f.invoicing.cassaRate.label',
  health_professional: 'onboarding.f.invoicing.health.legend', inps_recharge: 'onboarding.f.invoicing.recharge.legend', stamp_duty_policy: 'onboarding.f.invoicing.stamp.legend',
  next_invoice_number: 'onboarding.f.invoicing.nextNumber.label', iban: 'onboarding.f.invoicing.iban.label',
};
const fieldLabel = (field: PathFField) => LABELS[field];

/** The end of company creation: the profile is complete; the first invoice, in test mode, is the next step (the editor, PR-40). */
function Done({ company }: { company?: string }) {
  const { t } = useI18n();
  const editor = flag('invoices.editor');
  return <div>
    <StepTitle>{t('onboarding.done.title')}</StepTitle>
    <p className="onboarding-lead">{t('onboarding.done.lead')}</p>
    <section className="next-step" aria-labelledby="next-step-title">
      <h2 id="next-step-title">{t('onboarding.done.next')}{!editor && <Badge variant="outline" className="choice-badge">{t('onboarding.fork.soon')}</Badge>}</h2>
      <p>{t('onboarding.done.testMode')}</p>
      {editor ? <Button asChild size="lg"><Link to="/fatture/$id" params={{ id: 'nuova' }} onClick={() => { if (company) selectCompany(company); }}>{t('onboarding.done.firstInvoice')}<ArrowRight data-icon="inline-end" aria-hidden="true" /></Link></Button> : <p className="field-hint">{t('onboarding.done.editorSoon')}</p>}
    </section>
    <p><Link to="/" onClick={() => { if (company) selectCompany(company); }}>{t('onboarding.done.home')}</Link></p>
  </div>;
}

// --- Path D ----------------------------------------------------------------------------------------------------------

type Created = { preset: Preset; id: string; display_name: string };

function Developer({ me, draft, update, onBack, onDone }: { me: Me; draft: Draft; update: (change: (draft: Draft) => Draft) => void; onBack: () => void; onDone: (created: Created[]) => Promise<void> }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const { form, focusFirstError } = useFocusFirstError();
  const { account_name, presets, created } = draft.d;
  // An account the user owns already takes the sandboxes (the API picks it when there is one): its developer account,
  // else the first one; a new account, named here, only for a user who owns none.
  const owned = me.memberships?.accounts.filter(item => item.role === 'account_owner') ?? [];
  const existing = owned.find(item => item.kind === 'developer') ?? owned[0];
  // A request that may already have created the named account is replayed as it was: its name can no longer change.
  const inFlight = (() => {
    try {
      const body = draft.idempotency ? JSON.parse(draft.idempotency.body) as { sandbox_only?: boolean; preset?: Preset; account_name?: string } : undefined;
      return body?.sandbox_only && body.preset && !created[body.preset] ? body : undefined;
    } catch { return undefined; }
  })();
  const errors = { name: existing || inFlight?.account_name ? undefined : !account_name.trim() ? t('onboarding.f.errors.required') : account_name.trim().length > 200 ? t('onboarding.d.nameTooLong') : undefined, presets: presets.length ? undefined : t('onboarding.d.choosePreset') };
  const setD = (change: Partial<Draft['d']>) => update(current => ({ ...current, d: { ...current.d, ...change } }));
  async function create(event: FormEvent) {
    event.preventDefault();
    setSubmitted(true); setFailure('');
    if (errors.name || errors.presets) { focusFirstError(); return; }
    setBusy(true);
    // One sandbox per preset, in the account the first one lands in. The draft keeps what exists and the request key,
    // so a retry after a failure (or a reload) replays instead of creating twice.
    let working = draft;
    let account = Object.values(created)[0]?.account ?? existing?.id;
    try {
      for (const preset of presets) {
        if (working.d.created[preset]) continue;
        // A request that may have reached the API before a reload is sent again as it was (the account it named may
        // exist now, which would change the body and the key, and create a second sandbox).
        const pending = working.idempotency ? JSON.parse(working.idempotency.body) as { sandbox_only?: boolean; preset?: string } : undefined;
        const fresh = { sandbox_only: true as const, preset, ...(account ? { account } : { account_name: account_name.trim() }) };
        const body = pending?.sandbox_only && pending.preset === preset ? pending as typeof fresh : fresh;
        const keyed = idempotencyKey(working, body);
        const before = keyed.draft;
        update(() => before);
        const company = await unwrap(v1().POST('/v1/companies', { body, params: { header: { 'Idempotency-Key': keyed.key } } }));
        account = company.account;
        const after: Draft = { ...before, d: { ...before.d, created: { ...before.d.created, [preset]: { id: company.id, account: company.account, display_name: company.display_name } } } };
        working = after;
        update(() => after);
      }
      await onDone(PRESETS.flatMap(preset => working.d.created[preset] ? [{ preset, id: working.d.created[preset]!.id, display_name: working.d.created[preset]!.display_name }] : []));
    } catch (error) { setFailure(errorMessage(error, i18n)); setBusy(false); }
  }
  return <form ref={form} noValidate onSubmit={event => void create(event)}>
    <StepTitle>{t('onboarding.d.title')}</StepTitle>
    <p className="onboarding-lead">{t('onboarding.d.lead')}</p>
    {submitted && (errors.name || errors.presets) && <p className="form-summary" role="alert">{t('onboarding.f.errors.summary')}</p>}
    {existing ? <p className="field-hint">{t('onboarding.d.accountExisting', { name: existing.name })}</p>
      : inFlight?.account_name ? <TextField label={t('onboarding.d.name')} hint={t('onboarding.d.nameLocked')} value={inFlight.account_name} readOnly />
      : <TextField label={t('onboarding.d.name')} hint={t('onboarding.d.nameHint')} value={account_name} onChange={event => setD({ account_name: event.target.value })} error={submitted ? errors.name : undefined} autoComplete="off" />}
    <fieldset className="choice-field" aria-describedby={submitted && errors.presets ? 'presets-error' : undefined}>
      <legend>{t('onboarding.d.presets')}</legend>
      {PRESETS.map(preset => <CheckField key={preset} checked={presets.includes(preset)} aria-invalid={submitted && errors.presets ? true : undefined} onChange={event => setD({ presets: event.target.checked ? [...presets, preset] : presets.filter(item => item !== preset) })}><strong>{t(`onboarding.d.preset.${preset}.label`)}</strong> <span className="choice-description">{t(`onboarding.d.preset.${preset}.description`)}</span></CheckField>)}
      {submitted && errors.presets && <p id="presets-error" className="field-error">{errors.presets}</p>}
    </fieldset>
    {failure && <p className="form-failure" role="alert">{failure}</p>}
    <Actions onBack={onBack} next={t('onboarding.d.create')} busy={busy} />
  </form>;
}

function Sandboxes({ created }: { created: Created[] }) {
  const { t } = useI18n();
  return <div>
    <StepTitle>{t('onboarding.d.done.title')}</StepTitle>
    <p className="onboarding-lead">{t('onboarding.d.done.lead')}</p>
    <section className="next-step" aria-labelledby="key-title">
      <h2 id="key-title">{t('onboarding.d.done.key')}</h2>
      <p>{t('onboarding.d.done.hint')}</p>
      <ul className="sandbox-list">{created.map(item => <li key={item.id}>
        <strong>{item.display_name}</strong> · {t(`onboarding.d.preset.${item.preset}.label`)}<br />
        <Link to="/sviluppatori" state={{ workspaceCompany: item.id, firstSale: item.preset === 'srl' }}>
          {t(item.preset === 'srl' ? 'firstStep.open' : 'onboarding.d.done.open')}<span className="sr-only"> · {item.display_name}</span>
        </Link>
      </li>)}</ul>
    </section>
    <p><Link to="/" onClick={() => { if (created[0]) selectCompany(created[0].id); }}>{t('onboarding.done.home')}</Link></p>
  </div>;
}

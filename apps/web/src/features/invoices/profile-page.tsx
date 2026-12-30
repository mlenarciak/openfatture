import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { useBlocker } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Pencil, Save } from 'lucide-react';
import { markUnsaved } from '@/api';
import { unwrap, V1ProblemError } from '@/api/v1-client';
import { Button } from '@/components/ui/button';
import { errorMessage, LocalizedError, useI18n } from '@/i18n';
import { companyAnswers, companyFieldOf, companyFields, companyPatch, isCompany, registrationErrors, updateCompany, type CompanyField } from '../onboarding/company-model';
import { fieldOf, paymentErrors, healthCassa, identityErrors, IDENTITY_FIELDS, invoicingErrors, INVOICING_FIELDS, withAnswer, type PathFField } from '../onboarding/draft';
import { IdentityFields, InvoicingFields, ProfileDetails, useScreenErrors } from '../onboarding/onboarding';
import { bankLocked, profileAnswers, profilePatch } from '../onboarding/profile-model';
import { assertCurrent, entryKey, inspectEntry, useBilling } from './billing';
import { useRights } from '../access/rights';
import { ifMatch, type Profile } from './model';
import { PreservationPanel } from './preservation-panel';
import { Failure, PageTitle, Pending } from './routes';

const CompanyFields = lazy(() => import('../onboarding/company').then(module => ({ default: module.CompanyFields })));
const CompanyDetails = lazy(() => import('../onboarding/company').then(module => ({ default: module.CompanyDetails })));
const Handover = lazy(() => import('./handover'));
const SeriesManager = lazy(() => import('./series').then(module => ({ default: module.SeriesManager })));

/** Use the verified entry snapshot in production, including its ETag and company. */
export function ProfilePage({ company, writable, invoices }: { company: string; writable: boolean; invoices: boolean }) {
  const { t, locale } = useI18n();
  const cache = useQueryClient();
  const { api, keys, live, session, mode, check } = useBilling(company);
  const { manages } = useRights();
  const [opening, setOpening] = useState(false);
  const [editing, setEditing] = useState<Profile>();
  const [saved, setSaved] = useState(false);
  const edit = useRef<HTMLButtonElement>(null);
  const profile = useQuery({
    queryKey: keys.profile(company), enabled: !live,
    queryFn: async () => check(await unwrap(api.GET('/v1/company/profile', { params: { query: { mode } } }))),
    refetchOnWindowFocus: !editing,
  });
  const current = session?.opened.fiscal ?? profile.data;
  const title = t(live ? 'direct.profile' : 'profile.title');
  const corporate = current && isCompany(current.profile);
  function close(updated?: Profile, refreshed?: Awaited<ReturnType<typeof inspectEntry>>) {
    if (updated) {
      if (session) cache.setQueryData(entryKey(session.owner, session.subject), { ...(refreshed ?? session.opened), fiscal: updated });
      else cache.setQueryData(keys.profile(company), updated);
      void cache.invalidateQueries({ queryKey: keys.previews(company) });
      void cache.invalidateQueries({ queryKey: keys.invoices(company) });
    } else if (session) void cache.invalidateQueries({ queryKey: entryKey(session.owner, session.subject) });
    else void profile.refetch();
    setSaved(Boolean(updated));
    setEditing(undefined);
    requestAnimationFrame(() => edit.current?.focus());
  }
  return <div className="invoice-page profile-page">
    <PageTitle text={title}>{title}</PageTitle>
    <p className="onboarding-lead">{t(live ? 'direct.profileLead' : 'profile.lead')}</p>
    {editing ? <ProfileEditor company={company} snapshot={editing} close={close} />
      : profile.error ? <Failure error={profile.error} retry={() => void profile.refetch()} /> : !current ? <Pending />
        : (!corporate && current.profile.tax_regime !== 'RF19') || current.livemode !== live || current.company !== company ? <p>{t('profile.unsupported')}</p>
          : <>
            <div className="page-heading">
              {writable ? <Button ref={edit} onClick={() => { setEditing(current); setSaved(false); }}><Pencil data-icon="inline-start" aria-hidden="true" />{t('profile.edit')}</Button>
                : <p>{t('profile.readOnly')}</p>}
              <a className="link-button" href={`/docs/${locale}/guides/${corporate ? 'srl' : 'forfettario'}/`}>{t(corporate ? 'srl.companyGuide' : 'public.workflow.guide')}</a>
            </div>
            <p className="form-status-text" role="status">{saved && t(live ? 'direct.profileSaved' : 'profile.saved')}</p>
            <PreservationPanel key={company + mode} company={company} />
            {corporate ? <Suspense fallback={<Pending />}>
              <CompanyDetails answers={companyAnswers(current.profile)} live={live} />
              {invoices && <SeriesManager company={company} writable={writable} />}
            </Suspense> : <ProfileDetails answers={profileAnswers(current.profile)} />}
            {manages && <details className="summary-section min-w-0" open={opening} onToggle={event => setOpening(event.currentTarget.open)}>
              <summary className="cursor-pointer font-semibold">{t('handover.title')}</summary>
              {opening && <Suspense fallback={<Pending />}><Handover key={[company, mode, current.version].join('.')} profile={current} /></Suspense>}
            </details>}
          </>}
  </div>;
}

type ProfileField = PathFField | CompanyField;

function ProfileEditor({ company, snapshot, close }: { company: string; snapshot: Profile; close: (updated?: Profile, refreshed?: Awaited<ReturnType<typeof inspectEntry>>) => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { api, session, mode, check: inMode } = useBilling(company);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const [answers, setAnswers] = useState(() => isCompany(snapshot.profile) ? companyAnswers(snapshot.profile) : profileAnswers(snapshot.profile));
  const [server, setServer] = useState<Partial<Record<ProfileField, string>>>({});
  const [failure, setFailure] = useState<Error>();
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const failureMessage = useRef<HTMLDivElement>(null);
  const corporate = 'denomination' in answers;
  const patch = corporate ? companyPatch(snapshot.profile, answers) : profilePatch(snapshot.profile, answers);
  const dirty = Object.keys(patch).length > 0;
  const conflict = failure instanceof V1ProblemError && failure.status === 412;
  const errors = corporate ? { ...registrationErrors(answers, snapshot.profile), ...paymentErrors(answers) } : { ...identityErrors(answers), ...invoicingErrors(answers) };
  const { form, check, shown, leave, focusFirstError, summary } = useScreenErrors<ProfileField>(errors, corporate ? companyFields : [...IDENTITY_FIELDS, ...INVOICING_FIELDS], server);
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => { if (failure) failureMessage.current?.focus(); }, [failure]);
  useEffect(() => { markUnsaved(dirty); return () => markUnsaved(false); }, [dirty]);
  useBlocker({ shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && dirty && !window.confirm(t('profile.leave')), enableBeforeUnload: () => dirty });
  function setCompany(field: CompanyField, value: string) {
    if (!corporate) return;
    if (answers[field] !== value) setServer(current => ({ ...current, [field]: undefined }));
    setAnswers(updateCompany(answers, field, value, i18n.locale));
    if (!conflict) setFailure(undefined);
  }
  function set(field: PathFField, value: string) {
    if (corporate) return;
    const next = { ...withAnswer(answers, field, value) };
    if (!healthCassa(next) && !next.health_professional) next.health_professional = answers.health_professional;
    setAnswers(next);
    setServer(current => Object.fromEntries(Object.entries(current).filter(([key]) => next[key as PathFField] === answers[key as PathFField])));
    if (!conflict) setFailure(undefined);
  }
  async function save(event: FormEvent) {
    if (!check(event) || busy || pending.current || conflict || !dirty) return;
    const { signal } = pending.current = new AbortController();
    setBusy(true); setServer({}); setFailure(undefined);
    try {
      if (session) await assertCurrent(session, signal);
      signal.throwIfAborted();
      const updated = inMode(await unwrap(api.PATCH('/v1/company/profile', {
        params: { query: { mode }, header: ifMatch(snapshot.version) }, body: patch, signal,
      })));
      if (signal.aborted) return;
      const refreshed = session && await inspectEntry(session.owner, session.subject, signal);
      if (signal.aborted) return;
      if (updated.company !== company || updated.version < snapshot.version ||
          (session && (refreshed?.stage !== 'active' || refreshed.fiscal?.version !== updated.version ||
            ('grant' in session.opened ? !('grant' in refreshed) :
              'grant' in refreshed || refreshed.activated !== session.opened.activated || refreshed.company.updated !== session.opened.company.updated) ||
            refreshed.fiscal.profile.identity.vat_number !== snapshot.profile.identity.vat_number ||
            refreshed.fiscal.profile.identity.tax_code !== snapshot.profile.identity.tax_code))) {
        throw new LocalizedError('direct.changed');
      }
      close(updated, refreshed);
    } catch (error) {
      const issues = error instanceof V1ProblemError ? error.problem.errors ?? [] : [];
      const fields = issues.flatMap(item => {
        const name = corporate ? companyFieldOf(item.pointer) : fieldOf('/profile' + item.pointer);
        return name ? [[name, item.detail]] : [];
      });
      setServer(Object.fromEntries(fields));
      if (fields.length) focusFirstError();
      else setFailure(error as Error);
    } finally { pending.current = null; setBusy(false); }
  }
  return <form ref={form} noValidate onSubmit={event => void save(event)}>
    <h2 tabIndex={-1} ref={heading}>{t('profile.edit')}</h2>
    <p className="field-hint">{t('profile.fixed')}</p>
    {summary && <p role="alert" className="form-summary">{t('onboarding.f.errors.summary')}</p>}
    <fieldset disabled={busy || conflict} className="profile-fields">
      <legend className="sr-only">{t('profile.title')}</legend>
      {corporate ? <Suspense fallback={<Pending />}>
        <CompanyFields answers={answers} set={setCompany} shown={shown} leave={leave} managing bankLocked={bankLocked(snapshot.profile)} />
      </Suspense> : <>
        <IdentityFields answers={answers} set={set} shown={shown} leave={leave} fixedIdentity />
        <h2>{t('onboarding.f.invoicing.title')}</h2>
        <InvoicingFields answers={answers} set={set} shown={shown} leave={leave} managing bankLocked={bankLocked(snapshot.profile)} />
      </>}
    </fieldset>
    {failure && <div role="alert" className="form-failure" ref={failureMessage} tabIndex={-1}>{conflict ? t('profile.conflict') : errorMessage(failure, i18n)}</div>}
    <div className="onboarding-actions">
      <Button type="button" disabled={busy} variant="outline" onClick={() => { if (!dirty || window.confirm(t('profile.leave'))) close(); }}>{t(conflict ? 'profile.reload' : 'common.cancel')}</Button>
      <Button type="submit" disabled={!dirty || busy || conflict}>{busy ? <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" /> : <Save data-icon="inline-start" aria-hidden="true" />}{t('profile.save')}</Button>
    </div>
  </form>;
}

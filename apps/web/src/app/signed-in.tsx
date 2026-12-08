/**
 * The signed-in entry of a Cognito session (plan §2.1.1–§2.1.2, PR-30), before any workspace:
 *
 * 1. the legal texts: when `GET /v1/me/consents` reports `action_required`, the changed texts are shown and accepted
 *    (`POST /v1/me/consents`), with the onerous clauses approved by their own control (PR-24);
 * 2. the user's companies (`GET /v1/me`): none yet → onboarding (this replaces the access-pending page); some → the
 *    company home, with the account and company switcher. A user the legacy `/api` store knows keeps the legacy
 *    workspace until PR-57 retires it.
 *
 * The invoice editor (PR-40) plugs into the home; until then the home says what comes next.
 */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Building2, Check, LoaderCircle, LogOut, Plus } from 'lucide-react';
import { signOut } from '@/auth';
import { request, selectCompany, selectedCompany } from '@/api';
import { unwrap, v1, V1ProblemError, type Problem } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { flag } from '@/flags';
import { LEGAL_PATHS } from '@/features/legal/documents';
import { errorMessage, useI18n, type MessageKey } from '@/i18n';
import { Brand, LegalLinks, ThemeToggle } from '@/public-entry';
import { LocaleSwitch } from '@/components/locale-switch';
import { CheckField, useFocusFirstError } from '@/components/form-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from '@/components/ui/native-select';
import { Onboarding } from '@/features/onboarding/onboarding';

export type Me = components['schemas']['Me'];
type ConsentStatus = components['schemas']['ConsentStatus'];

/** The frame of the signed-in screens outside the workspace: brand, language, theme, sign-out, legal links. */
function Frame({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return <div className="public-page signed-in">
    <a className="skip-link" href="#signed-in-content">{t('common.skipToContent')}</a>
    <header className="public-header"><Brand /><div className="public-header-actions"><LocaleSwitch /><ThemeToggle /><Button variant="ghost" onClick={() => void signOut()}><LogOut data-icon="inline-start" aria-hidden="true" />{t('shell.signOut')}</Button></div></header>
    <main id="signed-in-content" className="signed-in-main">{children}</main>
    <footer className="public-footer"><LegalLinks /></footer>
  </div>;
}

function Waiting() {
  const { t } = useI18n();
  return <Frame><p role="status" className="signed-in-status"><LoaderCircle className="spin" aria-hidden="true" /> {t('common.loadingWorkspaceEllipsis')}</p></Frame>;
}
function Failure({ error, retry }: { error: Error; retry: () => void }) {
  const i18n = useI18n();
  return <Frame><div className="form-failure" role="alert"><p><strong>{i18n.t('common.loadFailed')}</strong></p><p>{errorMessage(error, i18n)}</p><Button variant="outline" onClick={retry}>{i18n.t('common.retry')}</Button></div></Frame>;
}

/** `legacyWorkspace`: the legacy `/api` workspace (main.tsx loads it on use), for a user that store still knows. */
export function SignedIn({ legacyWorkspace }: { legacyWorkspace: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const consents = useQuery({ queryKey: ['v1', 'consents'], queryFn: () => unwrap(v1().GET('/v1/me/consents')) });
  const ready = consents.data?.action_required === false;
  const me = useQuery({ queryKey: ['v1', 'me'], queryFn: () => unwrap(v1().GET('/v1/me')), enabled: ready });
  // The legacy store's companies (operator-provisioned before PR-30): such a user keeps the legacy workspace until
  // PR-57, whatever /v1 holds. Only a successful empty answer counts as "none": an outage never starts onboarding.
  const legacy = useQuery({ queryKey: ['companies'], queryFn: () => request<unknown[]>('/api/companies'), enabled: ready });
  const companies = me.data?.memberships?.companies ?? [];
  const legacyUser = (legacy.data?.length ?? 0) > 0;
  const onboarding = location.pathname.startsWith('/onboarding');
  const toOnboarding = me.isSuccess && legacy.isSuccess && !legacyUser && companies.length === 0 && !onboarding;
  useEffect(() => { if (toOnboarding) void navigate({ to: '/onboarding/$step', params: { step: 'start' }, replace: true }); }, [toOnboarding, navigate]);
  if (consents.isPending) return <Waiting />;
  if (consents.error) return <Failure error={consents.error} retry={() => void consents.refetch()} />;
  if (consents.data.action_required) return <ConsentUpdate status={consents.data} onAccepted={status => cache.setQueryData(['v1', 'consents'], status)} />;
  if (me.isPending || legacy.isPending) return <Waiting />;
  if (me.error) return <Failure error={me.error} retry={() => void me.refetch()} />;
  if (legacy.error) return <Failure error={legacy.error} retry={() => void legacy.refetch()} />;
  if (legacyUser) return legacyWorkspace;
  const refresh = () => cache.invalidateQueries({ queryKey: ['v1', 'me'] });
  if (onboarding) return <Frame><Onboarding me={me.data} step={location.pathname.split('/')[2] ?? 'start'} onCreated={refresh} /></Frame>;
  if (companies.length) return <Home me={me.data} />;
  return <Waiting />;
}

// --- Legal texts changed ---------------------------------------------------------------------------------------------

type Document = ConsentStatus['documents'][number]['document'];
const DOCUMENT_LINK: Record<Document, string> = { terms: LEGAL_PATHS.terms, privacy: LEGAL_PATHS.privacy, onerous_clauses: LEGAL_PATHS.terms };

/** A new version of the terms or the privacy notice, or the first acceptance through the API: read, then accept. */
function ConsentUpdate({ status, onAccepted }: { status: ConsentStatus; onAccepted: (status: ConsentStatus) => void }) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const pending = status.documents.filter(document => !document.up_to_date);
  const [checked, setChecked] = useState<Partial<Record<Document, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Error | null>(null);
  const { form, focusFirstError } = useFocusFirstError();
  const missing = pending.some(document => !checked[document.document]);
  // A user created by the operator has accepted nothing yet: the first acceptance, not an update.
  const first = status.documents.every(document => !document.accepted_version);
  async function accept(event: FormEvent) {
    event.preventDefault();
    setSubmitted(true); setFailure(null);
    if (missing) { focusFirstError(); return; }
    setBusy(true);
    const body = Object.fromEntries(pending.map(document => [`${document.document}_version`, document.current_version]));
    try { onAccepted(await unwrap(v1().POST('/v1/me/consents', { body }))); }
    catch (error) {
      // A text published while this page was open: reload the status, which names the new version.
      if (error instanceof V1ProblemError && (error.problem as Problem).code === 'legal_version_outdated') location.reload();
      setFailure(error as Error); setBusy(false);
    }
  }
  const newTab = <span className="sr-only"> {t('signup.newTab')}</span>;
  return <Frame><form ref={form} className="consent-update" noValidate onSubmit={event => void accept(event)}>
    <h1>{t(first ? 'consents.firstTitle' : 'consents.title')}</h1>
    <p className="onboarding-lead">{t(first ? 'consents.firstLead' : 'consents.lead')}</p>
    {submitted && missing && <p className="form-summary" role="alert">{t('onboarding.f.errors.summary')}</p>}
    <ul className="consent-documents">{pending.map(document => <li key={document.document}><a href={DOCUMENT_LINK[document.document]} target="_blank" rel="noopener">{t(`consents.documents.${document.document}`)}{newTab}</a> <span>{t('consents.version', { date: date(document.current_version, 'long') })}</span>{document.accepted_version && <span> · {t('consents.previous', { date: date(document.accepted_version, 'long') })}</span>}</li>)}</ul>
    {pending.map(document => <CheckField key={document.document} checked={checked[document.document] ?? false} onChange={event => setChecked(current => ({ ...current, [document.document]: event.target.checked }))} error={submitted && !checked[document.document] ? t(`consents.required.${document.document}`) : undefined}>{t(`consents.accept.${document.document}`)}</CheckField>)}
    {failure && <p className="form-failure" role="alert">{errorMessage(failure, i18n)}</p>}
    <div className="onboarding-actions">
      <Button type="button" variant="outline" onClick={() => void signOut()}>{t('consents.decline')}</Button>
      <Button type="submit" disabled={busy}>{busy && <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" />}{t('consents.submit')}<ArrowRight data-icon="inline-end" aria-hidden="true" /></Button>
    </div>
  </form></Frame>;
}

// --- The company home and the switcher ------------------------------------------------------------------------------

type Membership = NonNullable<Me['memberships']>['companies'][number];

/** The user's companies by account (several accounts: a freelancer who also works in an SRL, plan §2.1.2). */
function Switcher({ me, company, onSelect }: { me: Me; company: Membership; onSelect: (id: string) => void }) {
  const { t } = useI18n();
  const companies = me.memberships?.companies ?? [];
  const accounts = [...new Set(companies.map(item => item.account))];
  const name = (account: string) => me.memberships?.accounts.find(item => item.id === account)?.name ?? t('home.otherAccount');
  if (companies.length < 2) return null;
  const option = (item: Membership) => <NativeSelectOption key={item.id} value={item.id}>{item.display_name}{item.sandbox_only ? ` · ${t('home.sandbox')}` : ''}</NativeSelectOption>;
  return <div className="text-field switcher">
    <label htmlFor="company-switcher">{t('home.switch')}</label>
    <NativeSelect id="company-switcher" value={company.id} onChange={event => onSelect(event.target.value)}>
      {accounts.length > 1 ? accounts.map(account => <NativeSelectOptGroup key={account} label={name(account)}>{companies.filter(item => item.account === account).map(option)}</NativeSelectOptGroup>) : companies.map(option)}
    </NativeSelect>
  </div>;
}

function Home({ me }: { me: Me }) {
  const { t } = useI18n();
  const companies = me.memberships?.companies ?? [];
  const [selected, setSelected] = useState(() => selectedCompany());
  const company = companies.find(item => item.id === selected) ?? companies[0]!;
  // `/v1` calls of the workspace carry it as OpenFatture-Company (api.ts).
  useEffect(() => { selectCompany(company.id); }, [company.id]);
  const editor = flag('invoices.editor');
  const steps: { key: 'profile' | 'invoice'; done: boolean; action?: ReactNode }[] = [
    { key: 'profile', done: true },
    { key: 'invoice', done: false, action: editor ? <Button asChild><a href="/documents?new=1">{t('onboarding.done.firstInvoice')}<ArrowRight data-icon="inline-end" aria-hidden="true" /></a></Button> : <Badge variant="outline">{t('onboarding.fork.soon')}</Badge> },
  ];
  const stepText = (key: 'profile' | 'invoice', part: 'title' | 'body'): MessageKey => `home.steps.${key}.${part}`;
  return <Frame><div className="company-home">
    <Switcher me={me} company={company} onSelect={id => setSelected(id)} />
    <div className="company-heading"><span className="workspace-icon"><Building2 size={20} aria-hidden="true" /></span><div><h1>{company.display_name}</h1><p><Badge variant="secondary">{company.sandbox_only ? t('home.sandbox') : t('home.testMode')}</Badge></p></div></div>
    <p className="onboarding-lead">{company.sandbox_only ? t('home.sandboxLead') : t('home.testLead')}</p>
    <section aria-labelledby="checklist-title" className="checklist">
      <h2 id="checklist-title">{t('home.checklist')}</h2>
      <ol>{steps.map(step => <li key={step.key} data-done={step.done || undefined}>{step.done ? <Check size={18} aria-hidden="true" /> : <span className="step-dot" aria-hidden="true" />}<div><strong>{t(stepText(step.key, 'title'))}</strong>{step.done && <span className="sr-only"> {t('home.done')}</span>}<p>{t(stepText(step.key, 'body'))}</p>{step.action}</div></li>)}</ol>
    </section>
    <p><a href="/onboarding/start" className="add-company"><Plus size={16} aria-hidden="true" />{t('home.add')}</a></p>
  </div></Frame>;
}

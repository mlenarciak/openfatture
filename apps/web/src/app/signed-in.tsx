/**
 * The signed-in entry of a Cognito session (plan §2.1.1–§2.1.2, PR-30), before any workspace:
 *
 * 1. the legal texts: when `GET /v1/me/consents` reports `action_required`, the changed texts are shown and accepted
 *    (`POST /v1/me/consents`), with the onerous clauses approved by their own control (PR-24);
 * 2. the user's companies (`GET /v1/me`): none yet → onboarding (this replaces the access-pending page); some → the
 *    company home, with the account and company switcher. A user the legacy `/api` store knows keeps the legacy
 *    workspace until PR-57 retires it.
 *
 * 3. the invoice workspace (PR-40, behind `invoices.editor`): `/fatture` and `/clienti`, a chunk of its own. Every
 *    workspace screen, the home included, carries the test-mode banner and the workspace navigation.
 */
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Building2, Check, FlaskConical, LoaderCircle, LogOut, Plus } from 'lucide-react';
import { isLocalPilot, signOut } from '@/auth';
import { hasUnsaved, request, selectCompany, selectedCompany, selectedMode, selectMode } from '@/api';
import { unwrap, v1, V1ProblemError, type Problem } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { flag } from '@/flags';
import { LEGAL_PATHS } from '@/features/legal/documents';
import { errorMessage, getI18n, useI18n, type MessageKey } from '@/i18n';
import { Brand, LegalLinks, ThemeToggle } from '@/public-entry';
import { LocaleSwitch } from '@/components/locale-switch';
import { CheckField, useFocusFirstError } from '@/components/form-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from '@/components/ui/native-select';
import { Onboarding } from '@/features/onboarding/onboarding';

export type Me = components['schemas']['Me'];
type ConsentStatus = components['schemas']['ConsentStatus'];

// The invoice workspace (PR-40) loads on use: the editor, customers and the invoice page are one chunk.
const InvoiceRoutes = lazy(() => import('@/features/invoices/routes').then(module => ({ default: module.InvoiceRoutes })));
const WORKSPACE_PATH = /^\/(?:fatture|clienti)(?:\/|$)/;

/**
 * The frame of the signed-in screens: brand, language, theme, sign-out, legal links. In a company's workspace
 * (`company`), the test-mode banner, which no sandbox send can be mistaken past, and the workspace navigation.
 */
function Frame({ children, company, wide = false }: { children: ReactNode; company?: Membership; wide?: boolean }) {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const links = [{ to: '/', key: 'home' }, { to: '/fatture', key: 'invoices' }, { to: '/clienti', key: 'customers' }] as const;
  return <div className="public-page signed-in">
    <a className="skip-link" href="#signed-in-content">{t('common.skipToContent')}</a>
    <header className="public-header"><Brand /><div className="public-header-actions"><LocaleSwitch /><ThemeToggle /><Button variant="ghost" onClick={() => { if (!hasUnsaved() || window.confirm(t('invoices.editor.leave'))) void signOut(); }}><LogOut data-icon="inline-start" aria-hidden="true" />{t('shell.signOut')}</Button></div></header>
    {isLocalPilot() && <p className="pilot-strip">{t('workspace.local')}</p>}
    {company && <>
      <section className="test-banner" aria-label={t('workspace.test.title')}><FlaskConical size={18} aria-hidden="true" /><strong>{t('workspace.test.title')}</strong> <span>{t(company.sandbox_only ? 'workspace.test.sandbox' : 'workspace.test.banner')}</span></section>
      {flag('invoices.editor') && <nav className="workspace-nav" aria-label={t('workspace.nav')}>{links.map(link => {
        const current = link.to === '/' ? pathname === '/' : pathname.startsWith(link.to);
        return <Link key={link.key} to={link.to} aria-current={current ? 'page' : undefined}>{t(`workspace.${link.key}`)}</Link>;
      })}</nav>}
    </>}
    <main id="signed-in-content" className={wide ? 'signed-in-main wide' : 'signed-in-main'}>{children}</main>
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
  const legacy = useQuery({ queryKey: ['companies'], queryFn: () => isLocalPilot() ? [] : request<unknown[]>('/api/companies'), enabled: ready });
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
  if (companies.length && flag('invoices.editor') && WORKSPACE_PATH.test(location.pathname)) return <Workspace me={me.data} path={location.pathname} />;
  if (companies.length) return <Home me={me.data} />;
  return <Waiting />;
}

/**
 * The selected company, by default the first: it is set before any child's first request, as `OpenFatture-Company`
 * with `OpenFatture-Mode: test` (§2.2; live mode comes with the activation, PR-50 and PR-55).
 */
function useCompany(me: Me) {
  const companies = me.memberships?.companies ?? [];
  const [selected, setSelected] = useState(() => selectedCompany());
  const company = companies.find(item => item.id === selected) ?? companies[0]!;
  selectCompany(company.id);
  selectMode('test');
  return [company, setSelected] as const;
}

/** Set when the workspace closes ("Inizio"): the home page then takes the focus, as a new page does. */
let leftWorkspace = false;
function Workspace({ me, path }: { me: Me; path: string }) {
  const [company] = useCompany(me);
  useEffect(() => () => { leftWorkspace = true; }, []);
  return <Frame company={company} wide><Suspense fallback={<p role="status" className="signed-in-status"><LoaderCircle className="spin" aria-hidden="true" /> {getI18n().t('common.loadingWorkspaceEllipsis')}</p>}>
    <InvoiceRoutes key={company.id} company={company.id} path={path} />
  </Suspense></Frame>;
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
  const [company, setSelected] = useCompany(me);
  const editor = flag('invoices.editor');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (leftWorkspace) heading.current?.focus(); leftWorkspace = false; }, []);
  // The first invoice is done once the company has any (test) invoice.
  const any = useQuery({ queryKey: ['v1', company.id, selectedMode() ?? 'test', 'invoices', { limit: 1 }], queryFn: () => unwrap(v1().GET('/v1/invoices', { params: { query: { limit: 1 } } })), enabled: editor, refetchOnMount: 'always' });
  const invoiced = (any.data?.data.length ?? 0) > 0;
  const steps: { key: 'profile' | 'invoice'; done: boolean; action?: ReactNode }[] = [
    { key: 'profile', done: true },
    { key: 'invoice', done: invoiced, action: !editor ? <Badge variant="outline">{t('onboarding.fork.soon')}</Badge> : invoiced
      ? <Button asChild variant="outline"><Link to="/fatture">{t('home.steps.invoice.list')}<ArrowRight data-icon="inline-end" aria-hidden="true" /></Link></Button>
      : <Button asChild><Link to="/fatture/$id" params={{ id: 'nuova' }}>{t('onboarding.done.firstInvoice')}<ArrowRight data-icon="inline-end" aria-hidden="true" /></Link></Button> },
  ];
  const stepText = (key: 'profile' | 'invoice', part: 'title' | 'body' | 'bodySoon' | 'bodyDone'): MessageKey => `home.steps.${key}.${part}` as MessageKey;
  return <Frame company={company}><div className="company-home">
    <Switcher me={me} company={company} onSelect={id => setSelected(id)} />
    <div className="company-heading"><span className="workspace-icon"><Building2 size={20} aria-hidden="true" /></span><div><h1 ref={heading} tabIndex={-1}>{company.display_name}</h1><p><Badge variant="secondary">{company.sandbox_only ? t('home.sandbox') : t('home.testMode')}</Badge></p></div></div>
    <p className="onboarding-lead">{company.sandbox_only ? t('home.sandboxLead') : t('home.testLead')}</p>
    <section aria-labelledby="checklist-title" className="checklist">
      <h2 id="checklist-title">{t('home.checklist')}</h2>
      <ol>{steps.map(step => <li key={step.key} data-done={step.done || undefined}>{step.done ? <Check size={18} aria-hidden="true" /> : <span className="step-dot" aria-hidden="true" />}<div><strong>{t(stepText(step.key, 'title'))}</strong>{step.done && <span className="sr-only"> {t('home.done')}</span>}<p>{t(stepText(step.key, step.key === 'invoice' && !editor ? 'bodySoon' : step.key === 'invoice' && invoiced ? 'bodyDone' : 'body'))}</p>{step.action}</div></li>)}</ol>
    </section>
    <p><a href="/onboarding/start" className="add-company"><Plus size={16} aria-hidden="true" />{t('home.add')}</a></p>
  </div></Frame>;
}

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
 *    practice screen carries the test-mode banner. An owner with a verified direct mandate enters the verified company workspace. Fiscal actions remain explicit.
 */
import './browser-validation';
import '@/features/access/personal-review.css';
import '@/features/invoices/direct.css';
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Building2, Check, FlaskConical, LoaderCircle, LogOut, Plus, ShieldCheck } from 'lucide-react';
import { getConfig, isLocalPilot, isPublicDemo, signOut } from '@/auth';
import { hasUnsaved, request, selectCompany, selectedCompany, selectMode } from '@/api';
import { boundV1, unwrap, v1, V1ProblemError, type Problem } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { flag } from '@/flags';
import { LEGAL_PATHS } from '@/features/legal/documents';
import { errorMessage, useI18n } from '@/i18n';
import { Brand, LegalLinks, ThemeToggle } from '@/public-entry';
import { LocaleSwitch } from '@/components/locale-switch';
import { CheckField, useFocusFirstError } from '@/components/form-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogTrigger } from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from '@/components/ui/native-select';
import { euro } from '@/features/invoices/money';
import { nextListRefresh, statusLabel } from '@/features/invoices/model';
import { monitorRights, Rights, rightsFor, type Membership } from '@/features/access/rights';
import { useCompanyTerms } from '@/features/access/access-clock';
import { Denied, GrantLabel, Loading } from '@/features/access/shared';
import { Inbox } from '@/features/access/inbox';
import { DeveloperStep, OwnerStep } from '@/features/access/home-setup';
import { Onboarding } from '@/features/onboarding/onboarding';
import { liveChoice, liveRights } from '@/features/access/live-grant';
import { DirectSession, entryKey, inspectEntry, useBilling } from '@/features/invoices/billing';

export type Me = components['schemas']['Me'];
type ConsentStatus = components['schemas']['ConsentStatus'];

// The invoice workspace (PR-40) loads on use: the editor, customers and the invoice page are one chunk.
const InvoiceRoutes = lazy(() => import('@/features/invoices/routes').then(module => ({ default: module.InvoiceRoutes })));
const ReviewQueue = lazy(() => import('@/features/access/review-queue'));
const Studio = lazy(() => import('@/features/access/studio').then(module => ({ default: module.Studio })));
const Team = lazy(() => import('@/features/access/team').then(module => ({ default: module.Team })));
const Dispatch = lazy(() => import('@/features/access/dispatch').then(module => ({ default: module.Dispatch })));
const LiveMonitor = lazy(() => import('@/features/access/live-monitor'));
const Developers = lazy(() => import('@/features/developers/console').then(module => ({ default: module.Developers })));
const PersonalReview = lazy(() => import('@/features/access/personal-review'));
const hosted = () => getConfig().auth.mode === 'cognito' && !isPublicDemo() && flag('invoices.editor');
const canReview = (company?: Membership) => company?.role === 'owner' && !company.sandbox_only && hosted();
const WORKSPACE_PATH = /^\/(?:fatture|preventivi|ddt|ricevute|estero|scadenziario|clienti|catalogo|profilo|studio|team|sviluppatori)(?:\/|$)/;

function sections(company: Membership, live = false, regime?: string) {
  const rights = rightsFor(company);
  return [
    { to: '/', key: 'home', visible: true },
    { to: live ? '/reale/fatture' : '/fatture', key: 'invoices', visible: rights.invoices },
    { to: live ? '/reale/preventivi' : '/preventivi', key: 'quotes', visible: rights.quotes },
    { to: live ? '/reale/ddt' : '/ddt', key: 'deliveries', visible: rights.deliveries && regime !== 'RF19' },
    { to: live ? '/reale/ricevute' : '/ricevute', key: 'received', visible: rights.received },
    { to: live ? '/reale/estero' : '/estero', key: 'foreign', visible: rights.foreign },
    { to: live ? '/reale/scadenziario' : '/scadenziario', key: 'balances', visible: rights.collections && (rights.invoices || rights.received) },
    { to: live ? '/reale/clienti' : '/clienti', key: 'customers', visible: rights.customers },
    { to: live ? '/reale/catalogo' : '/catalogo', key: 'products', visible: rights.products },
    { to: live ? '/reale/profilo' : '/profilo', key: 'profile', visible: rights.profile },
    { to: live ? '/reale/team' : '/team', key: 'team', visible: rights.manages },
    { to: live ? '/reale/sviluppatori' : '/sviluppatori', key: 'developers', visible: rights.manages },
    { to: live ? '/reale/studio' : '/studio', key: 'studio', visible: flag('multiTenant') },
  ] as const;
}

/**
 * The frame of the signed-in screens: brand, language, theme, sign-out, legal links. In a company's workspace
 * (`company`), the test-mode banner, which no sandbox send can be mistaken past, and the workspace navigation.
 */
function Frame({ children, company, wide = false }: { children: ReactNode; company?: Membership; wide?: boolean }) {
  const { t } = useI18n();
  const { pathname } = useLocation();
  return <div className="public-page signed-in">
    <a className="skip-link" href="#signed-in-content">{t('common.skipToContent')}</a>
    <header className="public-header"><Brand workspace={!!company} /><div className="public-header-actions"><LocaleSwitch /><ThemeToggle /><Button variant="ghost" onClick={() => { if (!hasUnsaved() || window.confirm(t('invoices.editor.leave'))) void signOut(); }}><LogOut data-icon="inline-start" aria-hidden="true" />{t('shell.signOut')}</Button></div></header>
    {isLocalPilot() && <p className="pilot-strip">{t('workspace.local')}</p>}
    {company && !pathname.startsWith('/reale/') && <>
      {pathname === '/attivazione' ? null : pathname === '/team' ? <section className="test-banner" aria-label={t('access.team')}>
        <strong>{t('access.team')}</strong> <span>{t(company.sandbox_only ? 'accessReview.sandboxNotice' : 'accessReview.sharedNotice')}</span>
      </section> : pathname === '/sviluppatori' ? <section className="test-banner" aria-label={t('developers.keys')}>
        <strong>{t('developers.keys')}</strong> <span>{t('developers.warning')}</span>
      </section> : <section className="test-banner" aria-label={t('workspace.test.title')}>
        <FlaskConical size={18} aria-hidden="true" /><strong>{t('workspace.test.title')}</strong>
        <span>{t(company.sandbox_only && pathname !== '/studio' ? 'workspace.test.sandbox' : 'workspace.test.banner')}</span>
        {canReview(company) && pathname !== '/' && pathname !== '/studio' && <Button asChild size="sm" variant="outline">
          <Link to="/attivazione" state={{ workspaceCompany: company.id }}>
            <ShieldCheck data-icon="inline-start" aria-hidden="true" />{t('personalReview.entry')}
          </Link>
        </Button>}
      </section>}
      {flag('invoices.editor') && <nav className="workspace-nav" aria-label={t('workspace.nav')}>{wide && pathname !== '/' && <strong className="current-company">{company.display_name}</strong>}{sections(company).filter(link => link.visible).map(link => {
        const current = link.to === '/' ? pathname === '/' : pathname.startsWith(link.to);
        return <Link key={link.key} to={link.to} state={{ workspaceCompany: company.id }} aria-current={current ? 'page' : undefined}>{t(link.key === 'received' ? 'received.title' : `workspace.${link.key}`)}</Link>;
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
  const me = useQuery({ queryKey: ['v1', 'me'], queryFn: () => unwrap(boundV1().GET('/v1/me')), enabled: ready, refetchOnWindowFocus: 'always', refetchInterval: 60_000 });
  // The legacy store's companies (operator-provisioned before PR-30): such a user keeps the legacy workspace until
  // PR-57, whatever /v1 holds. Only a successful empty answer counts as "none": an outage never starts onboarding.
  const legacy = useQuery({ queryKey: ['companies'], queryFn: () => isLocalPilot() ? [] : request<unknown[]>('/api/companies'), enabled: ready });
  const currentMe = useCompanyTerms(me.data);
  const [chosen, setChosen] = useState<string>();
  const user = currentMe?.user?.subject;
  useEffect(() => {
    if (chosen && !currentMe?.memberships?.companies.some(item => liveChoice(item, user) === chosen)) setChosen(undefined);
  }, [chosen, currentMe, user]);
  const companies = currentMe?.memberships?.companies ?? [];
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
  if (!currentMe) return <Waiting />;
  // Old practice bookmarks may lead to the list, never to a live draft, customer or invoice.
  // Live deep links still require company state from a navigation within the workspace.
  const path = location.pathname;
  const scoped = path.startsWith('/reale/') || path === '/attivazione';
  const entry = !scoped && !onboarding;
  const selected = location.state.workspaceCompany;
  const company = entry && !selected && companies.length === 1 ? companies[0] : companies.find(item => item.id === selected);
  const selectedLive = (item?: Membership) => !!chosen && hosted() && liveChoice(item, user) === chosen;
  const direct = (item?: Membership) => item?.live_status === 'active' && (canReview(item) || selectedLive(item));
  if (entry && !selected && companies.length > 1 && companies.some(direct)) return <ChooseBusiness me={currentMe} />;
  if (scoped || (entry && direct(company))) {
    const offer = scoped && path !== '/attivazione' && hosted() && currentMe.credential.type === 'session' && liveChoice(company, user);
    if (company && offer && !selectedLive(company)) {
      return <ResumeProduction company={company} confirm={() => {
        if (offer === liveChoice(company, user)) setChosen(offer);
      }} />;
    }
    if (!company || (!canReview(company) && (!selectedLive(company) || path === '/attivazione')) || currentMe.credential.type !== 'session' || !currentMe.user?.subject) return <Frame><Denied missing={!company} /></Frame>;
    if (company.live_status !== 'active') return <Frame company={company} wide><Suspense fallback={<Loading />}>
      {path === '/attivazione' ? <PersonalReview company={company} /> : <Denied />}
    </Suspense></Frame>;
    return <PersonalArea key={JSON.stringify([currentMe.user.subject, company.account, company.id, liveChoice(company, user)])} me={currentMe}
      subject={currentMe.user.subject} owner={company} path={path.startsWith('/reale/') ? path : WORKSPACE_PATH.test(path) || path === '/attivazione' ? '/reale/fatture' : '/'} />;
  }
  const refresh = () => cache.invalidateQueries({ queryKey: ['v1', 'me'] });
  if (onboarding) return <Frame>{location.pathname === '/onboarding/start' && <Inbox />}<Onboarding me={currentMe} step={location.pathname.split('/')[2] ?? 'start'} onCreated={refresh} /></Frame>;
  // A stale history entry must never open the equivalent route in a different business.
  if (location.state.workspaceCompany && !companies.some(item => item.id === location.state.workspaceCompany) && companies.length) {
    return <Frame><Denied missing /></Frame>;
  }
  if (companies.length && flag('invoices.editor') && WORKSPACE_PATH.test(location.pathname)) return <Workspace me={currentMe} path={location.pathname} />;
  if (companies.length) return <Home me={currentMe} enter={(item, choice) => {
    if (!hosted() || !choice || choice !== liveChoice(item, currentMe.user?.subject)) return;
    setChosen(choice);
    void navigate({ to: '/', replace: true, state: { workspaceCompany: item.id } });
  }} />;
  return <Waiting />;
}

function ChooseBusiness({ me }: { me: Me }) {
  const { t } = useI18n();
  const accounts = me.memberships?.accounts ?? [];
  return <Frame><section className="company-home">
    <h1>{t('home.switch')}</h1>
    <ul className="invoice-list">{me.memberships?.companies.map(item => <li key={item.id}>
      <Link to="/" className="invoice-row" state={{ workspaceCompany: item.id }}>
        <strong>{item.display_name}</strong><span>{accounts.find(a => a.id === item.account)?.name}</span>
        <code>…{item.id.slice(-6)}</code><GrantLabel grant={item} />
      </Link>
    </li>)}</ul>
  </section></Frame>;
}

function ResumeProduction({ company, confirm }: { company: Membership; confirm: () => void }) {
  const { t } = useI18n();
  return <Frame><section className="company-home">
    <h1>{t('liveTeam.resume')}</h1>
    <p>{t('liveTeam.choice', { name: company.display_name })}</p>
    <code>{company.id}</code>
    <GrantLabel grant={company} />
    <div className="onboarding-actions">
      <Link to="/" state={{ workspaceCompany: company.id }}>{t('workspace.home')}</Link>
      <Button onClick={confirm}>{t('liveTeam.enter')}</Button>
    </div>
  </section></Frame>;
}

/** Keep the authenticated entry snapshot during an edit. Critical actions recheck it on the server. */
function PersonalArea({ me, owner, path, subject }: { me: Me; owner: Membership; path: string; subject: string }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const state = { workspaceCompany: owner.id };
  const entry = useQuery({
    queryKey: entryKey(owner, subject),
    queryFn: ({ signal }) => inspectEntry(owner, subject, signal), gcTime: 0, retry: false,
    refetchOnMount: 'always', refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  useEffect(() => () => {
    cache.removeQueries({ queryKey: ['v1', owner.id, 'live'] });
  }, [owner.id, cache]);
  if (entry.error) return <Failure error={entry.error} retry={() => void entry.refetch()} />;
  if (entry.isPaused || entry.isPending || entry.isFetching) return <Waiting />;
  const opened = entry.data;
  if (opened?.stage !== 'active') return <Frame><Denied /></Frame>;
  const screen = path.startsWith('/reale/') ? path.slice('/reale'.length) : path;
  const sectionsForUser = sections(owner, true, opened.fiscal?.profile.tax_regime).filter(link => link.visible);
  const visible = sectionsForUser.some(link => link.to === '/reale/' + screen.split('/')[1]);
  const title = t(owner.role === 'owner' ? 'direct.title' : 'liveTeam.workspace');
  const allowed = visible &&
    /^\/(?:clienti|ricevute|estero(?:\/(?:nuovo|fpu_[0-9A-HJKMNP-TV-Z]{26}))?|scadenziario|catalogo|profilo|ddt(?:\/(?:nuovo|ddt_[0-9A-HJKMNP-TV-Z]{26}))?|preventivi(?:\/(?:nuovo|qte_[0-9A-HJKMNP-TV-Z]{26}))?|fatture(?:\/(?:ricorrenti(?:\/(?:rcr|inv)_[0-9A-HJKMNP-TV-Z]{26})?|nuova|inv_[a-zA-Z0-9]+))?)$/.test(screen);
  return <Frame wide>
    <DirectSession.Provider value={{ owner, opened, subject }}>
      <Rights.Provider value={liveRights(owner)}>
        <section className="direct-bar" aria-label={title}>
          <strong><ShieldCheck size={18} aria-hidden="true" />{title}</strong>
          {owner.role !== 'owner' && <Badge variant="secondary">{t(`access.roles.${owner.role}`)}</Badge>}
          <span>{owner.display_name} · {opened.fiscal?.profile.identity.vat_number ?? owner.id}</span>
          <Switcher me={me} company={owner} onSelect={id => {
            if (!hasUnsaved() || window.confirm(t('invoices.editor.leave'))) void navigate({ to: '/', state: { workspaceCompany: id } });
          }} />
        </section>
        <nav className="workspace-nav direct-nav" aria-label={t('workspace.nav')}>
          {sectionsForUser.map(link => {
            const current = link.to === '/' ? screen === '/' : path === link.to || path.startsWith(link.to + '/');
            return <Link key={link.key} to={link.to} state={state} aria-current={current ? 'page' : undefined}>
              {t(link.key === 'received' ? 'received.title' : `workspace.${link.key}`)}
            </Link>;
          })}
        </nav>
        <Suspense fallback={<Loading />}>
          {screen === '/' ? <Dashboard me={me} company={owner} />
            : screen === '/studio' && visible ? <Studio me={me} live selected={owner.id} />
            : screen === '/team' && visible ? <><Inbox /><Team me={me} company={owner} /></>
            : screen === '/sviluppatori' && visible ? <><p className="field-warning">{t('developers.warning')}</p><Developers me={me} company={owner} live /></>
              : allowed ? <InvoiceRoutes company={owner.id} path={screen} /> : <Denied />}
        </Suspense>
      </Rights.Provider>
    </DirectSession.Provider>
  </Frame>;
}

/** Practice navigation always selects the test partition. */
function useCompany(me: Me) {
  const companies = me.memberships?.companies ?? [];
  const { state } = useLocation();
  const navigate = useNavigate();
  const company = companies.find(item => item.id === (state.workspaceCompany ?? selectedCompany())) ?? companies[0]!;
  // Remember the active membership on this history entry only. Reload and Back keep their own company's scope.
  const setSelected = (id: string) => {
    void navigate({ to: '.', replace: true, resetScroll: false, state: previous => ({ ...previous, workspaceCompany: id }) });
  };
  useEffect(() => {
    if (companies.length > 1 && state.workspaceCompany !== company.id) setSelected(company.id);
  }, [company.id, companies.length, state.workspaceCompany]);
  selectCompany(company.id);
  selectMode('test');
  return [company, setSelected] as const;
}

/** Set when the workspace closes ("Inizio"): the home page then takes the focus, as a new page does. */
let leftWorkspace = false;
function Workspace({ me, path }: { me: Me; path: string }) {
  const [company] = useCompany(me);
  useEffect(() => () => { leftWorkspace = true; }, []);
  const allowed = sections(company).some(section => section.visible && section.to === '/' + path.split('/')[1]);
  // Losing access clears open editors and dialogs, even if the user's role name did not change.
  return <Frame company={company} wide>
    <Rights.Provider key={JSON.stringify([company.id, company.role, company.scopes])} value={rightsFor(company)}>
      <Suspense fallback={<Loading />}>
        {!allowed ? <Denied /> : path === '/studio' ? <Studio me={me} />
          : path === '/team' ? <Team me={me} company={company} />
            : path === '/sviluppatori' ? <Developers me={me} company={company} />
              : <InvoiceRoutes company={company.id} path={path} />}
      </Suspense>
    </Rights.Provider>
  </Frame>;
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

/** The user's companies by account (several accounts: a freelancer who also works in an SRL, plan §2.1.2). */
function Switcher({ me, company, onSelect }: { me: Me; company: Membership; onSelect: (id: string) => void }) {
  const { t } = useI18n();
  const companies = me.memberships?.companies ?? [];
  const accounts = [...new Set(companies.map(item => item.account))];
  const name = (account: string) => me.memberships?.accounts.find(item => item.id === account)?.name ?? t('home.otherAccount');
  if (companies.length < 2) return null;
  const option = (item: Membership) => {
    const duplicate = companies.some(other => other.id !== item.id && other.display_name === item.display_name);
    return <NativeSelectOption key={item.id} value={item.id}>{item.display_name}{item.sandbox_only ? ` · ${t('home.sandbox')}` : ''}{duplicate ? ' · …' + item.id.slice(-6) : ''}</NativeSelectOption>;
  };
  return <div className="text-field switcher">
    <label htmlFor="company-switcher">{t('home.switch')}</label>
    <NativeSelect id="company-switcher" value={company.id} onChange={event => onSelect(event.target.value)}>
      {accounts.length > 1 ? accounts.map(account => <NativeSelectOptGroup key={account} label={name(account)}>{companies.filter(item => item.account === account).map(option)}</NativeSelectOptGroup>) : companies.map(option)}
    </NativeSelect>
  </div>;
}

function MonitorLink({ company, rights }: { company: Membership; rights: NonNullable<ReturnType<typeof monitorRights>> }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener('pagehide', close);
    return () => window.removeEventListener('pagehide', close);
  }, [open]);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button type="button" variant="outline">{t('monitor.open')}</Button></DialogTrigger>
    {open && <Suspense fallback={<Loading />}><LiveMonitor company={company} {...rights} /></Suspense>}
  </Dialog>;
}

function Home({ me, enter }: { me: Me; enter: (item: Membership, choice: string) => void }) {
  const { t } = useI18n();
  const [company, setSelected] = useCompany(me);
  const choice = hosted() && me.credential.type === 'session' && liveChoice(company, me.user?.subject);
  return <Frame company={company} wide><Dashboard me={me} company={company}>
    <Switcher me={me} company={company} onSelect={setSelected} />
    {choice && <section className="next-step" aria-label={t('liveTeam.enter')}>
      <p>{t('liveTeam.choice', { name: company.display_name })} · <code>{company.id}</code></p>
      <Button onClick={() => enter(company, choice)}>{t('liveTeam.enter')}</Button>
    </section>}
  </Dashboard></Frame>;
}

function Dashboard({ me, company, children }: { me: Me; company: Membership; children?: ReactNode }) {
  const { t, date, locale } = useI18n();
  const { api, live, keys, check } = useBilling(company.id);
  const target = live ? '/reale/fatture/$id' : '/fatture/$id';
  const state = { workspaceCompany: company.id };
  const rights = rightsFor(company);
  const editor = flag('invoices.editor') && rights.invoices;
  const monitor = !live && getConfig().auth.mode === 'cognito' && !isPublicDemo() && monitorRights(me, company);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (leftWorkspace) heading.current?.focus(); leftWorkspace = false; }, []);
  const recent = useQuery({
    queryKey: [...keys.lists(company.id), 'recent'], enabled: editor,
    queryFn: async ({ signal }) => {
      const result = await unwrap(api.GET('/v1/invoices', { params: { query: { limit: 3 } }, signal }));
      result.data.forEach(check);
      return result;
    },
    refetchOnMount: 'always', refetchOnWindowFocus: live ? 'always' : true, refetchOnReconnect: live ? 'always' : true,
    refetchInterval: live ? query => nextListRefresh(query.state) : false, refetchIntervalInBackground: false,
  });
  const summary = useQuery({
    queryKey: [...keys.lists(company.id), 'summary'],
    queryFn: async ({ signal }) => check(await unwrap(api.GET('/v1/invoices/summary', { signal }))),
    enabled: editor, refetchOnMount: 'always',
  });
  const year = summary.data;
  // Refresh aggregate counts once when a recent invoice actually changes state.
  const previous = useRef(recent.data);
  useEffect(() => {
    const before = previous.current;
    previous.current = recent.data;
    if (live && before && recent.data?.data.some(item => before.data.some(old => old.id === item.id && old.status !== item.status))) {
      void summary.refetch();
    }
  }, [live, recent.data, summary.refetch]);
  const drafts = year?.by_status.find(item => item.status === 'draft')?.count ?? 0;
  const attention = year?.by_status.filter(item => item.status === 'rejected' || item.status === 'transmission_failed').reduce((count, item) => count + item.count, 0) ?? 0;
  const first = recent.isSuccess && !recent.data.data.length && !recent.data.has_more;
  return <div className="company-home">
    <Inbox />
    {children}
    <div className="page-heading">
      <div className="company-heading">
        <span className="workspace-icon"><Building2 size={22} aria-hidden="true" /></span>
        <div><h1 ref={heading} tabIndex={-1}>{company.display_name}</h1><div className="grant-label">{!live && <Badge variant="secondary">{company.sandbox_only ? t('home.sandbox') : t('home.testMode')}</Badge>}
          <GrantLabel grant={company} /></div></div>
      </div>
      {editor && rights.draft && <Button asChild><Link to={target} state={state} params={{ id: 'nuova' }}><Plus data-icon="inline-start" aria-hidden="true" />{t(first && !live ? 'onboarding.done.firstInvoice' : 'invoices.list.new')}</Link></Button>}
    </div>
    {!editor || first ? <p className="onboarding-lead">{t(live ? 'direct.empty' : company.sandbox_only ? 'home.sandboxLead' : 'home.testLead')}</p> : null}
    {!live && canReview(company) && <OwnerStep company={company} />}
    {live && first && rights.manages && <p className="next-step">
      {t('preservation.beforeFirst')} <a className="link-button" href={`/docs/${locale}/guides/conservazione/`}>{t('public.preservation.guide')}</a>
    </p>}
    {!live && editor && first && !recent.isFetching && rights.manages && company.sandbox_only &&
      me.credential.type === 'session' && me.user?.subject && !isPublicDemo() &&
      <DeveloperStep key={company.id} company={company.id} />}
    {company.role === 'accountant' && me.user?.subject && me.credential.type === 'session' && !isPublicDemo() &&
      <Suspense fallback={<Loading />}><ReviewQueue key={company.id} company={company} subject={me.user.subject} live={live} /></Suspense>}
    {live && (!rights.profile || !rights.invoices) && (rights.issue || rights.send) && <p className="field-warning">{t('liveTeam.identity')}</p>}
    {!live && !rights.invoices && rights.send && <Suspense fallback={<Loading />}><Dispatch key={company.id} company={company} /></Suspense>}
    {editor && <>
      {(recent.error || summary.error) && <div role="alert" className="form-failure"><p>{t('common.loadFailed')}</p>
        <Button size="sm" variant="outline" onClick={() => { void recent.refetch(); void summary.refetch(); }}>{t('common.retry')}</Button>
      </div>}
      {year && <section className="year-summary" aria-labelledby="year-title">
        <h2 id="year-title">{t(live ? 'direct.year' : 'home.year', { year: String(year.year) })}</h2>
        {!year.complete && <p role="status" className="field-warning">{t('home.partial')}</p>}
        <dl>
          <div><dt>{t('home.amount')}</dt><dd className="money">{euro(year.document_total, locale)}</dd></div>
          <div><dt>{t('home.numbered')}</dt><dd>{year.count}</dd></div>
          <div><dt>{t('home.drafts')}</dt><dd>{drafts}</dd></div>
          <div><dt>{t('home.attention')}</dt><dd>{attention}</dd></div>
        </dl>
        <p className="field-hint">{t('home.basis')}</p>
      </section>}
      {recent.isPending ? <p role="status">{t('invoices.loading')}</p> : first && rights.draft && !live ? <section aria-labelledby="checklist-title" className="checklist">
        <h2 id="checklist-title">{t('home.checklist')}</h2>
        <ol>
          {rights.profile && <li><Check size={18} aria-hidden="true" /><div><strong><Link to="/profilo">{t('home.steps.profile.title')}</Link></strong>
            <p>{t('home.steps.profile.body')}</p></div></li>}
          {rights.customers && <li><span className="step-dot" aria-hidden="true" /><div><strong><Link to="/clienti">{t('home.customer')}</Link></strong>
            <p>{t('home.customerHint')}</p></div></li>}
          <li><span className="step-dot" aria-hidden="true" /><div><strong>{t('home.steps.invoice.title')}</strong>
            <p>{t('home.steps.invoice.body')}</p></div></li>
        </ol>
      </section> : !!recent.data?.data.length && <section className="recent-invoices" aria-labelledby="recent-title">
        <div className="page-heading"><h2 id="recent-title">{t('home.recent')}</h2><Link to={live ? '/reale/fatture' : '/fatture'} state={state}>{t('home.steps.invoice.list')}<ArrowRight size={15} aria-hidden="true" /></Link></div>
        <ul className="invoice-list">{recent.data.data.map(item => <li key={item.id}>
          <Link className="invoice-row" to={target} state={state} params={{ id: item.id }}>
            <strong>{item.customer_name}</strong><span>{item.document_type !== 'TD01' && `${item.document_type} · `}{item.number ? t('invoices.number', { number: item.number }) : t(statusLabel(item.status, live))}</span>
            <span>{date(item.date, 'long')}</span><span className="money">{euro(item.totals.document_total, locale)}</span>
            {item.number && <Badge variant="secondary" data-outcome={live ? item.status : undefined}>{t(statusLabel(item.status, live))}</Badge>}
          </Link>
        </li>)}</ul>
      </section>}
    </>}
    <div className="home-links">
      {monitor && <MonitorLink key={JSON.stringify([me.user?.subject, company.account, company.id, company.role, company.scopes, company.live_status])}
        company={company} rights={monitor} />}
      <Link to="/onboarding/$step" params={{ step: 'start' }} className="add-company"><Plus size={16} aria-hidden="true" />{t('home.add')}</Link>
      <a href={`/docs/${locale}/guides/forfettario/`}>{t('srl.personalGuide')} <ArrowRight size={15} aria-hidden="true" /></a>
      <a href={`/docs/${locale}/api/sdicoop/`}>{t('srl.guide')} <ArrowRight size={15} aria-hidden="true" /></a>
    </div>
  </div>;
}

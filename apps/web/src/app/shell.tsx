// The signed-in workspace frame: sidebar (one component for desktop and the mobile sheet), top bar, demo banner.
import { useEffect, useState } from 'react';
import { Link, Outlet, useLocation } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ArrowUpRight, Building2, ChevronDown, ChevronRight, FileText, LayoutDashboard, LoaderCircle, LogOut, Menu, Settings2, ShieldCheck, UsersRound, Wallet } from 'lucide-react';
import type { Company, Document as Invoice } from '@openfatture/domain';
import { exitDemo, getConfig, isPublicDemo, signOut, useAuthenticated } from '@/auth';
import { request, selectCompany, selectedCompany } from '@/api';
import { flag } from '@/flags';
import { useI18n, type MessageKey } from '@/i18n';
import { AccessPending, Brand, LegalLinks, PublicEntry, ThemeToggle } from '@/public-entry';
import { ErrorNotice, Loading, initials } from '@/components/app-ui';
import { LocaleSwitch } from '@/components/locale-switch';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import { Notifications, useNotifications } from './notifications';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Sheet, SheetContent, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { DocumentModal, InvoiceModal } from '@/features/documents/document-modals';
import { WorkspaceContext, useWorkspace } from './workspace';

const navItems: { to: '/' | '/documents' | '/clients' | '/payments' | '/connections'; label: MessageKey; icon: typeof LayoutDashboard }[] = [
  { to: '/', label: 'shell.nav.overview', icon: LayoutDashboard },
  { to: '/documents', label: 'shell.nav.documents', icon: FileText },
  { to: '/clients', label: 'shell.nav.clients', icon: UsersRound },
  { to: '/payments', label: 'shell.nav.payments', icon: Wallet },
  { to: '/connections', label: 'shell.nav.connections', icon: Settings2 },
];

function Sidebar({ companies, company, onSelect }: { companies: Company[]; company: Company; onSelect: (id: string) => void }) {
  const { t } = useI18n();
  const demo = isPublicDemo();
  return <>
    <Brand />
    <div className="workspace-selector"><span className="workspace-icon"><Building2 size={19} /></span><div><span className="micro-label">{t('shell.yourSpace')}</span>{flag('multiTenant') && companies.length > 1 ? <NativeSelect aria-label={t('shell.company')} value={company.id} onChange={event => onSelect(event.target.value)}>{companies.map(item => <NativeSelectOption value={item.id} key={item.id}>{item.name}</NativeSelectOption>)}</NativeSelect> : <strong>{company.name}</strong>}</div><ChevronDown size={14} /></div>
    <span className="nav-caption">{t('shell.navCaption')}</span>
    <nav aria-label={t('shell.mainNavigation')}>{navItems.map(({ to, label, icon: Icon }) => <Link key={to} to={to} activeOptions={{ exact: true }} activeProps={{ className: 'nav-link active' }} inactiveProps={{ className: 'nav-link' }}><Icon size={18} strokeWidth={1.6} /><span>{t(label)}</span>{to === '/connections' && <Badge className="nav-new" variant="outline">{t('shell.apiBadge')}</Badge>}</Link>)}</nav>
    <div className="sidebar-bottom"><div className="channel-note"><span className="channel-note-icon"><ShieldCheck size={20} /></span><strong>{t('shell.controlTitle')}</strong><p>{demo ? t('shell.controlDemo') : t('shell.controlWorkspace')}</p><Link to="/connections">{t('shell.exploreChannels')} <ArrowUpRight size={14} /></Link></div><div className="profile"><span className="avatar">{initials(company.name)}</span><div><strong>{company.name}</strong><span>{demo ? t('shell.profile.browserDemo') : getConfig().auth.mode === 'demo' ? t('shell.profile.localDemo') : t('shell.profile.workspace')}</span></div>{!demo && getConfig().auth.mode === 'cognito' && <Button className="icon-button" aria-label={t('shell.signOut')} onClick={() => void signOut()} variant="ghost" size="icon"><LogOut data-icon="inline-start" /></Button>}</div></div>
  </>;
}

function DemoBanner() {
  const { notify } = useWorkspace();
  const { t, locale } = useI18n();
  const [confirm, setConfirm] = useState(false);
  const cache = useQueryClient();
  const [pending, setPending] = useState(false);
  async function reset() {
    setPending(true);
    try { await (await import('@/demo')).resetDemoWorkspace(); await cache.invalidateQueries(); notify(t('shell.demoBanner.resetDone')); }
    catch { notify(t('shell.demoBanner.resetFailed'), true); }
    finally { setPending(false); setConfirm(false); }
  }
  return <Alert className="demo-banner" role="note">
    <FileText aria-hidden="true" />
    <AlertTitle>{t('shell.demoBanner.title')}</AlertTitle>
    <AlertDescription>
      <p>{t('shell.demoBanner.description')} <a href={`/docs/${locale}/guides/forfettario/`}>{t('public.workflow.guide')}</a></p>
    </AlertDescription>
    <div className="demo-banner-actions">
      <Dialog open={confirm} onOpenChange={value => { if (!pending) setConfirm(value); }}>
        <DialogTrigger asChild><Button variant="outline" size="sm">{t('shell.demoBanner.reset')}</Button></DialogTrigger>
        <DialogContent showCloseButton={!pending}>
          <DialogHeader>
            <DialogTitle>{t('shell.demoBanner.resetTitle')}</DialogTitle>
            <DialogDescription>{t('shell.demoBanner.resetDetail')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(false)} disabled={pending}>{t('common.cancel')}</Button>
            <Button variant="destructive" onClick={() => void reset()} disabled={pending}>
              {pending && <LoaderCircle className="spin" aria-hidden="true" data-icon="inline-start" />}{t('shell.demoBanner.reset')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Button variant="ghost" size="sm" onClick={exitDemo}>{t('shell.demoBanner.exit')}<ArrowRight data-icon="inline-end" /></Button>
    </div>
  </Alert>;
}

export function AppShell() {
  const { t, date } = useI18n();
  // Reactive: a session that ends while the workspace is open returns to the public entry (UX-07).
  const signedIn = useAuthenticated();
  const companies = useQuery({ queryKey: ['companies'], queryFn: () => request<Company[]>('/api/companies'), enabled: signedIn });
  const [companyId, setCompanyId] = useState(() => selectedCompany() ?? '');
  const notifications = useNotifications();
  const [menuOpen, setMenuOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<Invoice | null>(null);
  const location = useLocation();
  const queryClient = useQueryClient();
  const company = companies.data?.find(c => c.id === companyId) ?? companies.data?.[0];
  // Set synchronously before child queries mount so the first request uses the chosen tenant.
  if (company) selectCompany(company.id);
  useEffect(() => { setMenuOpen(false); }, [location.pathname]);
  if (!signedIn) return <PublicEntry />;
  if (companies.isPending) return <Loading />;
  if (companies.error) return <main className="boot-error"><ErrorNotice error={companies.error} retry={() => void companies.refetch()} /></main>;
  if (!company) return <AccessPending />;
  function chooseCompany(id: string) {
    setCompanyId(id);
    selectCompany(id);
    // The company's data goes; the company list and the signed-in gate's /v1 answers (signed-in.tsx) stay, or the
    // gate would wait for them again and remount the workspace on the first company.
    queryClient.removeQueries({ predicate: query => query.queryKey[0] !== 'companies' && !(query.queryKey[0] === 'v1' && ['me', 'consents'].includes(String(query.queryKey[1]))) });
  }
  const activePage = navItems.find(item => item.to === location.pathname)?.label ?? 'shell.nav.overview';
  const demoData = isPublicDemo() || getConfig().auth.mode === 'demo';
  const sidebar = <Sidebar companies={companies.data} company={company} onSelect={chooseCompany} />;
  return <WorkspaceContext.Provider value={{ company, newInvoice: () => setCreating(true), openDocument: setSelected, notify: notifications.notify }}>
    <div className="app-layout">
      <a className="skip-link" href="#main-content">{t('common.skipToContent')}</a>
      <aside className="sidebar desktop-sidebar">{sidebar}</aside>
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}><SheetContent side="left" className="mobile-sidebar"><SheetTitle className="sr-only">{t('shell.sheetTitle')}</SheetTitle><SheetDescription className="sr-only">{t('shell.sheetDescription')}</SheetDescription><div className="sidebar sidebar-mobile-content">{sidebar}</div></SheetContent></Sheet>
      <div className="main-column"><header className="topbar"><div className="breadcrumb"><Button className="icon-button mobile-menu" aria-label={t('shell.openNavigation')} aria-expanded={menuOpen} onClick={() => setMenuOpen(true)} variant="ghost" size="icon"><Menu data-icon="inline-start" /></Button><span>{t('shell.breadcrumbRoot')}</span><ChevronRight size={13} /><strong>{t(activePage)}</strong></div><div className="topbar-right"><LocaleSwitch /><ThemeToggle /><Badge className="environment-label" variant="outline"><span className="environment-dot" /><span className="environment-full">{demoData ? t('shell.environment.demo') : t('shell.environment.workspace')}</span><span className="environment-short">{demoData ? t('shell.environment.demoShort') : t('shell.environment.workspaceShort')}</span></Badge><span className="topbar-date">{date(new Date(), 'long')}</span></div></header>{isPublicDemo() && <DemoBanner />}<main id="main-content" key={company.id}><Outlet /></main><footer className="app-footer"><span>openfatture <span className="footer-divider">/</span> {t('shell.footer.tagline')}</span><LegalLinks /><span><span className="tiny-dot" /> {isPublicDemo() ? t('shell.footer.browserDemo') : getConfig().auth.mode === 'demo' ? t('shell.footer.localDemo') : t('shell.footer.connected')}</span></footer></div>
    </div>
    {creating && <InvoiceModal onClose={() => setCreating(false)} />}
    {selected && <DocumentModal invoice={selected} onClose={() => setSelected(null)} />}
    <Notifications {...notifications} />
  </WorkspaceContext.Provider>;
}

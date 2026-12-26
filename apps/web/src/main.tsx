import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createRootRoute, createRoute, createRouter, useLocation } from '@tanstack/react-router';
import { getConfig, isLocalPilot, isPublicDemo, loadConfig, subscribeAuth, authenticated, useAuthenticated } from './auth';
import { legalDocumentAt, LEGAL_PATHS } from './features/legal/documents';
import { initI18n, openWorkspace, subscribeLocale, useI18n } from './i18n';
import { AuthErrorScreen, PublicEntry, PublicPage, WorkspaceUnavailable } from './public-entry';
import './styles.css';

/** Shown only when no catalogue can be downloaded (the network is gone), so it carries both languages. */
const BOOT_FAILURE = 'Openfatture non si è caricato: controlla la connessione e ricarica la pagina. · Openfatture did not load: check your connection and reload the page.';

// Public visitors load the entry screens first; the workspace shell and its features load on entry.
const screens = () => import('./app/workspace-screens');
const AppShell = lazy(async () => {
  try {
    const [module] = await Promise.all([screens(), openWorkspace()]);
    return { default: module.AppShell };
  } catch { return { default: WorkspaceUnavailable }; }
});
const Overview = lazy(() => screens().then(module => ({ default: module.Overview })));
const Documents = lazy(() => screens().then(module => ({ default: module.Documents })));
const Clients = lazy(() => screens().then(module => ({ default: module.Clients })));
const Payments = lazy(() => screens().then(module => ({ default: module.Payments })));
const Connections = lazy(() => screens().then(module => ({ default: module.Connections })));
// The legal pages (PR-24) are public whether or not someone is signed in; their reader loads with them only.
const LegalDocumentPage = lazy(() => import('./features/legal/legal-page').then(module => ({ default: module.LegalDocumentPage })));
// Sign-up (PR-30) and, for a Cognito session, the legal acceptance, onboarding and the company home load on use.
const SignUpPage = lazy(() => import('./features/signup/signup-page').then(module => ({ default: module.SignUpPage })));
const SignedIn = lazy(async () => {
  try {
    const [module] = await Promise.all([import('./app/signed-in'), openWorkspace()]);
    return { default: module.SignedIn };
  } catch { return { default: WorkspaceUnavailable }; }
});
function EntryShell() {
  const { t } = useI18n();
  const signedIn = useAuthenticated();
  const { pathname } = useLocation();
  const legal = legalDocumentAt(pathname);
  const loading = <main className="boot-error" role="status">{t('common.loadingWorkspaceEllipsis')}</main>;
  if (legal) return <PublicPage><Suspense fallback={<main id="public-content" className="legal-page"><p role="status">{t('legal.loading')}</p></main>}><LegalDocumentPage document={legal} /></Suspense></PublicPage>;
  if (pathname === '/signup' && !signedIn) return <PublicPage><Suspense fallback={loading}><SignUpPage /></Suspense></PublicPage>;
  if (!signedIn) return <PublicEntry />;
  // The browser demos keep the legacy workspace; a session goes through the legal acceptance and onboarding first.
  return <Suspense fallback={loading}>{isLocalPilot() || (getConfig().auth.mode === 'cognito' && !isPublicDemo()) ? <SignedIn legacyWorkspace={<AppShell />} /> : <AppShell />}</Suspense>;
}
function NotFound() {
  const { t } = useI18n();
  return <main className="empty-state"><h1>{t('common.notFound.title')}</h1><a href="/">{t('common.notFound.back')}</a></main>;
}
const rootRoute = createRootRoute({ component: EntryShell });
const routes = [
  createRoute({ getParentRoute: () => rootRoute, path: '/', component: Overview }),
  createRoute({ getParentRoute: () => rootRoute, path: '/login', component: Overview }),
  createRoute({ getParentRoute: () => rootRoute, path: '/demo', component: Overview }),
  createRoute({ getParentRoute: () => rootRoute, path: '/documents', component: Documents }),
  createRoute({ getParentRoute: () => rootRoute, path: '/clients', component: Clients }),
  createRoute({ getParentRoute: () => rootRoute, path: '/payments', component: Payments }),
  createRoute({ getParentRoute: () => rootRoute, path: '/connections', component: Connections }),
  // Rendered by EntryShell (sign-up) and SignedIn (onboarding, the invoice workspace); registered so that they are not unknown routes.
  createRoute({ getParentRoute: () => rootRoute, path: '/signup', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/onboarding/$step', component: () => null }),
  // The invoice workspace (PR-40), rendered by SignedIn.
  createRoute({ getParentRoute: () => rootRoute, path: '/ddt', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/ddt/$id', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/preventivi', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/preventivi/$id', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/fatture', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/fatture/ricorrenti', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/fatture/ricorrenti/$id', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/fatture/$id', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/clienti', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/profilo', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/attivazione', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/ddt', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/ddt/$id', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/preventivi', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/preventivi/$id', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/fatture', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/fatture/ricorrenti', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/fatture/ricorrenti/$id', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/fatture/$id', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/scadenziario', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/scadenziario', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/estero', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/estero/$id', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/estero', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/estero/$id', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/ricevute', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/ricevute', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/clienti', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/catalogo', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/profilo', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/team', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/sviluppatori', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/reale/studio', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/catalogo', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/studio', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/team', component: () => null }),
  createRoute({ getParentRoute: () => rootRoute, path: '/sviluppatori', component: () => null }),
  // Rendered by EntryShell around the router's outlet; registered so that they are not unknown routes.
  ...Object.values(LEGAL_PATHS).map(path => createRoute({ getParentRoute: () => rootRoute, path, component: () => null })),
];
const buildRouter = () => createRouter({ routeTree: rootRoute.addChildren(routes), defaultNotFoundComponent: NotFound });
declare module '@tanstack/react-router' { interface Register { router: ReturnType<typeof buildRouter> } interface HistoryState { workspaceCompany?: string; firstSale?: boolean; copyInvoice?: string; reviewQueue?: 'purchase_inbox_summary' | 'transmission_exception_summary' } }

// Vite can evaluate the entry with different timestamped URLs on a cold start. A module-local flag is
// insufficient. Claim the actual container before starting the router, subscriptions or asynchronous reads.
function mount(container: HTMLElement) {
  if (container.hasAttribute('data-openfatture-mounted')) return;
  container.setAttribute('data-openfatture-mounted', '');
  const router = buildRouter();
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 20_000, retry: 1, refetchOnWindowFocus: false } } });
  // The browser demo writes its copy (activity labels, channel descriptions, bulk-request details) when it answers, in
  // the current language: refetch after a switch. Legacy `/api` text needs only the re-render `useI18n()` triggers: the
  // screens write it in the page's language from ids, structured fields and error codes (see apps/web/README.md).
  subscribeLocale(() => void queryClient.invalidateQueries());
  // A session that ends (signed out here or in another tab, or refused on refresh) leaves no data of it on screen.
  subscribeAuth(() => { if (!authenticated()) queryClient.clear(); });

  const root = createRoot(container);
  // The catalogue and config.json load in parallel; nothing renders before both settle, so a visitor never sees the
  // page change language after it appears. An error screen re-reads its message in the loaded language.
  const i18nReady = initI18n(true);
  Promise.all([i18nReady, loadConfig()])
    .then(() => root.render(<StrictMode><QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider></StrictMode>))
    .catch(async (error: Error) => {
      try { await i18nReady; }
      catch { container.textContent = BOOT_FAILURE; return; }
      root.render(<AuthErrorScreen error={error} />);
    });
}

mount(document.getElementById('root')!);

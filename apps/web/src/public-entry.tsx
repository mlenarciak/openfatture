import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, Building2, Check, CheckCheck, FileText, Layers3, LoaderCircle, LockKeyhole, Moon, Play, ShieldCheck, Sun, UsersRound, Wallet } from 'lucide-react';
import type { DocumentStatus } from '@openfatture/domain';
import { getConfig, sessionEndedNotice, signIn, signOut, startDemo, useAuthenticated } from './auth';
import { flag } from './flags';
import { LEGAL_PATHS } from './features/legal/documents';
import { errorMessage, useI18n, type MessageKey } from './i18n';
import { Trans } from './i18n/trans';
import { LocaleSwitch } from '@/components/locale-switch';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Separator } from '@/components/ui/separator';

function initialTheme() {
  try { const stored = localStorage.getItem('openfatture.theme'); if (stored === 'dark' || stored === 'light') return stored; } catch { /* Optional preference storage. */ }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
const bootTheme = initialTheme();
document.documentElement.classList.toggle('dark', bootTheme === 'dark');
document.documentElement.style.colorScheme = bootTheme;

export function ThemeToggle() {
  const { t } = useI18n();
  const [theme, setTheme] = useState(() => document.documentElement.classList.contains('dark') ? 'dark' : 'light');
  useEffect(() => { const sync = () => setTheme(document.documentElement.classList.contains('dark') ? 'dark' : 'light'); window.addEventListener('openfatture-theme', sync); return () => window.removeEventListener('openfatture-theme', sync); }, []);
  function toggle() {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.classList.toggle('dark', next === 'dark');
    document.documentElement.style.colorScheme = next;
    try { localStorage.setItem('openfatture.theme', next); } catch { /* Preference can remain tab-local. */ }
    setTheme(next); window.dispatchEvent(new Event('openfatture-theme'));
  }
  return <Button variant="ghost" size="icon" aria-label={theme === 'dark' ? t('theme.light') : t('theme.dark')} onClick={toggle}>{theme === 'dark' ? <Sun data-icon="inline-start" /> : <Moon data-icon="inline-start" />}</Button>;
}
export function Brand() { const { t } = useI18n(); return <a className="wordmark" href="/" aria-label={t('brand.home')}><span className="brand-mark"><Layers3 size={21} /></span><span>openfatture<span className="wordmark-dot">.</span></span></a>; }

/** The company guide on the docs site, in the page's language. */
function useGuideUrl() { const { locale } = useI18n(); return `/docs/${locale}/guides/guida-rapida-aziende/`; }

function DemoButton({ outline = false }: { outline?: boolean }) {
  const { t } = useI18n();
  const [error, setError] = useState(''); const [pending, setPending] = useState(false);
  if (!flag('publicDemo')) return null;
  async function enter() { setPending(true); setError(''); try { await startDemo(); } catch { setError(t('public.demo.openFailed')); setPending(false); } }
  return <div className="demo-entry-action"><Button size="lg" variant={outline ? 'outline' : 'default'} onClick={() => void enter()} disabled={pending}>{pending ? <LoaderCircle className="spin" data-icon="inline-start" /> : <Play data-icon="inline-start" />}{t('public.demo.try')}<ArrowRight data-icon="inline-end" /></Button>{error && <p className="entry-error" role="alert">{error}</p>}</div>;
}

/** `signedIn`: a page that a signed-in user also reads (the legal pages): back to the app instead of the landing. */
function PublicHeader({ signedIn = false }: { signedIn?: boolean }) {
  const { t } = useI18n();
  const guide = useGuideUrl();
  return <header className="public-header"><Brand /><nav aria-label={t('public.nav.label')}>{!signedIn && <><a href="/#prodotto">{t('public.nav.product')}</a><a href="/#come-funziona">{t('public.nav.howItWorks')}</a></>}<a href={guide}>{t('public.nav.guide')} <ArrowUpRight size={13} /></a></nav><div className="public-header-actions"><LocaleSwitch /><ThemeToggle /><Button variant="ghost" asChild>{signedIn ? <a href="/">{t('legal.backToApp')} <ArrowRight data-icon="inline-end" /></a> : <a href="/login">{t('public.nav.signIn')} <ArrowRight data-icon="inline-end" /></a>}</Button></div></header>;
}
function PublicFooter() {
  const { t } = useI18n();
  const guide = useGuideUrl();
  return <footer className="public-footer"><Brand /><span>{t('public.footer.tagline')}</span><a href={guide}>{t('public.footer.guide')} <ArrowUpRight size={13} /></a><span>{t('public.footer.independent')}</span><LegalLinks /></footer>;
}
/** The legal pages and the status page, on every public screen and in the workspace footer (PR-24, plan §2.1.1). */
export function LegalLinks() {
  const { t } = useI18n();
  return <nav className="legal-links" aria-label={t('legal.footer')}><a href={LEGAL_PATHS.privacy}>{t('legal.documents.privacy')}</a><a href={LEGAL_PATHS.terms}>{t('legal.documents.terms')}</a><a href={LEGAL_PATHS.dpa}>{t('legal.documents.dpa')}</a><a href={LEGAL_PATHS.cookie}>{t('legal.documents.cookie')}</a><a href="/status">{t('legal.status')}</a></nav>;
}
/** A page anyone reads, signed in or not (the legal pages): skip link, header, the given main content, footer. */
export function PublicPage({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  // Follows a sign-out in another tab, or a session the server ends, while the page is open (PR-19).
  const signedIn = useAuthenticated();
  return <div className="public-page"><a className="skip-link" href="#public-content">{t('common.skipToContent')}</a><PublicHeader signedIn={signedIn} />{children}<PublicFooter /></div>;
}

export function PublicEntry() {
  const { t } = useI18n();
  const login = location.pathname === '/login';
  return <div className="public-page"><a className="skip-link" href="#public-content">{t('common.skipToContent')}</a><PublicHeader />{login ? <LoginEntry /> : <Landing />}<PublicFooter /></div>;
}

const features: { icon: typeof FileText; number: string; key: 'documents' | 'clients' | 'payments' }[] = [{ icon: FileText, number: '01', key: 'documents' }, { icon: UsersRound, number: '02', key: 'clients' }, { icon: Wallet, number: '03', key: 'payments' }];
const steps = [{ n: '01', key: 'explore' }, { n: '02', key: 'signIn' }, { n: '03', key: 'channels' }] as const;

function Landing() {
  const { t } = useI18n();
  const guide = useGuideUrl();
  const accent = <span />;
  return <main id="public-content"><section className="landing-hero"><div className="hero-copy"><Badge variant="outline"><span className="badge-dot" />{t('public.hero.badge')}</Badge><h1><Trans k="public.hero.title" components={{ br: <br />, accent }} /></h1><p>{t('public.hero.lead')}</p><div className="hero-actions"><DemoButton /><Button variant="outline" size="lg" asChild><a href="/login">{t('public.hero.signIn')} <ArrowUpRight data-icon="inline-end" /></a></Button></div><div className="hero-note"><Check size={14} /><span>{t('public.hero.note')}</span></div></div><WorkspacePreview /></section><div className="principles-strip"><span><Layers3 size={17} />{t('public.principles.oneSpace')}</span><span><ShieldCheck size={17} />{t('public.principles.control')}</span><span><CheckCheck size={17} />{t('public.principles.explicit')}</span></div><section className="landing-section" id="prodotto"><div className="section-intro"><div><span className="eyebrow">{t('public.product.eyebrow')}</span><h2><Trans k="public.product.title" components={{ br: <br /> }} /></h2></div><p><Trans k="public.product.lead" components={{ br: <br /> }} /></p></div><div className="feature-grid">{features.map(feature => <Card key={feature.number} className="feature-card"><CardHeader><div className="feature-top"><feature.icon size={24} /><span>{feature.number}</span></div><CardTitle>{t(`public.features.${feature.key}.title`)}</CardTitle><CardDescription>{t(`public.features.${feature.key}.copy`)}</CardDescription></CardHeader><CardFooter><span>{t('public.features.inWorkspace')} <ArrowUpRight size={15} /></span></CardFooter></Card>)}</div></section><section className="workflow-section" id="come-funziona"><div><span className="eyebrow">{t('public.workflow.eyebrow')}</span><h2><Trans k="public.workflow.title" components={{ br: <br /> }} /></h2><p>{t('public.workflow.lead')}</p><Button variant="outline" asChild><a href={guide}>{t('public.workflow.guide')} <ArrowUpRight data-icon="inline-end" /></a></Button></div><div className="workflow-steps">{steps.map(step => <div className="workflow-step" key={step.n}><span>{step.n}</span><div><h3>{t(`public.workflow.steps.${step.key}.title`)}</h3><p>{t(`public.workflow.steps.${step.key}.description`)}</p></div></div>)}</div></section><section className="landing-final"><div><span className="eyebrow">{t('public.final.eyebrow')}</span><h2><Trans k="public.final.title" components={{ br: <br /> }} /></h2><p>{t('public.final.lead')}</p></div><DemoButton /></section></main>;
}

// Illustrative figures for the landing page preview; not data.
const previewBars = [35, 52, 43, 70, 59, 88];
const previewMonths = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
const previewRows: { number: string; client: string; status: DocumentStatus; cents: number; variant: 'secondary' | 'outline' }[] = [
  { number: '024/2026', client: 'Studio Bianchi', status: 'ready', cents: 146_400, variant: 'secondary' },
  { number: '023/2026', client: 'Forma S.r.l.', status: 'draft', cents: 305_000, variant: 'outline' },
];

function WorkspacePreview() {
  const { t, date, money } = useI18n();
  const statusKey = (status: DocumentStatus): MessageKey => `documentStatus.${status}`;
  return <div className="product-preview" aria-label={t('public.preview.label')}><div className="preview-top"><span><span className="preview-dot" />{t('public.preview.title')}</span><Badge variant="secondary">{t('public.preview.badge')}</Badge></div><div className="preview-body"><div className="preview-sidebar"><Layers3 size={20} /><span className="preview-active"><Layers3 size={16} /></span><FileText size={16} /><UsersRound size={16} /><Wallet size={16} /></div><div className="preview-content"><div className="preview-heading"><div><span>{t('public.preview.company')}</span><h2>{t('public.preview.heading')}</h2></div><span className="preview-new"><PlusMark />{t('documents.new')}</span></div><div className="preview-metrics"><div><span>{t('overview.metrics.revenue')}</span><strong>{money(2_485_000)}</strong><small>{t('public.preview.revenueDetail')}</small></div><div><span>{t('overview.metrics.outstanding')}</span><strong>{money(834_000)}</strong><small>{t('public.preview.outstandingDetail')}</small></div></div><div className="preview-chart"><div><strong>{t('overview.chart.title')}</strong><span>{t('overview.chart.lastMonths', { count: 6 })}</span></div><div className="preview-bars">{previewBars.map((height, index) => <div key={index}><span style={{ height: `${height}%` }} /><i style={{ height: `${height * .63}%` }} /><small>{date(previewMonths[index]!, 'month')}</small></div>)}</div></div><div className="preview-table"><span>{t('overview.recent.title')}</span>{previewRows.map(row => <div key={row.number}><FileText size={15} /><strong>{row.number}</strong><span>{row.client}</span><Badge variant={row.variant}>{t(statusKey(row.status))}</Badge><strong>{money(row.cents)}</strong></div>)}</div></div></div><div className="preview-foot"><ShieldCheck size={14} /><span>{t('public.preview.foot')}</span></div></div>;
}
function PlusMark() { return <span aria-hidden="true">＋</span>; }

function LoginEntry() {
  const { t } = useI18n();
  const guide = useGuideUrl();
  const [pending, setPending] = useState(false); const [error, setError] = useState('');
  const ended = sessionEndedNotice();
  async function enter() { setPending(true); setError(''); try { await signIn(); } catch { setError(t('public.login.failed')); setPending(false); } }
  return <main className="login-entry" id="public-content"><div className="login-intro"><Badge variant="outline">{t('public.login.badge')}</Badge><h1><Trans k="public.login.title" components={{ br: <br />, accent: <span /> }} /></h1><p>{t('public.login.lead')}</p><div className="login-proof"><ShieldCheck size={20} /><div><strong>{t('public.login.proofTitle')}</strong><span>{t('public.login.proofDetail')}</span></div></div></div><Card className="login-card"><CardHeader><div className="login-card-icon"><LockKeyhole size={24} /></div><CardTitle>{t('public.login.cardTitle')}</CardTitle><CardDescription>{t('public.login.cardDescription')}</CardDescription></CardHeader><CardContent>{ended && <p className="login-session-ended" role="status">{t('public.login.sessionEnded')}</p>}<Button className="w-full" size="lg" onClick={() => void enter()} disabled={pending}>{pending ? <LoaderCircle className="spin" data-icon="inline-start" /> : <Building2 data-icon="inline-start" />}{t('public.login.continue')}<ArrowRight data-icon="inline-end" /></Button>{error && <Alert variant="destructive" className="mt-4"><AlertTitle>{t('public.login.unavailable')}</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}<p className="login-help">{t('public.login.help')}</p><p className="login-session-note">{t('public.login.staySignedIn')}</p>{getConfig().auth.signUpEndpoint && <><Separator /><div className="login-no-invite"><strong>{t('public.login.signUpTitle')}</strong><p>{t('public.login.signUpDetail')}</p><Button variant="outline" asChild><a href="/signup">{t('public.login.signUp')} <ArrowRight data-icon="inline-end" /></a></Button></div></>}<Separator /><div className="login-no-invite"><strong>{t('public.login.noInviteTitle')}</strong><p>{t('public.login.noInviteDetail')}</p><DemoButton outline /></div></CardContent><CardFooter><a href={guide}>{t('public.login.setupGuide')} <ArrowUpRight size={14} /></a></CardFooter></Card></main>;
}

export function AccessPending() {
  const { t } = useI18n();
  const guide = useGuideUrl();
  return <div className="public-page"><PublicHeader /><main className="access-pending" id="public-content"><Card><CardHeader><div className="login-card-icon"><Building2 size={25} /></div><CardTitle>{t('public.pending.title')}</CardTitle><CardDescription>{t('public.pending.description')}</CardDescription></CardHeader><CardContent><p>{t('public.pending.detail')}</p><div className="pending-actions"><DemoButton /><Button variant="outline" asChild><a href={guide}>{t('public.pending.openGuide')} <ArrowUpRight data-icon="inline-end" /></a></Button></div></CardContent><CardFooter><Button variant="ghost" onClick={() => void signOut()}>{t('public.pending.signOut')} <ArrowRight data-icon="inline-end" /></Button></CardFooter></Card></main><PublicFooter /></div>;
}

export function AuthErrorScreen({ error }: { error: Error }) {
  const i18n = useI18n();
  const { t } = i18n;
  return <div className="public-page"><PublicHeader /><main className="access-pending" id="public-content"><Card><CardHeader><CardTitle>{t('public.authError.title')}</CardTitle><CardDescription role="alert">{errorMessage(error, i18n)}</CardDescription></CardHeader><CardContent><p>{t('public.authError.detail')}</p><div className="pending-actions"><Button asChild><a href="/login">{t('public.authError.back')} <ArrowRight data-icon="inline-end" /></a></Button><DemoButton outline /></div></CardContent></Card></main><PublicFooter /></div>;
}

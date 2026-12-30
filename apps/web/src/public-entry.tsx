import { Link } from '@tanstack/react-router';
import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, Building2, Check, Code2, FileCheck2, FileText, Layers3, LoaderCircle, LockKeyhole, Moon, Play, ShieldCheck, Sun, UsersRound } from 'lucide-react';
import { exampleInvoice, fees } from './features/invoices/example';
import { CheckField, ChoiceField } from '@/components/form-fields';
import { getConfig, sessionEndedNotice, signIn, signOut, startDemo, useAuthenticated } from './auth';
import { flag } from './flags';
import { LEGAL_PATHS } from './features/legal/documents';
import { errorMessage, useI18n } from './i18n';
import { Trans } from './i18n/trans';
import { LocaleSwitch } from '@/components/locale-switch';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Separator } from '@/components/ui/separator';

const sourceUrl = 'https://github.com/mlenarciak/openfatture';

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
export function Brand({ workspace = false }: { workspace?: boolean }) {
  const { t } = useI18n();
  const content = <><span className="brand-mark"><Layers3 size={21} aria-hidden="true" /></span><span>openfatture<span className="wordmark-dot">.</span></span></>;
  return workspace ? <Link className="wordmark" to="/" aria-label={t('brand.home')}>{content}</Link>
    : <a className="wordmark" href="/" aria-label={t('brand.home')}>{content}</a>;
}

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
  const { t, locale } = useI18n();
  const guide = useGuideUrl();
  return <header className="public-header"><Brand /><nav aria-label={t('public.nav.label')}>{!signedIn && <><a href="/#prodotto">{t('public.nav.product')}</a><a href="/#come-funziona">{t('public.nav.howItWorks')}</a></>}<a href={guide}>{t('public.nav.guide')}</a><a href={`/docs/${locale}/api/quickstart/`}>{t('public.nav.api')} <ArrowUpRight size={13} /></a></nav><div className="public-header-actions"><LocaleSwitch /><ThemeToggle /><Button variant="ghost" asChild>{signedIn ? <a href="/">{t('legal.backToApp')} <ArrowRight data-icon="inline-end" /></a> : <a href="/login">{t('public.nav.signIn')} <ArrowRight data-icon="inline-end" /></a>}</Button></div></header>;
}
function PublicFooter() {
  const { t } = useI18n();
  const guide = useGuideUrl();
  return <footer className="public-footer"><Brand /><span>{t('public.footer.tagline')}</span><a href={guide}>{t('public.footer.guide')} <ArrowUpRight size={13} /></a><span>{t('public.footer.independent')}</span><LegalLinks /></footer>;
}
/** The legal pages and the status page, on every public screen and in the workspace footer (PR-24, plan §2.1.1). */
export function LegalLinks() {
  const { t } = useI18n();
  return <nav className="legal-links" aria-label={t('legal.footer')}>
    <a href={LEGAL_PATHS.privacy}>{t('legal.documents.privacy')}</a>
    <a href={LEGAL_PATHS.terms}>{t('legal.documents.terms')}</a>
    <a href={LEGAL_PATHS.dpa}>{t('legal.documents.dpa')}</a>
    <a href={LEGAL_PATHS.cookie}>{t('legal.documents.cookie')}</a>
    <a href="/status">{t('legal.status')}</a>
    <a href={sourceUrl} rel="noreferrer">{t('public.footer.source')}</a>
  </nav>;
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

const features = [
  { icon: UsersRound, number: '01', key: 'profile', path: 'guides/forfettario' },
  { icon: FileCheck2, number: '02', key: 'documents', path: 'guides/invoice-lifecycle' },
  { icon: Code2, number: '03', key: 'api', path: 'api/quickstart' },
] as const;
const steps = [{ n: '01', key: 'signIn' }, { n: '02', key: 'prepare' }, { n: '03', key: 'check' }] as const;

function Landing() {
  const { t, locale } = useI18n();
  const invited = Boolean(getConfig().auth.signUpEndpoint);
  const demo = flag('publicDemo');
  const guide = `/docs/${locale}/guides/forfettario/`;
  return <main id="public-content" className="landing">
    <section className="landing-hero">
      <div className="hero-copy">
        <div className="hero-context">
          <span className="eyebrow"><span className="badge-dot" />{t('public.hero.badge')}</span>
          <a className="hero-source" href={sourceUrl} rel="noreferrer">
            {t('public.hero.source')} <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
        <h1><Trans k="public.hero.title" components={{ br: <br />, accent: <span /> }} /></h1>
        <p>{t('public.hero.lead')}</p>
        <div className="hero-actions">
          {invited ? <Button size="lg" asChild><a href="/signup">{t('public.login.signUp')} <ArrowRight data-icon="inline-end" /></a></Button>
            : <Button size="lg" asChild><a href={guide}>{t('public.workflow.guide')} <ArrowRight data-icon="inline-end" /></a></Button>}
          {demo ? <DemoButton outline /> : <Button variant="outline" size="lg" asChild><a href="/login">{t('public.hero.signIn')} <ArrowUpRight data-icon="inline-end" /></a></Button>}
        </div>
        <div className="hero-note"><Check size={16} aria-hidden="true" /><span>{t(invited ? 'public.hero.invite' : 'public.hero.note')}</span></div>
      </div>
      <InvoiceExample />
    </section>
    <div className="principles-strip">
      <span><Layers3 size={18} aria-hidden="true" />{t('public.principles.oneSpace')}</span>
      <span><FileCheck2 size={18} aria-hidden="true" />{t('public.principles.control')}</span>
      <span><ShieldCheck size={18} aria-hidden="true" />{t('public.principles.explicit')}</span>
    </div>
    <section className="landing-section" id="prodotto">
      <div className="section-intro">
        <div><span className="eyebrow">{t('public.product.eyebrow')}</span><h2>{t('public.product.title')}</h2></div>
        <p>{t('public.product.lead')}</p>
      </div>
      <div className="feature-grid">{features.map(feature =>
        <Card key={feature.key} className="feature-card">
          <CardHeader>
            <div className="feature-top"><feature.icon size={24} aria-hidden="true" /><span>{feature.number}</span></div>
            <CardTitle><h3>{t(`public.features.${feature.key}.title`)}</h3></CardTitle>
            <CardDescription>{t(`public.features.${feature.key}.copy`)}</CardDescription>
          </CardHeader>
          <CardFooter><a href={`/docs/${locale}/${feature.path}/`}>{t(`public.features.${feature.key}.link`)} <ArrowUpRight size={16} aria-hidden="true" /></a></CardFooter>
        </Card>
      )}</div>
    </section>
    <section className="workflow-section" id="come-funziona">
      <div>
        <span className="eyebrow">{t('public.workflow.eyebrow')}</span><h2>{t('public.workflow.title')}</h2>
        <p>{t('public.workflow.lead')}</p>
        <Button variant="outline" asChild><a href={`/docs/${locale}/guides/registrazione-e-configurazione/`}>{t('public.workflow.setup')} <ArrowUpRight data-icon="inline-end" /></a></Button>
      </div>
      <ol className="workflow-steps">{steps.map(step => <li className="workflow-step" key={step.n}>
        <span>{step.n}</span><div><h3>{t(`public.workflow.steps.${step.key}.title`)}</h3><p>{t(`public.workflow.steps.${step.key}.description`)}</p></div>
      </li>)}</ol>
    </section>
    <section className="landing-section preservation-intro" id="conservazione" aria-labelledby="preservation-title">
      <div>
        <span className="eyebrow">{t('public.preservation.eyebrow')}</span>
        <h2 id="preservation-title">{t('public.preservation.title')}</h2>
        <p>{t('public.preservation.lead')}</p>
        <Button variant="outline" asChild><a href={`/docs/${locale}/guides/conservazione/`}>{t('public.preservation.guide')} <ArrowUpRight data-icon="inline-end" /></a></Button>
      </div>
      <dl>
        {(['enrol', 'check', 'retrieve'] as const).map(step => <div key={step}>
          <dt>{t(`public.preservation.${step}.when`)}</dt>
          <dd>{t(`public.preservation.${step}.action`)}</dd>
        </div>)}
      </dl>
    </section>
    {demo && <section className="landing-final">
      <div><span className="eyebrow">{t('public.final.eyebrow')}</span><h2>{t('public.final.title')}</h2><p>{t('public.final.lead')}</p></div>
      <DemoButton />
    </section>}
  </main>;
}

/** A local illustration. The browser does not submit form data or call the API. */
function InvoiceExample() {
  const { t, money, number } = useI18n();
  const [selected, setSelected] = useState<keyof typeof fees>('standard');
  const [recharge, setRecharge] = useState(true);
  const [chargeDuty, setChargeDuty] = useState(true);
  const { fee, surcharge, duty, total } = exampleInvoice(selected, recharge, chargeDuty);
  const hasDuty = fees[selected].duty > 0;
  return <section className="invoice-example" aria-labelledby="sample-title">
    <div className="sample-sheet">
      <div className="sample-heading">
        <h2 id="sample-title"><FileText size={20} aria-hidden="true" />{t('public.preview.title')}</h2>
        <Badge variant="outline">{t('public.preview.badge')}</Badge>
      </div>
      <ChoiceField name="fee" legend={t('public.preview.choose')} value={selected} onChange={setSelected}
        options={(Object.keys(fees) as (keyof typeof fees)[]).map(value => ({ value, label: t('public.preview.price', { amount: number(fees[value].fee / 100) }) }))} />
      <dl>
        <dt>{t('public.preview.fee')}</dt><dd>{money(fee)}</dd>
        <dt><CheckField checked={recharge} onChange={event => setRecharge(event.target.checked)}>{t('public.preview.recharge')}</CheckField></dt><dd>{money(surcharge)}</dd>
        <dt><CheckField checked={hasDuty && chargeDuty} disabled={!hasDuty} onChange={event => setChargeDuty(event.target.checked)}>{t('public.preview.stamp')}</CheckField></dt><dd>{money(duty)}</dd>
        <dt>{t('public.preview.vat')}</dt><dd>{money(0)}</dd>
      </dl>
      <div className="sample-total" role="status" aria-atomic="true"><span>{t('public.preview.total')}</span><strong>{money(total)}</strong></div>
      <p>{t(hasDuty ? 'public.preview.foot' : 'public.preview.noStamp')}</p>
    </div>
  </section>;
}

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

/** A failed first workspace import may be a network interruption or a pruned build. Retry only on request. */
export function WorkspaceUnavailable() {
  const { t } = useI18n();
  return <PublicPage><main id="public-content" className="access-pending">
    <Card>
      <CardHeader><CardTitle><h1>{t('common.workspaceUnavailable')}</h1></CardTitle>
        <CardDescription>{t('common.workspaceReload')}</CardDescription></CardHeader>
      <CardFooter><Button type="button" onClick={() => location.reload()}>{t('common.reload')}</Button></CardFooter>
    </Card>
  </main></PublicPage>;
}

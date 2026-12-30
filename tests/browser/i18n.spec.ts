import { test, expect, type Page } from '@playwright/test';
import type { Company, Dashboard, Document, Integration, SdiOperatorReadiness } from '@openfatture/domain';
import { accessible, chooseLanguage, inLanguage, type Locale } from './support/language';
import { mockSession } from './support/session';

// Plan §8.2 PR-16 and §8.0 "Accessibility": every existing screen in Italian and English, axe in both locales,
// and the locale switch. The browser demo keeps every request in the page (no API, synthetic data only); the signed-in
// screens run against a mocked legacy `/api` with invented data and a mock session token (support/session.ts).
const origin = `http://localhost:${process.env.E2E_WEB_PORT || 5173}`;
const config = {
  apiBaseUrl: 'https://api.openfatture.invalid', apiV1BaseUrl: 'https://api.openfatture.invalid/v1', features: { publicDemo: true, multiTenant: true },
  auth: { mode: 'cognito', domain: 'https://identity.openfatture.invalid', clientId: 'browser-test-client', redirectUri: `${origin}/auth/callback`, logoutUri: `${origin}/` },
};
async function publicConfig(page: Page) {
  await page.route('**/config.json', route => route.fulfill({ json: config }));
}

async function watchPublicPages(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await publicConfig(page);
  return errors;
}

// Navigation links by their label (the channels link also carries an "API" badge).
const navLink = (page: Page, name: string) => page.getByRole('navigation').getByRole('link', { name: new RegExp(`^${name}`) });
/** WCAG 1.4.10: no horizontal scrolling (the page is no wider than the viewport). */
async function fitsWidth(page: Page, where: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${where}: overflow in px`).toBeLessThanOrEqual(0);
}

const screens = {
  it: { nav: ['Panoramica', 'Documenti', 'Clienti', 'Incassi e scadenze', 'Canali e integrazioni'], headings: ['Le idee crescono. I numeri, sotto controllo.', 'Dai valore al tuo lavoro.', 'Il lavoro parte dalle persone.', 'Ogni scadenza, una cosa in meno.', 'Le connessioni giuste. Al tuo ritmo.'], newDocument: 'Nuovo documento', newClient: 'Nuovo cliente', recordPayment: 'Registra incasso', newBulk: 'Prepara richiesta massiva', reset: 'Ripristina demo', closeNotification: 'Chiudi notifica', notFound: 'Pagina non trovata', try: 'Prova la demo', other: 'English', openDocument: /^Apri documento/ },
  en: { nav: ['Overview', 'Documents', 'Customers', 'Payments and due dates', 'Channels and integrations'], headings: ['Ideas grow. The numbers stay under control.', 'Give your work its value.', 'Work starts with people.', 'Every due date, one less thing on your mind.', 'The right connections. At your pace.'], newDocument: 'New document', newClient: 'New customer', recordPayment: 'Record payment', newBulk: 'Prepare a bulk request', reset: 'Reset demo', closeNotification: 'Close notification', notFound: 'Page not found', try: 'Try the demo', other: 'Italiano', openDocument: /^Open document/ },
} as const;
const routes = ['/', '/documents', '/clients', '/payments', '/connections'] as const;

async function dialog(page: Page, locale: Locale, open: () => Promise<void>, where: string) {
  await open();
  await expect(page.getByRole('dialog')).toBeVisible();
  await inLanguage(page, locale, where);
  await accessible(page, where);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

for (const locale of ['it', 'en'] as const) {
  const copy = screens[locale];
  const sourceLabel = locale === 'it' ? 'Codice sorgente (AGPLv3)' : 'Source code (AGPLv3)';
  const legal = locale === 'it'
    ? { footer: 'Informazioni legali', pages: { 'Informativa privacy': '/privacy', 'Termini di servizio': '/termini', 'Accordo sul trattamento dei dati (DPA)': '/dpa', 'Informativa sui cookie': '/cookie' }, titles: ['Informativa privacy', 'Termini di servizio', 'Accordo sul trattamento dei dati', 'Informativa sui cookie'], draft: 'Bozza in attesa di revisione legale', missing: '[da completare: denominazione del titolare]', version: (date: string) => `Versione del ${date}`, dates: { privacy: '7 dicembre 2026', terms: '7 dicembre 2026', dpa: '7 dicembre 2026', cookie: '8 dicembre 2026' }, status: 'Stato del servizio' }
    : { footer: 'Legal information', pages: { 'Privacy notice': '/privacy', 'Terms of service': '/termini', 'Data processing agreement (DPA)': '/dpa', 'Cookie notice': '/cookie' }, titles: ['Privacy notice', 'Terms of service', 'Data processing agreement', 'Cookie notice'], draft: 'Draft awaiting legal review', missing: '[to be completed: name of the controller]', version: (date: string) => `Version of ${date}`, dates: { privacy: '7 December 2026', terms: '7 December 2026', dpa: '7 December 2026', cookie: '8 December 2026' }, status: 'Service status' };
  test.describe(`every screen in ${locale === 'it' ? 'Italian' : 'English'}`, () => {
    // The browser's language does not choose the app's (Italian first): an English page is one the visitor chose.
    test.use({ locale: locale === 'it' ? 'it-IT' : 'en-GB' });
    test.beforeEach(async ({ page }) => { if (locale === 'en') await chooseLanguage(page, 'en'); });

    test(`public pages and the demo workspace are translated and pass axe (${locale})`, async ({ page }) => {
      const errors = await watchPublicPages(page);
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await expect(page.getByRole('button', { name: copy.other })).toBeVisible();
      await inLanguage(page, locale, 'landing');
      await accessible(page, 'landing');
      await page.goto('/login');
      await inLanguage(page, locale, 'login');
      await accessible(page, 'login');
      await page.goto('/');
      await page.getByRole('button', { name: copy.try }).first().click();
      for (const [index, name] of copy.nav.entries()) {
        await navLink(page, name).click();
        await expect(page.getByRole('heading', { level: 1, name: copy.headings[index] })).toBeVisible();
        await expect(page.getByRole('status')).toHaveCount(0);
        await inLanguage(page, locale, name);
        await accessible(page, name);
      }
      expect(errors).toEqual([]);
    });

    test(`demo dialogs, notifications and unknown routes are translated and pass axe (${locale})`, async ({ page }) => {
      const errors = await watchPublicPages(page);
      await page.goto('/');
      await page.getByRole('button', { name: copy.try }).first().click();
      await navLink(page, copy.nav[1]).click();
      await dialog(page, locale, () => page.getByRole('button', { name: copy.newDocument }).click(), 'new document dialog');
      await dialog(page, locale, () => page.getByRole('button', { name: copy.openDocument }).first().click(), 'document dialog');
      await navLink(page, copy.nav[2]).click();
      await dialog(page, locale, () => page.getByRole('button', { name: copy.newClient }).click(), 'new customer dialog');
      await navLink(page, copy.nav[3]).click();
      await dialog(page, locale, () => page.getByRole('button', { name: copy.recordPayment }).first().click(), 'record payment dialog');
      await navLink(page, copy.nav[4]).click();
      await dialog(page, locale, () => page.getByRole('button', { name: copy.newBulk }).click(), 'bulk request dialog');
      // A notification: the toast region and its close button are labelled in the page's language.
      await page.getByRole('button', { name: copy.reset }).click();
      await inLanguage(page, locale, 'demo reset confirmation');
      await accessible(page, 'demo reset confirmation');
      await page.getByRole('dialog').getByRole('button', { name: copy.reset }).click();
      await expect(page.getByRole('button', { name: copy.closeNotification })).toBeVisible();
      await expect(page.getByRole('region', { name: new RegExp(`^${locale === 'it' ? 'Notifiche' : 'Notifications'}`) })).toBeAttached();
      const notice = page.getByRole('button', { name: copy.closeNotification });
      await page.keyboard.press('Alt+t');
      await expect(notice).toBeFocused();
      await expect(page.locator('.notice[role="status"]')).toHaveCSS('opacity', '1');
      await inLanguage(page, locale, 'notification');
      await accessible(page, 'notification');
      await page.keyboard.press('Escape');
      await expect(notice).toHaveCount(0);
      // An unknown route inside the workspace.
      await page.goto('/no-such-page');
      await expect(page.getByRole('heading', { level: 1, name: copy.notFound })).toBeVisible();
      await inLanguage(page, locale, 'not found');
      await accessible(page, 'not found');
      expect(errors).toEqual([]);
    });

    test(`the public footer links to source and translated legal pages that pass axe (${locale})`, async ({ page }) => {
      const errors = await watchPublicPages(page);
      await page.goto('/');
      const footer = page.getByRole('navigation', { name: legal.footer });
      await expect(footer.getByRole('link', { name: sourceLabel, exact: true })).toHaveAttribute('href', 'https://github.com/mlenarciak/openfatture');
      for (const [name, href] of [...Object.entries(legal.pages), [legal.status, '/status']]) await expect(footer.getByRole('link', { name, exact: true })).toHaveAttribute('href', href!);
      await footer.getByRole('link', { name: Object.keys(legal.pages)[0]!, exact: true }).click();
      for (const [index, route] of Object.values(legal.pages).entries()) {
        if (index) await page.goto(route);
        await expect(page.getByRole('heading', { level: 1, name: legal.titles[index], exact: true })).toBeVisible();
        await expect(page.locator('.legal-document h2').first()).toBeVisible();
        await expect(page.locator('.legal-version')).toHaveText(legal.version(Object.values(legal.dates)[index]!));
        await expect(page.getByText(legal.draft, { exact: true })).toBeVisible();
        await expect(page.locator('.legal-document')).not.toContainText('{{');
        await expect(page).toHaveTitle(`${legal.titles[index]} · OpenFatture`);
        await inLanguage(page, locale, route);
        await accessible(page, route);
      }
      expect(errors).toEqual([]);
    });

    test(`legal pages reflow at 320 px, recover from errors and show an accessible status page (${locale})`, async ({ page }) => {
      const errors = await watchPublicPages(page);
      await page.setViewportSize({ width: 320, height: 720 });
      for (const route of Object.values(legal.pages)) {
        await page.goto(route);
        await expect(page.locator('.legal-document h2').first()).toBeVisible();
        await fitsWidth(page, `${route} at 320 px`);
      }
      await page.setViewportSize({ width: 1280, height: 720 });
      // The controller is not named yet (roadmap §9.3 Q-10): the privacy notice shows where its name goes.
      await page.goto('/privacy');
      await expect(page.locator('mark.legal-placeholder').first()).toHaveText(legal.missing);
      // A text that does not load says so in the page's language and offers a retry.
      await page.route('**/legal/*/terms.*.md', route => route.fulfill({ status: 503, body: 'synthetic failure' }));
      await page.goto('/termini');
      await expect(page.getByRole('alert')).toContainText(locale === 'it' ? 'Il testo non si è caricato.' : 'The text did not load.');
      await accessible(page, 'legal text unavailable');
      await page.unroute('**/legal/*/terms.*.md');
      await page.getByRole('button', { name: locale === 'it' ? 'Riprova' : 'Try again' }).click();
      await expect(page.getByRole('heading', { level: 1, name: legal.titles[1], exact: true })).toBeFocused();
      await expect(page.locator('.legal-document h2').first()).toBeVisible();
      // A version a deploy has replaced is gone (404): the retry reloads the page, which loads the version in force.
      await page.route('**/legal/*/terms.*.md', route => route.fulfill({ status: 404, body: 'gone' }));
      await page.goto('/termini');
      await expect(page.getByRole('alert')).toBeVisible();
      await page.unroute('**/legal/*/terms.*.md');
      await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: locale === 'it' ? 'Riprova' : 'Try again' }).click()]);
      await expect(page.locator('.legal-document h2').first()).toBeVisible();
      // The status page and security.txt are static files outside the app.
      await page.goto('/status');
      await expect(page.getByRole('heading', { level: 1, name: 'Stato del servizio' })).toBeVisible();
      await accessible(page, '/status');
      const securityTxt = await page.request.get('/.well-known/security.txt');
      expect(securityTxt.ok()).toBe(true);
      expect(await securityTxt.text()).toMatch(/^Contact: mailto:security@openfatture\.com$/m);
      expect(errors).toEqual([]);
    });

    test(`a signed-in user reaches the legal pages from the workspace footer and goes back to the app (${locale})`, async ({ page }) => {
      await mockSignedIn(page, {});
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1, name: copy.headings[0] })).toBeVisible();
      const footer = page.getByRole('navigation', { name: legal.footer });
      await expect(footer.getByRole('link', { name: sourceLabel, exact: true })).toHaveAttribute('href', 'https://github.com/mlenarciak/openfatture');
      await footer.getByRole('link', { name: locale === 'it' ? 'Termini di servizio' : 'Terms of service', exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: locale === 'it' ? 'Termini di servizio' : 'Terms of service', exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: locale === 'it' ? 'Accedi' : 'Sign in' })).toHaveCount(0);
      await page.getByRole('link', { name: locale === 'it' ? "Torna all'app" : 'Back to the app' }).click();
      await expect(page.getByRole('heading', { level: 1, name: copy.headings[0] })).toBeVisible();
      await accessible(page, 'signed-in overview with the legal links');
    });

    test(`the workspace reflows at 320 px on every screen, with the menu open too (${locale})`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 720 });
      await publicConfig(page);
      for (const route of ['/', '/login']) {
        await page.goto(route);
        await expect(page.getByRole('button', { name: copy.other })).toBeVisible();
        await fitsWidth(page, `${route} at 320 px`);
      }
      await page.goto('/demo');
      for (const [index, route] of routes.entries()) {
        await page.goto(route);
        await expect(page.getByRole('heading', { level: 1, name: copy.headings[index] })).toBeVisible();
        await expect(page.locator('.environment-label')).toBeVisible();
        await fitsWidth(page, `${route} at 320 px`);
      }
      await page.screenshot({ path: `test-results/workspace-320-${locale}.png` });
      await page.getByRole('button', { name: locale === 'it' ? 'Apri navigazione' : 'Open navigation' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await inLanguage(page, locale, 'mobile menu');
      await accessible(page, 'mobile menu');
    });

    test(`the signed-in screens of the legacy /api are written in the page's language (${locale})`, async ({ page }) => {
      const api = await mockSignedIn(page, { readiness: true });
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1, name: copy.headings[0] })).toBeVisible();
      const activity = page.locator('.activity-list');
      await expect(activity).toContainText(locale === 'it' ? 'Bozza creata · 002/2026 · Officina Sintetica' : 'Draft created · 002/2026 · Officina Sintetica');
      await expect(activity).toContainText(locale === 'it' ? 'Pagamento registrato · 001/2026' : 'Payment recorded · 001/2026');
      await inLanguage(page, locale, 'signed-in overview');
      await accessible(page, 'signed-in overview');
      await page.goto('/connections');
      const card = page.locator('.sdi-operator-card');
      await expect(card).toBeVisible();
      await expect(page.getByRole('heading', { level: 2, name: locale === 'it' ? 'Canale SdI · collaudo' : 'SdI channel · testing' })).toBeVisible();
      await expect(page.locator('.job-message')).toHaveText(locale === 'it' ? /^Richiesta locale\./ : /^Local request\./);
      await inLanguage(page, locale, 'signed-in connections with the SdI readiness card');
      await accessible(page, 'signed-in connections');
      // A legacy /api error code is shown from the catalogue, never as the server's English message.
      await page.goto('/clients');
      await page.getByRole('button', { name: copy.newClient }).click();
      const form = page.getByRole('dialog');
      const fields = { name: 'Cliente Sintetico', email: 'cliente@example.invalid', vatNumber: '00000000000', street: 'Via Esempio 2', city: 'Milano', postalCode: '20100', province: 'MI' };
      for (const [name, value] of Object.entries(fields)) await form.locator(`input[name="${name}"]`).fill(value);
      await form.locator('form').evaluate(element => (element as HTMLFormElement).requestSubmit());
      await expect(form.getByText(locale === 'it' ? 'Esiste già un cliente con questa partita IVA.' : 'A customer with this VAT number already exists.')).toBeVisible();
      await expect(form.getByText('A client with this VAT number already exists')).toHaveCount(0);
      expect(api.requests.every(request => request.authorization === 'Bearer synthetic-browser-token')).toBe(true);
    });

    test(`onboarding for an account without a company (PR-30), the start-up error screen and their switch are translated (${locale})`, async ({ page }) => {
      await mockSignedIn(page, { companies: [] });
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1, name: locale === 'it' ? 'Chi emette le fatture?' : 'Who issues the invoices?' })).toBeVisible();
      await inLanguage(page, locale, 'onboarding fork');
      await accessible(page, 'onboarding fork');
      await page.unroute('**/config.json');
      await page.route('**/config.json', route => route.fulfill({ status: 500, body: 'synthetic failure' }));
      await page.reload();
      await expect(page.getByRole('alert')).toHaveText(locale === 'it' ? 'Configurazione applicazione non disponibile.' : 'Application configuration unavailable.');
      await inLanguage(page, locale, 'start-up error');
      await accessible(page, 'start-up error');
    });
  });
}

// A signed-in Cognito session against a mocked legacy /api, with the fixed Italian texts apps/api/src/app.ts sends.
const company: Company = {
  id: 'synthetic_company', name: 'Studio Sintetico · Test', vatNumber: '00000000000', taxCode: '00000000000', taxRegime: 'RF01', currency: 'EUR', email: 'studio@example.invalid', recipientCode: '0000000',
  address: { street: 'Via Esempio 1', city: 'Milano', postalCode: '20100', province: 'MI', country: 'IT' },
};
const readiness: SdiOperatorReadiness = {
  environment: 'test',
  certificate: { status: 'installed', keyMatch: 'verified', clientCommonName: 'SYNTHETIC-CLIENT-IDENTITY', serverCommonName: 'SDI.SYNTHETIC.INVALID', validFrom: '2020-01-01T00:00:00.000Z', validUntil: '2040-01-01T00:00:00.000Z' },
  peerTrust: 'verified', peerCertificate: { validUntil: '2040-01-01T00:00:00.000Z', sha256Fingerprint: 'ab'.repeat(32) },
  endpoint: { status: 'deployed', baseUrl: 'https://sdi-gateway.synthetic.invalid', paths: { receiving: '/test/RicezioneFatture', notifications: '/test/TrasmissioneFatture' } },
  interoperability: 'not_performed', production: { enabled: false },
};
function invoice(number: string, status: Document['status'], paidCents: number): Document {
  return { id: `doc_${number.slice(0, 3)}`, number, clientId: 'client_1', clientName: 'Officina Sintetica', kind: 'invoice', date: '2026-11-02', dueDate: '2026-12-02', lines: [{ description: 'Consulenza sintetica', quantity: 1, unitPriceCents: 146_400, vatRate: 22 }], notes: '', netCents: 146_400, vatCents: 32_208, totalCents: 178_608, paidCents, status, createdAt: '2026-11-02T10:00:00.000Z', updatedAt: '2026-11-02T10:00:00.000Z', version: 1 };
}
async function mockSignedIn(page: Page, options: { companies?: Company[]; readiness?: boolean }) {
  const requests: { path: string; authorization?: string; company?: string }[] = [];
  await mockSession(page, 'synthetic-browser-token', origin);
  await page.route('**/config.json', route => route.fulfill({ json: { ...config, apiBaseUrl: origin } }));
  const documents = [invoice('001/2026', 'paid', 178_608), invoice('002/2026', 'draft', 0)];
  const dashboard: Dashboard = {
    metrics: { revenueCents: 146_400, outstandingCents: 0, overdueCents: 0, draftCount: 1, documentCount: 2, clientCount: 1 },
    monthly: ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'].map(month => ({ month, invoicedCents: month === '2026-11' ? 146_400 : 0, collectedCents: month === '2026-11' ? 178_608 : 0 })),
    recentDocuments: documents, upcomingPayments: [],
    activity: [
      { id: 'doc_002', label: 'Bozza creata · 002/2026 · Officina Sintetica', date: '2026-11-03T10:00:00.000Z', type: 'document', number: '002/2026', clientName: 'Officina Sintetica', status: 'draft' },
      { id: 'pay_001', label: 'Pagamento registrato · 001/2026', date: '2026-11-02T11:00:00.000Z', type: 'payment', number: '001/2026' },
      { id: 'job_001', label: 'Richiesta massiva salvata', date: '2026-11-01T09:00:00.000Z', type: 'bulk' },
    ],
  };
  const integrations: Integration[] = [
    { id: 'sdi-channel', name: 'Canale SdI · collaudo', status: 'not_configured', description: 'Ricezione SOAP sul canale di collaudo. Nessun invio reale da questa schermata.', capabilities: ['Fatture di test', 'Notifiche di test'], ...(options.readiness ? { operatorReadiness: readiness } : {}) },
    { id: 'sdicoop', name: 'Agenzia delle Entrate · SMTS', status: 'not_configured', description: 'Servizi massivi: richieste locali, nessun collegamento al canale accreditato.', capabilities: ['Download fatture', 'Corrispettivi', 'Elenchi bollo A/B'] },
    { id: 'conservation', name: 'Conservazione digitale', status: 'unavailable', description: 'Per la conservazione consigliamo il servizio gratuito dell’Agenzia delle Entrate, da attivare sul suo portale.', capabilities: [] },
  ];
  const bulkJobs = [{ id: 'job_001', type: 'invoice_download', dateFrom: '2026-10-01', dateTo: '2026-10-31', status: 'awaiting_configuration', createdAt: '2026-11-01T09:00:00.000Z', records: 0, message: 'Richiesta locale. Necessari canale SdICoop accreditato, certificati, deleghe e XML firmato. Nessuna richiesta inviata all’Agenzia.' }];
  await page.route(`${origin}/api/**`, async route => {
    const request = route.request(); const url = new URL(request.url()); const path = url.pathname;
    requests.push({ path, authorization: request.headers().authorization, company: request.headers()['x-company-id'] });
    if (path === '/api/companies') return route.fulfill({ json: options.companies ?? [company] });
    if (path === '/api/dashboard') return route.fulfill({ json: dashboard });
    if (path === '/api/documents') return route.fulfill({ json: documents });
    if (path === '/api/clients' && request.method() === 'POST') return route.fulfill({ status: 409, json: { error: { code: 'CLIENT_EXISTS', message: 'A client with this VAT number already exists', requestId: 'req-synthetic' } } });
    if (path === '/api/clients') return route.fulfill({ json: [] });
    if (path === '/api/payments') return route.fulfill({ json: [] });
    if (path === '/api/integrations') return route.fulfill({ json: integrations });
    if (path === '/api/bulk-jobs') return route.fulfill({ json: bulkJobs });
    return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'Route not found', requestId: 'req-synthetic' } } });
  });
  return { requests };
}

// The signed-in gate (PR-30) sits above the legacy workspace: a company switch must not send it back to its first company.
test('a legacy user with two companies keeps the one chosen while moving between screens', async ({ page }) => {
  const api = await mockSignedIn(page, { companies: [company, { ...company, id: 'synthetic_company_b', name: 'Studio Sintetico B' }] });
  await page.goto('/');
  const picker = page.getByRole('combobox', { name: 'Azienda' });
  await picker.selectOption('synthetic_company_b');
  await page.getByRole('navigation', { name: 'Navigazione principale' }).getByRole('link', { name: /^Incassi e scadenze/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: screens.it.headings[3] })).toBeVisible();
  await expect(picker).toHaveValue('synthetic_company_b');
  expect(api.requests.filter(request => request.path === '/api/payments').map(request => request.company)).toEqual(['synthetic_company_b']);
});

test.describe('locale switch', () => {
  test.use({ locale: 'en-GB' });

  test('starts in Italian in an English browser, switches in place on every screen, is remembered and keeps the page state', async ({ page }) => {
    const apiRequests: string[] = [];
    page.on('request', request => { if (request.url().includes('api.openfatture.invalid')) apiRequests.push(request.url()); });
    await publicConfig(page);
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'it');
    await expect(page).toHaveTitle('Openfatture · Fatture, clienti e incassi');

    // Keyboard: the switch keeps focus while the other catalogue loads, and the change is announced.
    const toEnglish = page.getByRole('button', { name: 'English' });
    await toEnglish.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('button', { name: 'Italiano' })).toBeFocused();
    await expect(page.getByText('The page is now in English.')).toBeAttached();
    await expect(page).toHaveTitle('Openfatture · Invoices, customers and payments');
    await expect(page.getByRole('button', { name: 'Try the demo' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: /The guide/ })).toHaveAttribute('href', '/docs/en/guides/guida-rapida-aziende/');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    await page.getByRole('button', { name: 'Italiano' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'it');
    await expect(page.getByRole('link', { name: /La guida/ })).toHaveAttribute('href', '/docs/it/guides/guida-rapida-aziende/');

    // In the workspace: the second demo company stays selected and the route stays put across a switch.
    await page.getByRole('button', { name: 'Prova la demo' }).first().click();
    await page.getByRole('combobox', { name: 'Azienda' }).selectOption({ index: 1 });
    const company = await page.getByRole('combobox', { name: 'Azienda' }).inputValue();
    await navLink(page, 'Incassi e scadenze').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Ogni scadenza, una cosa in meno.' })).toBeVisible();
    // Italian amounts group thousands from four digits: 1.464,00 €.
    await expect(page.locator('.metric-value').first()).toHaveText(/^\d{1,3}(?:\.\d{3})+,\d{2}\s€$/);
    await page.getByRole('button', { name: 'English' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Every due date, one less thing on your mind.' })).toBeVisible();
    await expect(page).toHaveURL(/\/payments$/);
    await expect(page.getByRole('combobox', { name: 'Company' })).toHaveValue(company);
    await expect(page.locator('.breadcrumb strong')).toHaveText('Payments and due dates');
    // Amounts and dates follow the language: an English amount reads €1,234.56.
    await expect(page.locator('.metric-value').first()).toHaveText(/^€[\d,]+\.\d{2}$/);
    // The demo's own data follows too: channel descriptions and the details of a bulk request.
    await navLink(page, 'Channels and integrations').click();
    await expect(page.getByRole('heading', { name: 'SdI channel · Test environment' })).toBeVisible();
    await page.getByRole('button', { name: 'Prepare a bulk request' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Save internal request' }).click();
    await expect(page.locator('.job-message')).toHaveText(/^DEMO: request saved only in this tab\./);
    await page.getByRole('button', { name: 'Italiano' }).click();
    await expect(page.getByRole('heading', { name: 'Canale SdI · Ambiente di test' })).toBeVisible();
    await expect(page.locator('.job-message')).toHaveText(/^DEMO: richiesta salvata solo in questa scheda\./);
    expect(apiRequests).toEqual([]);
  });

  test('a switch whose catalogue chunk is gone (a deploy pruned it) reloads the page in the chosen language', async ({ page }) => {
    await publicConfig(page);
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'it');
    // The English chunk of the build this tab loaded disappears, as after a deploy with prune: true.
    await page.route(/\/(?:assets\/en-[\w-]+\.js|src\/i18n\/en\.json)/, route => route.fulfill({ status: 404, body: 'gone' }), { times: 1 });
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'English' }).click()]);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('button', { name: 'Try the demo' }).first()).toBeVisible();
  });

  test('fits a phone screen in English and the mobile menu is translated', async ({ page }) => {
    await chooseLanguage(page, 'en');
    await page.setViewportSize({ width: 390, height: 844 });
    await publicConfig(page);
    await page.goto('/demo');
    await expect(page.getByRole('heading', { level: 1, name: 'Ideas grow. The numbers stay under control.' })).toBeVisible();
    await fitsWidth(page, 'overview at 390 px');
    await page.getByRole('button', { name: 'Open navigation' }).click();
    const sheet = page.getByRole('dialog', { name: 'Workspace navigation' });
    await expect(sheet.getByRole('button', { name: 'Close' })).toBeAttached();
    await sheet.getByRole('link', { name: 'Customers', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Work starts with people.' })).toBeVisible();
    await fitsWidth(page, 'customers at 390 px');
    await accessible(page, 'mobile customers');
  });
});

test('downloads signed-in translations only after entering the workspace, including after a public switch', async ({ page }) => {
  const requests: string[] = [];
  const missing: string[] = [];
  page.on('request', request => requests.push(new URL(request.url()).pathname));
  page.on('console', message => { if (message.text().includes('i18n: missing message')) missing.push(message.text()); });
  await publicConfig(page);
  await page.goto('/');
  const seen = (locale: 'it' | 'en', part: 'entry' | 'workspace') =>
    requests.some(path => path.includes(`/${locale}-${part}`));
  await expect(page.getByRole('button', { name: 'Prova la demo' }).first()).toBeVisible();
  expect(seen('it', 'entry')).toBe(true);
  expect(seen('it', 'workspace')).toBe(false);
  expect(seen('en', 'entry')).toBe(false);
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('button', { name: 'Try the demo' }).first()).toBeVisible();
  expect(seen('en', 'entry')).toBe(true);
  expect(seen('en', 'workspace')).toBe(false);
  await page.getByRole('button', { name: 'Try the demo' }).first().click();
  await expect(page.getByRole('combobox', { name: 'Company' })).toBeVisible();
  expect(seen('en', 'workspace')).toBe(true);
  expect(seen('it', 'workspace')).toBe(false);
  await page.getByRole('button', { name: 'Italiano' }).click();
  await expect(page.getByRole('combobox', { name: 'Azienda' })).toBeVisible();
  expect(seen('it', 'workspace')).toBe(true);
  expect(missing).toEqual([]);
});

test('a failed workspace download gives an explicit reload in the chosen language with no raw exception', async ({ page }) => {
  await publicConfig(page);
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/');
  await page.route(/\/(?:assets|src\/i18n)\/it-workspace[.-]/, route => route.fulfill({ status: 404, body: 'gone' }), { times: 1 });
  await page.getByRole('button', { name: 'Prova la demo' }).first().click();
  await expect(page.getByRole('heading', { name: /aprire l’area di lavoro/ })).toBeVisible();
  await expect(page.locator('body')).not.toContainText('TypeError');
  await expect(page.locator('body')).not.toContainText('Failed to fetch');
  await fitsWidth(page, 'workspace unavailable');
  await accessible(page, 'workspace unavailable');
  await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Ricarica la pagina' }).click()]);
  await expect(page.getByRole('button', { name: 'Esci dalla demo' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: /Le idee crescono/ })).toBeVisible();
});

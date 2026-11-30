import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// Plan §8.2 PR-16 and §8.0 "Accessibility": every existing screen in Italian and English, axe in both locales,
// and the locale switch. The browser demo keeps every request in the page (no API, synthetic data only).
const origin = `http://localhost:${process.env.E2E_WEB_PORT || 5173}`;
const config = {
  apiBaseUrl: 'https://api.openfatture.invalid', apiV1BaseUrl: 'https://api.openfatture.invalid/v1', features: { publicDemo: true, multiTenant: true },
  auth: { mode: 'cognito', domain: 'https://identity.openfatture.invalid', clientId: 'browser-test-client', redirectUri: `${origin}/auth/callback`, logoutUri: `${origin}/` },
};
// A catalogue key that reached the screen untranslated, such as "documents.title".
const RAW_KEY = /\b(?:common|shell|overview|documents|clients|payments|connections|sdi|public|demo|auth|errors|locale|theme|brand|meta|documentKind|documentStatus|paymentMethod|bulkType|integrationStatus)\.[a-z][A-Za-z]+/;

async function publicConfig(page: Page) {
  await page.route('**/config.json', route => route.fulfill({ json: config }));
}
async function accessible(page: Page, where: string) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(result.violations.map(({ id, nodes }) => ({ where, id, nodes: nodes.map(node => ({ target: node.target, reason: node.failureSummary })) }))).toEqual([]);
}
// Navigation links by their label (the channels link also carries an "API" badge).
const navLink = (page: Page, name: string) => page.getByRole('navigation').getByRole('link', { name: new RegExp(`^${name}`) });
async function noRawKeys(page: Page) {
  expect(await page.locator('body').innerText()).not.toMatch(RAW_KEY);
}

const screens = {
  it: { nav: ['Panoramica', 'Documenti', 'Clienti', 'Incassi e scadenze', 'Canali e integrazioni'], headings: ['Le idee crescono. I numeri, sotto controllo.', 'Dai valore al tuo lavoro.', 'Il lavoro parte dalle persone.', 'Ogni scadenza, una cosa in meno.', 'Le connessioni giuste. Al tuo ritmo.'], newDocument: 'Nuovo documento', try: 'Prova la demo', other: 'English' },
  en: { nav: ['Overview', 'Documents', 'Customers', 'Payments and due dates', 'Channels and integrations'], headings: ['Ideas grow. The numbers stay under control.', 'Give your work its value.', 'Work starts with people.', 'Every due date, one less thing on your mind.', 'The right connections. At your pace.'], newDocument: 'New document', try: 'Try the demo', other: 'Italiano' },
} as const;

for (const locale of ['it', 'en'] as const) {
  test.describe(`every screen in ${locale === 'it' ? 'Italian' : 'English'}`, () => {
    test.use({ locale: locale === 'it' ? 'it-IT' : 'en-GB' });

    test(`public pages and the demo workspace are translated and pass axe (${locale})`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      const copy = screens[locale];
      await publicConfig(page);
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await expect(page.getByRole('button', { name: copy.other })).toBeVisible();
      await noRawKeys(page);
      await accessible(page, 'landing');
      await page.goto('/login');
      await noRawKeys(page);
      await accessible(page, 'login');
      await page.goto('/');
      await page.getByRole('button', { name: copy.try }).first().click();
      for (const [index, name] of copy.nav.entries()) {
        await navLink(page, name).click();
        await expect(page.getByRole('heading', { level: 1, name: copy.headings[index] })).toBeVisible();
        await expect(page.getByRole('status')).toHaveCount(0);
        await noRawKeys(page);
        await accessible(page, `${name}`);
      }
      await navLink(page, copy.nav[1]).click();
      await page.getByRole('button', { name: copy.newDocument }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await noRawKeys(page);
      await accessible(page, 'new document dialog');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: new RegExp(locale === 'it' ? '^Apri documento' : '^Open document') }).first().click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await noRawKeys(page);
      await accessible(page, 'document dialog');
      expect(errors).toEqual([]);
    });
  });
}

test.describe('locale switch', () => {
  test.use({ locale: 'en-GB' });

  test('follows the browser, switches in place on every screen, is remembered and keeps the page state', async ({ page }) => {
    const apiRequests: string[] = [];
    page.on('request', request => { if (request.url().includes('api.openfatture.invalid')) apiRequests.push(request.url()); });
    await publicConfig(page);
    await page.goto('/');
    await expect(page).toHaveTitle('Openfatture · Invoices, customers and payments');
    await expect(page.getByRole('button', { name: 'Try the demo' }).first()).toBeVisible();

    await page.getByRole('button', { name: 'Italiano' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'it');
    await expect(page).toHaveTitle('Openfatture · Fatture, clienti e incassi');
    await expect(page.getByRole('button', { name: 'Prova la demo' }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: /La guida/ })).toHaveAttribute('href', '/docs/it/guides/guida-rapida-aziende/');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'it');

    // In the workspace: the second demo company stays selected and the route stays put across a switch.
    await page.getByRole('button', { name: 'Prova la demo' }).first().click();
    await page.getByRole('combobox', { name: 'Azienda' }).selectOption({ index: 1 });
    const company = await page.getByRole('combobox', { name: 'Azienda' }).inputValue();
    await navLink(page, 'Incassi e scadenze').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Ogni scadenza, una cosa in meno.' })).toBeVisible();
    await page.getByRole('button', { name: 'English' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Every due date, one less thing on your mind.' })).toBeVisible();
    await expect(page).toHaveURL(/\/payments$/);
    await expect(page.getByRole('combobox', { name: 'Company' })).toHaveValue(company);
    await expect(page.locator('.breadcrumb strong')).toHaveText('Payments and due dates');
    // Amounts and dates follow the language: an English amount reads €1,234.56.
    await expect(page.locator('.metric-value').first()).toHaveText(/^€[\d,]+\.\d{2}$/);
    // The demo's own data follows too: its channel descriptions are written in the page's language.
    await navLink(page, 'Channels and integrations').click();
    await expect(page.getByRole('heading', { name: 'SdI channel · Test environment' })).toBeVisible();
    await page.getByRole('button', { name: 'Italiano' }).click();
    await expect(page.getByRole('heading', { name: 'Canale SdI · Ambiente di test' })).toBeVisible();
    expect(apiRequests).toEqual([]);
  });

  test('fits a phone screen in English and the mobile menu is translated', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await publicConfig(page);
    await page.goto('/demo');
    await expect(page.getByRole('heading', { level: 1, name: 'Ideas grow. The numbers stay under control.' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button', { name: 'Open navigation' }).click();
    const sheet = page.getByRole('dialog', { name: 'Workspace navigation' });
    await expect(sheet.getByRole('button', { name: 'Close' })).toBeAttached();
    await sheet.getByRole('link', { name: 'Customers', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Work starts with people.' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await accessible(page, 'mobile customers');
  });
});

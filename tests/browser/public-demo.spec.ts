import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const origin = `http://localhost:${process.env.E2E_WEB_PORT || 5173}`;
const config = {
  apiBaseUrl: 'https://api.openfatture.invalid', features: { publicDemo: true, multiTenant: true },
  auth: { mode: 'cognito', domain: 'https://identity.openfatture.invalid', clientId: 'browser-test-client', redirectUri: `${origin}/auth/callback`, logoutUri: `${origin}/` },
};
async function publicConfig(page: Page, publicDemo = true) {
  await page.route('**/config.json', route => route.fulfill({ json: { ...config, features: { ...config.features, publicDemo } } }));
}
async function accessible(page: Page) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(result.violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(node => ({ target: node.target, reason: node.failureSummary })) }))).toEqual([]);
}

test('the homepage links to the repository in both languages without contacting GitHub on load', async ({ page }) => {
  const outbound: string[] = [];
  await page.route('https://github.com/**', route => {
    outbound.push(route.request().url());
    return route.abort();
  });
  await publicConfig(page, false);
  await page.goto('/');
  const repository = 'https://github.com/mlenarciak/openfatture';
  const link = page.getByRole('main').getByRole('link', { name: 'Open source su GitHub' });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', repository);
  await expect(link).toHaveAttribute('rel', 'noreferrer');
  await expect(page.locator('#conservazione')).toContainText('servizio gratuito dell’Agenzia delle Entrate');
  await expect(page.getByRole('link', { name: 'Guida alla conservazione' })).toHaveAttribute('href', '/docs/it/guides/conservazione/');
  await page.setViewportSize({ width: 320, height: 720 });
  await page.getByRole('button', { name: /English/ }).click();
  const english = page.getByRole('link', { name: 'Open source on GitHub' });
  await expect(english).toBeVisible();
  await expect(english).toHaveAttribute('href', repository);
  await expect(page.getByRole('link', { name: 'Preservation guide' })).toHaveAttribute('href', '/docs/en/guides/conservazione/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(outbound).toEqual([]);
});

test('primary actions remain readable on hover and immediately after enabling', async ({ page }) => {
  await publicConfig(page);
  await page.goto('/');
  const action = page.locator('.landing-final').getByRole('button', { name: 'Prova la demo' });
  await expect(action).toHaveAttribute('data-variant', 'default');
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark') await page.getByRole('button', { name: 'Attiva tema scuro' }).click();
    await action.hover();
    const transitions = await action.evaluate(async element => {
      await Promise.all(element.getAnimations().map(animation => animation.finished));
      return getComputedStyle(element).transitionProperty.split(',').map(value => value.trim());
    });
    expect(transitions).not.toContain('all');
    expect(transitions).not.toContain('opacity');
    await accessible(page);
  }
});

test('public landing, mobile login and both themes are accessible', async ({ page }) => {
  await publicConfig(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Prova la demo' }).first()).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Vai al contenuto' })).toBeFocused();
  await page.getByRole('link', { name: 'Vai al contenuto' }).blur();
  await accessible(page);
  await page.screenshot({ path: 'test-results/public-landing-desktop.png', fullPage: true });
  await page.getByRole('button', { name: 'Attiva tema scuro' }).click();
  await expect(page.locator('html')).toHaveClass('dark');
  await accessible(page);
  await page.screenshot({ path: 'test-results/public-landing-dark.png', fullPage: true });
  await page.getByRole('button', { name: 'Attiva tema chiaro' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/public-landing-mobile.png', fullPage: true });
  await page.getByRole('link', { name: 'Accedi', exact: true }).click();
  await expect(page.getByText('Non hai ancora un invito?')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continua con il tuo account' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await accessible(page);
  await page.screenshot({ path: 'test-results/public-login-mobile.png', fullPage: true });
});

test('a visitor tries RF19 amounts locally and uses the invite link only when available', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => { if (/\/(?:api|v1)\//.test(new URL(request.url()).pathname)) requests.push(request.url()); });
  await publicConfig(page);
  await page.goto('/');
  await expect(page.locator('a[href="/signup"]')).toHaveCount(0);
  const total = page.locator('.sample-total');
  await expect(total).toContainText('1.042,00');
  await page.getByLabel('Rivalsa INPS 4%').uncheck();
  await expect(total).toContainText('1.002,00');
  await page.getByLabel('Bollo al cliente').uncheck();
  await expect(total).toContainText('1.000,00');
  await page.getByRole('radio', { name: '60 €' }).check();
  await expect(page.getByLabel('Bollo al cliente')).toBeDisabled();
  await page.getByLabel('Rivalsa INPS 4%').check();
  await expect(total).toContainText('62,40');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(total).toContainText('€62.40');
  for (const width of [320, 375, 768, 1024]) {
    await page.setViewportSize({ width, height: 768 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'width ' + width).toBe(true);
  }
  await page.route('**/config.json', route => route.fulfill({ json: { ...config, auth: { ...config.auth, signUpEndpoint: config.auth.domain } } }));
  await page.reload();
  await page.getByRole('link', { name: 'Create your account' }).click();
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  expect(requests).toEqual([]);
});

test('anonymous demo works without API traffic, survives reload, isolates visitors and resets', async ({ page, browser }) => {
  await publicConfig(page);
  const apiRequests: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.url().includes('/api/')) apiRequests.push(request.url()); });
  await page.goto('/');
  await page.getByRole('button', { name: 'Prova la demo' }).first().click();
  await expect(page.getByRole('button', { name: 'Ripristina demo' })).toBeVisible();
  await accessible(page);
  await page.screenshot({ path: 'test-results/public-demo-desktop.png', fullPage: true });
  await page.getByRole('button', { name: 'Attiva tema scuro' }).click();
  await accessible(page);
  await page.screenshot({ path: 'test-results/public-demo-dark.png', fullPage: true });
  await page.getByRole('button', { name: 'Attiva tema chiaro' }).click();
  await page.getByRole('link', { name: 'Clienti', exact: true }).click();
  await page.getByRole('button', { name: 'Nuovo cliente' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Ragione sociale').fill('Visitore Demo Test');
  await dialog.getByLabel('Email', { exact: true }).fill('demo@example.invalid');
  await dialog.getByLabel('Partita IVA').fill('01234567890');
  await dialog.getByLabel('Indirizzo', { exact: true }).fill('Via Esempio 1');
  await dialog.getByLabel('Città').fill('Milano');
  await dialog.getByLabel('CAP').fill('20121');
  await dialog.getByLabel('Provincia').fill('MI');
  await accessible(page);
  await dialog.getByRole('button', { name: 'Aggiungi cliente' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('heading', { name: 'Visitore Demo Test' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Visitore Demo Test' })).toBeVisible();

  const other = await browser.newContext();
  try {
    const otherPage = await other.newPage();
    await publicConfig(otherPage);
    await otherPage.goto(`${origin}/demo`);
    await otherPage.getByRole('link', { name: 'Clienti', exact: true }).click();
    await expect(otherPage.getByRole('heading', { name: 'Visitore Demo Test' })).toHaveCount(0);
  } finally { await other.close(); }

  await page.getByRole('link', { name: 'Documenti', exact: true }).click();
  await page.getByRole('button', { name: 'Nuovo documento' }).click();
  await dialog.getByRole('combobox', { name: 'Cliente', exact: true }).selectOption({ label: 'Visitore Demo Test' });
  await dialog.getByLabel('Descrizione riga 1').fill('Consulenza dimostrativa');
  await dialog.getByLabel('Quantità riga 1').fill('2');
  await dialog.getByLabel('Prezzo riga 1').fill('100');
  await dialog.getByRole('button', { name: 'Salva bozza' }).click();
  await expect(dialog).not.toBeVisible();
  await page.getByLabel('Cerca documenti').fill('Visitore Demo Test');
  await expect(page.getByRole('cell', { name: '244,00 €' })).toBeVisible();
  await page.getByRole('button', { name: /Apri documento/ }).click();
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Scarica XML di bozza' }).click();
  expect((await download).suggestedFilename()).toContain('.xml');
  await dialog.getByRole('button', { name: 'Segna come pronta' }).click();
  await expect(dialog.getByText('Pronta', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Chiudi finestra' }).click();
  await page.getByRole('link', { name: 'Incassi e scadenze', exact: true }).click();
  await page.getByRole('row').filter({ hasText: 'Visitore Demo Test' }).getByRole('button', { name: 'Registra incasso' }).click();
  await dialog.getByRole('button', { name: 'Registra incasso' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('cell', { name: 'Visitore Demo Test', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Ripristina demo' }).click();
  await dialog.getByRole('button', { name: 'Annulla' }).click();
  await expect(page.getByRole('cell', { name: 'Visitore Demo Test', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Ripristina demo' }).click();
  await dialog.getByRole('button', { name: 'Ripristina demo' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('link', { name: 'Clienti', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Visitore Demo Test' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Esci dalla demo' }).click();
  await expect(page.getByRole('button', { name: 'Prova la demo' }).first()).toBeVisible();
  expect(apiRequests).toEqual([]);
  expect(errors).toEqual([]);
});

// The Cognito sign-in path, with a mocked managed login and the real token handler: session.spec.ts.

test('disabled public demo has no entry and rejects direct navigation', async ({ page }) => {
  await publicConfig(page, false);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Prova la demo' })).toHaveCount(0);
  await page.goto('/demo');
  await expect(page.getByRole('alert')).toContainText('demo pubblica non è attiva');
});

test('SdI testing checklist moved to the docs site, public and accessible on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/sdi-integration-testing.html');
  await expect(page).toHaveURL(/\/docs\/en\/guides\/sdi-integration-testing\/$/);
  await page.waitForLoadState('load'); // the meta refresh's target, styles included
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Before testing the SdI integration');
  await expect(
    page.getByText('The checks in this guide are offline or use the authorized TEST channel. They never activate live sending.'),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Running the SdICoop interoperability tests' })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('npm run fatturapa:oracle');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: /Skip to content/ })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await accessible(page);
});

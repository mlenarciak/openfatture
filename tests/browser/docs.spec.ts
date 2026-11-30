import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// The docs site under its generated DocsHeaders CSP (ARCH-07), served by scripts/docs-serve.ts with the deployed
// CloudFront router. Every test fails on any Content-Security-Policy violation the browser reports.

async function watchCsp(page: Page) {
  const violations: string[] = [];
  // A binding and an init script survive navigations and run before any page script, outside the page's CSP.
  await page.exposeBinding('reportCspViolation', (_source, violation: string) => { violations.push(violation); });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      (window as unknown as { reportCspViolation(violation: string): void }).reportCspViolation(`${event.violatedDirective} blocked ${event.blockedURI || 'inline'} at ${event.sourceFile}:${event.lineNumber}`);
    });
  });
  page.on('console', message => { if (/Content.Security.Policy/i.test(message.text())) violations.push(message.text()); });
  return violations;
}

async function accessible(page: Page) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(result.violations.map(({ id, nodes }) => ({ id, nodes: nodes.map(node => ({ target: node.target, reason: node.failureSummary })) }))).toEqual([]);
}

const locales = [
  { locale: 'it', title: 'Documentazione OpenFatture', theme: 'Seleziona tema', search: 'Cerca', query: 'destinatario', result: /codice destinatario/i },
  { locale: 'en', title: 'OpenFatture documentation', theme: 'Select theme', search: 'Search', query: 'recipient code', result: /recipient code/i },
] as const;

for (const { locale, title, theme, search, query, result } of locales) {
  test(`${locale}: the home page renders, the theme toggle works and there are no CSP violations`, async ({ page }) => {
    const violations = await watchCsp(page);
    const response = await page.goto(`/docs/${locale}/`);
    expect(response?.status()).toBe(200);
    expect(response?.headers()['content-security-policy']).toMatch(/script-src 'self' 'wasm-unsafe-eval' 'sha256-/);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
    const select = page.getByRole('combobox', { name: theme });
    await select.selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await accessible(page);
    await select.selectOption('light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light', { timeout: 5_000 });
    await accessible(page);
    expect(violations).toEqual([]);
  });

  test(`${locale}: search finds a guide and opens it without CSP violations`, async ({ page }) => {
    const violations = await watchCsp(page);
    await page.goto(`/docs/${locale}/guides/guida-rapida-aziende/`);
    await page.getByRole('button', { name: search }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: search }).fill(query);
    const hit = dialog.getByRole('link', { name: result }).first();
    await expect(hit).toBeVisible({ timeout: 15_000 });
    await hit.click();
    await expect(page).toHaveURL(new RegExp(`/docs/${locale}/`));
    expect(violations).toEqual([]);
  });
}

test('a migrated guide shows its banner, switches language and has no CSP or accessibility violations', async ({ page }) => {
  const violations = await watchCsp(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/docs/en/guides/self-hosting-and-sdi/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Self-hosting and your own SdI recipient code');
  await expect(page.getByText('Da aggiornare (to be updated).')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Configure OpenFatture for one company or many' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await accessible(page);
  await page.goto('/docs/it/guides/self-hosting-and-sdi/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'it');
  await expect(page.getByText('Traduzione in corso')).toBeVisible();
  await page.getByRole('link', { name: 'Self-hosting and your own SdI recipient code' }).click();
  await expect(page).toHaveURL(/\/docs\/en\/guides\/self-hosting-and-sdi\/$/);
  await accessible(page);
  expect(violations).toEqual([]);
});

test('code-list pages are generated from packages/domain in both locales', async ({ page }) => {
  const violations = await watchCsp(page);
  await page.goto('/docs/it/reference/codes/');
  await page.getByRole('link', { name: "Natura dell'operazione" }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("Natura dell'operazione");
  await expect(page.getByRole('cell', { name: 'N2.2', exact: true })).toBeVisible();
  await accessible(page);
  await page.goto('/docs/en/reference/codes/tipo-documento/');
  await expect(page.getByRole('cell', { name: 'TD01', exact: true })).toBeVisible();
  expect(violations).toEqual([]);
});

test('/docs redirects by Accept-Language, the old guides redirect permanently, and llms.txt lists both locales', async ({ request }) => {
  const location = async (path: string, headers: Record<string, string> = {}) => {
    const response = await request.get(path, { headers, maxRedirects: 0 });
    return [response.status(), response.headers().location];
  };
  expect(await location('/docs/')).toEqual([302, '/docs/it/']);
  expect(await location('/docs', { 'Accept-Language': 'en-GB,en;q=0.9,it;q=0.5' })).toEqual([302, '/docs/en/']);
  expect(await location('/guida.html')).toEqual([301, '/docs/it/guides/guida-rapida-aziende/']);
  expect(await location('/self-hosting-and-sdi.html')).toEqual([301, '/docs/en/guides/self-hosting-and-sdi/']);
  expect(await location('/sdi-integration-testing.html')).toEqual([301, '/docs/en/guides/sdi-integration-testing/']);
  const llms = await request.get('/docs/llms.txt');
  expect(llms.status()).toBe(200);
  const text = await llms.text();
  expect(text).toContain('https://openfatture.com/docs/it/guides/guida-rapida-aziende/');
  expect(text).toContain('https://openfatture.com/docs/en/reference/codes/natura/');
});

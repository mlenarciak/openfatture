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
  { locale: 'it', title: 'Documentazione OpenFatture', theme: 'Seleziona tema', search: 'Cerca', query: 'destinatario', result: /codice destinatario/i, count: /\d+ risultat[oi] per destinatario/, clear: 'Cancella', app: 'Torna all’app' },
  { locale: 'en', title: 'OpenFatture documentation', theme: 'Select theme', search: 'Search', query: 'recipient code', result: /recipient code/i, count: /\d+ results? for recipient code/, clear: 'Clear', app: 'Back to the app' },
] as const;

test('the CSP listener reports a blocked inline script and a blocked worker (so "no violations" means something)', async ({ page }) => {
  const violations = await watchCsp(page);
  await page.goto('/docs/it/');
  await page.evaluate(() => {
    const script = document.createElement('script');
    script.textContent = 'void 0';
    document.head.append(script);
  });
  await expect.poll(() => violations.filter(violation => violation.startsWith('script-src-elem blocked inline')).length).toBe(1);
  await page.evaluate(() => {
    try {
      new Worker(URL.createObjectURL(new Blob(['void 0'], { type: 'text/javascript' })));
    } catch {
      // Chromium throws as well as reporting the violation.
    }
  });
  await expect.poll(() => violations.some(violation => violation.startsWith('worker-src blocked blob'))).toBe(true);
});

for (const { locale, title, theme, search, query, result, count, clear, app } of locales) {
  test(`${locale}: the home page renders, the theme toggle works and there are no CSP violations`, async ({ page }) => {
    const violations = await watchCsp(page);
    const response = await page.goto(`/docs/${locale}/`);
    expect(response?.status()).toBe(200);
    expect(response?.headers()['content-security-policy']).toMatch(/script-src 'self' 'wasm-unsafe-eval' 'sha256-/);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
    await expect(page.getByRole('link', { name: app })).toHaveAttribute('href', '/');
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
    // The search dialog speaks the page's language (Starlight lacks the Italian Pagefind strings: src/content/i18n/it.json).
    await expect(dialog.getByText(count)).toBeVisible();
    await expect(dialog.getByRole('button', { name: clear, exact: true })).toBeVisible();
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
  // The English guide's title is marked as English, and the link as leading to an English page (WCAG 3.1.2).
  const english = page.getByRole('main').getByRole('link', { name: 'Self-hosting and your own SdI recipient code' });
  await expect(english).toHaveAttribute('lang', 'en');
  await expect(english).toHaveAttribute('hreflang', 'en');
  await english.click();
  await expect(page).toHaveURL(/\/docs\/en\/guides\/self-hosting-and-sdi\/$/);
  await accessible(page);
  expect(violations).toEqual([]);
});

test('code-list pages are generated from packages/domain in both locales, in the sidebar, with readable tables', async ({ page }) => {
  const violations = await watchCsp(page);
  await page.goto('/docs/it/reference/codes/');
  await page.getByRole('main').getByRole('link', { name: "Natura dell'operazione" }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("Natura dell'operazione");
  await expect(page.getByRole('cell', { name: 'N2.2', exact: true })).toBeVisible();
  // The generated pages are in the sidebar (current page marked) and in the previous/next links.
  const sidebar = page.getByRole('navigation', { name: 'Principale' });
  await expect(sidebar.getByRole('link', { name: "Natura dell'operazione" })).toHaveAttribute('aria-current', 'page');
  await expect(sidebar.getByRole('link', { name: 'Regime fiscale' })).toHaveAttribute('href', '/docs/it/reference/codes/regime-fiscale/');
  await expect(page.locator('a[rel="next"]')).toBeVisible();
  // Codes never break, on a phone or a desktop; the grid scrolls sideways in a focusable region instead.
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const lines = await page.locator('tr[data-code="N2.1"] code').evaluate(code => code.getClientRects().length);
    expect(lines, `N2.1 on one line at ${width} px`).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no page scroll at ${width} px`).toBe(true);
  }
  await expect(page.getByRole('region', { name: "Tabella dei codici: Natura dell'operazione" })).toHaveAttribute('tabindex', '0');
  await accessible(page);
  // A gated code is never shown as simply "in use": RF21 is accepted only from 11 January 2027, for third-sector entities.
  await page.goto('/docs/it/reference/codes/regime-fiscale/');
  const rf21 = page.locator('tr[data-code="RF21"] td').nth(2);
  await expect(rf21).toContainText('Accettato dallo SdI dall’11 gennaio 2027');
  await expect(rf21).toContainText('Solo enti del Terzo settore');
  await expect(rf21).not.toContainText('In uso');
  await expect(page.locator('tr[data-code="RF19"] td').nth(2)).toHaveText('In uso');
  await page.goto('/docs/en/reference/codes/regime-fiscale/');
  await expect(page.locator('tr[data-code="RF21"] td').nth(2)).toContainText('Accepted by SdI from 11 January 2027');
  await expect(page.locator('tr[data-code="RF21"] td').nth(2)).not.toContainText('In use');
  await page.goto('/docs/en/reference/codes/tipo-documento/');
  await expect(page.getByRole('cell', { name: 'TD01', exact: true })).toBeVisible();
  expect(violations).toEqual([]);
});

test('guide tables wrap between words, never inside words or codes, and scroll in a named region when too wide', async ({ page }) => {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const guide of ['/docs/en/guides/sdi-integration-testing/', '/docs/en/guides/self-hosting-and-sdi/']) {
      await page.goto(guide);
      const broken = await page.locator('.sl-markdown-content table code').evaluateAll(codes => codes.filter(code => !/\s/.test(code.textContent ?? '') && code.getClientRects().length > 1).map(code => code.textContent));
      expect(broken, `codes split at ${width} px on ${guide}`).toEqual([]);
      // A header never has more lines than words ("Rout / e" would).
      const split = await page.locator('.sl-markdown-content th').evaluateAll(cells => cells.filter(cell => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return range.getClientRects().length > (cell.textContent ?? '').trim().split(/\s+/).length;
      }).map(cell => cell.textContent));
      expect(split, `headers split inside a word at ${width} px on ${guide}`).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no page scroll at ${width} px on ${guide}`).toBe(true);
    }
  }
  await expect(page.getByRole('region', { name: 'Table: Setting, Multiple companies, One self-hosted company' })).toHaveAttribute('tabindex', '0');
  await accessible(page);
});

test('a missing page answers 404 with the bilingual not-found page, without CSP or accessibility violations', async ({ page }) => {
  const violations = await watchCsp(page);
  for (const missing of ['/docs/it/nope/', '/docs/fr/', '/docs/IT/', '/docs/%E0%A4%A']) {
    const response = await page.goto(missing);
    expect(response?.status(), missing).toBe(404);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pagina non trovata · Page not found');
  }
  await expect(page.getByRole('link', { name: 'Documentazione in italiano' })).toHaveAttribute('href', '/docs/it/');
  await expect(page.getByRole('link', { name: 'Documentation in English' })).toHaveAttribute('href', '/docs/en/');
  await expect(page.getByRole('link', { name: 'Torna all’app' })).toHaveAttribute('href', '/');
  await accessible(page);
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

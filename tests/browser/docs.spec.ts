import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { PROBLEM_CATALOG } from '../../apps/api/src/v1/errors/catalog';
import { SDI_ERROR_CODES } from '@openfatture/fatturapa/sdi-codes';
import { test, expect, type Page } from '@playwright/test';
import { watchCsp } from './support/csp';
import AxeBuilder from '@axe-core/playwright';

// The docs site under its generated DocsHeaders CSP (ARCH-07), served by scripts/docs-serve.ts with the deployed
// CloudFront router. Every test fails on any Content-Security-Policy violation the browser reports.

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
    const repository = 'https://github.com/mlenarciak/openfatture';
    await expect(page.getByRole('link', { name: 'GitHub', exact: true })).toHaveAttribute('href', repository);
    await expect(page.locator('a[href*="/edit/main/"]')).toHaveAttribute('href', `${repository}/edit/main/apps/docs/src/content/docs/${locale}/index.mdx`);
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

test('the self-hosting guide explains both company scopes, switches language and passes CSP and accessibility', async ({ page }) => {
  const violations = await watchCsp(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/docs/en/guides/self-hosting-and-sdi/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Self-hosting and your own SdI recipient code');
  await expect(page.getByRole('main')).toContainText('Do not rely on the legacy flag to restrict /v1');
  await expect(page.getByRole('heading', { name: 'Configure OpenFatture for one company or many' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await accessible(page);
  await page.goto('/docs/it/guides/self-hosting-and-sdi/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'it');
  await expect(page.getByRole('heading', { name: 'Configura OpenFatture per una o più attività' })).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Verifica separatamente le autorizzazioni');
  await accessible(page);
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
  const rf13 = page.locator('tr[data-code="RF13"]');
  await expect(rf13).toContainText('XSD 1.2.4 dall’11 gennaio 2027');
  await expect(rf13).toContainText('33/2025');
  await expect(rf13.getByText(/600\/1973/)).toBeHidden();
  await rf13.getByText('Testo precedente').click();
  await expect(rf13.getByText(/600\/1973/)).toBeVisible();
  const rf21 = page.locator('tr[data-code="RF21"] td').nth(2);
  await expect(rf21).toContainText('Accettato dallo SdI dall’11 gennaio 2027');
  await expect(rf21).toContainText('Solo enti del Terzo settore');
  await expect(rf21).not.toContainText('In uso');
  await expect(page.locator('tr[data-code="RF19"] td').nth(2)).toHaveText('In uso');
  await page.goto('/docs/en/reference/codes/regime-fiscale/');
  const rf19 = page.locator('tr[data-code="RF19"]');
  await expect(rf19).toContainText('XSD 1.2.4 from 11 January 2027');
  await expect(rf19).toContainText('117/2026');
  await rf19.getByText('Previous text').press('Enter');
  await expect(rf19.locator('details[open] span')).toHaveText('Regime forfettario');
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

const contract = readFileSync('openapi/openapi.v1.yaml', 'utf8');
const paths = parse(contract).paths as Record<string, Record<string, { operationId: string }>>;
const operationIds = Object.values(paths).flatMap(path => Object.values(path).map(op => op.operationId)).sort();

test('OpenAPI and the downloadable walkthroughs match the exact sources used by the app checks', async ({ request }) => {
  for (const [file, source, type] of [
    ['openapi.v1.yaml', 'openapi/openapi.v1.yaml', 'application/yaml'],
    ['examples/first-sale.mts', 'apps/docs/public/examples/first-sale.mts', 'text/plain'],
    ['examples/first-sale.php.txt', 'apps/docs/public/examples/first-sale.php.txt', 'text/plain'],
    ['examples/first-sale.sh', 'apps/docs/public/examples/first-sale.sh', 'text/plain'],
    ['examples/event-recovery.json', 'apps/docs/public/examples/event-recovery.json', 'application/json'],
    ['examples/event-recovery.mjs', 'apps/docs/public/examples/event-recovery.mjs', 'text/javascript'],
    ['examples/bank-consent.json', 'apps/docs/public/examples/bank-consent.json', 'application/json'],
    ['examples/bank-consent.mts', 'apps/docs/public/examples/bank-consent.mts', 'text/plain'],
    ['examples/statement-file.mts', 'packages/domain/src/statement-file.ts', 'text/plain'],
    ['examples/sandbox-failures.json', 'apps/docs/public/examples/sandbox-failures.json', 'application/json'],
    ['examples/period-close.mjs', 'apps/docs/public/examples/period-close.mjs', 'text/javascript'],
    ['examples/preservation-handoff.mjs', 'apps/docs/public/examples/preservation-handoff.mjs', 'text/javascript'],
    ['examples/history.mjs', 'apps/docs/public/examples/history.mjs', 'text/javascript'],
    ['examples/forfettario.mjs', 'apps/docs/public/examples/forfettario.mjs', 'text/javascript'],
    ['examples/team-keys.mjs', 'apps/docs/public/examples/team-keys.mjs', 'text/javascript'],
    ['examples/http.mjs', 'apps/docs/public/examples/http.mjs', 'text/javascript'],
    ['examples/forfettario.sh', 'apps/docs/src/examples/forfettario.sh', 'text/plain'],
  ] as const) {
    const response = await request.get('/docs/' + file);
    expect(response.status(), file).toBe(200);
    expect(response.headers()['content-type'], file).toContain(type);
    expect(await response.text(), file).toBe(readFileSync(source, 'utf8'));
  }
  const llms = await (await request.get('/docs/llms.txt')).text();
  expect(llms).toContain('https://openfatture.com/docs/examples/team-keys.mjs');
  expect(llms).toContain('https://openfatture.com/docs/api-testing.json');
  for (const asset of ['event-recovery.json', 'event-recovery.mjs', 'sandbox-failures.json', 'bank-consent.json', 'bank-consent.mts']) {
    expect(llms).toContain('https://openfatture.com/docs/examples/' + asset);
  }
  expect(llms).toContain('https://openfatture.com/docs/api-changelog.json');
  const log = await request.get('/docs/api-changelog.json');
  expect(log.status()).toBe(200);
  expect(log.headers()['content-type']).toContain('application/json');
  const changes = await log.json();
  expect(changes.object).toBe('api_changelog.v1');
  expect(changes.baseline).toEqual({ date: '2026-12-23', version: '2026-12-01', operations: 73,
    sha256: '63f6488e662a7d0df734383f903333cff3613af9c001122b9701d30fc450106b' });
  expect(changes.current).toMatchObject({ version: parse(contract).info.version, operations: operationIds.length,
    sha256: createHash('sha256').update(contract).digest('hex') });
  expect(changes.operations.map((entry: { id: string }) => entry.id).sort()).toEqual(operationIds);
  expect(changes.counts.added).toBe(operationIds.length - changes.baseline.operations);
  expect(changes.counts.extended + changes.counts.retained).toBe(changes.baseline.operations);
  for (const entry of changes.operations) {
    const op = paths[entry.path]![entry.method.toLowerCase()]!;
    expect(op).toMatchObject({ operationId: entry.id, 'x-openfatture-scopes': entry.scopes });
    const trace = JSON.stringify(op).includes('#/components/parameters/OpenFattureTrace');
    expect(entry.accepts_trace_header).toBe(trace);
    expect(entry.changes.length > 0).toBe(entry.kind === 'extended');
    for (const change of entry.changes) expect(change.it && change.en).toBeTruthy();
  }
  const matrix = await request.get('/docs/api-testing.json');
  expect(matrix.status()).toBe(200);
  expect(matrix.headers()['content-type']).toContain('application/json');
  const { operations, version, caveat } = await matrix.json();
  expect(version).toBe(parse(contract).info.version);
  expect(caveat.en).toContain('webhooks');
  expect(operations.map((row: { id: string }) => row.id).sort()).toEqual(operationIds);
  for (const row of operations) {
    const op = paths[row.path]![row.method.toLowerCase()]!;
    expect(op).toMatchObject({
      operationId: row.id, security: row.security,
      'x-openfatture-testing': { test_effect: row.test_effect, partition: row.partition, exercise: row.exercise },
    });
  }
  for (const [code, problem] of Object.entries(PROBLEM_CATALOG)) {
    const path = '/docs/errors/' + code;
    expect(llms).toContain(path + ')');
    const page = await request.get(path);
    expect(page.status(), code).toBe(200);
    const html = await page.text();
    expect(html, code).toContain('data-problem-code="' + code + '"');
    expect(html, code).toContain('HTTP ' + problem.status);
    expect(html, code).toContain('retryable = ' + String(problem.retryable));
    expect(html, code).not.toContain('{supported}');
  }
});

for (const { locale, theme } of locales) {
  test(locale + ': the rejection guide filters by code, XML path and coverage, with a working simulation for each entry', async ({ page }) => {
    const violations = await watchCsp(page);
    const base = '/docs/' + locale + '/';
    await page.goto(base + 'reference/scarti/');
    await page.getByRole('combobox', { name: theme }).selectOption(locale === 'en' ? 'dark' : 'light');
    const index = page.locator('.of-index');
    const search = index.getByRole('searchbox');
    const rows = index.locator('li[data-sdi-code]:visible');
    await expect(search).toBeVisible();
    expect(await rows.evaluateAll(items => items.map(el => el.getAttribute('data-sdi-code')).sort())).toEqual(SDI_ERROR_CODES.map(item => item.code).sort());
    await index.getByRole('combobox').selectOption('none');
    await expect(rows).toHaveCount(SDI_ERROR_CODES.filter(item => !item.checked_locally).length);
    await index.getByRole('combobox').selectOption('partial');
    await search.fill('00305 IdCodice');
    await expect(rows).toHaveCount(1);
    await accessible(page);
    await search.fill('NS00305');
    await page.setViewportSize({ width: 320, height: 900 });
    await rows.locator('a').click();
    await expect(page).toHaveURL(new RegExp(base + 'reference/scarti/00305/$'));
    const entry = page.locator('[data-rejection="00305"]');
    await expect(entry).toContainText('checksum_only');
    await expect(entry).toContainText('customer.vat_number');
    await expect(entry).toContainText('IdFiscaleIVA/IdCodice');
    await expect(entry).toContainText('POST /v1/invoices/{id}/send');
    expect(JSON.parse((await entry.locator('[data-scenario] code').textContent())!)).toEqual({ test_scenario: { outcome: 'NS', errors: ['00305'] } });
    await page.screenshot({ path: 'test-results/docs-rejections-' + locale + '.png' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await accessible(page);
    await entry.locator('a[href$="/api/sandbox/"]').click();
    await expect(page.locator('[data-value=NS00423]')).toContainText('rejected');
    await expect(page.locator('[data-value=SL00000]')).toContainText('PT48H');
    await accessible(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(violations).toEqual([]);
  });

  test(locale + ': the API change log covers every method and links changes to the right contract', async ({ page }) => {
    const violations = await watchCsp(page);
    const base = '/docs/' + locale + '/api/';
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(base + 'changelog/');
    const index = page.locator('.of-changes');
    await index.locator('details > summary').click();
    await expect(index.locator('details')).toContainText(createHash('sha256').update(contract).digest('hex'));
    const search = index.getByRole('searchbox');
    const filter = index.getByRole('combobox');
    await expect(search).toBeVisible();
    expect(await index.locator('li[data-operation]').evaluateAll(items => items.map(el => el.getAttribute('data-operation')).sort())).toEqual(operationIds);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await filter.selectOption('extended');
    await search.fill('Idempotency-Key');
    await expect(index.locator('li:visible')).toHaveCount(5);
    await expect(index.locator('li[data-operation=sendInvoice]')).toBeVisible();
    await search.fill('origin_recurrence');
    await expect(index.locator('li[data-operation=listInvoices]')).toBeVisible();
    await accessible(page);
    await filter.selectOption('added');
    await search.fill('listRequestLogs');
    await expect(index.locator('li:visible')).toHaveCount(1);
    await index.locator('li[data-operation=listRequestLogs] a').click();
    await expect(page).toHaveURL(new RegExp(base + 'operations/list-request-logs/$'));
    expect(violations).toEqual([]);
  });

  test(locale + ': the test matrix covers every operation and flags external requests on a phone', async ({ page }) => {
    const violations = await watchCsp(page);
    const base = '/docs/' + locale + '/api/';
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(base + 'testing/');
    const index = page.locator('.of-testing');
    const search = index.getByRole('searchbox');
    const filter = index.getByRole('combobox');
    await expect(search).toBeVisible();
    expect(await index.locator('li[data-operation]').evaluateAll(items => items.map(el => el.getAttribute('data-operation')).sort())).toEqual(operationIds);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await filter.selectOption('external');
    for (const id of ['lookupVatNumber', 'testWebhookEndpoint', 'replayWebhookDelivery']) {
      await expect(index.locator('li[data-operation=' + id + '] a')).toBeVisible();
    }
    await expect(index.locator('li[data-operation=sendInvoice]')).toBeHidden();
    await accessible(page);
    await filter.selectOption('unavailable');
    await expect(index.locator('li[data-operation=downloadTransmissionFile]')).toBeVisible();
    await expect(index.locator('li[data-operation=retrieveReceivedFile]')).toBeHidden();
    await filter.selectOption('');
    await search.fill('test_only');
    await expect(index.locator('li[data-operation=fireSdiNotification]')).toBeVisible();
    await search.fill('sendInvoice');
    await expect(index.locator('[data-matches]')).toHaveText('1');
    await index.locator('li[data-operation=sendInvoice] a').click();
    const detail = page.locator('[data-operation-id=sendInvoice]');
    await expect(detail.locator('[data-test-exercise]')).toContainText('RC');
    await detail.locator('a[href$="testing/#sendInvoice"]').click();
    await expect(index.locator('#sendInvoice')).toBeVisible();
    expect(violations).toEqual([]);
  });

  test(locale + ': the API reference filters every operation and opens nested request and response fields', async ({ page }) => {
    const violations = await watchCsp(page);
    const base = '/docs/' + locale + '/api/';
    await page.goto(base + 'reference/');
    await page.getByRole('combobox', { name: theme }).selectOption(locale === 'en' ? 'dark' : 'light');
    const index = page.locator('.of-index');
    const search = index.getByRole('searchbox');
    const matches = index.locator('[data-matches]');
    await expect(search).toBeVisible();
    expect(await index.locator('li[data-operation]').evaluateAll(items => items.map(el => el.getAttribute('data-operation')).sort())).toEqual(operationIds);
    await expect(matches).toHaveText(String(operationIds.length));
    await accessible(page);
    for (const [scope, id] of [['members:invite', 'inviteMember'], ['keys:create', 'createApiKey'], ['invoices:issue', 'finalizeInvoice']]) {
      await search.fill(scope);
      await expect(index.locator('li[data-operation=' + id + '] a')).toBeVisible();
      await expect(index.locator('li[data-operation=listCustomers]')).toBeHidden();
    }
    await search.fill('/v1/invoices');
    await index.getByRole('combobox').selectOption('POST');
    await expect(index.locator('li[data-operation=sendInvoice]')).toBeVisible();
    await expect(index.locator('li[data-operation=listInvoices]')).toBeHidden();
    await page.screenshot({ path: 'test-results/docs-reference-' + locale + '.png' });
    await search.fill('not-an-operation');
    await expect(matches).toHaveText('0');
    await search.fill('createInvoic');
    await expect(index.locator('li[data-operation=createInvoice]')).toBeVisible();
    await expect(index.locator('li[data-operation=createInvoiceImport]')).toBeVisible();
    await search.fill('createInvoice');
    await expect(matches).toHaveText('1');
    await expect(index.locator('li[data-operation=createInvoiceImport]')).toBeHidden();
    await search.press('Tab');
    await page.keyboard.press('Tab');
    const create = index.locator('li[data-operation=createInvoice] a');
    await expect(create).toBeFocused();
    await create.press('Enter');
    await expect(page).toHaveURL(new RegExp(base + 'operations/create-invoice/$'));
    const operation = page.locator('[data-operation-id=createInvoice]');
    await expect(operation.locator('.of-path')).toHaveText(/POST\s*\/v1\/invoices/);
    await expect(operation.locator('[data-response="201"]')).toBeVisible();
    await expect(operation.locator('[data-response="default"]')).toContainText('application/problem+json');
    await page.setViewportSize({ width: 320, height: 800 });
    const schema = operation.locator('.of-schema').first();
    await schema.locator(':scope > summary').click();
    await schema.locator('summary').filter({ hasText: /^(Fields of|Campi di) lines$/ }).click();
    await expect(schema.locator('dt').filter({ hasText: 'unit_price' }).first()).toBeVisible();
    await page.screenshot({ path: 'test-results/docs-operation-' + locale + '.png' });
    await accessible(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(violations).toEqual([]);
  });

  test(locale + ': API downloads save the tested files and leave the guide open', async ({ page }) => {
    const violations = await watchCsp(page);
    for (const [guide, href, source] of [
      ['quickstart', '/docs/examples/forfettario.mjs', 'apps/docs/public/examples/forfettario.mjs'],
      ['quickstart', '/docs/examples/forfettario.sh', 'apps/docs/src/examples/forfettario.sh'],
      ['quickstart', '/docs/openapi.v1.yaml', 'openapi/openapi.v1.yaml'],
      ['keys', '/docs/examples/team-keys.mjs', 'apps/docs/public/examples/team-keys.mjs'],
      ['requests', '/docs/examples/http.mjs', 'apps/docs/public/examples/http.mjs'],
      ['invoices', '/docs/examples/http.mjs', 'apps/docs/public/examples/http.mjs'],
    ] as const) {
      const path = '/docs/' + locale + '/api/' + guide + '/';
      if (!page.url().endsWith(path)) await page.goto(path);
      const link = page.locator('main a[href="' + href + '"]');
      const filename = href.split('/').at(-1)!;
      await expect(link).toHaveAttribute('download', filename);
      const [file] = await Promise.all([page.waitForEvent('download'), link.click()]);
      expect(file.suggestedFilename()).toBe(filename);
      expect(readFileSync(await file.path()).equals(readFileSync(source)), href).toBe(true);
      expect(new URL(page.url()).pathname).toBe(path);
    }
    expect(violations).toEqual([]);
  });

  test(locale + ': printable walkthroughs keep example totals, tables and shell lines inside the page', async ({ page }) => {
    const violations = await watchCsp(page);
    // A4 with the two 16 mm margins from docs.css, at 96 CSS pixels per inch.
    await page.setViewportSize({ width: 672, height: 980 });
    await page.emulateMedia({ media: 'print' });
    for (const [path, selector] of [['guides/forfettario', '.table-scroll'], ['api/quickstart', '.expressive-code pre']] as const) {
      await page.goto('/docs/' + locale + '/' + path + '/');
      await expect(page.locator('.page > .header')).toBeHidden();
      await expect(page.locator('main .sl-container > footer:has(> .meta:empty)')).toBeHidden();
      await expect(page.getByRole('main')).toHaveCSS('padding-bottom', '0px');
      await expect(page.getByRole('main')).toContainText('1042.00');
      const blocks = page.getByRole('main').locator(selector);
      await expect(blocks.first()).toBeVisible();
      expect(await blocks.evaluateAll(items => items.filter(item => item.scrollWidth > item.clientWidth + 1)
        .map(item => item.textContent?.slice(0, 60)))).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (path === 'api/quickstart') {
        const script = page.locator('.expressive-code').filter({ hasText: 'of_api()' }).first();
        await expect(script).toHaveCSS('break-inside', 'auto');
        await expect(script.locator('.ec-line').first()).toHaveCSS('break-inside', 'avoid');
      }
    }
    expect(violations).toEqual([]);
  });

  test(locale + ': the RF19 guide, curl tutorial and bilingual error types work on a phone', async ({ page }) => {
    const violations = await watchCsp(page);
    await page.setViewportSize({ width: 360, height: 820 });
    const base = '/docs/' + locale + '/';
    await page.goto(base);
    await page.locator('.hero a[href$="/guides/forfettario/"]').click();
    await expect(page.getByRole('main')).toContainText('1042.00');
    await expect(page.getByRole('main')).toContainText('RC00000');
    await page.screenshot({ path: 'test-results/docs-guide-' + locale + '.png' });
    await accessible(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.goto(base + 'api/quickstart/');
    await expect(page.locator('.expressive-code').filter({ hasText: 'of_post' }).first()).toBeVisible();
    await expect(page.locator('main a[href="/docs/examples/forfettario.sh"]')).toBeVisible();
    await accessible(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.goto(base + 'api/errors/');
    await expect(page.locator('[data-problem]')).toHaveCount(Object.keys(PROBLEM_CATALOG).length);
    await page.locator('[data-problem=precondition_failed] a').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/HTTP 412\s*precondition_failed/);
    await expect(page.locator('section[lang=it]')).toContainText('If-Match');
    await expect(page.locator('section[lang=en]')).toContainText('If-Match');
    await accessible(page);
    await page.locator('section[lang=' + locale + '] a').first().click();
    await expect(page).toHaveURL(new RegExp(base + 'api/errors/#problem-precondition_failed$'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(violations).toEqual([]);
  });
}

test.describe('offline readers', () => {
  test.use({ javaScriptEnabled: false });
  test('API reference links and schema disclosures work without script', async ({ page }) => {
    await page.goto('/docs/it/api/reference/');
    await expect(page.locator('[data-api-filter]')).toBeHidden();
    await expect(page.locator('.of-index li a:visible')).toHaveCount(operationIds.length);
    await page.locator('li[data-operation=updateFiscalProfile] a').click();
    await expect(page.locator('.of-path')).toHaveText(/PATCH\s*\/v1\/company\/profile/);
    await expect(page.locator('.of-fields').first()).toContainText('If-Match');
    await page.locator('[data-response="200"] summary').first().click();
    await expect(page.locator('[data-response="200"]')).toContainText('ETag');
    await page.goto('/docs/it/reference/scarti/');
    await expect(page.locator('[data-api-filter]')).toBeHidden();
    await expect(page.locator('.of-index li a:visible')).toHaveCount(SDI_ERROR_CODES.length);
    await page.locator('li[data-sdi-code="00311"] a').click();
    await expect(page.locator('[data-rejection="00311"]')).toContainText('NS00311');
  });
});

for (const language of ['it', 'en']) test(`${language} preservation guide links to the Agency and journal without a portal request`, async ({ page }) => {
  const outbound: string[] = [];
  await page.route('https://**.agenziaentrate.gov.it/**', route => {
    outbound.push(route.request().url());
    return route.abort();
  });
  await page.goto(`/docs/${language}/guides/conservazione/`);
  const guide = page.locator('.sl-markdown-content');
  await expect(guide.locator('a[href="https://www.agenziaentrate.gov.it/portale/schede/comunicazioni/fatture-e-corrispettivi/acc-servizio-fatture-e-corrispettivi"]')).toBeVisible();
  await expect(guide).toContainText('Aderisci al servizio di conservazione');
  await expect(guide).toContainText(language === 'it' ? 'fino al giorno dell’adesione incluso' : 'through the enrolment day inclusive');
  for (const pdf of ['Accordo', 'Manuale']) {
    await expect(guide.locator(`a[href="https://ivaservizi.agenziaentrate.gov.it/ser/conservazione/manuale/${pdf}.pdf"]`)).toBeVisible();
  }
  await expect(guide).toContainText(language === 'it' ? 'Pacchetto di distribuzione recuperato' : 'Distribution package retrieved');
  await expect(guide).toContainText(language === 'it' ? 'Recupero fallito' : 'Retrieval failed');
  await expect(guide.locator(`a[href="/docs/${language}/api/preservation/"]`).first()).toBeVisible();
  await guide.locator(`a[href="/docs/${language}/api/preservation-integrations/"]`).first().click();
  await expect(guide.locator('a[href="/docs/examples/preservation-handoff.mjs"]').first()).toBeVisible();
  await expect(guide.locator(`a[href="/docs/${language}/api/operations/retrieve-preservation-handoff/"]`).first()).toBeVisible();
  expect(outbound).toEqual([]);
});

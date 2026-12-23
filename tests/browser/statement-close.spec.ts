import { expect, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { accessible, inLanguage } from './support/language';
import { books, grants, seed } from './support/statements';
import { fits, test } from './support/teams';

async function month(page: Page, en = true) {
  await page.setViewportSize({ width: 360, height: 850 });
  await page.locator('.workspace-nav a[href="/scadenziario"]').click();
  const panel = page.locator('details.period-fold').filter({ has: page.getByText(en ? 'Monthly reports' : 'Prospetti mensili', { exact: true }) });
  await panel.locator(':scope > summary').click();
  await panel.getByRole('button', { name: en ? 'Prepare report' : 'Prepara prospetto' }).click();
  const fold = panel.locator('.statement-close');
  await expect(fold).toBeVisible();
  return fold;
}

async function prepare(fold: Locator, en = true) {
  const button = fold.getByRole('button', { name: en ? 'Prepare comparison' : 'Prepara confronto' });
  await expect(button).toBeDisabled();
  await fold.getByRole('checkbox').check();
  await button.click();
  return fold.locator('.bank-close-report');
}

for (const locale of ['it', 'en'] as const) test(locale + ' · accountant verifies a statement against a frozen month and saves both digests', async ({ team, page, request }) => {
  const en = locale === 'en';
  const t = await books(team, request);
  const { movement } = await seed(t);
  await team.join('advisor', 'accountant');
  const log = await team.browser(page, 'advisor', locale);
  const fold = await month(page, en);
  expect(log.some(row => row.path.includes('statement_exports'))).toBe(false);
  await fold.locator(':scope > summary').click();
  await expect(fold).toContainText(en ? 'No saved comparisons' : 'Nessun confronto salvato');
  const report = await prepare(fold, en);
  await expect(report).toContainText(en ? 'Verified comparison' : 'Confronto verificato');
  await expect(report).toContainText(en ? 'No entries this month' : 'Nessuna voce nel mese');
  await expect(report).toContainText(en ? '27.50' : '27,50');
  await expect(report).toContainText(en ? '7.50' : '7,50');
  await expect(fold.getByRole('checkbox')).not.toBeChecked();
  const rows = report.locator('.bank-differences');
  await rows.locator('summary').click();
  await expect(rows).toContainText(movement.id);
  await expect(rows).toContainText(t.payment.id);
  await expect(rows).toContainText('main · 777777777777');
  await fits(page);
  await accessible(page, 'monthly reconciliation');
  await inLanguage(page, locale, 'monthly reconciliation');
  if (!en) await fold.screenshot({ path: 'test-results/statement-close.png' });
  const save = page.waitForEvent('download');
  await report.getByRole('button', { name: en ? 'Save comparison JSON' : 'Salva confronto JSON' }).click();
  const saved = await save;
  expect(saved.suggestedFilename()).toMatch(/^openfatture-test-2\d{3}-\d\d-stx_.*\.json$/);
  const data = JSON.parse(await readFile(await saved.path(), 'utf8'));
  expect(data.report).toMatchObject({ company: team.company, livemode: false, bank_coverage_verified: false,
    movements: [{ id: movement.id, matched: '17.50' }], payments: [{ remaining: '7.50' }] });
  await expect(report).toContainText(data.sha256);
  await expect(page.locator('.period-report')).toContainText(data.period_sha256);
  await saved.delete();
  await fold.locator(':scope > summary').click();
  await expect(report).toHaveCount(0);
  await fold.locator(':scope > summary').click();
  await fold.getByRole('button', { name: en ? 'Check comparison' : 'Verifica confronto' }).click();
  await expect(report).toContainText(data.sha256);
  expect(log.filter(row => row.method !== 'GET').map(r => [r.path, r.company, r.mode, r.status])).toEqual([
    ['/v1/period_exports', team.company, 'test', 201], ['/v1/statement_exports', team.company, 'test', 201],
  ]);
});

test('rejects a stale month after a new posting but keeps the saved snapshot and blocks a damaged download', async ({ team, page, request }) => {
  const t = await books(team, request);
  await seed(t);
  await team.browser(page, 'anna', 'en');
  const fold = await month(page);
  await fold.locator(':scope > summary').click();
  const report = await prepare(fold);
  await expect(report).toBeVisible();
  const rows = await t.get('/statement_exports');
  const file = await t.get('/statement_exports/' + rows.data[0].id);
  await t.pay('new-posting', '9.00');
  await prepare(fold);
  await expect(fold.getByRole('alert')).toContainText('Prepare a new monthly report');
  await expect(report).toHaveCount(0);
  const show = fold.getByRole('button', { name: 'Check comparison' });
  await show.click();
  await expect(report).toContainText(file.sha256);
  await fold.getByRole('button', { name: 'Hide comparison' }).click();
  await expect(report).toHaveCount(0);
  await page.route('**/v1/statement_exports/' + file.id, route => {
    file.report.payments[0].remaining = '999.99';
    return route.fulfill({ json: file });
  });
  await show.click();
  await expect(fold.getByRole('alert')).toContainText('digest');
  await expect(fold.getByRole('button', { name: 'Save comparison JSON' })).toHaveCount(0);
});

test('a change of actor after review stops saving before POST', async ({ team, request, page }) => {
  await books(team, request);
  const log = await team.browser(page, 'anna', 'en');
  const fold = await month(page);
  await fold.locator(':scope > summary').click();
  await expect(fold).toContainText('No saved comparisons');
  const me = await request.get(team.api + '/v1/me', { headers: { authorization: 'Bearer user:anna' } });
  const data = await me.json();
  data.user.subject = 'another-person';
  await page.route('**/v1/me', route => route.fulfill({ json: data }));
  await prepare(fold);
  await expect(fold.getByRole('alert')).toBeVisible();
  expect(log.some(row => row.path === '/v1/statement_exports' && row.method === 'POST')).toBe(false);
});

test('a scoped bookkeeper can work on statements without access to the full monthly close', async ({ team, page }) => {
  await team.join('bank', 'member', [...grants, 'collections:write']);
  const log = await team.browser(page, 'bank', 'en');
  await page.locator('.workspace-nav a[href="/scadenziario"]').click();
  await expect(page.locator('.statement-panel')).toBeVisible();
  await expect(page.locator('.period-tools, .statement-close')).toHaveCount(0);
  await expect(page.getByText('Monthly reports', { exact: true })).toHaveCount(0);
  expect(log.some(row => /period_exports|statement_exports/.test(row.path))).toBe(false);
});

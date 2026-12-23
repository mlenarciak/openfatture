import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { fits, test } from './support/teams';

async function open(page: Page, en = true) {
  await page.setViewportSize({ width: 360, height: 850 });
  await page.locator('.workspace-nav a[href="/sviluppatori"]').click();
  await page.getByRole('button', { name: en ? 'Apps and usage' : 'App e consumi', exact: true }).click();
  return page.getByRole('region', { name: en ? 'Monthly usage' : 'Consumi mensili' });
}

for (const locale of ['it', 'en'] as const) test(locale + ' · check usage, inspect the daily split, export a private copy and switch app', async ({ team, page }) => {
  const en = locale === 'en';
  const create = (path: string, data: object) => team.post('anna', path, data, team.company);
  const installation = await create('/app_installations', { name: 'Helper', publisher: 'Example Software',
    reference: 'helper', scopes: ['usage:read'], expires_at: null });
  const sample = { file_name: 'guide.xml', sdi_id: '92777', sample: 'domestic' };
  const entry = await create('/test_helpers/received_invoices', sample);
  await create('/test_helpers/received_invoices', sample);
  await team.join('ops', 'admin');
  const log = await team.browser(page, 'ops', locale);
  const panel = await open(page, en);
  const review = panel.getByRole('button', { name: en ? 'Check the full month' : 'Verifica tutto il mese' });
  await expect(panel).toContainText(entry.id);
  expect(log.some(row => row.path === '/v1/usage/summary')).toBe(false);
  await review.click();
  const checked = panel.getByRole('region', { name: en ? 'Verified month' : 'Mese verificato' });
  await expect(checked).toContainText(en ? 'Simulations count as activity' : 'Le simulazioni sono registrate');
  await expect(checked.locator('dd')).toHaveText(['1', '0', '0', '1', '0', '1']);
  await checked.locator('summary').first().click();
  await expect(checked).toContainText(en ? 'Files received · 1' : 'File ricevuti · 1');
  await checked.locator('summary').nth(1).click();
  const target = checked.getByRole('textbox');
  await target.fill('14');
  await expect(checked.getByRole('status')).toContainText(en ? 'Units to target · 14' : 'Unità alla soglia · 14');
  await checked.locator('summary').last().click();
  await fits(page);
  await inLanguage(page, locale, 'daily usage');
  await accessible(page, 'daily usage');
  if (en) await checked.screenshot({ path: 'test-results/monthly-usage.png' });
  const saving = page.waitForEvent('download');
  await checked.getByRole('button', { name: en ? 'Save usage JSON' : 'Salva consumi JSON' }).click();
  const saved = await saving;
  const report = JSON.parse(await readFile(await saved.path(), 'utf8'));
  expect(report).toMatchObject({ object: 'usage_reconciliation.v1', summary: { installation: null, chargeable: false, livemode: false,
    company: team.company }, records: [{ resource: entry.id, units: 0, installation: null }] });
  await expect(checked).toContainText(report.summary.records_sha256);
  expect(report).not.toHaveProperty('target');
  await saved.delete();
  await page.getByRole('button', { name: en ? /Show usage/ : /Mostra consumi/ }).click();
  await expect(checked).toHaveCount(0);
  await review.click();
  await expect(checked.locator('dd')).toHaveText(['0', '0', '0', '0', '0', '0']);
  await expect(checked).not.toContainText(report.summary.records_sha256);
  expect(log.filter(row => row.path.startsWith('/v1/usage')).every(row =>
    row.company === team.company && row.mode === 'test' && row.method === 'GET')).toBe(true);
  expect(installation.id).toMatch(/^ins_/);
});

test('withholds the export on an inconsistent month or after the user changes', async ({ team, page, request }) => {
  await team.browser(page, 'anna', 'en');
  const panel = await open(page);
  const review = panel.getByRole('button', { name: 'Check the full month' });
  const download = panel.getByRole('button', { name: 'Save usage JSON' });
  const match = /\/v1\/usage\/summary\?/;
  await page.route(match, route => route.fulfill({ json: { object: 'usage_summary', company: 'cmp_another', livemode: false } }));
  await review.click();
  await expect(panel.getByRole('alert')).toContainText('month');
  await expect(download).toHaveCount(0);
  await page.unroute(match);
  await review.click();
  await expect(download).toBeVisible();
  const me = await request.get(team.api + '/v1/me', { headers: { authorization: 'Bearer user:anna' } });
  const data = await me.json();
  data.user.subject = 'another-person';
  await page.route('**/v1/me', route => route.fulfill({ json: data }));
  const files: string[] = [];
  page.on('download', file => files.push(file.suggestedFilename()));
  await download.click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(download).toHaveCount(0);
  expect(files).toEqual([]);
});

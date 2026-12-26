import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { accessible, inLanguage } from './support/language';
import { fits, test } from './support/teams';

for (const locale of ['it', 'en'] as const) test(locale + ' accountant exports a monthly report on a phone, inspects original evidence and retrieves the same digest', async ({ team, page }) => {
  const en = locale === 'en';
  const post = (path: string, body: unknown) => team.post('anna', path, body, team.company);
  const file = await post('/test_helpers/received_invoices', { sdi_id: '18200', sample: 'domestic', file_name: 'example.xml' });
  await post('/received_invoices/' + file.id + '/reviews', { sha256: file.sha256, version: 0, body_index: 1, action: 'approve', expected_amount: '122.00' });
  await post('/test_helpers/received_invoices', { sdi_id: '18201', sample: 'domestic', file_name: 'missing.xml', metadata: 'missing' });
  await team.join('books', 'accountant');
  const log = await team.browser(page, 'books', locale);
  await page.locator('.workspace-nav a[href="/scadenziario"]').click();
  await page.setViewportSize({ width: 360, height: 800 });
  const monthly = page.locator('details.period-fold').filter({ has: page.getByText(en ? 'Monthly reports' : 'Prospetti mensili', { exact: true }) });
  await monthly.locator(':scope > summary').click();
  await expect(monthly).toContainText(en ? 'No saved reports' : 'Nessun prospetto');
  const prepare = monthly.getByRole('button', { name: en ? 'Prepare report' : 'Prepara prospetto' });
  await prepare.click();
  const report = monthly.locator('.period-report');
  await expect(report).toContainText(en ? 'Missing supplier evidence' : 'Documentazione fornitore mancante');
  await expect(report).toContainText(en ? '122.00' : '122,00');
  await expect(report).toContainText(en ? 'Verified SHA-256' : 'SHA-256 verificata');
  await fits(page);
  await accessible(page, 'monthly report');
  await inLanguage(page, locale, 'monthly report');
  await report.getByRole('button', { name: en ? 'Review' : 'Controlla', exact: true }).first().click();
  const review = report.getByRole('region', { name: en ? 'Purchase review' : 'Controllo acquisto' });
  await expect(review).toContainText('missing.xml');
  await expect(review.getByRole('checkbox')).toHaveCount(0);
  await fits(page);
  const save = report.getByRole('button', { name: en ? 'Download JSON' : 'Scarica JSON' });
  const downloaded = page.waitForEvent('download');
  await save.click();
  const saved = await downloaded;
  expect(saved.suggestedFilename()).toMatch(/^openfatture-test-2\d{3}-\d\d-pex_.*\.json$/);
  const data = JSON.parse(await readFile(await saved.path(), 'utf8'));
  expect(data.report).toMatchObject({ object: 'period_report.v1', company: team.company, livemode: false, balances: [{ remaining: '122.00' }] });
  await expect(report).toContainText(data.sha256);
  await saved.delete();
  await prepare.click();
  await expect(prepare).toBeEnabled();
  await expect(report).toContainText(data.sha256);
  expect(log.filter(entry => entry.method !== 'GET').map(r => [r.path, r.company, r.mode, r.status])).toEqual([
    ['/v1/period_exports', team.company, 'test', 201], ['/v1/period_exports', team.company, 'test', 200],
  ]);

  await monthly.getByRole('button', { name: en ? 'Close' : 'Chiudi', exact: true }).click();
  await page.route('**/v1/period_exports/' + data.id, route => {
    data.report.balances[0].remaining = '999.99';
    return route.fulfill({ json: data });
  });
  await monthly.getByRole('button', { name: en ? 'Review report' : 'Consulta prospetto' }).click();
  await expect(monthly.getByRole('alert')).toContainText(en ? 'digest' : 'impronta');
  await expect(save).toHaveCount(0);
});

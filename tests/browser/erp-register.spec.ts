import { expect } from '@playwright/test';
import { accessible } from './support/language';
import { fits, test } from './support/teams';

for (const locale of ['it', 'en'] as const) test(locale + ' · an owner reserves a sandbox ERP series and local drafts cannot select it', async ({ team, page, context }) => {
  test.setTimeout(90_000);
  const it = locale === 'it';
  const { id } = await team.post('owner', '/companies', { display_name: 'Esempio', sandbox_only: true, preset: 'srl' });
  await team.join('manager', 'admin', undefined, id, 'owner');
  const log = await team.browser(page, 'owner', locale);
  await page.locator('.workspace-nav a[href="/profilo"]').click();
  const panel = page.locator('[aria-labelledby="series-title"]');
  const add = panel.getByRole('button', { name: it ? 'Aggiungi sezionale' : 'Add series', exact: true });
  await add.click();
  const writer = panel.locator('[name=numbering_authority]');
  await expect(writer).toHaveValue('openfatture');
  await writer.selectOption('erp');
  await panel.locator('[name=code]').fill('A1');
  const approval = panel.getByRole('checkbox');
  await expect(approval).toHaveAccessibleName(/A1/);
  await expect(add).toBeDisabled();
  await approval.check();
  await panel.locator('[name=next_invoice_number]').fill('17');
  await expect(approval).not.toBeChecked();
  await expect(add).toBeDisabled();
  await page.setViewportSize({ width: 360, height: 800 });
  await fits(page);
  await approval.check();
  await panel.screenshot({ path: 'test-results/erp-register-' + locale + '.png' });
  const request = page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname === '/v1/numbering_series');
  await add.click();
  expect((await request).postDataJSON()).toMatchObject({
    code: 'A1', next_invoice_number: 17, numbering_authority: 'erp', confirm_external_writer: true,
  });
  const heading = it ? 'Numerazione del gestionale' : 'ERP numbers only';
  await expect(panel).toContainText(heading);
  await expect(panel).toContainText('17/A1');
  expect(log.filter(r => r.method === 'POST' && r.path === '/v1/numbering_series')).toHaveLength(1);
  await accessible(page, 'ERP series');
  await fits(page);
  await page.locator('.workspace-nav a[href="/fatture"]').click();
  await page.locator('a[href="/fatture/nuova"]').first().click();
  const series = page.locator('[name=series]');
  await expect(series).toBeEnabled();
  await expect(series).toHaveValue('FV');
  await expect(series.locator('option[value="A1"]')).toHaveCount(0);
  expect(log.some(r => r.method === 'POST' && r.path.includes('/invoices'))).toBe(false);

  const other = await context.newPage();
  await team.browser(other, 'manager', locale);
  await other.locator('.workspace-nav a[href="/profilo"]').click();
  const manager = other.locator('[aria-labelledby="series-title"]');
  await expect(manager).toContainText(heading);
  await manager.getByRole('button', { name: it ? 'Aggiungi sezionale' : 'Add series', exact: true }).click();
  await expect(manager.locator('[name=code]')).toBeVisible();
  await expect(manager.locator('[name=numbering_authority]')).toHaveCount(0);
});

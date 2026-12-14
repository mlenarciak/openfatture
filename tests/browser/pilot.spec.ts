import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';

const origin = 'http://localhost:' + (process.env.E2E_PILOT_PORT || Number(process.env.E2E_WEB_PORT || 5173) + 1);
const apiPort = process.env.E2E_PILOT_API_PORT || String(Number(process.env.E2E_API_PORT || 3001) + 1);

test('the published Node example creates a test invoice visible in the offline local pilot', async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const { stdout } = await promisify(execFile)(process.execPath, ['apps/docs/public/examples/forfettario.mjs'], {
    env: { ...process.env, API_PORT: apiPort }, timeout: 60_000,
  });
  const result = JSON.parse(stdout.trim().split('\n').pop()!);
  expect(result).toMatchObject({ status: 'delivered', livemode: false, number: '7', total: '1042.00' });
  const vies = await request.post(origin + '/v1/lookups/vat', {
    headers: { authorization: 'Bearer demo', 'OpenFatture-Version': '2026-12-01' }, data: { vat_number: '73251871999' },
  });
  expect(await vies.json()).toMatchObject({ result: 'unavailable' });
  await page.goto(origin);
  await expect(page.locator('.pilot-strip')).toContainText('dati inventati');
  await expect(page.getByRole('heading', { name: 'Accetta i testi legali' }).or(page.locator('.company-heading'))).toBeVisible();
  if (await page.locator('.consent-update').count()) {
    for (const box of await page.getByRole('checkbox').all()) await box.check();
    await page.getByRole('button', { name: 'Conferma e continua' }).click();
  }
  await expect(page.locator('.company-heading')).toContainText('Mario');
  // A retry can create another company in this same in-memory server.
  if (await page.locator('#company-switcher').count()) await page.locator('#company-switcher').selectOption(result.company);
  await page.locator('.workspace-nav a[href="/fatture"]').click();
  await page.locator('a[href="/fatture/' + result.invoice + '"]').first().click();
  await expect(page.locator('.status-summary')).toContainText('Consegna simulata');
  await expect(page.locator('.document-totals')).toContainText('1.042,00');
  expect(errors).toEqual([]);
});

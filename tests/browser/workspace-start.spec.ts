import { expect } from '@playwright/test';
import { test } from './support/teams';

test('loading the workspace entry under a second module URL still mounts one session and one router', async ({ team, page }) => {
  const errors: string[] = [];
  let config = 0;
  page.on('console', message => { if (/createRoot|removeChild|already been passed/.test(message.text())) errors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (new URL(request.url()).pathname === '/config.json') config++; });
  const calls = await team.browser(page, 'anna', 'it');
  await expect(page.locator('#root > .signed-in')).toHaveCount(1);
  // A cold Vite run can evaluate main.tsx twice with different timestamps. Force the second module identity.
  await page.evaluate(async url => { await import(url); }, '/src/main.tsx?workspace-test=second');
  expect(errors).toEqual([]);
  await page.locator('.workspace-nav a[href="/ricevute"]').click();
  await expect(page.getByRole('button', { name: 'Prova una fattura di esempio', exact: true })).toBeVisible();
  await expect(page.locator('#root > .signed-in')).toHaveCount(1);
  await expect(page.locator('#signed-in-content')).toHaveCount(1);
  await expect.poll(() => calls.filter(row => row.path === '/v1/test_helpers/received_invoices' && row.method === 'GET').length).toBe(1);
  expect(config).toBe(1);
  expect(errors).toEqual([]);
});

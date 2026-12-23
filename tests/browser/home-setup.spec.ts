import { expect } from '@playwright/test';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { accessible, inLanguage } from './support/language';
import { personalPage } from './support/personal';
import { fits, origin, test } from './support/teams';

for (const locale of ['it', 'en'] as const) test(locale + ' · an empty SRL sandbox opens its own first-send example and retires the shortcut', async ({ team, page }) => {
  const en = locale === 'en';
  const { id } = await team.post('developer', '/companies', { display_name: 'Lab', sandbox_only: true, preset: 'srl' });
  const requests = await team.browser(page, 'developer', locale);
  await page.setViewportSize({ width: 360, height: 850 });
  const start = page.getByRole('link', { name: en ? 'Open the API example' : 'Apri l’esempio API' });
  await expect(start).toBeVisible();
  expect(requests.some(r => r.path === '/v1/company/profile')).toBe(false);
  await fits(page);
  await inLanguage(page, locale, 'empty developer workspace');
  await accessible(page, 'empty developer workspace');
  if (en) await start.locator('xpath=../..').screenshot({ path: 'test-results/developer-home.png' });
  await start.click();
  const panel = page.locator('.dev-starter');
  await expect(panel.locator('pre')).toContainText('export OF_COMPANY=' + id);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await panel.locator('summary').click();
  await expect(panel.locator('pre')).not.toBeVisible();
  await panel.locator('summary').click();
  await panel.getByRole('link', { name: en ? 'Check test invoices and outcomes' : 'Controlla fatture di prova ed esiti' }).click();
  await expect(page).toHaveURL(/\/fatture$/);
  expect(requests.some(r => r.method !== 'GET' || r.mode === 'live' || (r.company && r.company !== id))).toBe(false);
  await team.post('developer', '/invoices', {
    customer: { type: 'it_business', name: 'Cliente Esempio', vat_number: createSyntheticIdentifiers(6444).partitaIva(),
      address: { street: 'Via degli Esempi', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' },
      delivery: { recipient_code: 'RC00000' } },
    lines: [{ description: 'Servizio', unit_price: '100.00', vat: { rate: '22.00' } }],
  }, id);
  await page.goto(origin);
  await expect(page.locator('.recent-invoices')).toContainText('Cliente Esempio');
  await expect(start).toHaveCount(0);
  await page.locator('.workspace-nav a[href="/sviluppatori"]').click();
  await expect(page.locator('.dev-starter')).not.toHaveAttribute('open', '');
  await expect(page.locator('.dev-starter summary')).toBeVisible();
});

test('a different preset and a viewer never get an automatic write-key shortcut', async ({ team, page, context }) => {
  await team.sandbox('solo', 'Studio');
  const log = await team.browser(page, 'solo', 'en');
  const start = page.getByRole('link', { name: 'Open the API example' });
  await expect(start).toBeVisible();
  expect(log.some(row => row.path === '/v1/company/profile')).toBe(false);
  await start.click();
  const panel = page.locator('.dev-starter');
  await expect(panel.getByRole('link')).toHaveAttribute('href', '/docs/en/api/first-sale/');
  await expect(panel.getByRole('button')).toHaveCount(0);
  await expect(panel.locator('pre')).toHaveCount(0);
  expect(log.some(row => row.path === '/v1/company/profile' && row.mode === 'test')).toBe(true);
  expect(log.some(row => row.mode === 'live' || row.method !== 'GET')).toBe(false);
  const { id } = await team.post('dev', '/companies', { display_name: 'Lab', sandbox_only: true, preset: 'srl' });
  await team.join('viewer', 'viewer', undefined, id, 'dev');
  const reader = await context.newPage();
  const access = await team.browser(reader, 'viewer', 'it');
  await expect(reader.locator('.year-summary')).toBeVisible();
  await expect(reader.locator('#first-sale-title')).toHaveCount(0);
  expect(access.some(row => row.path === '/v1/company/profile' || row.mode === 'live')).toBe(false);
});

test('owner sees the next step from membership alone, including suspension and a pending provider', async ({ page }) => {
  const { owner, reads } = await personalPage(page);
  for (const [live_status, label] of [['inactive', 'partita IVA'], ['pending_provider', 'Attivazione in corso'], ['suspended', 'sospeso']]) {
    Object.assign(owner, { live_status });
    await page.goto('/');
    const area = page.getByRole('region', { name: 'Abilita l’invio in produzione' });
    await expect(area).toContainText(label);
    await expect(area.getByRole('link')).toHaveAttribute('href', '/attivazione');
    expect(reads).toEqual([]);
  }
});

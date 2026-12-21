import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { accessible, chooseLanguage, inLanguage } from './support/language';
import { personalPage } from './support/personal';

for (const locale of ['it', 'en'] as const) {
  test('private personal review on demand, ' + locale, async ({ page }) => {
    await chooseLanguage(page, locale);
    await page.setViewportSize({ width: locale === 'it' ? 360 : 1280, height: 900 });
    const { owner, fiscal, api, reads, control } = await personalPage(page);
    await page.goto('/');
    const start = page.getByRole('link', { name: locale === 'it' ? 'Verifica per l’invio reale' : 'Check live sending' });
    await expect(start).toBeVisible();
    expect(reads).toEqual([]);
    await start.click();
    const download = page.getByRole('button', { name: locale === 'it' ? 'Scarica il riferimento' : 'Download reference' });
    await expect(download).toBeVisible();
    await expect(page.getByText(fiscal.profile.identity.vat_number, { exact: true })).toBeVisible();
    expect(reads.map(item => item.path).sort()).toEqual(['/v1/company', '/v1/company/profile?mode=live']);
    expect(reads.every(r => r.method === 'GET' && r.mode === 'live' && r.company === owner.id)).toBe(true);
    await accessible(page, 'owner review');
    await inLanguage(page, locale, 'owner review');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    const file = page.waitForEvent('download');
    await download.click();
    const reference = JSON.parse(await readFile(await (await file).path(), 'utf8'));
    expect(reference).toEqual({ object: 'personal_review_reference.v1', company: owner.id, account: owner.account, profileVersion: fiscal.version });
    expect(api.requests.some(r => r.method !== 'GET')).toBe(false);
    control.denied = true;
    await page.getByRole('button', { name: locale === 'it' ? 'Controlla di nuovo' : 'Check again' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(download).toHaveCount(0);
    await expect(page.getByText(fiscal.profile.identity.vat_number, { exact: true })).toHaveCount(0);
  });
}

test('a stale history entry, viewer or sandbox cannot fall back to another live business', async ({ page }) => {
  const { owner, reads } = await personalPage(page);
  await page.goto('/attivazione');
  await expect(page.locator('.access-heading')).toBeVisible();
  for (const patch of [{ role: 'viewer' }, { role: 'owner', sandbox_only: true }]) {
    Object.assign(owner, patch);
    await page.goto('/');
    await expect(page.locator('.company-heading')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Verifica per l’invio reale' })).toHaveCount(0);
  }
  expect(reads).toEqual([]);
});

test('wrong company and test profile responses do not disclose the returned tax IDs', async ({ page }) => {
  const { fiscal, owner } = await personalPage(page);
  for (const patch of [{ company: 'cmp_elsewhere' }, { company: owner.id, livemode: false }]) {
    Object.assign(fiscal, patch);
    await page.goto('/');
    await page.getByRole('link', { name: 'Verifica per l’invio reale' }).click();
    await expect(page.getByRole('alert')).toContainText('Impossibile confermare');
    await expect(page.getByText(fiscal.profile.identity.tax_code, { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Scarica il riferimento' })).toHaveCount(0);
  }
});

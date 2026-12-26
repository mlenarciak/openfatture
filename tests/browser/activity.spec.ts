import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { accessible, chooseLanguage, inLanguage, type Locale } from './support/language';
import { hostedOwner } from './support/personal';
import { fits, withLocalApi } from './support/teams';

async function open(page: Page, api: string, company: string, language: Locale, live = false) {
  const calls: { path: string; method: string; data?: string }[] = [];
  const controls = { tamper: false };
  await chooseLanguage(page, language);
  await hostedOwner(page);
  await page.setViewportSize({ width: 360, height: 900 });
  await page.route(/\/v1\/(?:company|me|invoices|customers|products|received_invoices|preservation|open_items|test_mail|transmission_exceptions)(?:[/?]|$)/, async route => {
    const current = route.request();
    const { pathname, search } = new URL(current.url());
    if (pathname === '/v1/me/consents') return route.fallback();
    const headers = current.headers();
    const response = await route.fetch({ url: api + pathname + search, headers: { ...headers, authorization: 'Bearer user:owner' }, maxRedirects: 0 });
    if (pathname.includes('/communications') || pathname === '/v1/test_mail') {
      expect(headers['openfatture-company']).toBe(company);
      expect(headers['openfatture-mode']).toBe(live ? 'live' : 'test');
      calls.push({ method: current.method(), path: pathname, data: current.postData() ?? undefined });
    }
    if (controls.tamper && pathname.endsWith('/draft')) {
      const file = await response.json();
      return route.fulfill({ json: { ...file, sha256: '0'.repeat(64) } });
    }
    await route.fulfill({ response });
  });
  await page.goto('/');
  const list = page.locator('.workspace-nav a[href="' + (live ? '/reale' : '') + '/fatture"]');
  await list.click();
  await page.locator('.invoice-row').first().click();
  const panel = page.locator('details.activity-fold');
  await panel.locator(':scope > summary').click();
  await expect(panel).toContainText('deposit-001');
  const preview = panel.getByRole('button', { name: language === 'it' ? 'Anteprima messaggio' : 'Preview message' });
  await preview.click();
  await expect(panel.locator('.activity-copy')).toBeVisible();
  const checks = panel.locator('.activity-compose').getByRole('checkbox');
  const prepare = panel.getByRole('button', { name: live ? 'Prepare unsent draft' : language === 'it' ? 'Salva nella posta di test' : 'Save in test mailbox' });
  await expect(prepare).toBeDisabled();
  await checks.first().check();
  await expect(prepare).toBeDisabled();
  await checks.last().check();
  await expect(prepare).toBeEnabled();
  return { calls, controls, panel, preview, prepare, list };
}

for (const language of ['it', 'en'] as const) test(language + ' captures a customer copy, checks a partial balance and keeps evidence local', async ({ page }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const en = language === 'en';
    const { panel, preview, prepare, list, calls } = await open(page, api, company, language);
    await expect(panel.locator('.activity-copy')).toContainText(/customer\+.+@example.invalid/);
    await prepare.click();
    await expect(panel.locator('.activity-message')).toHaveCount(1);
    await expect(panel.locator('.activity-message')).toContainText(en ? 'In test mailbox' : 'Nella posta di test');
    await panel.locator('.activity-message summary').last().click();
    await panel.locator('form select').selectOption('sent');
    const proof = Buffer.from('synthetic-observation');
    const digest = createHash('sha256').update(proof).digest('hex');
    await panel.locator('input[type=file]').setInputFiles({ name: 'private-test-file.pdf', mimeType: 'application/pdf', buffer: proof });
    await expect(panel).toContainText(digest);
    await panel.locator('form').getByRole('checkbox').check();
    await panel.locator('form').getByRole('button', { name: en ? 'Record outcome' : 'Registra esito' }).click();
    await expect(panel.locator('[data-step=observed]')).toHaveCount(1);
    const observation = calls.find(item => item.path.endsWith('/observations'))!;
    expect(observation.data).toContain(digest);
    expect(JSON.stringify(calls)).not.toMatch(/private-test-file|synthetic-observation/);
    await panel.locator('.activity-compose select').first().selectOption('reminder');
    await preview.click();
    await expect(panel.locator('.activity-compose .activity-copy')).toContainText(en ? 'EUR 42.00' : '42,00 EUR');
    await panel.locator('.activity-compose select').last().selectOption(en ? 'it' : 'en');
    await expect(panel.locator('.activity-compose .activity-copy')).toHaveCount(0);
    await inLanguage(page, language, 'message timeline');
    await accessible(page, 'message timeline');
    await fits(page);
    await list.click();
    await page.getByRole('button', { name: en ? 'Test mailbox' : 'Posta di test' }).click();
    const mailbox = page.locator('.activity-content');
    await expect(mailbox).toContainText(en ? 'Sent' : 'Inviata');
    await mailbox.locator('summary').first().click();
    await expect(mailbox).toContainText('@example.invalid');
    await fits(page);
    await accessible(page, 'test mailbox');
    await mailbox.getByRole('link').click();
    await expect(page.locator('details.activity-fold')).toBeVisible();
    expect(calls.filter(item => item.path.endsWith('/communications') && item.method === 'POST')).toHaveLength(1);
    expect(calls.some(item => item.path.endsWith('/draft'))).toBe(false);
  });
});

test('direct simulated receipt, archived XML and unsent PDF draft share one timeline and a modified draft is blocked', async ({ page }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const { panel, prepare, calls, controls } = await open(page, api, company, 'en', true);
    await expect(panel.locator('.activity-copy')).toContainText('accounts+1@example.invalid');
    await expect(panel.locator('[data-step=outcome]')).toContainText('RC');
    await panel.getByRole('button', { name: 'View files for this attempt' }).click();
    await expect(page.locator('#transmission-1')).toBeFocused();
    await prepare.click();
    const button = panel.getByRole('button', { name: 'Download draft (.eml)' });
    const files: string[] = [];
    page.on('download', file => files.push(file.suggestedFilename()));
    controls.tamper = true;
    await button.click();
    await expect(panel.getByRole('alert')).toBeVisible();
    expect(files).toEqual([]);
    controls.tamper = false;
    const pending = page.waitForEvent('download', { timeout: 12_000 });
    await button.click();
    const file = await pending;
    const data = await readFile(await file.path(), 'ascii');
    expect(data).toContain('X-Unsent: 1\r\nTo: accounts+1@example.invalid\r\n');
    expect(data).toContain('Content-Type: application/pdf');
    expect(files).toEqual([expect.stringMatching(/^msg_.+\.eml$/)]);
    await file.delete();
    await expect(panel).toContainText('You still need to send it');
    await fits(page);
    expect(calls.filter(item => item.method === 'POST')).toHaveLength(2);
    expect(calls.some(item => item.path.includes('/test_mail'))).toBe(false);
  }, '--active');
});

import { expect, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { liveTeam } from './support/live-team';
import { fits, test, withLocalApi } from './support/teams';

const path = '/v1/webhook_notifications';
test.use({ trace: 'off', screenshot: 'off' });
async function open(page: Page, it = false, live = false) {
  await page.locator('.workspace-nav a[href="' + (live ? '/reale' : '') + '/sviluppatori"]').click();
  await page.getByRole('button', { name: it ? 'Webhook' : 'Webhooks', exact: true }).click();
  await expect(page.locator('#hook-list')).toBeVisible();
  return page.locator('.hook-alerts');
}

for (const locale of ['it', 'en'] as const) test(locale + ' · the owner alone opts into personal alerts and selects a mail language', async ({ team, page }) => {
  const it = locale === 'it';
  if (it) await page.setViewportSize({ width: 360, height: 810 });
  const calls = await team.browser(page, 'anna', locale);
  const panel = await open(page, it);
  const status = panel.getByRole('status');
  await expect(status).toHaveText(it ? 'Disattivati' : 'Off');
  await expect(panel).toContainText(it ? 'email vere' : 'real email');
  await expect(panel).not.toContainText('@');
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  expect(calls.filter(item => item.path === path && item.method !== 'GET')).toHaveLength(0);
  const language = panel.locator('[name=alert_locale]');
  await expect(language).toHaveValue(locale);
  const switchTo = it ? 'en' : 'it';
  await language.selectOption(switchTo);
  const written = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith(path));
  await panel.getByRole('button', { name: it ? 'Attiva avvisi' : 'Enable alerts', exact: true }).click();
  expect((await written).postDataJSON()).toEqual({ locale: switchTo, enabled: true, version: 0 });
  await expect(status).toHaveText(it ? 'Attivi' : 'On');
  await expect(language).toHaveValue(switchTo);
  await inLanguage(page, locale, 'owner email alerts');
  await accessible(page, 'owner email alerts');
  await fits(page);
  await panel.screenshot({ path: 'test-results/alerts-' + locale + '.png' });
  await language.selectOption(locale);
  const save = panel.getByRole('button', { name: it ? 'Salva lingua' : 'Save language' });
  await save.click();
  await expect(save).toHaveCount(0);
  await panel.getByRole('button', { name: it ? 'Disattiva avvisi' : 'Turn off alerts' }).click();
  await expect(status).toHaveText(it ? 'Disattivati' : 'Off');
  const choices = calls.filter(item => item.path === path && item.method === 'POST');
  expect(choices).toHaveLength(3);
  for (const item of choices) expect(item).toMatchObject({ company: team.company, mode: 'test', status: 200 });
  await page.unrouteAll({ behavior: 'wait' });
});

test('owner can turn off an existing alert even if the service is paused', async ({ team, page }) => {
  await team.post('anna', '/webhook_notifications', { enabled: true, locale: 'it', version: 0 }, team.company);
  await team.browser(page, 'anna', 'en');
  await page.route('**' + path, async route => {
    const response = await route.fetch({ url: team.api + path, headers: { ...route.request().headers(), authorization: 'Bearer user:anna' } });
    expect(response.status()).toBe(200);
    await route.fulfill({ json: { ...await response.json(), available: false, last_result: 'unconfirmed',
      last_attempted_at: '2026-12-01T10:00:00Z', last_checked_at: '2026-12-01T10:00:00Z' } });
  });
  const panel = await open(page);
  await expect(panel).toContainText('The service is paused');
  await expect(panel).toContainText('Send unconfirmed');
  await expect(panel.getByRole('combobox')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Turn off alerts' }).click();
  await expect(panel.getByRole('status')).toHaveText('Off');
  await expect(panel).toContainText('will stay off');
  await expect(panel.getByRole('button', { name: 'Enable alerts' })).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
});

test('an administrator can manage receivers without seeing, fetching or changing owner preferences', async ({ team, page }) => {
  await team.join('maintainer', 'admin');
  const calls = await team.browser(page, 'maintainer', 'en');
  const panel = await open(page);
  await expect(panel).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
  expect(calls.filter(item => item.path === path)).toHaveLength(0);
});

test('a concurrent edit triggers a new read and never repeats the command', async ({ team, page }) => {
  const calls = await team.browser(page, 'anna', 'en');
  const panel = await open(page);
  await expect(panel.getByRole('status')).toHaveText('Off');
  await team.post('anna', '/webhook_notifications', { enabled: true, locale: 'it', version: 0 }, team.company);
  await panel.getByRole('button', { name: 'Enable alerts' }).click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Enable alerts' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Try again' }).click();
  await expect(panel.getByRole('status')).toHaveText('On');
  await expect(panel.locator('[name=alert_locale]')).toHaveValue('it');
  expect(calls.filter(row => row.path === path && row.method === 'POST')).toEqual([expect.objectContaining({ status: 409 })]);
  await page.unrouteAll({ behavior: 'wait' });
});

test('another signed-in owner cannot accept a decision from this tab', async ({ team, page }) => {
  const calls = await team.browser(page, 'anna', 'en');
  const panel = await open(page);
  await expect(panel.getByRole('status')).toHaveText('Off');
  await page.route('**/v1/me', async route => {
    const response = await route.fetch({ url: team.api + '/v1/me', headers: { ...route.request().headers(), authorization: 'Bearer user:anna' } });
    await route.fulfill({ json: { ...await response.json(), user: { subject: 'replacement' } } });
  });
  await panel.getByRole('button', { name: 'Enable alerts' }).click();
  await expect(panel.getByRole('alert')).toContainText('signed-in owner changed');
  expect(calls.filter(row => row.path === path && row.method === 'POST')).toHaveLength(0);
  await page.unrouteAll({ behavior: 'wait' });
});

test('a local live owner changes the production preference in its own mode only', async ({ page, request }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    const { calls } = await t.connect(page, 'owner', 'en');
    const panel = await open(page, false, true);
    await expect(panel.getByRole('status')).toHaveText('Off');
    await expect(panel).not.toContainText('Test mode');
    await panel.getByRole('button', { name: 'Enable alerts' }).click();
    await expect(panel.getByRole('status')).toHaveText('On');
    expect(calls.filter(row => row.path === path)).toEqual([
      expect.objectContaining({ method: 'GET', mode: 'live', company, status: 200 }),
      expect.objectContaining({ method: 'POST', mode: 'live', company, status: 200, body: { enabled: true, version: 0, locale: 'en' } }),
    ]);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--srl', '--active', '--webhook-alerts');
});

test('provider acceptance remains distinct from confirmed delivery and status refresh never writes', async ({ team, page }) => {
  await team.post('anna', '/webhook_notifications', { enabled: true, locale: 'it', version: 0 }, team.company);
  await team.browser(page, 'anna', 'it');
  let reads = 0;
  await page.route('**' + path, async route => {
    expect(route.request().method()).toBe('GET');
    const response = await route.fetch({ url: team.api + path, headers: { ...route.request().headers(), authorization: 'Bearer user:anna' } });
    const data = await response.json();
    await route.fulfill({ json: { ...data, last_result: 'accepted', verification_pending: ++reads === 2,
      last_attempted_at: '2026-12-01T10:00:00Z', last_checked_at: '2026-12-02T10:00:00Z' } });
  });
  const panel = await open(page, true);
  await expect(panel).toContainText('Il recapito nella casella resta da verificare');
  await expect(panel.locator('time')).toHaveCount(2);
  await panel.getByRole('button', { name: 'Verifica stato' }).click();
  await expect(panel).toContainText('Verifica della casella in sospeso');
  await expect(panel).not.toContainText('@');
  await inLanguage(page, 'it', 'alert status');
  await accessible(page, 'alert status');
  await fits(page);
  await page.unrouteAll({ behavior: 'wait' });
});

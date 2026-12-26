import { expect, type APIRequestContext } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { liveTeam } from './support/live-team';
import { fits, test, withLocalApi } from './support/teams';

const root = '/v1/request_logs';
test.use({ trace: 'off', screenshot: 'off' });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let copied = '';
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (value: string) => { copied = value; }, readText: async () => copied,
    } });
  });
});

async function application(request: APIRequestContext, api: string, company: string, mode = 'test', owner = 'anna') {
  const result = await request.post(api + '/v1/api_keys', {
    headers: { authorization: 'Bearer user:' + owner, 'openfatture-company': company },
    data: { name: 'Test ' + mode, mode, scopes: ['invoices:read'], expires_at: null },
  });
  expect(result.status()).toBe(201);
  const { key, secret } = await result.json();
  async function call(path: string, code: number) {
    const reply = await request.get(api + path, { headers: { authorization: 'Bearer ' + secret, 'openfatture-trace': 'record' } });
    expect(reply.status()).toBe(code);
    return reply.headers()['request-id']!;
  }
  return { id: key.id, call };
}

for (const locale of ['it', 'en'] as const) test(locale + ' · find a failed key call after an empty page and copy a minimal support note', async ({ team, page, request }) => {
  const it = locale === 'it';
  const client = await application(request, team.api, team.company);
  const denied = await client.call('/v1/customers', 403);
  for (let n = 0; n < 10; n++) await client.call('/v1/me', 200);
  const calls = await team.browser(page, 'anna', locale);
  await page.locator('.workspace-nav a[href="/sviluppatori"]').click();
  const open = page.getByRole('button', { name: it ? 'Registro chiamate API' : 'API request log' });
  await expect(open).toBeVisible();
  await page.getByRole('button', { name: it ? 'Intero account' : 'Entire account' }).click();
  await expect(open).toHaveCount(0);
  await page.getByRole('button', { name: it ? 'Questa attività' : 'This business' }).click();
  await open.click();
  const panel = page.locator('.trace-page');
  const summary = panel.locator('.trace-call summary');
  const term = panel.locator('[name=log_match]');
  const method = panel.locator('[name=log_method]');
  const status = panel.locator('[name=log_status]');
  const search = panel.getByRole('button', { name: it ? 'Cerca chiamate' : 'Search calls' });
  await expect(summary).toHaveCount(10);
  await page.setViewportSize({ width: it ? 360 : 1160, height: 900 });
  const before = calls.length;
  await term.fill('of_test_FAKE_PUBLIC_PLACEHOLDER');
  await expect(term).toHaveValue('');
  await expect(search).toBeDisabled();
  expect(calls.slice(before).some(row => row.path.startsWith(root))).toBe(false);
  await term.fill('listCustomers');
  await method.selectOption('GET');
  await status.fill('403');
  await search.click();
  await expect(summary).toHaveCount(0);
  await expect(panel).toContainText(it ? 'Prosegui con la successiva' : 'Continue to the next page');
  await panel.getByRole('button', { name: it ? 'Avanti' : 'Next', exact: true }).click();
  await expect(summary).toContainText(denied);
  await summary.click();
  await expect(panel).toContainText(client.id);
  await panel.getByRole('button', { name: /Nota diagnostica|Diagnostic note/ }).click();
  const note = await page.evaluate(() => navigator.clipboard.readText());
  expect(JSON.parse(note)).toMatchObject({ status: 403, method: 'GET', mode: 'test', operation_id: 'listCustomers', request_id: denied });
  expect(note).not.toContain(client.id);
  expect(note).not.toContain(team.company);
  await expect(panel.locator('a[href^="mailto:"]')).toHaveAttribute('href', 'mailto:pilota@openfatture.com');
  await fits(page);
  await inLanguage(page, locale, 'Request log');
  await accessible(page, 'Request log');
  await panel.screenshot({ path: 'test-results/log-' + locale + '.png' });
  await panel.getByRole('button', { name: it ? 'Chiamate con questa chiave' : 'Calls with this key' }).click();
  await expect(term).toHaveValue(client.id);
  await expect(summary).toHaveCount(10);
  await status.fill('200');
  await term.fill(denied);
  await expect(status).toBeDisabled();
  await search.click();
  await expect(summary).toHaveCount(1);
  await expect(summary).toContainText(denied);
  const unknown = 'req_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
  await term.fill(unknown);
  await search.click();
  await expect(panel).toContainText(it ? 'Voce non trovata' : 'No entry found');
  await expect(summary).toHaveCount(0);
  await panel.getByRole('button', { name: it ? 'Azzera filtri' : 'Clear filters' }).click();
  await expect(summary).toHaveCount(10);
  const reads = calls.filter(r => r.path.startsWith(root));
  expect(reads.every(r => r.method === 'GET' && r.mode === 'test' && r.company === team.company)).toBe(true);
  expect(reads.some(r => r.path === root + '/' + denied && r.status === 200)).toBe(true);
  await panel.getByRole('button', { name: it ? 'Chiavi API' : 'API keys' }).click();
  await expect(open).toBeVisible();
  await page.unrouteAll({ behavior: 'wait' });
});

test('a live administrator in a local company sees only live diagnostic calls', async ({ page, request }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    const logged = await application(request, api, company, 'live', 'owner');
    const sandbox = await application(request, api, company, 'test', 'owner');
    const liveId = await logged.call('/v1/me', 200);
    const testId = await sandbox.call('/v1/me', 200);
    await t.join('maintainer', 'admin');
    const { enter, calls } = await t.connect(page, 'maintainer', 'en');
    await enter();
    await page.locator('.workspace-nav a[href="/reale/sviluppatori"]').click();
    await page.getByRole('button', { name: 'API request log' }).click();
    await expect(page.locator('.trace-call')).toHaveCount(1);
    await expect(page.locator('.trace-call')).toContainText(liveId);
    await expect(page.locator('.trace-page')).not.toContainText(testId);
    expect(calls.filter(item => item.path === root)).toEqual([
      expect.objectContaining({ method: 'GET', mode: 'live', company, status: 200 }),
    ]);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--srl', '--active');
});

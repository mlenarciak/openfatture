import { createHash } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { accessible, chooseLanguage, inLanguage, type Locale } from './support/language';
import { hostedOwner } from './support/personal';
import { fits, withLocalApi } from './support/teams';
import { liveTeam } from './support/live-team';

async function open(page: Page, api: string, company: string, language: Locale, live: boolean) {
  const calls: { method: string; path: string; data?: string }[] = [];
  const controls = { lose: false, tamper: false };
  await chooseLanguage(page, language);
  await hostedOwner(page);
  await page.setViewportSize({ width: 360, height: 900 });
  await page.route(/\/v1\/.*/, async route => {
    const current = route.request();
    const { pathname, search } = new URL(current.url());
    if (pathname === '/v1/me/consents' || pathname.startsWith('/v1/session/')) return route.fallback();
    const headers = current.headers();
    const response = await route.fetch({ url: api + pathname + search, headers: { ...headers, authorization: 'Bearer user:owner' }, maxRedirects: 0 });
    if (pathname.endsWith('/customer_notices')) {
      expect(headers['openfatture-company']).toBe(company);
      expect(headers['openfatture-mode']).toBe(live ? 'live' : 'test');
      expect(pathname).toMatch(/\/transmissions\/1\/customer_notices$/);
      calls.push({ method: current.method(), path: pathname, data: current.postData() ?? undefined });
      if (current.method() === 'POST' && controls.lose) {
        expect(response.status()).toBe(201);
        return route.abort('failed');
      }
      if (controls.tamper && current.method() === 'GET') return route.fulfill({ json: { ...await response.json(), attempt: 9 } });
    } else if (current.method() === 'POST') calls.push({ method: current.method(), path: pathname });
    await route.fulfill({ response });
  });
  await page.goto('/');
  await page.locator('.workspace-nav a[href="' + (live ? '/reale' : '') + '/fatture"]').click();
  await page.locator('.invoice-row').first().click();
  const panel = page.locator('.contact-fold');
  await panel.locator(':scope > summary').click();
  await expect(panel.locator('input[name=contact-proof]')).toBeVisible();
  return { panel, calls, controls };
}

const proof = Buffer.from('synthetic private proof for tests only');
const digest = createHash('sha256').update(proof).digest('hex');
async function fill(panel: Locator) {
  const upload = panel.locator('input[name=contact-proof]');
  const check = panel.getByRole('checkbox');
  await panel.getByRole('combobox').selectOption('pec');
  await expect(check).toBeDisabled();
  await upload.setInputFiles({ name: 'private-test.txt', mimeType: 'text/plain', buffer: proof });
  await expect(panel.locator('code').first()).toHaveText(digest);
  await check.check();
  await panel.getByRole('combobox').selectOption('phone');
  await expect(check).not.toBeChecked();
  const submit = panel.locator('button[type=submit]');
  await expect(submit).toBeDisabled();
  await check.check();
  return submit;
}

for (const language of ['it', 'en'] as const) test('MC ' + language + ' · record and withdraw contact without sending again', async ({ page }) => {
  const live = language === 'en';
  await withLocalApi('activity', page.context(), async (api, company) => {
    const { panel, calls } = await open(page, api, company, language, live);
    await expect(panel).toContainText(live ? '432123456789' : 'prove fittizie');
    const submit = await fill(panel);
    await inLanguage(page, language, 'MC');
    await fits(page);
    await accessible(page, 'MC');
    await submit.click();
    await expect(panel.locator('ol li')).toHaveCount(1);
    await expect(panel.getByRole('status')).toContainText(live ? 'Contact on record' : 'Avviso registrato');
    const entries = panel.locator('ol li');
    await entries.first().locator('summary').click();
    await expect(entries.first()).toContainText(digest);
    await fits(page);
    await panel.getByRole('combobox').selectOption('not_reached');
    await panel.getByRole('checkbox').check();
    await submit.click();
    await expect(entries).toHaveCount(2);
    await expect(panel.getByRole('status')).toContainText(live ? 'Contact to record' : 'Avviso da registrare');
    await expect(panel.getByRole('checkbox')).not.toBeChecked();
    const posts = calls.filter(item => item.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(JSON.parse(posts[0]!.data!)).toMatchObject({ version: 0, method: 'phone', evidence_sha256: digest, availability_explained: true });
    expect(JSON.parse(posts[1]!.data!)).toMatchObject({ version: 1, action: 'withdraw', reason: 'not_reached', evidence_sha256: null });
    expect(JSON.stringify(posts)).not.toContain('private-test');
    expect(JSON.stringify(posts)).not.toContain('synthetic private');
    expect(JSON.stringify(posts)).not.toContain(proof.toString('base64'));
    await fits(page);
  }, '--mc', ...(live ? ['--active'] : []));
});

test('a different attempt blocks the write and a lost acknowledgment recovers from the stored report', async ({ page }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const { panel, calls, controls } = await open(page, api, company, 'it', false);
    controls.tamper = true;
    await (await fill(panel)).click();
    await expect(panel.getByRole('alert')).toBeVisible();
    expect(calls.filter(item => item.method === 'POST')).toHaveLength(0);
    controls.tamper = false;
    const reload = panel.getByRole('button', { name: 'Ricarica storico' });
    await reload.click();
    controls.lose = true;
    await (await fill(panel)).click();
    await expect(panel.getByRole('alert')).toBeVisible();
    await expect(panel.locator('form')).toHaveCount(0);
    controls.lose = false;
    await reload.click();
    await expect(panel.locator('ol li')).toHaveCount(1);
    expect(calls.filter(item => item.method === 'POST')).toHaveLength(1);
  }, '--mc');
});

test('the live accountant can see an outstanding customer follow-up but cannot update it', async ({ page, request }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    await t.join('advisor', 'accountant');
    const { enter, calls } = await t.connect(page, 'advisor', 'en');
    await enter();
    await page.locator('.workspace-nav a[href="/reale/fatture"]').click();
    await page.locator('.invoice-row').first().click();
    const panel = page.locator('.contact-fold');
    await panel.locator(':scope > summary').click();
    await expect(panel).toContainText('You can review this history');
    await expect(panel.locator('input,form,select')).toHaveCount(0);
    expect(calls.filter(item => item.path.endsWith('/customer_notices')).map(item => item.method)).toEqual(['GET']);
  }, '--srl', '--active', '--mc');
});

test('a report saved in another tab prevents a contradictory write until the reviewer reloads', async ({ page, context }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const other = await context.newPage();
    try {
      const first = await open(page, api, company, 'en', false);
      const second = await open(other, api, company, 'en', false);
      const pending = await fill(second.panel);
      await (await fill(first.panel)).click();
      await expect(first.panel.locator('ol li')).toHaveCount(1);
      await pending.click();
      await expect(second.panel.getByRole('alert')).toBeVisible();
      expect(second.calls.filter(call => call.method === 'POST')).toEqual([]);
      await second.panel.getByRole('button', { name: 'Reload history' }).click();
      await expect(second.panel.getByRole('status')).toContainText('Contact on record');
      await expect(second.panel.locator('ol li')).toHaveCount(1);
    } finally { await other.close(); }
  }, '--mc');
});

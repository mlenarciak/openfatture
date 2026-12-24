import { expect, test } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { liveTeam } from './support/live-team';
import { foreignFixture } from './support/foreign';
import { fits, withLocalApi } from './support/teams';

for (const locale of ['it', 'en'] as const) test(locale + ' · distinguish an excluded purchase, a service and two goods cases', async ({ page, request }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = foreignFixture(api, company, request);
    const service = await t.create(1);
    await t.create(2, 'services_outside_italy');
    await t.create(3, 'intra_eu_goods');
    await t.create(4, 'goods_in_italy');
    if (locale === 'it') await page.setViewportSize({ width: 360, height: 900 });
    const { register, calls } = await t.open(page, locale);
    await register.click();
    const rows = page.locator('.trade-list a');
    await expect(rows).toHaveCount(4);
    for (const [i, code] of [[1, 'TD17'], [3, 'TD18'], [4, 'TD19']] as const) {
      await expect(rows.filter({ hasText: 'S-' + i })).toContainText(code);
    }
    await fits(page);
    const filter = page.locator('.trade-tools select');
    await filter.selectOption('goods_outside_italy');
    await expect(rows).toHaveCount(0);
    await filter.selectOption('services_outside_italy');
    await expect(rows).toHaveCount(1);
    await rows.click();
    await expect(page.locator('.foreign-original').last()).toContainText(locale === 'it' ? 'rientra nel limite' : 'within the');
    await expect(page.locator('[data-foreign="outside"]')).toBeVisible();
    expect(calls.filter(item => item.path.startsWith(t.drafts))).toEqual([]);
    await fits(page);
    await page.locator('.trade-back').click();
    await rows.filter({ hasText: 'S-1' }).click();
    await expect(page.locator('h1')).toHaveText('Fornitore Esempio 1');
    await expect(page.locator('.foreign-amounts')).toContainText(locale === 'it' ? '10,78' : '10.78');
    await expect(page.locator('.foreign-original').last()).toContainText(locale === 'it' ? 'ricezione' : 'receipt date');
    await expect(page.locator('.foreign-lines')).toContainText('Software');
    await page.locator('.foreign-evidence summary').click();
    await expect(page.locator('.foreign-evidence')).toContainText(service.review_sha256);
    await expect(page.locator('.foreign-evidence')).toContainText(service.self_invoice!);
    await inLanguage(page, locale, 'foreign purchase review');
    await accessible(page, 'foreign purchase review');
    await fits(page);
    await page.locator('.invoice-workspace').screenshot({ path: 'test-results/purchase-' + locale + '.png' });
    expect(calls.filter(item => item.method !== 'GET' && item.path.startsWith(t.root))).toEqual([]);
    expect(calls.filter(item => item.path.endsWith('/send'))).toEqual([]);
  }, '--srl');
});

test('rejects a changed company mode, review digest or substituted draft', async ({ page, request }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = foreignFixture(api, company, request);
    await t.create(1);
    const { register, control, calls } = await t.open(page, 'en');
    await register.click();
    for (const key of ['wrongMode', 'wrongDigest', 'wrongDraft'] as const) {
      control[key] = true;
      const previous = calls.filter(item => item.path.startsWith(t.root + '/')).length;
      await page.locator(key === 'wrongMode' ? '.trade-list a' : '.form-failure button').click();
      await expect.poll(() => calls.filter(item => item.path.startsWith(t.root + '/')).length).toBe(previous + 1);
      await expect(page.getByRole('alert')).toContainText('The purchase, review and linked draft do not match');
      await expect(page.locator('.foreign-lines')).toHaveCount(0);
      control[key] = false;
    }
    await page.locator('.form-failure button').click();
    await expect(page.locator('.foreign-lines')).toBeVisible();
    // Recovering the draft starts a separate history read. Wait for its validated response before stopping Fastify.
    await expect(page.locator('.foreign-trials')).toBeVisible();
    await page.unrouteAll({ behavior: 'wait' });
  });
});

test('an accountant can inspect a live purchase without sending or entering test helpers', async ({ page, request }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = foreignFixture(api, company, request, true);
    await t.create(4, 'goods_in_italy');
    const team = liveTeam(api, company, request);
    await team.join('advisor', 'accountant');
    const { calls, enter } = await team.connect(page, 'advisor', 'en');
    await enter();
    await page.locator('.workspace-nav a[href="/reale/estero"]').click();
    await page.locator('.trade-list a').click();
    await expect(page.locator('.foreign-original').last()).toContainText('transaction date');
    await expect(page.locator('[data-foreign="TD19"]')).toBeVisible();
    await expect(page.locator('.test-banner')).toHaveCount(0);
    expect(calls.filter(item => item.path.startsWith('/v1/test_helpers/'))).toHaveLength(0);
    const activity = calls.filter(item => item.path.startsWith(t.root) || item.path.startsWith(t.drafts));
    expect(activity.length).toBeGreaterThanOrEqual(3);
    for (const item of activity) expect(item).toMatchObject({ status: 200, mode: 'live', method: 'GET', company });
  }, '--srl', '--active');
});

test('supplier inbox access alone cannot open a foreign purchase or look up its source', async ({ page, request }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = foreignFixture(api, company, request);
    const item = await t.create(1);
    await liveTeam(api, company, request).join('reviewer', 'member', ['company:read', 'received_invoices:read']);
    const { calls, register } = await t.open(page, 'en', 'reviewer');
    await expect(register).toHaveCount(0);
    await page.goto('/estero/' + item.id);
    await expect(page.locator('.workspace-nav')).toBeVisible();
    await expect(page.locator('.foreign-amounts')).toHaveCount(0);
    expect(calls.filter(row => row.path.startsWith(t.root) || row.path.startsWith(t.drafts))).toEqual([]);
  }, '--srl');
});

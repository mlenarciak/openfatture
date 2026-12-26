import { expect, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { fits, test, withLocalApi } from './support/teams';
import { liveTeam } from './support/live-team';

const nav = (page: Page, destination: string) => page.locator(`.workspace-nav a[href="${destination}"]`);
const firm = (page: Page, name: string) => page.locator('.studio-list .studio-row').filter({ hasText: name });
const sales = '/v1/transmission_exceptions/summary';
const purchases = '/v1/purchase_inbox/summary';

for (const locale of ['it', 'en'] as const) test(locale + ' Studio separates firm and role, including receipt-only work, and opens an exact queue on a phone', async ({ team, page }) => {
  test.setTimeout(75_000);
  const partner = await team.sandbox('second', 'Zeta');
  await team.join('advisor', 'accountant');
  await team.join('advisor', 'member', ['received_invoices:read'], partner, 'second');
  const simulated = '/test_helpers/received_invoices';
  await team.post('anna', simulated, { sdi_id: '18200', sample: 'domestic', file_name: 'first.xml' }, team.company);
  await team.post('second', simulated, { sdi_id: '18201', sample: 'domestic', file_name: 'second.xml', metadata: 'missing' }, partner);
  const log = await team.browser(page, 'advisor', locale);
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(page.locator('.company-heading')).toContainText('Studio Navigli');
  await expect(page.locator('.company-home [data-work=purchases] .work-figures strong').first()).toHaveText('1');
  await nav(page, '/studio').click();
  const first = firm(page, 'Studio Navigli');
  const second = firm(page, 'Zeta');
  await expect(first.locator('[data-work=purchases] .work-figures strong')).toHaveText(['1', '0', '0', '0']);
  await expect(first.locator('[data-work=sales] .work-figures strong')).toHaveText(['0', '0']);
  await expect(second.locator('[data-work=purchases] .work-figures strong')).toHaveText(['1', '0', '0', '1']);
  await expect(second.locator('[data-work=sales]')).toHaveCount(0);
  expect(log.filter(call => call.company === partner).some(call => call.path === sales || call.path.startsWith('/v1/invoices'))).toBe(false);
  await fits(page);
  await accessible(page, 'review queues');
  await inLanguage(page, locale, 'review queues');
  await second.locator('[data-work=purchases] a').click();
  await expect(page.locator('.current-company')).toHaveText('Zeta');
  await expect(page.locator('.work-match')).toContainText('second.xml');
  await expect(page.locator('.work-match')).not.toContainText('first.xml');
  await nav(page, '/studio').click();
  await first.locator('[data-work=sales] a').click();
  await expect(page.locator('.current-company')).toHaveText('Studio Navigli');
  await expect(page.locator('#exception-heading')).toBeVisible();
  await expect.poll(() => log.find(entry => entry.path === '/v1/transmission_exceptions')?.company).toBe(team.company);
  expect(log.find(entry => entry.path === '/v1/purchase_inbox/search')?.company).toBe(partner);
  expect(log.filter(entry => [sales, purchases].includes(entry.path)).every(entry => entry.method === 'GET' &&
    entry.mode === 'test' && [team.company, partner].includes(entry.company!))).toBe(true);
  expect(log.some(item => item.mode === 'live')).toBe(false);
});

test('the first 20 files are visibly partial until the next page, a refresh starts over, and another mode is refused', async ({ team, page }) => {
  test.setTimeout(80_000);
  await team.join('advisor', 'accountant');
  for (let i = 0; i < 21; i++) await team.post('anna', '/test_helpers/received_invoices',
    { sdi_id: String(72100 + i), sample: 'domestic', file_name: 'test.xml' }, team.company);
  const log = await team.browser(page, 'advisor', 'en');
  const list = page.locator('.company-home [data-work=purchases]');
  const total = list.locator('.work-figures strong').first();
  const more = list.getByRole('button', { name: /Count the next page/ });
  await expect(total).toHaveText('20');
  await expect(list).toContainText('Partial count');
  await more.click();
  await expect(total).toHaveText('21');
  await expect(more).toHaveCount(0);
  const refresh = page.getByRole('button', { name: /Refresh counts/ });
  await refresh.click();
  await expect(total).toHaveText('20');
  expect(log.filter(entry => entry.path === purchases)).toHaveLength(3);
  await page.route('**/v1/purchase_inbox/summary*', route => route.fulfill({ json: {
    object: 'purchase_inbox_summary', livemode: true, company: team.company, observed_at: new Date().toISOString(),
    page: { pending: 900, files_examined: 20 }, has_more: false, next_cursor: null,
  } }));
  await refresh.click();
  await expect(list.getByRole('alert')).toBeVisible();
  await expect(total).toHaveCount(0);
  await expect(list).not.toContainText('900');
});

test('additional live businesses require an explicit choice and a fresh subject check before any figures load', async ({ request, page }) => {
  test.setTimeout(80_000);
  await withLocalApi('personal', page.context(), async (api, company) => {
    const own = liveTeam(api, company, request);
    const response = await request.get(own.root + '/me', { headers: own.headers('owner') });
    const businesses: { id: string }[] = (await response.json()).memberships.companies;
    const second = businesses.find(item => item.id !== company)!.id;
    const peer = liveTeam(api, second, request);
    await own.join('advisor', 'accountant');
    await peer.join('advisor', 'accountant');
    const t = await own.connect(page, 'advisor', 'en');
    await t.enter();
    await expect(page.locator('.company-home [data-work=sales] .work-figures')).toBeVisible();
    const active = t.calls.find(item => item.mode === 'live' && item.path === sales)!.company;
    const other = active === second ? company : second;
    const foreign = () => t.calls.filter(call => call.company === other && call.mode === 'live');
    await nav(page, '/reale/studio').click();
    const choose = page.getByRole('button', { name: /Show production figures/ });
    await expect(choose).toHaveCount(1);
    await expect(page.locator('.studio-list .studio-figures')).toHaveCount(1);
    expect(foreign()).toEqual([]);
    t.control.corrupt = true;
    await choose.click();
    const alert = page.locator('.studio-list').getByRole('alert');
    await expect(alert).toBeVisible();
    expect(foreign().map(call => call.path)).toEqual(['/v1/live_workspace']);
    t.control.corrupt = false;
    await alert.getByRole('button').click();
    await expect(page.locator('.studio-list [data-work=purchases] .work-figures')).toHaveCount(2);
    await expect(page.locator('.studio-list [data-work=sales] .work-figures')).toHaveCount(2);
    expect(foreign().every(call => call.method === 'GET' && call.status === 200 &&
      [sales, purchases, '/v1/live_workspace', '/v1/invoices/summary'].includes(call.path))).toBe(true);
    await page.setViewportSize({ width: 360, height: 800 });
    await fits(page);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--srl', '--active', '--second-company');
});

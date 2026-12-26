import { expect, test } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { liveTeam } from './support/live-team';
import { scheduleFixture } from './support/recurring';
import { fits, withLocalApi } from './support/teams';

for (const locale of ['it', 'en'] as const) test(locale + ' · follow due cycles from the register to an unnumbered draft and back', async ({ page, request }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request);
    const plan = await t.create();
    if (locale === 'it') await page.setViewportSize({ width: 360, height: 900 });
    const { register, calls } = await t.open(page, locale);
    await register.click();
    const rows = page.locator('.recurring-list li');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Cliente Esempio');
    const filter = page.locator('.trade-tools select');
    await filter.selectOption('overdue');
    await expect(page.getByText(locale === 'it' ? 'Nessun piano corrispondente in questa pagina.' : 'No matching schedules on this page.')).toBeVisible();
    await filter.selectOption('today');
    await expect(rows.first()).toContainText('RIN-01');
    await fits(page);
    await rows.first().getByRole('link').click();
    await expect(page.locator('.recurring-calendar li')).toHaveCount(4);
    await expect(page.locator('.recurring-calendar [aria-current=step]')).toContainText(locale === 'it' ? 'Prossimo ciclo' : 'Next cycle');
    await expect(page.locator('.trade-sheet .invoice-document')).toContainText('Consulenza');
    await expect(page.locator('h1')).toHaveText('RIN-01');
    await inLanguage(page, locale, 'recurring invoice review');
    await accessible(page, 'recurring invoice review');
    await fits(page);
    await page.locator('.invoice-workspace').screenshot({ path: 'test-results/register-' + locale + '.png' });
    const drafted = await t.draft(plan);
    const refresh = page.getByRole('button', { name: locale === 'it' ? 'Aggiorna' : 'Refresh', exact: true });
    await refresh.click();
    const link = page.locator('.recurring-calendar li').first().getByRole('link');
    await expect(link).toHaveAttribute('href', t.base + '/' + drafted.history[0]!.invoice);
    await link.click();
    const source = page.locator('.quote-origin a');
    await expect(source).toHaveAttribute('href', t.base + '/ricorrenti/' + plan.id);
    await source.click();
    await expect(page.locator('.recurring-calendar [aria-current=step] .cycle-number')).toHaveText('2');
    expect(calls.filter(item => item.method !== 'GET' && item.path.startsWith(t.root))).toHaveLength(0);
    expect(calls.filter(item => item.path.endsWith('/send'))).toHaveLength(0);
  }, '--saved', '--srl');
});

test('rejects a mismatched schedule and invalid review without displaying a calendar', async ({ page, request }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request);
    await t.create();
    const { register, control, calls } = await t.open(page, 'en');
    await register.click();
    control.wrongMode = true;
    await page.locator('.recurring-list a').click();
    await expect(page.getByRole('alert')).toContainText('The schedule no longer matches');
    await expect(page.locator('.recurring-calendar')).toHaveCount(0);
    control.wrongMode = false;
    control.wrongDigest = true;
    await page.locator('.form-failure button').click();
    await expect.poll(() => calls.filter(item => item.path.startsWith(t.root + '/')).length).toBe(2);
    await expect(page.getByRole('alert')).toContainText('The schedule no longer matches');
    await expect(page.locator('.recurring-calendar')).toHaveCount(0);
    control.wrongDigest = false;
    await page.locator('.form-failure button').click();
    await expect(page.locator('.recurring-calendar')).toBeVisible();
  }, '--saved');
});

test('a synthetic live owner stays in the same company and mode', async ({ page, request }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request, true);
    const plan = await t.create('RIN-LIVE');
    const { register, calls } = await t.open(page, 'en');
    await expect(register).toHaveAttribute('href', '/reale/fatture/ricorrenti');
    await register.click();
    await page.locator('.recurring-list a').click();
    await expect(page.locator('h1')).toHaveText(plan.reference);
    await expect(page.locator('.recurring-summary a')).toHaveAttribute('href', t.base + '/' + plan.source.id);
    expect(calls.filter(item => item.path.startsWith(t.root)).every(item => item.method === 'GET')).toBe(true);
    await fits(page);
  }, '--saved', '--active', '--srl');
});

test('a reader of invoices alone cannot open a plan by URL', async ({ page, request }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request);
    const plan = await t.create('RIN-HIDDEN');
    await liveTeam(api, company, request).join('reviewer', 'member', ['invoices:read']);
    const { register, calls } = await t.open(page, 'it', 'reviewer');
    await expect(register).toHaveCount(0);
    await page.goto(t.base + '/ricorrenti/' + plan.id);
    await expect(page.getByText('Con i tuoi permessi non puoi consultare questo piano.')).toBeVisible();
    expect(calls.filter(item => item.path.startsWith(t.root))).toHaveLength(0);
  }, '--saved');
});

test('an accountant can find a paused plan and review its history without acquiring actions', async ({ page, request }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request);
    const plan = await t.create('RIN-READ');
    await t.action(plan, 'pause');
    await liveTeam(api, company, request).join('studio', 'accountant');
    const { register, calls } = await t.open(page, 'en', 'studio');
    await register.click();
    await page.locator('.trade-tools select').selectOption('paused');
    await page.locator('.recurring-list a').click();
    await expect(page.locator('h1')).toHaveText('RIN-READ');
    await expect(page.locator('.recurring-calendar')).toBeVisible();
    await expect(page.locator('.invoice-workspace form')).toHaveCount(0);
    expect(calls.filter(item => item.method !== 'GET' && item.path.startsWith(t.root))).toHaveLength(0);
  }, '--saved', '--srl');
});

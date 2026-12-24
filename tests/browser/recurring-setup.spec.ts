import { expect, test, type Page } from '@playwright/test';
import { addDays, todayInRome } from '@openfatture/domain/civil-date';
import { accessible, inLanguage, type Locale } from './support/language';
import { scheduleFixture } from './support/recurring';
import { fits, withLocalApi } from './support/teams';

async function fromOriginal(page: Page, locale: Locale) {
  await page.locator('.invoice-row').first().click();
  await page.getByRole('link', { name: locale === 'it' ? 'Pianifica bozze' : 'Schedule drafts', exact: true }).click();
  return page.locator('.recurring-setup');
}
for (const locale of ['it', 'en'] as const) test(locale + ' · set up a recurring schedule with a separate integration choice', async ({ page, request }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request);
    const automatic = locale === 'en';
    if (!automatic) await page.setViewportSize({ width: 360, height: 900 });
    const { calls } = await t.open(page, locale);
    const form = await fromOriginal(page, locale);
    const submit = form.locator('button[type=submit]');
    await expect(submit).toBeDisabled();
    await expect(form.locator('[name=policy]')).toHaveValue('review_each');
    await form.locator('[name=reference]').fill('RIN-2027');
    const start = addDays(todayInRome(), 2);
    await form.locator('[name=start]').fill(start);
    await form.locator('[name=cycles]').fill('121');
    await expect(submit).toBeDisabled();
    await form.locator('[name=cycles]').fill('3');
    await form.locator('[name=interval]').selectOption('quarterly');
    await form.locator('[name=weekend]').selectOption('next_monday');
    await form.locator('[name=short]').selectOption('skip');
    if (automatic) await form.locator('[name=policy]').selectOption('draft_only');
    await fits(page);
    await inLanguage(page, locale, 'schedule setup');
    await accessible(page, 'schedule setup');
    await page.locator('.invoice-workspace').screenshot({ path: 'test-results/setup-' + locale + '.png' });
    await submit.click();
    await expect(form.locator('.recurring-calendar li')).toHaveCount(3);
    await expect(form.getByRole('heading', { level: 2 }).first()).toBeFocused();
    const approve = form.getByRole('checkbox');
    await expect(approve).toHaveCount(automatic ? 2 : 1);
    await expect(submit).toBeDisabled();
    await approve.first().check();
    if (automatic) {
      await expect(submit).toBeDisabled();
      await approve.last().check();
    }
    await expect(submit).toBeEnabled();
    await form.getByRole('button', { name: automatic ? 'Edit settings' : 'Modifica impostazioni' }).click();
    await expect(form.locator('[name=cycles]')).toHaveValue('3');
    await submit.click();
    await expect(approve.first()).not.toBeChecked();
    await expect(submit).toBeDisabled();
    await fits(page);
    await inLanguage(page, locale, 'schedule confirmation');
    await accessible(page, 'schedule confirmation');
    await approve.first().check();
    if (automatic) {
      await expect(approve.last()).not.toBeChecked();
      await approve.last().check();
    }
    await submit.click();
    await expect(page.locator('h1')).toHaveText('RIN-2027');
    const saved = await t.read(new URL(page.url()).pathname.split('/').at(-1)!);
    expect(saved).toMatchObject({
      reference: 'RIN-2027', status: 'active', release_policy: automatic ? 'draft_only' : 'review_each', history: [],
      cadence: { cycles: 3, start_date: start, interval: 'quarterly', weekend: 'next_monday', short_month: 'skip' },
    });
    expect(saved.automation).toBeUndefined();
    expect(calls.filter(item => item.method === 'POST' && item.path.startsWith(t.root)).map(item => item.path))
      .toEqual([t.root + '/preview', t.root + '/preview', t.root]);
    expect(calls.some(item => item.path.endsWith('/send'))).toBe(false);
  }, '--saved', '--srl');
});

test('reject a changed preview and replay an acknowledged schedule after a dropped response in the active workspace', async ({ page, request }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request, true);
    const { control, calls } = await t.open(page, 'en');
    const form = await fromOriginal(page, 'en');
    const submit = form.locator('button[type=submit]');
    await form.locator('[name=reference]').fill('RIN-RESTORE');
    await form.locator('[name=start]').fill(todayInRome());
    page.once('dialog', message => message.dismiss());
    await form.locator('a').first().click();
    await expect(form.locator('[name=reference]')).toHaveValue('RIN-RESTORE');
    control.badPreview = true;
    await submit.click();
    await expect(form.getByRole('alert')).toContainText('The original or the terms have changed');
    await expect(form.locator('.recurring-calendar')).toHaveCount(0);
    control.badPreview = false;
    await submit.click();
    await form.getByRole('checkbox').check();
    control.dropCreate = true;
    await submit.click();
    await expect(form.getByRole('alert')).toBeVisible();
    await expect(form.locator('[tabindex="-1"]').last()).toBeFocused();
    await submit.click();
    await expect(page.locator('h1')).toHaveText('RIN-RESTORE');
    await expect(page).toHaveURL(/\/reale\/fatture\/ricorrenti\/rcr_/);
    const creates = calls.filter(item => item.path === t.root && item.method === 'POST');
    expect(creates.map(item => item.status)).toEqual([201, 200]);
    expect(creates[0]!.body).toEqual(creates[1]!.body);
    expect((await t.call(t.root)).data).toHaveLength(1);
    expect(calls.some(item => /\/(send|drafts|automation)$/.test(item.path) && item.method === 'POST')).toBe(false);
  }, '--saved', '--active');
});

test('a paused schedule links back to the existing plan without creating a replacement', async ({ page, request }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request);
    const plan = await t.action(await t.create('RIN-PAUSE'), 'pause');
    const { calls } = await t.open(page);
    const form = await fromOriginal(page, 'it');
    await expect(page.locator('h1')).toHaveText('Questa fattura ha già un piano');
    await expect(form).toHaveCount(0);
    const link = page.getByRole('link', { name: 'Apri piano' });
    await expect(link).toHaveAttribute('href', t.base + '/ricorrenti/' + plan.id);
    await link.click();
    await expect(page.locator('h1')).toHaveText('RIN-PAUSE');
    expect(calls.some(item => item.path.startsWith(t.root) && item.method === 'POST')).toBe(false);
  }, '--saved', '--srl');
});

test('one-off customer details never offer a repeat shortcut', async ({ page, request }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request);
    const { calls } = await t.open(page);
    await page.locator('.invoice-row').first().click();
    await expect(page.locator('.invoice-document')).toBeVisible();
    await expect(page.locator('.cash-panel')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Pianifica bozze' })).toHaveCount(0);
    expect(calls.some(item => item.path.startsWith(t.root))).toBe(false);
  });
});

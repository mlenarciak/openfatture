import { expect, test, type Page } from '@playwright/test';
import { accessible, inLanguage, type Locale } from './support/language';
import { liveTeam } from './support/live-team';
import { scheduleFixture } from './support/recurring';
import { fits, withLocalApi } from './support/teams';

async function screen(t: ReturnType<typeof scheduleFixture>, page: Page, locale: Locale, actor = 'owner') {
  const logged = await t.open(page, locale, actor);
  await logged.register.click();
  await page.locator('.recurring-list a').click();
  await expect(page.locator('.recurring-calendar')).toBeVisible();
  const action = (name: string) => page.locator('[data-cycle="' + name + '"]');
  const form = page.locator('.cycle-check');
  const approve = form.getByRole('checkbox');
  const submit = form.locator('button[type=submit]');
  const back = form.locator('button[type=button]').last();
  const notice = page.locator('.cycle-result-note');
  const refresh = page.getByRole('button', { name: locale === 'it' ? 'Aggiorna' : 'Refresh', exact: true });
  async function complete(name: string) {
    await action(name).click();
    await expect(submit).toBeDisabled();
    await approve.check();
    await submit.click();
    await expect(notice).toBeFocused();
    await expect(form).toHaveCount(0);
  }
  return { ...logged, form, approve, submit, back, notice, action, refresh, complete };
}

for (const locale of ['it', 'en'] as const) test(locale + ' · pause, resume, draft, skip and close without numbering', async ({ request, page }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request);
    const plan = await t.create('RIN-CONTROL');
    if (locale === 'it') await page.setViewportSize({ width: 360, height: 900 });
    const ui = await screen(t, page, locale);
    await expect(ui.action('enable')).toHaveCount(0);
    await ui.complete('pause');
    await expect(page.locator('[data-recurring=paused]')).toBeVisible();
    await expect(ui.action('draft')).toHaveCount(0);
    await ui.complete('resume');
    await ui.action('draft').click();
    await expect(ui.form.getByRole('heading')).toBeFocused();
    await ui.approve.check();
    await ui.back.click();
    await expect(ui.action('draft')).toBeFocused();
    await ui.action('draft').click();
    await expect(ui.approve).not.toBeChecked();
    await expect(ui.submit).toBeDisabled();
    await fits(page);
    await inLanguage(page, locale, 'confirm recurring draft');
    await accessible(page, 'confirm recurring draft');
    await page.locator('.invoice-workspace').screenshot({ path: 'test-results/draft-' + locale + '.png' });
    await ui.approve.check();
    await ui.submit.click();
    await expect(ui.notice.getByRole('link')).toBeVisible();
    const current = await t.read(plan.id);
    const { invoice, occurrence_key } = current.history[0]!;
    expect(occurrence_key).toBe(plan.next!.occurrence_key);
    expect(await t.call('/v1/invoices/' + invoice)).toMatchObject({ number: null, status: 'draft',
      origin_recurrence: { id: plan.id, occurrence_key, source: plan.source.id } });
    await expect(ui.notice.getByRole('link')).toHaveAttribute('href', t.base + '/' + invoice);
    await expect(ui.action('draft')).toHaveCount(0);
    await ui.complete('skip');
    await expect(page.locator('[aria-current=step] .cycle-number')).toHaveText('3');
    await ui.complete('cancel');
    await expect(page.locator('[data-recurring=cancelled]')).toBeVisible();
    await expect(page.locator('.cycle-actions')).toHaveCount(0);
    await expect(page.locator('.recurring-calendar li').first().getByRole('link')).toHaveAttribute('href', t.base + '/' + invoice);
    expect((await t.read(plan.id)).history.map(item => item.outcome)).toEqual(['drafted', 'skipped']);
    const writes = ui.calls.filter(item => item.method === 'POST' && item.path.startsWith(t.root));
    expect(writes.map(item => item.body.action ?? item.body.execution)).toEqual(['pause', 'resume', 'reviewed', 'skip', 'cancel']);
    expect(writes[2]!.body).toMatchObject({ expected_total: '61.00', occurrence_key, draft_checked: true });
    expect(ui.calls.some(item => /\/(send|finalize|automation)$/.test(item.path))).toBe(false);
  }, '--saved', '--srl');
});

test('reject a stale confirmation and recover the last unnumbered draft after a lost response', async ({ request, page }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request, true);
    const plan = await t.create('RIN-STALE', 0, 'review_each', 1);
    const ui = await screen(t, page, 'en');
    await ui.action('draft').click();
    await ui.approve.check();
    await t.action(plan, 'pause');
    await ui.submit.click();
    await expect(ui.form.getByRole('alert')).toContainText('schedule or its availability changed');
    expect(ui.calls.some(item => item.path.endsWith('/drafts'))).toBe(false);
    await ui.refresh.click();
    await expect(ui.form).toHaveCount(0);
    await ui.complete('resume');
    ui.control.dropDraft = true;
    await ui.action('draft').click();
    await ui.approve.check();
    await ui.submit.click();
    await expect(ui.form.getByRole('alert')).toBeVisible();
    await ui.refresh.click();
    await expect(page.locator('[data-recurring=completed]')).toBeVisible();
    await expect(page.locator('.cycle-actions')).toHaveCount(0);
    await page.locator('.recurring-calendar li a').click();
    await expect(page.locator('.quote-origin a')).toHaveAttribute('href', t.base + '/ricorrenti/' + plan.id);
    const current = await t.read(plan.id);
    expect(current.history).toHaveLength(1);
    expect((await t.call('/v1/invoices/' + current.history[0]!.invoice)).number).toBeNull();
    expect(ui.calls.filter(item => item.path.endsWith('/drafts'))).toHaveLength(1);
    expect(ui.calls.some(item => /\/(send|finalize)$/.test(item.path))).toBe(false);
  }, '--saved', '--active');
});

test('an owner grants, revokes and reauthorises a synthetic live plan before one isolated worker run', async ({ request, page }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request, true);
    const plan = await t.create('RIN-TICK', 0, 'draft_only');
    const ui = await screen(t, page, 'it');
    await ui.complete('enable');
    await expect(ui.action('draft')).toHaveCount(0);
    await expect(ui.action('skip')).toHaveCount(0);
    await ui.complete('disable');
    const tick = () => t.call('/v1/fixture/tick', {});
    expect(await tick()).toMatchObject({ drafted: 0, queued: 0, failed: 0 });
    await ui.complete('enable');
    await ui.complete('pause');
    await ui.complete('resume');
    await expect(ui.action('enable')).toBeVisible();
    expect(await tick()).toMatchObject({ drafted: 0, queued: 0, failed: 0 });
    await ui.complete('enable');
    expect(await tick()).toMatchObject({ drafted: 1, queued: 0, failed: 0 });
    expect(await tick()).toMatchObject({ drafted: 0, queued: 0, failed: 0 });
    await ui.refresh.click();
    await expect(page.locator('.recurring-calendar li a')).toHaveCount(1);
    const current = await t.read(plan.id);
    expect(current.history).toHaveLength(1);
    expect(current.history[0]!.actor.type).toBe('system');
    const draft = await t.call('/v1/invoices/' + current.history[0]!.invoice);
    expect(draft).toMatchObject({ number: null, status: 'draft', livemode: true });
    const grants = ui.calls.filter(item => item.path.endsWith('/automation') && item.method === 'POST');
    expect(grants.map(item => item.body.enabled)).toEqual([true, false, true, true]);
    expect(grants.every(item => item.body.review_sha256 === plan.review_sha256 && item.body.confirmed === true)).toBe(true);
    expect(ui.calls.some(item => /\/(send|finalize|drafts)$/.test(item.path))).toBe(false);
  }, '--saved', '--active', '--srl', '--hosted');
});

test('unavailable or mismatched capability cannot grant a worker or block a manual run', async ({ request, page }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request);
    await t.create('RIN-AVAIL', 0, 'draft_only');
    const ui = await screen(t, page, 'en');
    ui.control.swapPlan = true;
    await ui.action('enable').click();
    await expect(ui.form.getByRole('alert')).toContainText('schedule or its availability changed');
    await expect(ui.approve).toHaveCount(0);
    ui.control.swapPlan = false;
    await ui.form.locator('.form-failure button').click();
    await expect(ui.form.getByRole('status')).toContainText('automatic drafts by openfatture are unavailable', { ignoreCase: true });
    await expect(ui.submit).toHaveCount(0);
    await ui.back.click();
    await ui.complete('draft');
    expect(ui.calls.some(item => item.path.endsWith('/automation') && item.method === 'POST')).toBe(false);
  }, '--saved');
});

test('a scoped coordinator may skip but cannot draft or request hosted access', async ({ request, page }) => {
  await withLocalApi('activity', page.context(), async (api, company) => {
    const t = scheduleFixture(api, company, request);
    const plan = await t.create('RIN-STAFF', 0, 'draft_only');
    await liveTeam(api, company, request).join('clerk', 'member', ['invoices:read', 'recurring_invoices:write']);
    const ui = await screen(t, page, 'en', 'clerk');
    await expect(ui.action('enable')).toHaveCount(0);
    await expect(ui.action('draft')).toHaveCount(0);
    await ui.complete('skip');
    expect((await t.read(plan.id)).history[0]!.outcome).toBe('skipped');
    expect(ui.calls.some(item => /\/(automation|drafts|send)$/.test(item.path))).toBe(false);
  }, '--saved', '--hosted');
});

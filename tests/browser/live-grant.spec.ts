import { expect, test, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { fits, withLocalApi } from './support/teams';
import { liveTeam, sale } from './support/live-team';

const menu = (page: Page, name: string) => page.locator(`.workspace-nav a[href="/reale/${name}"]`);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const bar = (page: Page) => page.locator('.direct-bar');
const phone = { width: 360, height: 780 };

test('separate S.r.l. drafter, issuer and dispatcher sessions review one document with a changed-grant check and no external worker', async ({ request, page, context }) => {
  test.setTimeout(120_000);
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    await t.join('writer', 'member', ['invoices:write']);
    await t.join('issuer', 'member', ['company:read', 'invoices:issue']);
    await t.join('sender', 'member', ['company:read', 'invoices:read', 'invoices:send']);
    const created = await request.post(t.root + '/invoices', { headers: t.headers('writer'), data: sale });
    expect(created.status()).toBe(201);
    const draft = await created.json();
    const path = '/v1/invoices/' + draft.id;
    const stored = async () => (await request.get(api + path, { headers: t.headers('owner') })).json();

    const author = await t.connect(page, 'writer');
    await author.enter();
    await expect(bar(page)).toContainText(company);
    await page.locator('.recent-invoices li a').first().click();
    await expect(page.locator('.editor')).toBeVisible();
    await expect(button(page, 'Salva la bozza')).toBeVisible();
    await expect(button(page, 'Finalizza…')).toHaveCount(0);
    expect(author.calls.filter(item => /\/v1\/(company|customers|products|receiving_route)/.test(item.path))).toEqual([]);
    await page.close();

    const issuer = await context.newPage();
    await issuer.setViewportSize(phone);
    const approval = await t.connect(issuer, 'issuer');
    await approval.enter();
    await expect(bar(issuer)).toContainText('12345678903');
    await issuer.locator('.recent-invoices li a').first().click();
    await expect(issuer.locator('.editor')).toHaveCount(0);
    await button(issuer, 'Finalizza…').click();
    const dialog = issuer.getByRole('dialog');
    await expect(dialog).toContainText('122,00');
    await expect(dialog).toContainText('TD01');
    await fits(issuer);
    await accessible(issuer, 'separate reviewer');
    await dialog.getByRole('checkbox').check();
    await button(issuer, 'Assegna il numero').click();
    await expect(dialog).toHaveCount(0);
    await expect(issuer.locator('.send-panel')).toHaveCount(0);
    const numbered = await stored();
    expect(numbered).toMatchObject({ status: 'finalized', sdi: null });
    expect(approval.calls.filter(call => call.method === 'PATCH' || call.method === 'POST').map(call => call.path)).toEqual([path + '/finalize']);
    await issuer.close();

    const sender = await context.newPage();
    const dispatch = await t.connect(sender, 'sender');
    await dispatch.enter();
    await expect(bar(sender)).toBeVisible();
    await sender.locator('.recent-invoices li a').first().click();
    const review = sender.getByRole('dialog');
    await button(sender, 'Controlla e invia…').click();
    await expect(review).toContainText(numbered.number);
    dispatch.control.change = true;
    await review.getByRole('checkbox').check();
    await button(sender, 'Invia allo SdI').click();
    await expect(review.getByRole('alert')).toBeVisible();
    expect(dispatch.calls.filter(call => call.method === 'POST')).toEqual([]);
    await button(sender, 'Annulla').click();
    dispatch.control.change = false;
    await button(sender, 'Controlla e invia…').click();
    await review.getByRole('checkbox').check();
    await button(sender, 'Invia allo SdI').click();
    await expect(review).toHaveCount(0);
    const writes = dispatch.calls.filter(call => call.method === 'POST');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ company, mode: 'live', path: path + '/send', body: {
      expected_total: '122.00', expected_number: numbered.number, expected_review_hash: numbered.review_hash,
    } });
    expect(await stored()).toMatchObject({ status: 'submitting', sdi: { attempts: 1, phase: 'queued' } });
    await sender.unrouteAll({ behavior: 'wait' });
    await sender.close();
  }, '--srl', '--active');
});

test('a supplier-only delegate sees the live inbox without fetching sales, verification evidence or tax identity', async ({ page, request }) => {
  test.setTimeout(70_000);
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    await t.join('buyer', 'member', ['received_invoices:read']);
    await page.setViewportSize(phone);
    const { calls, enter } = await t.connect(page, 'buyer', 'en');
    await enter();
    await expect(bar(page)).toContainText(company);
    await expect(page.locator('.test-banner')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('12345678903');
    for (const hidden of ['fatture', 'clienti', 'catalogo', 'profilo', 'team', 'sviluppatori', 'scadenziario']) await expect(menu(page, hidden)).toHaveCount(0);
    await menu(page, 'ricevute').click();
    await expect(page.locator('.received-files')).toBeVisible();
    await fits(page);
    await inLanguage(page, 'en', 'delegated inbox');
    await accessible(page, 'delegated inbox');
    expect(calls.filter(item => item.mode === 'live').map(item => item.path)).toEqual(
      expect.arrayContaining(['/v1/live_workspace', '/v1/received_invoices']));
    expect(calls.filter(item => /\/v1\/(invoices|company|customers|products|receiving_route|test_helpers)/.test(item.path))).toEqual([]);
    expect(calls.filter(item => item.mode === 'live').every(item => item.company === company && item.method === 'GET')).toBe(true);
    const liveCount = () => calls.filter(item => item.mode === 'live').length;
    const before = liveCount();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Reopen this business in production' })).toBeVisible();
    await expect(page.locator('code')).toHaveText(company);
    await expect(bar(page)).toHaveCount(0);
    await expect(menu(page, 'ricevute')).toHaveCount(0);
    expect(liveCount()).toBe(before);
    await fits(page);
    await enter();
    await expect(page.locator('.received-files')).toBeVisible();
    expect(liveCount()).toBeGreaterThan(before);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--active');
});

test('an accountant can inspect a live S.r.l. without write controls. A different subject cannot open that workspace', async ({ page, request, context }) => {
  test.setTimeout(80_000);
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    await t.join('advisor', 'accountant');
    const active = await t.connect(page, 'advisor', 'en');
    await active.enter();
    await expect(bar(page)).toContainText('12345678903');
    await expect(menu(page, 'team')).toHaveCount(0);
    await expect(menu(page, 'sviluppatori')).toHaveCount(0);
    await expect(menu(page, 'scadenziario')).toBeVisible();
    await menu(page, 'fatture').click();
    await expect(page.locator('.invoice-workspace')).toBeVisible();
    await expect(page.locator('a[href="/reale/fatture/nuova"]')).toHaveCount(0);
    await menu(page, 'profilo').click();
    await expect(page.locator('.profile-page')).toBeVisible();
    await expect(page.locator('.profile-page form')).toHaveCount(0);
    expect(active.calls.filter(item => item.mode === 'live').every(item => item.method === 'GET')).toBe(true);
    await page.unrouteAll({ behavior: 'wait' });
    await page.close();
    const second = await context.newPage();
    const denied = await t.connect(second, 'advisor');
    denied.control.corrupt = true;
    await denied.enter();
    await expect(second.getByRole('alert')).toBeVisible();
    await expect(bar(second)).toHaveCount(0);
    expect(denied.calls.filter(item => item.mode === 'live').map(item => item.path)).toEqual(['/v1/live_workspace']);
    await second.unrouteAll({ behavior: 'wait' });
    await second.close();
  }, '--srl', '--active');
});

test('a replaced membership closes an open sales workspace and removes the old section before re-entry', async ({ request, page }) => {
  test.setTimeout(60_000);
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    await t.join('clerk', 'member', ['invoices:read']);
    const { enter, calls } = await t.connect(page, 'clerk', 'en');
    await enter();
    await menu(page, 'fatture').click();
    await expect(page.locator('.invoice-workspace')).toBeVisible();
    const changed = await request.patch(t.root + '/companies/' + company + '/members/clerk', {
      headers: { ...t.headers('owner'), 'if-match': '"1"' }, data: { role: 'member', scopes: ['products:read'] },
    });
    expect(changed.status()).toBe(200);
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByRole('heading', { name: 'Reopen this business in production' })).toBeVisible();
    await expect(page.locator('.invoice-workspace, .direct-bar')).toHaveCount(0);
    calls.splice(0);
    await enter();
    await expect(bar(page)).toBeVisible();
    await expect(menu(page, 'catalogo')).toBeVisible();
    await expect(menu(page, 'fatture')).toHaveCount(0);
    await expect(page.locator('.invoice-workspace')).toHaveCount(0);
    expect(calls.filter(item => item.mode === 'live').map(item => item.path)).toEqual(['/v1/live_workspace']);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--srl', '--active');
});

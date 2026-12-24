import { expect, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { liveTeam } from './support/live-team';
import { nav, registerTeam, registerLive } from './support/deliveries';
import { fits, test, withLocalApi } from './support/teams';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const review = (page: Page) => page.locator('form.join-form');
const submit = (page: Page) => review(page).locator('button[type=submit]');
const headers = (company: string) => ({ authorization: 'Bearer user:owner', 'openfatture-company': company, 'openfatture-mode': 'test' });

async function begin(page: Page, ref: string, en = true, live = false) {
  await nav(page, live).click();
  await page.locator('.trade-list a').filter({ hasText: 'FIRST' }).click();
  await button(page, en ? 'Prepare deferred invoice' : 'Prepara fattura differita').click();
  await review(page).locator('[name=billing_reference]').fill(ref);
}
async function preview(page: Page) {
  const wait = page.waitForResponse(r => r.url().endsWith('/delivery_billings/preview'));
  await submit(page).click();
  const response = await wait;
  expect(response.status(), await response.text()).toBe(200);
  await expect(review(page).locator('.invoice-document')).toBeVisible();
  return response.json();
}

for (const locale of ['it', 'en'] as const) test(locale + ' · join two shipments, reserve part, open the history and release draft quantities', async ({ team, request, page }) => {
  test.setTimeout(110_000);
  const en = locale === 'en';
  const t = await registerTeam(team);
  const first = await t.ready('FIRST');
  const second = await t.ready('SECOND', '2');
  const calls = await team.browser(page, 'owner', locale);
  await page.setViewportSize({ width: 360, height: 840 });
  await begin(page, 'JOIN-01', en);
  const qty = page.locator('.join-line input[inputmode=decimal]').first();
  await qty.fill('11');
  await expect(submit(page)).toBeDisabled();
  await qty.fill(en ? '0.01' : '0,01');
  await expect(submit(page)).toBeDisabled();
  await qty.fill('4');
  await page.locator('.join-candidates button').click();
  await expect(page.locator('.join-note')).toHaveCount(2);
  await expect(page.locator('.join-note').last()).toContainText(second.number!);
  await expect(page.locator('.join-note').first()).toContainText(en ? 'Remaining after draft · 6 PZ' : 'Residuo dopo la bozza · 6 PZ');
  await fits(page);
  await inLanguage(page, locale, 'deferred selection');
  await accessible(page, 'deferred selection');
  const view = await preview(page);
  expect(view).toMatchObject({ reference: 'JOIN-01', document_total: '10.98', document: { document_type: 'TD24',
    references: { delivery_notes: [{ number: first.number, lines: [1] }, { number: second.number, lines: [2] }] } } });
  await expect(page.locator('.join-assignment')).toHaveCount(2);
  await expect(page.locator('.join-assignment').last()).toContainText(en ? 'Invoice line 2' : 'Riga fattura 2');
  const confirm = review(page).getByRole('checkbox');
  await expect(submit(page)).toBeDisabled();
  await confirm.check();
  await button(page, en ? 'Edit selection' : 'Modifica selezione').click();
  await preview(page);
  await expect(submit(page)).toBeDisabled();
  await fits(page);
  await inLanguage(page, locale, 'deferred review');
  await accessible(page, 'deferred review');
  if (!en) await review(page).screenshot({ path: 'test-results/deferred-review.png' });
  await confirm.check();
  const saved = page.waitForResponse(r => r.url().endsWith('/delivery_billings') && r.request().method() === 'POST');
  await submit(page).click();
  const response = await saved;
  expect(response.status(), await response.text()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({
    review_sha256: view.review_sha256, reference: 'JOIN-01', expected_total: '10.98', documents_checked: true,
  });
  const result = await response.json();
  await expect(page.locator('.join-entry a')).toHaveAttribute('href', '/fatture/' + result.invoice);
  await button(page, en ? 'Back to DDT' : 'Torna al DDT').click();
  await expect(page.locator('.ddt-lines')).toContainText(en ? 'Available 6 PZ' : 'Disponibili 6 PZ');
  await expect(page.locator('.join-history')).toContainText('JOIN-01');
  await nav(page).click();
  await page.locator('.trade-list a').filter({ hasText: 'SECOND' }).click();
  await expect(page.locator('.ddt-lines')).toContainText(en ? 'Available 0 PZ' : 'Disponibili 0 PZ');
  await expect(button(page, en ? 'Prepare deferred invoice' : 'Prepara fattura differita')).toHaveCount(0);
  const removed = await request.delete(team.api + '/v1/invoices/' + result.invoice, { headers: headers(t.company) });
  expect(removed.status()).toBe(200);
  await button(page, en ? 'Refresh DDT' : 'Aggiorna DDT').click();
  await expect(page.locator('.ddt-lines')).toContainText(en ? 'Available 2 PZ' : 'Disponibili 2 PZ');
  await expect(page.locator('.join-history')).toContainText(en ? 'Draft deleted' : 'Bozza eliminata');
  await expect(page.locator('.join-entry a')).toHaveCount(0);
  expect(calls.filter(r => r.method === 'POST' && r.path.endsWith('/delivery_billings'))).toHaveLength(1);
  expect(calls.some(r => r.path.endsWith('/finalize') || r.path.endsWith('/send'))).toBe(false);
});

test('one draft after a lost commit response and a second deliberate confirmation', async ({ team, request, page }) => {
  const t = await registerTeam(team);
  await t.ready('FIRST');
  await team.browser(page, 'owner', 'en');
  await begin(page, 'RECOVER-01');
  await preview(page);
  const confirm = review(page).getByRole('checkbox');
  await confirm.check();
  let original: unknown;
  let invoice = '';
  await page.route('**/v1/delivery_billings', async route => {
    original = route.request().postDataJSON();
    const recorded = await route.fetch({ url: team.api + '/v1/delivery_billings', headers: { ...route.request().headers(), authorization: 'Bearer user:owner' } });
    expect(recorded.status()).toBe(201);
    invoice = (await recorded.json()).invoice;
    await route.abort('failed');
  }, { times: 1 });
  await submit(page).click();
  await expect(review(page).getByRole('alert')).toBeVisible();
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  const wait = page.waitForResponse(r => r.url().endsWith('/delivery_billings'));
  await submit(page).click();
  const recovered = await wait;
  expect(recovered.status()).toBe(200);
  expect(recovered.request().postDataJSON()).toEqual(original);
  await expect(page.locator('.join-entry a')).toHaveAttribute('href', '/fatture/' + invoice);
  const list = await request.get(team.api + '/v1/invoices', { headers: headers(t.company) });
  expect((await list.json()).data.map((r: { id: string }) => r.id)).toEqual([invoice]);
});

test('a concurrent reservation blocks stale confirmation and shows the winning record on refresh', async ({ team, page }) => {
  const t = await registerTeam(team);
  await t.ready('FIRST');
  await team.browser(page, 'owner', 'en');
  await begin(page, 'LOSER');
  const view = await preview(page);
  const fresh = {
    reference: 'WINNER', notes: view.notes.map((note: { id: string; version: number; state_sha256: string }) => ({
      id: note.id, version: note.version, state_sha256: note.state_sha256, lines: [{ line: 1, quantity: '10.00' }],
    })),
  };
  const winner = await t.post('/delivery_billings/preview', fresh);
  await t.post('/delivery_billings', {
    ...fresh, review_sha256: winner.review_sha256, expected_total: winner.document_total, documents_checked: true,
  });
  await review(page).getByRole('checkbox').check();
  const wait = page.waitForResponse(r => r.url().endsWith('/delivery_billings'));
  await submit(page).click();
  expect((await wait).status()).toBe(409);
  await expect(review(page).getByRole('alert')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Back to DDT').click();
  await expect(page.locator('.join-history')).toContainText('WINNER');
  await expect(page.locator('.ddt-lines')).toContainText('Available 0 PZ');
});

test('a production billing clerk can reserve a TD24 without the right to issue or send it', async ({ request, page }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    const flow = await registerLive(t, company, request);
    await flow.ready('FIRST');
    await t.join('billing', 'member', ['delivery_notes:write', 'customers:read', 'invoices:write']);
    const { enter, calls } = await t.connect(page, 'billing', 'en');
    await enter();
    await begin(page, 'STAFF-01', true, true);
    await preview(page);
    await review(page).getByRole('checkbox').check();
    await submit(page).click();
    await expect(page.locator('.join-entry a')).toHaveAttribute('href', /^\/reale\/fatture\/inv_/);
    expect(calls.filter(r => r.method === 'POST').map(r => r.path)).toEqual(['/v1/delivery_billings/preview', '/v1/delivery_billings']);
    expect(calls.filter(r => r.path.startsWith('/v1/delivery')).every(r => r.company === company && r.mode === 'live')).toBe(true);
    expect(calls.some(r => r.path.startsWith('/v1/company/profile'))).toBe(false);
  }, '--srl', '--active');
});

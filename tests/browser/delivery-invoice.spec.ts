import { expect, type Page } from '@playwright/test';
import type { Preview, Reservation } from '../../apps/web/src/features/invoices/delivery-billing-model';
import { nav, registerTeam, registerLive } from './support/deliveries';
import { accessible, inLanguage } from './support/language';
import { liveTeam } from './support/live-team';
import { fits, test, withLocalApi } from './support/teams';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const phone = { width: 360, height: 840 };

async function reserve(t: Awaited<ReturnType<typeof registerTeam>>) {
  const first = await t.ready('FIRST');
  const second = await t.ready('SECOND');
  const notes = [first, second].map(({ id, version, state_sha256 }) => ({
    id, version, state_sha256, lines: [{ line: 1, quantity: '4.00' }],
  }));
  const plan = { reference: 'DEC-001', notes };
  const proposal = await t.post('/delivery_billings/preview', plan) as unknown as Preview;
  const row = await t.post('/delivery_billings', { ...plan,
    expected_total: proposal.document_total, review_sha256: proposal.review_sha256, documents_checked: true,
  }) as unknown as Reservation;
  return { first, second, row, proposal };
}

async function fromRegister(page: Page) {
  await nav(page).click();
  await page.locator('.trade-list a').filter({ hasText: 'FIRST' }).click();
  await page.locator('.join-history a').click();
  await expect(page.locator('.delivery-origin')).toBeVisible();
}

test('link both DDTs, edit only payment and notes then number the reviewed test TD24', async ({ team, page }) => {
  test.setTimeout(75_000);
  const t = await registerTeam(team);
  const { first, second, row, proposal } = await reserve(t);
  const calls = await team.browser(page, 'owner', 'en');
  await page.setViewportSize(phone);
  await fromRegister(page);
  const origin = page.locator('.delivery-origin');
  await expect(page.locator('.delivery-reference')).toHaveCount(2);
  await expect(page.locator('.delivery-reference').last()).toContainText('Invoice lines 2');
  await expect(page.locator('[name=document]')).toBeDisabled();
  await expect(page.locator('[name=date]')).toHaveJSProperty('readOnly', true);
  await expect(page.locator('.editor-lines')).toHaveCount(0);
  await expect(page.locator('.delivery-locked')).toContainText('Cliente Esempio');
  expect(calls.some(r => r.path === '/v1/delivery_billings/' + row.id)).toBe(false);
  await button(page, 'Check linked dispatches').click();
  await expect(origin.getByRole('link')).toHaveCount(2);
  await expect(origin.getByRole('link').first()).toHaveAttribute('href', '/ddt/' + first.id);
  await expect(origin.getByRole('link').last()).toHaveAttribute('href', '/ddt/' + second.id);
  await fits(page);
  await accessible(page, 'reserved TD24 editor');
  await inLanguage(page, 'en', 'reserved TD24 editor');
  await page.locator('#payment-method').selectOption('MP01');
  await page.locator('#invoice-notes').fill('Alla consegna');
  await button(page, 'Go to the preview').click();
  await expect(page.locator('.invoice-document')).toContainText('Alla consegna');
  await expect(page.locator('.delivery-reference').last()).toBeVisible();
  await expect(page.locator('.invoice-document')).toContainText('14.64');
  await fits(page);
  await accessible(page, 'reserved TD24 preview');
  const patch = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().endsWith(row.invoice));
  await button(page, 'Finalize…').click();
  const response = await patch;
  expect(response.status(), await response.text()).toBe(200);
  const edited = await response.json();
  expect(edited).toMatchObject({ payment: { method: 'MP01' }, origin_deliveries: { id: row.id },
    references: proposal.document.references, date: proposal.date, totals: { document_total: '14.64' } });
  expect(edited.review_hash).not.toBe(proposal.draft_review_hash);
  const finalizing = page.waitForResponse(r => r.url().endsWith(row.invoice + '/finalize'));
  await button(page, 'Finalize without sending').click();
  const confirmed = await finalizing;
  expect(confirmed.status(), await confirmed.text()).toBe(200);
  expect(confirmed.request().postDataJSON()).toMatchObject({ expected_date: row.date, expected_total: '14.64',
    expected_review_hash: edited.review_hash, expected_number: expect.any(String) });
  await expect(page.locator('.delivery-reference')).toHaveCount(2);
  await button(page, 'Check linked dispatches').click();
  await origin.getByRole('link').last().click();
  await expect(page.locator('.ddt-lines')).toContainText('Available 6 PZ');
  expect(calls.filter(r => r.path.endsWith('/send'))).toHaveLength(0);
});

test('a crossed reservation never links another invoice, deletion explains and restores both residuals', async ({ page, team }) => {
  const t = await registerTeam(team);
  const { row } = await reserve(t);
  await team.browser(page, 'owner', 'it');
  await fromRegister(page);
  await page.route('**/v1/delivery_billings/' + row.id, route => route.fulfill({ json: { ...row, invoice: 'inv_' + '7'.repeat(26) } }));
  await button(page, 'Verifica DDT collegati').click();
  await expect(page.locator('.delivery-origin [role=alert]')).toBeVisible();
  await expect(page.locator('.delivery-origin a')).toHaveCount(0);
  await page.locator('.discard-invoice button').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('libera anche le quantità');
  const removed = page.waitForResponse(r => r.request().method() === 'DELETE' && r.url().endsWith(row.invoice));
  await dialog.getByRole('button', { name: 'Elimina la bozza', exact: true }).click();
  expect((await removed).status()).toBe(200);
  await expect(page).toHaveURL(/\/fatture$/);
  for (const reference of ['FIRST', 'SECOND']) {
    await nav(page).click();
    await page.locator('.trade-list a').filter({ hasText: reference }).click();
    await expect(page.locator('.ddt-lines')).toContainText('Disponibili 10 PZ');
    await expect(page.locator('.join-history')).toContainText('Bozza eliminata');
  }
});

test('two production confirmations on a stored TD24 require no warehouse access and stop at the isolated queue', async ({ request, page }) => {
  test.setTimeout(75_000);
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    const flow = await registerLive(t, company, request);
    const { row, proposal, first, second } = await reserve(flow);
    await t.join('signer', 'member', ['company:read', 'invoices:issue', 'invoices:send']);
    const { enter, calls } = await t.connect(page, 'signer', 'it');
    await page.setViewportSize(phone);
    await enter();
    await page.locator('.recent-invoices li a').first().click();
    await expect(page.locator('.delivery-reference')).toHaveCount(2);
    await expect(page.locator('.delivery-origin button')).toHaveCount(0);
    await expect(page.locator('.editor')).toHaveCount(0);
    await button(page, 'Finalizza…').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('TD24');
    await expect(dialog).toContainText(first.number!);
    await expect(dialog).toContainText(second.number!);
    await expect(dialog).toContainText('14,64');
    await fits(page);
    await inLanguage(page, 'it', 'deferred issuance');
    await accessible(page, 'deferred issuance');
    await dialog.getByRole('checkbox').check();
    await button(page, 'Assegna il numero').click();
    await button(page, 'Controlla e invia…').click();
    await expect(dialog).toContainText(first.number!);
    await expect(button(page, 'Invia allo SdI')).toBeDisabled();
    await dialog.getByRole('checkbox').check();
    const path = '/v1/invoices/' + row.invoice;
    const attempts = page.waitForResponse(response => new URL(response.url()).pathname === path + '/transmissions');
    await button(page, 'Invia allo SdI').click();
    await expect(dialog).toHaveCount(0);
    expect((await attempts).status()).toBe(200);
    const current = await (await request.get(api + path, { headers: t.headers('owner') })).json();
    expect(current).toMatchObject({ document_type: 'TD24', origin_deliveries: { id: row.id },
      references: proposal.document.references, status: 'submitting', sdi: { attempts: 1 } });
    const writes = calls.filter(r => r.method !== 'GET');
    expect(writes.map(r => r.path)).toEqual([path + '/finalize', path + '/send']);
    for (const r of writes) expect(r).toMatchObject({ mode: 'live', company, body: {
      expected_total: row.document_total, expected_review_hash: row.draft_review_hash,
      expected_number: current.number, expected_date: row.date,
    } });
    expect(calls.some(r => r.path.startsWith('/v1/delivery_'))).toBe(false);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--srl', '--active');
});

import { expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { archived, correction, xml } from '../../apps/api/test/support/archive-sample';
import { accessible, inLanguage } from './support/language';
import { fits, test } from './support/teams';

const file = (name: string, value: string) => ({ name, buffer: Buffer.from(value), mimeType: 'application/xml' });
const evidence = 'independent local reconciliation';
const digest = createHash('sha256').update(evidence).digest('hex');
async function history(page: Page) {
  await page.locator('.workspace-nav a[href="/fatture"]').click();
  await page.getByRole('button', { name: /^(Storico|History)$/ }).click();
  return page.getByRole('region', { name: /Fatture importate|Imported invoices/ });
}
async function panel(page: Page, linked = false) {
  const title = linked ? /Originale importato|Imported original/ : /Verifica per nota di credito|Review a credit note/;
  const summary = page.locator('summary').filter({ hasText: title });
  await summary.click();
  return summary.locator('..');
}

for (const locale of ['it', 'en'] as const) test(locale + ' reviews the original, an earlier credit and an independent file before a historical draft', async ({ team, page, request: http }) => {
  test.setTimeout(90_000);
  const en = locale === 'en';
  const { id } = await team.post('owner', '/companies', { display_name: 'Esempio SRL', sandbox_only: true, preset: 'srl' });
  const response = await http.get(team.api + '/v1/company/profile?mode=test', { headers: {
    authorization: 'Bearer user:owner', 'openfatture-company': id, 'openfatture-mode': 'test',
  } });
  const issuer = (await response.json()).profile.identity.vat_number;
  const credit = await team.post('owner', '/invoice_imports', archived(correction(), '18201', 'MC', issuer), id);
  const log = await team.browser(page, 'owner', locale);
  await page.setViewportSize({ width: 360, height: 800 });
  const archive = await history(page);
  await archive.getByRole('button', { name: /Importa da Aruba|Import from Aruba/ }).click();
  const upload = archive.locator('form');
  const input = archived(xml, '18200', 'RC', issuer);
  await upload.getByLabel(/Identificativo Aruba|Aruba record ID/).fill(input.reference);
  await upload.getByRole('combobox').last().selectOption('delivered');
  await upload.getByLabel(/Numero nel registro|Number in register/).fill('FV-12/2026');
  await upload.locator('input[type=date]').fill('2026-12-01');
  await upload.getByLabel(/Totale nel registro|Total in register/).fill(en ? '1878.80' : '1878,80');
  await upload.getByLabel(/Identificativo SdI|SdI identifier/).fill('18200');
  const original = file(input.file_name, Buffer.from(input.content_base64, 'base64').toString());
  await upload.locator('input[type=file]').first().setInputFiles(original);
  const store = upload.locator('button[type=submit]');
  await expect(store).toBeDisabled();
  const receipt = input.evidence[0]!;
  await upload.locator('input[type=file]').last().setInputFiles(
    file(receipt.file_name, Buffer.from(receipt.content_base64, 'base64').toString()));
  await upload.getByRole('checkbox').check();
  await fits(page);
  await store.click();
  await expect(archive).toContainText('FV-12/2026');
  const review = await panel(page);
  await expect(review).toContainText('CN-1');
  await review.locator('summary').filter({ hasText: 'CN-1' }).click();
  await expect(review).toContainText(credit.id);
  await expect(review).toContainText(en ? '1,440.00' : '1.440,00');
  const local = review.locator('[name=credit-evidence]');
  await local.setInputFiles(original);
  await expect(review.getByRole('alert')).toContainText(/indipendente|independent/);
  const approve = review.getByRole('button', { name: /Conferma riconciliazione|Confirm reconciliation/ });
  await expect(approve).toBeDisabled();
  await local.setInputFiles(file('register-private.xml', evidence));
  await expect(review).toContainText(digest);
  for (const box of await review.getByRole('checkbox').all()) await box.check();
  await fits(page);
  await accessible(page, 'prior credit');
  await inLanguage(page, locale, 'prior credit');
  const decision = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/credit_reviews'));
  await approve.click();
  const record = await decision;
  expect(record.postDataJSON()).toMatchObject({ evidence_sha256: digest, expected_prior_credits: [credit.id] });
  expect(record.postData()).not.toContain('register-private');
  expect(record.postData()).not.toContain(evidence);
  expect(record.postData()).not.toContain(Buffer.from(evidence).toString('base64'));
  await review.getByRole('button', { name: /Prepara nota di credito|Prepare a credit note/ }).click();
  await expect(review.locator('[name=vat_number]')).toHaveValue('73635221994');
  await expect(review.locator('[name=vat_number]')).toHaveAttribute('readonly', '');
  for (const [field, value] of Object.entries({ street: 'Via delle Rose', street_number: '6', postal_code: '20100', city: 'Milano', province: 'MI' })) {
    await review.locator(`[name="${field}"]`).fill(value);
  }
  await review.locator('[type=radio][value=recipient_code]').check();
  await review.locator('[name=recipient_code]').fill('RC00000');
  await fits(page);
  await review.locator('form button[type=submit]').click();
  const amount = review.getByLabel(/Imponibile al 22%|Net amount at 22%/);
  await review.locator('[name=credit-description]').fill('Rettifica');
  await amount.fill(en ? '1440.01' : '1440,01');
  const confirm = review.locator('form').getByRole('checkbox');
  await confirm.check();
  const create = review.getByRole('button', { name: /Crea bozza della nota|Create credit draft/ });
  await expect(create).toBeDisabled();
  await amount.fill(en ? '20.00' : '20,00');
  await expect(confirm).not.toBeChecked();
  await expect(review.locator('form')).toContainText(en ? '24.40' : '24,40');
  await confirm.check();
  await fits(page);
  await accessible(page, 'credit draft');
  if (en) await page.route('**/v1/invoice_imports/*/credit_note', async route => {
    const reply = await route.fetch({ headers: { ...route.request().headers(), authorization: 'Bearer user:owner' },
      url: team.api + new URL(route.request().url()).pathname });
    expect(reply.status()).toBe(201);
    await route.abort('failed');
  }, { times: 1 });
  const posting = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/credit_note'));
  await create.click();
  const request = await posting;
  expect(request.headers()['idempotency-key']).toMatch(/^[a-f0-9]{64}$/);
  expect(request.postDataJSON()).toMatchObject({ expected_total: '24.40', buyer_and_reason_checked: true });
  await expect(review).toContainText(/Nessun importo riservato|No amount reserved/);
  if (en) await expect(review).toContainText('Check the latest decisions');
  else await expect(review).toContainText('Apri la bozza della nota');
  const link = review.locator('a').filter({ hasText: 'inv_' });
  await expect(link).toHaveCount(1);
  await link.click();
  const origin = await panel(page, true);
  await expect(origin).toContainText('FV-12/2026');
  await expect(origin.locator('[name=credit-evidence]')).toHaveCount(0);
  await fits(page);
  expect(log.filter(entry => entry.method === 'POST' && !/invoice_imports/.test(entry.path) && entry.path !== '/v1/invoices/preview')).toEqual([]);
  if (!en) {
    await page.getByRole('button', { name: 'Vai all’anteprima' }).click();
    await page.getByRole('button', { name: 'Finalizza…' }).click();
    const finalize = page.waitForResponse(r => r.url().endsWith('/finalize'));
    await page.getByRole('button', { name: 'Finalizza senza inviare' }).click();
    expect((await finalize).status()).toBe(200);
    await expect(page.getByRole('heading', { name: /TD04 · Nota di credito ·/ })).toBeVisible();
    const after = await panel(page, true);
    await expect(after).toContainText('1.420,00');
  } else {
    await history(page);
    const latest = await panel(page);
    await latest.locator('summary').filter({ hasText: 'Withdraw review' }).click();
    await latest.getByRole('checkbox').check();
    await latest.getByRole('button', { name: 'Withdraw review' }).click();
    await expect(latest.locator('[name=credit-evidence]')).toBeVisible();
    await latest.locator('summary').filter({ hasText: 'All decisions' }).click();
    await expect(latest.locator('summary').filter({ hasText: 'Reconciliation confirmed' })).toHaveCount(1);
    await expect(latest.getByRole('button', { name: 'Prepare a credit note' })).toHaveCount(0);
    await fits(page);
  }
  expect(log.some(row => /\/(send|customers|vies)$/.test(row.path) && row.method !== 'GET')).toBe(false);
  await page.unrouteAll({ behavior: 'wait' });
});

test('an accountant can inspect blocked and eligible imports without an approval, upload or draft control', async ({ team, page, request }) => {
  const { id } = await team.post('owner', '/companies', { display_name: 'Esempio SRL', sandbox_only: true, preset: 'srl' });
  await team.join('books', 'accountant', undefined, id, 'owner');
  const profile = await request.get(team.api + '/v1/company/profile?mode=test', { headers: {
    authorization: 'Bearer user:owner', 'openfatture-company': id, 'openfatture-mode': 'test',
  } });
  const issuer = (await profile.json()).profile.identity.vat_number;
  const source = archived(xml, '18200', 'RC', issuer);
  await team.post('owner', '/invoice_imports', source, id);
  const log = await team.browser(page, 'books', 'en');
  const archive = await history(page);
  const view = await panel(page);
  await expect(view).toContainText('The owner must review the register');
  await view.locator('summary').filter({ hasText: 'FV-12/2026' }).click();
  await expect(view).toContainText(source.sha256);
  await expect(archive.locator('form')).toHaveCount(0);
  await expect(view.locator('input')).toHaveCount(0);
  await expect(view.getByRole('button', { name: 'Prepare a credit note' })).toHaveCount(0);
  const prior = archived(correction(), '18201', 'MC', issuer);
  await team.post('owner', '/invoice_imports', { ...prior, evidence: [] }, id);
  await view.getByRole('button').click();
  await expect(view.getByRole('alert')).toBeVisible();
  expect(log.some(row => row.method !== 'GET')).toBe(false);
  await page.unrouteAll({ behavior: 'wait' });
});

import { expect } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { fits, test } from './support/teams';

for (const locale of ['it', 'en'] as const) test(locale + ' books a supplier payment, holds, reverses and shows a read-only history', async ({ team, page, context }) => {
  const en = locale === 'en';
  const log = await team.browser(page, 'anna', locale);
  const nav = '.workspace-nav a[href="/scadenziario"]';
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.locator('.workspace-nav a[href="/ricevute"]').click();
  await button(en ? 'Try a sample invoice' : 'Prova una fattura di esempio').click();
  const panel = page.getByRole('region', { name: en ? 'Purchase review' : 'Controllo acquisto' });
  await panel.getByRole('checkbox').check();
  await button(en ? 'Approve purchase' : 'Approva acquisto').click();
  await expect(panel).toContainText('pur_');
  await page.locator(nav).click();
  const suppliers = en ? 'Supplier payments' : 'Pagamenti ai fornitori';
  const details = en ? 'Review' : 'Dettagli';
  await button(suppliers).click();
  await button(details).click();
  const detail = page.locator('.cash-panel');
  await expect(detail).toContainText('122');
  const record = en ? 'Record payment' : 'Registra pagamento';
  await button(record).click();
  const amount = detail.getByLabel(en ? 'Amount in euros' : 'Importo in euro');
  const save = button(en ? 'Confirm entry' : 'Conferma registrazione');
  await amount.fill('123');
  await expect(save).toBeDisabled();
  await amount.fill(en ? '40.50' : '40,50');
  await detail.getByLabel(en ? 'Unique reference' : 'Riferimento univoco').fill('wire.123');
  await page.setViewportSize({ width: 360, height: 800 });
  await fits(page);
  await inLanguage(page, locale, 'payment form');
  await accessible(page, 'payment form');
  await detail.getByRole('checkbox').check();
  await save.click();
  await expect(detail).toContainText('wire.123');
  await expect(detail).toContainText(en ? '81.50' : '81,50');
  await button(en ? 'Pause collection' : 'Sospendi').click();
  await detail.getByRole('combobox').selectOption('dispute');
  await button(en ? 'Pause collection' : 'Sospendi').click();
  await expect(detail).toContainText(en ? 'Dispute' : 'Contestazione');
  await expect(button(record)).toHaveCount(0);
  await button(en ? 'Reverse' : 'Storna').click();
  await detail.getByRole('combobox').selectOption('duplicate');
  await detail.getByRole('checkbox').check();
  await save.click();
  await expect(detail).toContainText(en ? 'Reversed' : 'Stornato');
  await expect(detail).toContainText(en ? 'Duplicate' : 'Registrazione doppia');
  await expect(button(en ? 'Reverse' : 'Storna')).toHaveCount(0);
  const resume = button(en ? 'Resume' : 'Riprendi');
  await resume.click();
  await expect(detail.getByRole('button', { name: en ? 'Cancel' : 'Annulla' })).toBeVisible();
  await resume.click();
  await expect(button(record)).toBeVisible();
  await expect(detail).toContainText(en ? '122.00' : '122,00');
  await fits(page);
  await accessible(page, 'payment history');
  const changes = log.filter(req => req.method === 'POST' && /payments|holds/.test(req.path));
  expect(changes).toHaveLength(4);
  expect(changes.every(req => req.mode === 'test' && req.company === team.company)).toBe(true);
  await team.join('books', 'accountant');
  const books = await context.newPage();
  const reads = await team.browser(books, 'books', locale);
  await books.locator(nav).click();
  await books.getByRole('button', { name: suppliers }).click();
  await books.getByRole('button', { name: details, exact: true }).click();
  await expect(books.locator('.cash-panel')).toContainText('wire.123');
  await expect(books.locator('.cash-panel button')).toHaveCount(0);
  expect(reads.filter(r => r.method !== 'GET')).toHaveLength(0);
  await books.close();
});

test('a lost response reuses the saved reference and balance token once, then a stale form cannot overwrite another posting', async ({ team, page }) => {
  const post = (path: string, body: unknown) => team.post('anna', path, body, team.company);
  const file = await post('/test_helpers/received_invoices', { sdi_id: '18200', sample: 'domestic', file_name: 'example.xml' });
  const result = await post('/received_invoices/' + file.id + '/reviews', {
    action: 'approve', version: 0, sha256: file.sha256, body_index: 1, expected_amount: '122.00',
  });
  const id = result.purchase;
  expect(id).toMatch(/^pur_/);
  const log = await team.browser(page, 'anna', 'en');
  await page.locator('.workspace-nav a[href="/scadenziario"]').click();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Supplier payments').click();
  await button('Review').click();
  const detail = page.locator('.cash-panel');
  const prepare = async () => {
    await button('Record payment').click();
    await detail.getByLabel('Amount in euros').fill('40.50');
    await detail.getByRole('checkbox').check();
    return detail.getByLabel('Unique reference').inputValue();
  };
  const path = '/v1/purchases/' + id + '/payments';
  const reference = await prepare();
  let first = '';
  await page.route('**' + path, async route => {
    const current = route.request();
    first = current.postData()!;
    const response = await route.fetch({
      url: team.api + path, headers: { ...current.headers(), authorization: 'Bearer user:anna' },
    });
    expect(response.status()).toBe(201);
    await route.abort('failed');
  }, { times: 1 });
  const submit = button('Confirm entry');
  await submit.click();
  await expect(detail.getByRole('alert')).toBeVisible();
  expect(JSON.parse(first).reference).toEqual(reference);
  const second = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith(path));
  await submit.click();
  expect((await second).postData()).toEqual(first);
  await expect(detail).toContainText('81.50');
  await expect(detail.getByText(reference)).toHaveCount(1);
  expect(log.filter(entry => entry.method === 'POST' && entry.path === path).map(row => row.status)).toEqual([200]);
  await prepare();
  // Post a competing payment after the page opened, preserving the initial form.
  await page.route('**' + path, async route => {
    const body = route.request().postDataJSON();
    await post(path.slice(3), { ...body, amount: '10.00', reference: 'cash-other' });
    await route.fallback();
  }, { times: 1 });
  await submit.click();
  await expect(detail.getByRole('alert')).toContainText('Refresh');
  await expect(detail).toContainText('71.50');
  await expect(detail).toContainText('cash-other');
  await expect(submit).toHaveCount(0);
  expect(log.filter(entry => entry.method === 'POST' && entry.path === path).map(row => row.status)).toEqual([200, 409]);
});

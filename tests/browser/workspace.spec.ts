import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';

const origin = 'http://localhost:' + (process.env.E2E_PILOT_PORT || Number(process.env.E2E_WEB_PORT || 5173) + 1);
const auth = { Authorization: 'Bearer demo', 'OpenFatture-Version': '2026-12-01' };

async function setup(request: APIRequestContext, name: string) {
  const created = await request.post(origin + '/v1/companies', {
    headers: { ...auth, 'Idempotency-Key': randomUUID() },
    data: { display_name: name, sandbox_only: true, preset: 'forfettario_professional' },
  });
  expect(created.status(), await created.text()).toBe(201);
  const company = (await created.json()).id as string;
  const headers = { ...auth, 'OpenFatture-Company': company, 'OpenFatture-Mode': 'test' };
  const create = async (path: string, data?: unknown) => {
    const response = await request.post(origin + '/v1/' + path, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const customer = (number: number) => create('customers', {
    type: 'it_business', name: 'Cliente ' + String(number).padStart(2, '0'), vat_number: '73251871999',
    address: { street: 'Via Esempio', postal_code: '20100', city: 'Milano', province: 'MI' },
    delivery: { recipient_code: 'RC00000' },
  });
  const draft = (id: string, number: number) => create('invoices', {
    customer: id, lines: [{ description: 'Consulenza ' + number, unit_price: '200.00' }],
    payment: { method: 'MP01' }, notes: ['Nota riservata ' + number], client_reference_id: 'ticket-' + number,
  });
  return { company, headers, create, customer, draft };
}

async function start(page: Page, company: string) {
  await page.goto(origin);
  await expect(page.getByRole('heading', { name: 'Accetta i testi legali' }).or(page.locator('.company-heading'))).toBeVisible();
  if (await page.locator('.consent-update').count()) {
    for (const box of await page.getByRole('checkbox').all()) await box.check();
    await page.getByRole('button', { name: 'Conferma e continua' }).click();
  }
  await expect(page.locator('.company-heading')).toBeVisible();
  if (await page.locator('#company-switcher').count()) {
    await page.locator('#company-switcher').selectOption(company);
    await expect(page.locator('#company-switcher')).toHaveValue(company);
  }
  await expect(page.locator('.year-summary')).toBeVisible();
}

function navigation(page: Page) {
  return (path: string) => page.locator('.workspace-nav a[href="' + path + '"]').click();
}

const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

test('company history, cursor pages, filters and customer changes stay scoped to the selected workspace', async ({ request, page }) => {
  test.setTimeout(120_000);
  const empty = await setup(request, 'Studio Piccolo');
  const studio = await setup(request, 'Studio Grande');
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  // One more than a page. Also covers duplicate-VAT warnings and the shorter, embedded page in the editor.
  for (let n = 1; n <= 26; n++) {
    const customer = await studio.customer(n);
    await studio.draft(customer.id, n);
  }
  const go = navigation(page);
  const next = page.locator('.list-pages').getByRole('button', { name: 'Avanti' });
  const prev = page.locator('.list-pages').getByRole('button', { name: 'Indietro' });
  await page.setViewportSize({ width: 320, height: 900 });
  await start(page, empty.company);
  await expect(page.locator('.checklist')).toBeVisible();
  await page.locator('#company-switcher').selectOption(studio.company);
  await expect(page.locator('.year-summary dd').nth(2)).toHaveText('26');
  await expect(page.locator('.recent-invoices li')).toHaveCount(3);
  await fits(page);
  await accessible(page, 'workspace at 320px');
  await go('/fatture');
  await expect(page.locator('.invoice-row')).toHaveCount(25);
  await next.click();
  await expect(page.locator('.invoice-row')).toHaveCount(1);
  await prev.click();
  await expect(page.locator('.invoice-row')).toHaveCount(25);
  await page.locator('#invoice-status').selectOption('delivered');
  await expect(page.getByText('Nessuna fattura corrisponde ai filtri.')).toBeVisible();
  await page.getByLabel('Dal', { exact: true }).fill('2026-06-02');
  await page.getByLabel('Al', { exact: true }).fill('2026-06-01');
  await expect(page.getByText('La data finale precede quella iniziale.')).toBeVisible();
  await page.getByRole('button', { name: 'Azzera filtri' }).click();
  await expect(page.locator('.invoice-row')).toHaveCount(25);
  await fits(page);
  await accessible(page, 'filtered list');
  await page.locator('.invoice-row').first().click();
  await expect(page.getByLabel('Descrizione')).toHaveValue(/Consulenza/);
  await page.reload();
  await expect(page.locator('.current-company')).toHaveText('Studio Grande');
  await expect(page.getByLabel('Descrizione')).toHaveValue(/Consulenza/);
  await fits(page);
  await go('/clienti');
  await next.click();
  await expect(page.locator('.list-pages')).toContainText('Pagina 2');
  await expect(page.getByRole('button', { name: 'Modifica Cliente 26' })).toBeVisible();
  await page.getByRole('searchbox').fill('Cliente 09');
  await expect(page.locator('.list-pages')).toHaveCount(0);
  await page.getByRole('button', { name: 'Modifica Cliente 09' }).click();
  await page.getByLabel('Nome o ragione sociale').fill('Cliente 09 aggiornato');
  page.once('dialog', dialog => dialog.dismiss());
  await go('/');
  await expect(page.getByLabel('Nome o ragione sociale')).toHaveValue('Cliente 09 aggiornato');
  await page.getByRole('button', { name: 'Salva le modifiche' }).click();
  await expect(page.getByText(/Cliente «Cliente 09 aggiornato» salvato/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Modifica Cliente 09 aggiornato' })).toBeVisible();
  await page.locator('header .wordmark').click();
  await expect(page.locator('#company-switcher')).toHaveValue(studio.company);
  await page.locator('#company-switcher').selectOption(empty.company);
  await expect(page.locator('.checklist')).toBeVisible();
  await page.goBack();
  await expect(page.locator('.current-company')).toHaveText('Studio Grande');
  await expect(page.getByRole('button', { name: 'Modifica Cliente 09 aggiornato' })).toBeVisible();
  await go('/fatture');
  await page.getByRole('link', { name: 'Nuova fattura' }).click();
  await expect(page.locator('.customer-results li')).toHaveCount(8);
  await next.click();
  await page.locator('.customer-results').getByRole('button', { name: /Cliente 09 aggiornato/ }).click();
  await expect(page.locator('.chosen-customer')).toContainText('Cliente 09 aggiornato');
  await inLanguage(page, 'it', 'paged customer selection');
  await fits(page);
  expect(errors).toEqual([]);
});

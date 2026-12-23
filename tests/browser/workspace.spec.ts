import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { origin, pilot } from './support/pilot';
import { accessible, inLanguage } from './support/language';

const auth = { Authorization: 'Bearer demo', 'OpenFatture-Version': '2026-12-01' };

const test = pilot.extend<{ setup: (name: string) => ReturnType<typeof setupCompany> }>({
  setup: async ({ request, api }, use) => use(name => setupCompany(request, api, name)),
});

async function setupCompany(request: APIRequestContext, api: string, name: string) {
  const created = await request.post(api + '/v1/companies', {
    headers: { ...auth, 'Idempotency-Key': randomUUID() },
    data: { display_name: name, sandbox_only: true, preset: 'forfettario_professional' },
  });
  expect(created.status(), await created.text()).toBe(201);
  const company = (await created.json()).id as string;
  const headers = { ...auth, 'OpenFatture-Company': company, 'OpenFatture-Mode': 'test' };
  const create = async (path: string, data?: unknown) => {
    const response = await request.post(api + '/v1/' + path, { headers, data });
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
  return { api, company, headers, create, customer, draft };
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

test('company history, cursor pages, filters and customer changes stay scoped to the selected workspace', async ({ setup, page }) => {
  test.setTimeout(120_000);
  const empty = await setup('Studio Piccolo');
  const studio = await setup('Studio Grande');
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
  await page.screenshot({ path: 'test-results/rf19-home-mobile.png', fullPage: true });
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

test('a template starts fresh, draft deletion is confirmed and only the highest unsent invoice releases its number', async ({ setup, page }) => {
  test.setTimeout(120_000);
  const studio = await setup('Studio Modelli');
  const customer = await studio.customer(1);
  const a = await studio.draft(customer.id, 1);
  const b = await studio.draft(customer.id, 2);
  const first = await studio.create('invoices/' + a.id + '/finalize', {});
  const second = await studio.create('invoices/' + b.id + '/finalize', {});
  const open = async (id: string) => {
    await navigation(page)('/fatture');
    await page.locator('.invoice-row[href="/fatture/' + id + '"]').click();
    await expect(page.locator('.status-summary')).toBeVisible();
  };
  const button = (name: string) => page.getByRole('main').getByRole('button', { name, exact: true });
  const click = (name: string) => button(name).click();
  const confirm = (name: string) => page.getByRole('dialog').getByRole('button', { name, exact: true }).click({ timeout: 10_000 });
  const remove = 'Elimina la bozza';
  const release = 'Annulla la fattura';
  await start(page, studio.company);
  await page.screenshot({ path: 'test-results/rf19-home.png', fullPage: true });
  await open(first.id);
  await expect(page.locator('.payment-details')).toContainText('Contanti');
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.print-note')).toContainText('senza valore fiscale');
  await expect(page.locator('.print-note')).toBeVisible();
  await expect(page.locator('.document-totals')).toBeVisible();
  await expect(page.locator('.send-panel')).toBeHidden();
  await expect(page.locator('.api-snippet:visible')).toHaveCount(0);
  await page.emulateMedia({ media: 'screen' });
  await click(release);
  await confirm(release);
  await expect(page.getByRole('alert')).toContainText('numero successivo');
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'Usa come modello' }).click();
  await expect(page.getByText(/Nuova bozza da salvare/)).toBeVisible();
  await expect(page.locator('.chosen-customer')).toContainText('Cliente 01');
  await expect(page.getByLabel('Descrizione')).toHaveValue('Consulenza 1');
  await expect(page.locator('#invoice-notes')).toHaveValue('');
  await expect(page.locator('#payment-method')).toHaveValue('MP05');
  await expect(page.locator('.editor-line')).toHaveCount(1);
  const saving = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/v1/invoices'));
  await click('Salva la bozza');
  const input = (await saving).postDataJSON();
  expect(input).toMatchObject({ customer: customer.id, lines: [{ description: 'Consulenza 1', unit_price: '200.00' }] });
  for (const key of ['client_reference_id', 'notes', 'date', 'number', 'metadata']) expect(input).not.toHaveProperty(key);
  await expect(page).toHaveURL(/\/fatture\/inv_/);
  const copied = page.url().split('/').pop();
  expect(copied).not.toBe(first.id);
  await click(remove);
  await confirm('Annulla');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button(remove)).toBeVisible();
  await click(remove);
  const [deletion] = await Promise.all([
    page.waitForRequest(r => r.method() === 'DELETE', { timeout: 15_000 }), confirm(remove),
  ]);
  expect(await deletion.headerValue('if-match')).toBe('"1"');
  await expect(page).toHaveURL(/\/fatture$/);
  await expect(page.locator('.invoice-row')).toHaveCount(2);
  await open(second.id);
  await click('Riapri per modificare');
  await expect(button(remove)).toHaveCount(0);
  await click(release);
  await accessible(page, 'release number confirmation');
  await confirm(release);
  await expect(page.locator('.status-summary')).toContainText('Annullata');
  await expect(page.locator('.timeline, .send-panel, .download, .discard-invoice')).toHaveCount(0);
  const replacement = await studio.draft(customer.id, 3);
  const numbered = await studio.create('invoices/' + replacement.id + '/finalize', {});
  expect(numbered.number).toBe(second.number);
  await open(numbered.id);
  await click('Invia la prova');
  await expect(page.locator('.status-summary')).toContainText('Consegna simulata', { timeout: 30_000 });
  await expect(button(release)).toHaveCount(0);
});

test('the RF19 catalogue shares descriptions and prices, while the draft keeps a separate copy', async ({ setup, page }) => {
  test.setTimeout(60_000);
  const studio = await setup('Studio Listino');
  await studio.customer(5);
  await page.setViewportSize({ width: 360, height: 900 });
  await start(page, studio.company);
  await navigation(page)('/fatture');
  await page.getByRole('link', { name: 'Nuova fattura' }).click();
  await page.locator('.customer-results button').first().click();
  await page.getByLabel('Descrizione').fill('Assistenza mensile');
  const prices = page.locator('.editor-form').getByLabel('Prezzo unitario (euro)');
  await prices.fill('75,00');
  const saved = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/v1/products'));
  await page.getByRole('button', { name: /Salva nel listino/ }).click();
  expect((await saved).postDataJSON()).toEqual({ name: 'Assistenza mensile', unit_price: '75.00' });
  await expect(page.getByRole('button', { name: /Salvata nel listino/ })).toBeDisabled();
  const open = page.getByRole('button', { name: 'Dal listino' });
  const dialog = page.getByRole('dialog');
  const edit = dialog.getByRole('button', { name: /Modifica la voce/ });
  await open.click();
  await expect(edit).toBeVisible();
  await accessible(page, 'catalogue');
  await fits(page);
  await edit.click();
  await dialog.getByLabel('Prezzo unitario (euro)').fill('80,50');
  await dialog.getByRole('button', { name: 'Salva le modifiche' }).click();
  await expect(dialog).toContainText('80,50');
  await dialog.getByRole('button', { name: /Inserisci/ }).click();
  await expect(prices).toHaveCount(2);
  await expect(prices.first()).toHaveValue('75,00');
  await expect(prices.last()).toHaveValue('80,50');
  await expect(page.getByLabel('Descrizione').last()).toBeFocused();
  await open.click();
  await edit.click();
  const remove = dialog.getByRole('button', { name: 'Elimina la voce' });
  await remove.click();
  await expect(dialog).toContainText(/Eliminare «Assistenza mensile»/);
  await remove.click();
  await expect(dialog).toContainText('Il listino è vuoto.');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Salva la bozza' }).click();
  await expect(page).toHaveURL(/\/fatture\/inv_/);
  await page.reload();
  await expect(prices).toHaveCount(2);
  await expect(prices.first()).toHaveValue('75,00');
  await expect(prices.last()).toHaveValue('80,50');
  await fits(page);
});

test('calculate an RF19 price from an agreed total, handle the stamp gap and apply only on confirmation', async ({ setup, page }) => {
  test.setTimeout(60_000);
  const studio = await setup('Studio Totale');
  const customer = await studio.customer(2);
  await page.setViewportSize({ width: 320, height: 900 });
  await start(page, studio.company);
  await navigation(page)('/fatture');
  await page.getByRole('link', { name: 'Nuova fattura' }).click();
  const open = page.getByRole('button', { name: 'Calcola dal totale' });
  await expect(open).toHaveCount(0);
  await page.locator('.customer-results button').first().click();
  await page.getByLabel('Descrizione').fill('Assistenza');
  const price = page.getByLabel('Prezzo unitario (euro)');
  const writes: string[] = [];
  const targets: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'POST') return;
    if (request.url().endsWith('/v1/invoices')) writes.push(request.url());
    if (request.url().endsWith('/v1/invoices/preview') && request.postDataJSON().target_total) {
      targets.push(request.postDataJSON().target_total);
    }
  });
  const dialog = page.getByRole('dialog');
  const field = dialog.getByLabel('Totale del documento (euro)');
  const solve = dialog.getByRole('button', { name: 'Calcola il prezzo' });
  const apply = dialog.getByRole('button', { name: 'Usa questo prezzo' });
  await open.click();
  await field.fill('12,345');
  await solve.click();
  await expect(dialog).toContainText('al massimo due decimali');
  await field.fill('0');
  await solve.click();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await field.fill('78,00');
  await field.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Nessun prezzo unitario');
  await expect(dialog.getByRole('alert')).toContainText('77.47');
  await expect(apply).toHaveCount(0);
  await field.fill('1.562,00');
  await solve.click();
  await expect(dialog.locator('dd').first()).toHaveText('1.500,00');
  await expect(dialog.locator('dd').last()).toContainText('1.562,00');
  await fits(page);
  await accessible(page, 'reverse calculator at 320px');
  await page.screenshot({ path: 'test-results/rf19-calculator.png' });
  await dialog.getByRole('button', { name: 'Annulla' }).click();
  await expect(price).toHaveValue('');
  await expect(open).toBeFocused();
  await page.getByLabel('Quantità').fill('2');
  await open.click();
  await field.fill('1562');
  await solve.click();
  await expect(dialog.locator('dd').first()).toHaveText('750,00');
  await field.fill('1042');
  await expect(apply).toHaveCount(0);
  await solve.click();
  await apply.click();
  await expect(price).toHaveValue('500,00');
  expect(targets).toEqual(['78.00', '1562.00', '1562.00', '1042.00']);
  expect(writes).toEqual([]);
  const saving = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/v1/invoices'));
  await page.getByRole('button', { name: 'Salva la bozza' }).click();
  const body = (await saving).postDataJSON();
  expect(body).toMatchObject({ customer: customer.id, lines: [{ unit_price: '500.00', quantity: '2.00' }] });
  expect(body).not.toHaveProperty('target_total');
  await expect(page).toHaveURL(/\/fatture\/inv_/);
  await expect(page.locator('.document-totals dd').last()).toContainText('1.042,00');
  await page.locator('.editor-lines > .line-actions button').first().click();
  await expect(open).toHaveCount(0);
});

test('a lost draft response and a manual retry return one new draft with the same key', async ({ setup, page, request }) => {
  test.setTimeout(60_000);
  const studio = await setup('Studio Ripresa Bozza');
  const customer = await studio.customer(7);
  const original = await studio.draft(customer.id, 7);
  await studio.create('invoices/' + original.id + '/finalize', {});
  await start(page, studio.company);
  await navigation(page)('/fatture');
  await page.locator('.invoice-row').first().click();
  await page.getByRole('link', { name: 'Usa come modello' }).click();
  await expect(page.getByText(/Nuova bozza da salvare/)).toBeVisible();
  const results: { key: string; id: string; replay?: string }[] = [];
  await page.route(origin + '/v1/invoices', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const response = await route.fetch({ url: studio.api + '/v1/invoices' });
    expect(response.status()).toBe(201);
    results.push({ key: route.request().headers()['idempotency-key'], id: (await response.json()).id,
      replay: response.headers()['idempotent-replayed'] });
    if (results.length === 1) return route.abort('connectionreset');
    await route.fulfill({ response });
  });
  const save = page.getByRole('button', { name: 'Salva la bozza', exact: true });
  await save.click();
  await expect(page.getByText(/Puoi riprovare a salvare da questa pagina/)).toBeVisible();
  expect(results).toHaveLength(1);
  expect(results[0].key).toMatch(/^[a-f0-9-]{36}$/);
  await save.click();
  await expect(page).toHaveURL(origin + '/fatture/' + results[0].id);
  expect(results).toEqual([results[0], { ...results[0], replay: 'true' }]);
  const list = await request.get(studio.api + '/v1/invoices', { headers: studio.headers });
  expect((await list.json()).data.map((item: { id: string }) => item.id).sort()).toEqual([original.id, results[0].id].sort());
});

test('a disconnect after the server commits a send triggers a read and no second send', async ({ setup, page }) => {
  test.setTimeout(60_000);
  const studio = await setup('Studio Ripresa');
  const customer = await studio.customer(8);
  const draft = await studio.draft(customer.id, 8);
  await studio.create('invoices/' + draft.id + '/finalize', {});
  await start(page, studio.company);
  await navigation(page)('/fatture');
  await page.locator('.invoice-row').first().click();
  const path = '/v1/invoices/' + draft.id;
  const sends: number[] = [];
  await page.route(origin + path + '/send', async route => {
    const response = await route.fetch({ url: studio.api + path + '/send' });
    expect(route.request().headers()['idempotency-key']).toContain(draft.id);
    sends.push(response.status());
    // Drop only the acknowledgement. The real provider worker completes the accepted job.
    await route.abort('connectionreset');
  });
  const read = page.waitForRequest(request => request.method() === 'GET' && request.url() === origin + path);
  await page.getByRole('button', { name: 'Invia la prova' }).click();
  await read;
  await expect(page.locator('.status-summary')).toContainText('Consegna simulata', { timeout: 30_000 });
  await expect(page.locator('.attempts')).toContainText('Tentativo 1 di 1');
  expect(sends).toEqual([200]);
});

test('a delayed send can be resumed and answered with an MC receipt on the original attempt', async ({ setup, page, request }) => {
  test.setTimeout(60_000);
  const studio = await setup('Studio Ricevute');
  const customer = await studio.customer(7);
  const draft = await studio.draft(customer.id, 7);
  await studio.create('invoices/' + draft.id + '/finalize', {});
  await page.setViewportSize({ width: 320, height: 900 });
  await start(page, studio.company);
  await navigation(page)('/fatture');
  await page.locator('.invoice-row').first().click();
  const path = '/v1/invoices/' + draft.id;
  const posts: string[] = [];
  page.on('request', req => { if (req.method() === 'POST') posts.push(new URL(req.url()).pathname); });
  await page.getByRole('radio', { name: 'Risposta differita' }).check();
  const sending = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith(path + '/send'));
  await page.getByRole('button', { name: 'Invia la prova' }).click();
  expect((await sending).postDataJSON()).toEqual({ test_scenario: { outcome: 'RC', delay: 'PT2H' } });
  const simulate = page.getByRole('button', { name: 'Simula la notifica' });
  await expect(simulate).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(simulate).toBeVisible();
  await page.getByRole('radio', { name: 'Mancata consegna' }).check();
  await fits(page);
  await accessible(page, 'choose simulated receipt');
  await page.screenshot({ path: 'test-results/rf19-receipt.png', fullPage: true });
  const notify = '/v1/test_helpers/invoices/' + draft.id + '/sdi_notifications';
  const notification = page.waitForResponse(res => res.url().endsWith(notify));
  await simulate.click();
  const response = await notification;
  expect(response.status()).toBe(202);
  expect(response.request().postDataJSON()).toEqual({ type: 'MC' });
  await expect(page.locator('.status-summary')).toContainText('Mancata consegna simulata', { timeout: 15_000 });
  await expect(simulate).toHaveCount(0);
  await expect(page.locator('.attempts')).toContainText('Tentativo 1 di 1');
  expect(posts).toEqual([path + '/send', notify]);
  const history = await request.get(studio.api + path + '/transmissions', { headers: studio.headers });
  expect((await history.json()).data).toMatchObject([{ number: 1, state: 'not_delivered', notifications: [{ type: 'MC' }] }]);
});

test('an unfinished price is protected even before any other invoice field changes', async ({ setup, page }) => {
  const studio = await setup('Studio Importi');
  await start(page, studio.company);
  await navigation(page)('/fatture');
  await page.getByRole('link', { name: 'Nuova fattura' }).click();
  const price = page.getByLabel('Prezzo unitario (euro)');
  await price.fill('1,,5');
  const messages: string[] = [];
  page.once('dialog', async dialog => { messages.push(dialog.message()); await dialog.dismiss(); });
  await navigation(page)('/clienti');
  expect(messages).toEqual(['Vuoi uscire e perdere le modifiche non salvate?']);
  await expect(price).toHaveValue('1,,5');
  await price.clear();
  await navigation(page)('/clienti');
  await expect(page).toHaveURL(/\/clienti$/);
});

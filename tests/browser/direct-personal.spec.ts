import { test, expect, type Page } from '@playwright/test';
import { accessible, chooseLanguage, inLanguage } from './support/language';
import { personalPage } from './support/personal';
import { seedInvoice, type InvoicesApi } from './support/invoices-api';

const vat = '01234567897';
const critical = (store: InvoicesApi) => store.requests.filter(r => /\/(?:finalize|send)$/.test(r.path));

async function open(page: Page, seed?: (store: InvoicesApi) => void, en = false) {
  if (en) await chooseLanguage(page, 'en');
  const data = await personalPage(page);
  const { owner, company, live } = data;
  seed?.(live);
  owner.live_status = company.live_status = 'active';
  company.live_adapter = 'sdi-direct';
  company.vat_verification.state = 'verified';
  await page.goto('/');
  await page.getByRole('link', { name: en ? 'Switch to live mode' : 'Passa alla modalità reale' }).click();
  // The practice dashboard has already read its own recent invoices and totals.
  const enteredAt = data.api.requests.length;
  await page.getByRole('button', { name: en ? 'Open live invoices' : 'Apri le fatture reali' }).click();
  await expect(page.locator('.direct-bar')).toBeVisible();
  await expect(page.locator('.test-banner')).toHaveCount(0);
  return { ...data, enteredAt };
}

function numbered(store: InvoicesApi) {
  seedInvoice(store, 'finalized');
  Object.assign(store.customers[0]!, { livemode: true, vat_number: vat, delivery: { recipient_code: 'ABC1234' } });
}

test('live RF19 customer, preview, draft and two independent decisions on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const { live, api, reads, enteredAt } = await open(page);
  await page.getByRole('link', { name: 'Nuova fattura' }).first().click();
  await page.getByLabel('Cliente', { exact: true }).fill(vat);
  await page.getByRole('button', { name: 'Nuovo cliente da «' + vat + '»' }).click();
  await expect(page.getByLabel('Nome o ragione sociale')).toHaveValue('CLIENTE SINTETICO SRL');
  for (const [label, value] of Object.entries({ 'Via o piazza': 'Via degli Esempi', 'Numero civico': '3', CAP: '20100', Comune: 'Milano', Provincia: 'mi' })) {
    await page.getByLabel(label, { exact: true }).fill(value);
  }
  await page.getByRole('radio', { name: /^Con un codice destinatario/ }).press('Space');
  await page.getByLabel('Codice destinatario', { exact: true }).fill('ABC1234');
  await page.getByRole('button', { name: 'Salva il cliente' }).click();
  await expect(page.locator('.chosen-customer')).toContainText('CLIENTE SINTETICO SRL');
  await page.getByLabel('Descrizione').fill('Consulenza di dicembre');
  await page.getByLabel('Prezzo unitario (euro)').fill('1000');
  await page.getByRole('button', { name: 'Vai all’anteprima' }).click();
  await page.getByRole('button', { name: 'Controlla il file' }).click();
  await expect(page.locator('.checks')).toBeVisible();
  await expect(page.locator('.xml-preview, .test-strip')).toHaveCount(0);
  await page.getByRole('button', { name: 'Finalizza…' }).click();
  const number = page.getByRole('dialog', { name: 'Assegnare un numero reale?' });
  await expect(number).toContainText('ABC1234');
  await expect(number).toContainText('12345678903');
  await expect(number).toContainText(vat);
  await expect(number).toContainText(/1\.042,00\s€/);
  const assign = number.getByRole('button', { name: 'Assegna il numero' });
  await expect(assign).toBeDisabled();
  await accessible(page, 'live numbering');
  expect(critical(live)).toHaveLength(0);
  await number.getByRole('checkbox').check();
  await assign.click();
  const review = page.getByRole('button', { name: 'Controlla e invia…' });
  await expect(review).toBeVisible();
  await expect(page.locator('a[href^="/fatture"]')).toHaveCount(0);
  await review.click();
  const send = page.getByRole('dialog', { name: 'Invio reale allo SdI' });
  const confirm = send.getByRole('button', { name: 'Invia allo SdI' });
  await expect(confirm).toBeDisabled();
  await send.getByRole('checkbox').check();
  await send.getByRole('button', { name: 'Annulla' }).click();
  expect(critical(live)).toHaveLength(1);
  await review.click();
  await expect(confirm).toBeDisabled();
  await accessible(page, 'live transmission');
  await send.getByRole('checkbox').check();
  await confirm.click();
  await expect.poll(() => live.invoices[0]?.status, { timeout: 15_000 }).toBe('delivered');
  await expect(page.getByText('Consegnata', { exact: true }).first()).toBeVisible();
  const id = live.invoices[0]!.id;
  expect(critical(live)).toEqual(['finalize', 'send'].map((action, i) => ({
    method: 'POST', path: '/v1/invoices/' + id + '/' + action, ifMatch: '"' + (i + 1) + '"', body: { expected_total: '1042.00' },
  })));
  expect(reads.filter(r => r.mode === 'live' && r.path.endsWith('mode=live')).length).toBeGreaterThanOrEqual(3);
  expect(api.requests.slice(enteredAt).some(r => /^\/v1\/(customers|invoices)/.test(r.path))).toBe(false);
  expect(errors).toEqual([]);
});

for (const change of ['issuer', 'owner', 'signin', 'version', 'adapter', 'destination'] as const) {
  test('live mode blocks a send after a change to the ' + change, async ({ page }) => {
    const { owner, company, control, fiscal, live } = await open(page, numbered);
    await page.locator('.invoice-row').click();
    await page.getByRole('button', { name: 'Controlla e invia…' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('checkbox').check();
    if (change === 'issuer') fiscal.version += 1;
    if (change === 'owner') owner.role = 'admin';
    if (change === 'signin') control.subject = 'another-session';
    if (change === 'version') live.invoices[0]!.version += 1;
    if (change === 'adapter') company.live_adapter = null;
    if (change === 'destination') live.customers[0]!.delivery = { recipient_code: 'XYZ1234' };
    await dialog.getByRole('button', { name: 'Invia allo SdI' }).click();
    await expect(dialog.getByRole('alert')).toContainText('non corrisponde');
    await expect(dialog.getByRole('button', { name: 'Invia allo SdI' })).toBeDisabled();
    expect(critical(live)).toHaveLength(0);
  });
}

test('reloading or returning through history requires re-entry and never promotes practice data', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  const { live } = await open(page, numbered);
  await page.getByRole('button', { name: 'Attiva tema scuro' }).click();
  await page.locator('.invoice-row').click();
  await expect(page.getByRole('button', { name: 'Controlla e invia…' })).toBeVisible();
  await accessible(page, 'live detail in dark mode on a phone');
  await page.reload();
  const enter = page.getByRole('button', { name: 'Apri le fatture reali' });
  await expect(enter).toBeVisible();
  await expect(page.locator('.direct-bar')).toHaveCount(0);
  await enter.click();
  await expect(page.locator('.invoice-row')).toBeVisible();
  await page.getByRole('link', { name: 'Torna alla modalità test' }).click();
  await expect(page.locator('.test-banner')).toBeVisible();
  await expect(page.getByText('Cliente Sintetico S.r.l.')).toHaveCount(0);
  await page.goBack();
  await expect(enter).toBeVisible();
  // A new document (pasting a link) must carry no prior tab history state.
  await page.goto('about:blank');
  await page.goto('/reale/fatture');
  await expect(page.locator('.access-heading')).toBeVisible();
  await expect(enter).toHaveCount(0);
  expect(critical(live)).toHaveLength(0);
});

test('English live review does not replay a request with an uncertain result', async ({ page }) => {
  const { live } = await open(page, numbered, true);
  await inLanguage(page, 'en', 'live list');
  await accessible(page, 'live list');
  await page.locator('.invoice-row').click();
  const review = page.getByRole('button', { name: 'Review and send…' });
  await review.click();
  const dialog = page.getByRole('dialog');
  await inLanguage(page, 'en', 'live confirmation');
  await accessible(page, 'live confirmation');
  await dialog.getByRole('checkbox').check();
  let requests = 0;
  await page.route('**/v1/invoices/*/send', route => {
    requests++;
    return route.abort('failed');
  });
  const button = dialog.getByRole('button', { name: 'Send to SdI' });
  await button.click();
  await expect(dialog.getByRole('alert')).toContainText('The outcome is uncertain');
  await expect(button).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(review).toBeVisible();
  expect(requests).toBe(1);
  expect(critical(live)).toHaveLength(0);
});

test('validation on re-read prevents showing test invoice details in live mode', async ({ page }) => {
  const { live } = await open(page, numbered);
  await page.route('**/v1/invoices/' + live.invoices[0]!.id, route => route.fulfill({
    json: { object: 'invoice', id: live.invoices[0]!.id, livemode: false, number: 'wrong-mode' },
  }));
  await page.locator('.invoice-row').click();
  await expect(page.getByRole('alert')).toContainText('Impossibile confermare');
  await expect(page.getByText('wrong-mode')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Controlla e invia…' })).toHaveCount(0);
  expect(critical(live)).toHaveLength(0);
});

test('leaving during the last authorization read cancels the write', async ({ page }) => {
  const { live } = await open(page, numbered);
  await page.locator('.invoice-row').click();
  await page.getByRole('button', { name: 'Controlla e invia…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox').check();
  const read = page.waitForRequest('**/v1/me');
  let proceed!: () => void;
  const pause = new Promise<void>(resolve => { proceed = resolve; });
  await page.route('**/v1/me', async route => { await pause; await route.fallback(); }, { times: 1 });
  try {
    await dialog.getByRole('button', { name: 'Invia allo SdI' }).click();
    await read;
    await expect(dialog.getByRole('button', { name: 'Invia allo SdI' })).toBeDisabled();
    await page.goBack();
    await expect(page.locator('.invoice-row')).toBeVisible();
  } finally { proceed(); }
  await page.locator('.invoice-row').click();
  await expect(page.getByRole('button', { name: 'Controlla e invia…' })).toBeVisible();
  expect(critical(live)).toHaveLength(0);
});

test('a late conflict is terminal for this approval, even with repeated clicks', async ({ page }) => {
  const { live } = await open(page, numbered);
  await page.locator('.invoice-row').click();
  await page.getByRole('button', { name: 'Controlla e invia…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox').check();
  await page.route('**/v1/invoices/*/send', route => {
    live.invoices[0]!.version++;
    return route.fallback();
  });
  const button = dialog.getByRole('button', { name: 'Invia allo SdI' });
  await button.evaluate((element: HTMLButtonElement) => { element.click(); element.click(); });
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(button).toBeDisabled();
  expect(critical(live)).toHaveLength(1);
  expect(live.invoices[0]!.attempts).toHaveLength(0);
});

test('reopening a numbered invoice keeps its number and still requires separate transmission', async ({ page }) => {
  const { live } = await open(page, numbered);
  await page.locator('.invoice-row').click();
  await page.getByRole('button', { name: 'Riapri per modificare' }).click();
  await page.getByRole('button', { name: 'Finalizza…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('La bozza riaperta conserva il numero');
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Finalizza senza inviare' }).click();
  await expect(page.getByRole('button', { name: 'Controlla e invia…' })).toBeVisible();
  expect(live.invoices[0]).toMatchObject({ number: '1', revision: 2, status: 'finalized', attempts: [] });
  expect(critical(live)).toHaveLength(1);
});

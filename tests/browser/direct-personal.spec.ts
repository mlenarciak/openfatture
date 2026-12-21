import { test, expect, type Page } from '@playwright/test';
import { accessible, chooseLanguage, inLanguage } from './support/language';
import { personalPage } from './support/personal';
import { NO_COMPANIES } from './support/session';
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
  await expect(page.locator('.direct-bar')).toContainText(en ? 'SdI sending enabled' : 'Invio SdI attivo');
  await expect(page.getByRole('link', { name: /Torna alla modalità test|Back to test mode/ })).toHaveCount(0);
  await expect(page.locator('.test-banner')).toHaveCount(0);
  return data;
}

function numbered(store: InvoicesApi) {
  seedInvoice(store, 'finalized');
  Object.assign(store.customers[0]!, { livemode: true, vat_number: vat, delivery: { recipient_code: 'ABC1234' } });
}

test('live RF19 customer, preview, draft and two independent decisions on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const { live, api, reads } = await open(page);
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
  const number = page.getByRole('dialog', { name: 'Assegnare il numero alla fattura?' });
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
  const send = page.getByRole('dialog', { name: 'Invio allo SdI' });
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
  expect(api.requests.some(r => /^\/v1\/(customers|invoices)/.test(r.path))).toBe(false);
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

test('reload and history restore an authorised company and detail, while an unscoped link stays blocked', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  const { live } = await open(page, numbered);
  await page.getByRole('button', { name: 'Attiva tema scuro' }).click();
  await page.locator('.invoice-row').click();
  await expect(page.getByRole('button', { name: 'Controlla e invia…' })).toBeVisible();
  await accessible(page, 'live detail in dark mode on a phone');
  await page.reload();
  await expect(page.locator('.direct-bar')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Controlla e invia…' })).toBeVisible();
  await page.getByRole('link', { name: 'Fatture', exact: true }).click();
  await expect(page.locator('.invoice-row')).toBeVisible();
  await expect(page.locator('.test-banner')).toHaveCount(0);
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Controlla e invia…' })).toBeVisible();
  // A new document (pasting a link) must carry no prior tab history state.
  await page.goto('about:blank');
  await page.goto('/reale/fatture');
  await expect(page.locator('.access-heading')).toBeVisible();
  await expect(page.locator('.direct-bar')).toHaveCount(0);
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

test('one send continues off the detail page and the list follows SdI to delivery', async ({ page }) => {
  const { live } = await open(page, numbered);
  const stored = live.invoices[0]!;
  // The fake server waits for the receipt independently of GETs on the invoice.
  stored.frozen = true;
  await page.locator('.invoice-row').click();
  await page.getByRole('button', { name: 'Controlla e invia…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Invia allo SdI' }).click();
  await expect(page.getByText('Puoi chiudere questa pagina.', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'Vai all’elenco fatture' }).click();
  const row = page.locator('.invoice-row');
  await expect(row).toContainText('In invio');
  await expect(page.locator('#invoice-status')).toBeHidden();
  const details = () => live.requests.filter(request => request.method === 'GET' && request.path.includes('/' + stored.id));
  const before = details().length;
  for (const [status, label] of [['submitted', 'In attesa di esito'], ['delivered', 'Consegnata']] as const) {
    stored.attempts[0]!.state = status;
    stored.status = status;
    stored.version++;
    await expect(row).toContainText(label, { timeout: 12_000 });
  }
  expect(details()).toHaveLength(before);
  await page.reload();
  await expect(row).toContainText('Consegnata');
  await page.getByText('Filtra fatture', { exact: true }).click();
  await page.locator('#invoice-status').selectOption('delivered');
  await expect(page.getByText('Filtri attivi', { exact: true })).toBeVisible();
  await expect(row).toContainText('Consegnata');
  expect(critical(live).map(r => r.path)).toEqual(['/v1/invoices/' + stored.id + '/send']);
});

for (const [status, label] of [['rejected', 'Scartata'], ['not_delivered', 'Mancata consegna']] as const) {
  test('returning after a closed page shows ' + status + ' in the list, without sending', async ({ page }) => {
    const { live } = await open(page, store => seedInvoice(store, 'submitted'));
    const row = page.locator('.invoice-row');
    await expect(row).toContainText('In attesa di esito');
    await page.goto('about:blank');
    const stored = live.invoices[0]!;
    stored.attempts[0]!.state = status;
    stored.status = status;
    stored.version++;
    await page.goto('/');
    await expect(row).toContainText(label);
    expect(critical(live)).toHaveLength(0);
  });
}

test('multiple businesses require an explicit choice and keep independent modes across switches', async ({ page }) => {
  const { live, owner, company, reads } = await personalPage(page);
  owner.live_status = company.live_status = 'active';
  company.live_adapter = 'sdi-direct';
  company.vat_verification.state = 'verified';
  const other = { ...owner, display_name: 'Altra attività', id: owner.id.slice(0, -1) + 'F', live_status: 'inactive' };
  const memberships = { companies: [owner, other], accounts: [] };
  await page.route('**/v1/me', route => route.fulfill({ json: { ...NO_COMPANIES, memberships } }));
  await page.goto('/');
  const choose = page.getByRole('link', { name: new RegExp(owner.display_name) });
  await expect(choose).toBeVisible();
  expect(reads).toEqual([]);
  expect(live.requests.filter(r => r.path.startsWith('/v1/invoices'))).toEqual([]);
  await choose.click();
  await expect(page.locator('.direct-bar')).toBeVisible();
  await page.locator('#company-switcher').selectOption(other.id);
  await expect(page.locator('.test-banner')).toBeVisible();
  await expect(page.locator('.direct-bar')).toHaveCount(0);
  await page.locator('#company-switcher').selectOption(owner.id);
  await expect(page.locator('.direct-bar')).toBeVisible();
  await page.reload();
  await expect(page.locator('#company-switcher')).toHaveValue(owner.id);
  expect(reads.every(r => r.company === owner.id && r.mode === 'live')).toBe(true);
});

test('old practice bookmarks open the live list without opening or creating any live draft', async ({ page }) => {
  const { api, live } = await open(page, numbered);
  for (const path of ['/fatture/nuova', '/login', '/signup']) {
    await page.goto(path);
    await expect(page.locator('.invoice-row')).toBeVisible();
    await expect(page.locator('.test-banner')).toHaveCount(0);
  }
  expect(api.requests.some(r => r.path.startsWith('/v1/invoices'))).toBe(false);
  expect(live.requests.some(r => r.method !== 'GET')).toBe(false);
});

test('live membership alone cannot open a different issuer or fall back to practice', async ({ page }) => {
  const { api, live, fiscal } = await open(page);
  fiscal.company = fiscal.company.slice(0, -1) + 'F';
  const before = live.requests.length;
  await page.reload();
  await expect(page.locator('.direct-bar, .test-banner')).toHaveCount(0);
  await expect(page.locator('.access-heading, [role=alert]').first()).toBeVisible();
  for (const requests of [live.requests.slice(before), api.requests]) {
    expect(requests.some(r => r.path.startsWith('/v1/invoices'))).toBe(false);
  }
});

test('management links keep the owner on the selected business and never issue an invoice', async ({ page }) => {
  const { owner, live, api } = await open(page, numbered);
  const registry: { path: string; company?: string; mode?: string }[] = [];
  await page.route(/\/v1\/(?:api_keys|companies\/[^/]+\/members)(?:\?|$)/, route => {
    const headers = route.request().headers();
    registry.push({ path: new URL(route.request().url()).pathname, company: headers['openfatture-company'], mode: headers['openfatture-mode'] });
    return route.fulfill({ json: { object: 'list', data: [], account_access: [], next_cursor: null, has_more: false } });
  });
  for (const [label, section] of [['Persone', '.access-list'], ['Sviluppatori', '.dev-empty']] as const) {
    await page.getByRole('link', { name: label, exact: true }).click();
    await expect(page.locator(section)).toBeAttached();
    await page.reload();
    await expect(page.locator(section)).toBeAttached();
    await expect(page.locator('.direct-bar')).toBeVisible();
    await expect(page.locator('.test-banner')).toHaveCount(0);
  }
  expect(registry.some(r => r.path === '/v1/companies/' + owner.id + '/members')).toBe(true);
  expect(registry.some(r => r.path === '/v1/api_keys' && r.company === owner.id && !r.mode)).toBe(true);
  await page.getByRole('link', { name: 'Fatture', exact: true }).click();
  await expect(page.locator('.invoice-row')).toBeVisible();
  expect(api.requests.some(r => r.path.startsWith('/v1/invoices'))).toBe(false);
  expect(critical(live)).toHaveLength(0);
});

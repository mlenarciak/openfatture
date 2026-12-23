import { expect, type Page } from '@playwright/test';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { accessible, inLanguage } from './support/language';
import { origin, pilot as test } from './support/pilot';

test.use({ actionTimeout: 10_000 });

const ids = createSyntheticIdentifiers(7654);
const issuer = ids.partitaIva();
const buyer = ids.partitaIva();
const iban = ids.iban();
const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

async function start(page: Page) {
  await page.goto(origin);
  const consent = page.getByRole('button', { name: 'Conferma e continua' });
  await expect(consent.or(page.locator('.fork-cards'))).toBeVisible();
  if (await consent.isVisible()) {
    for (const box of await page.getByRole('checkbox').all()) await box.check();
    await consent.click();
  }
  await page.getByRole('radio', { name: /^Società a responsabilità limitata/ }).check();
  await click(page, 'Continua');
  await expect(page.getByRole('heading', { name: 'Dati della società' })).toBeVisible();
}

async function register(page: Page, special = false) {
  await start(page);
  for (const [name, value] of Object.entries({
    denomination: 'Esempio Prove S.r.l.', vat_number: issuer, tax_code: issuer, email: 'studio@example.invalid',
    pec: 'studio@pec.example.invalid', street: 'Via delle Prove', city: 'Milano', postal_code: '20100', province: 'mi',
    office: 'MI', number: '0073', share_capital: '12.500,00',
  })) await field(page, name).fill(value);
  await field(page, 'sole_shareholder').selectOption('SM');
  await field(page, 'liquidation_status').selectOption('LN');
  await click(page, 'Continua');
  await field(page, 'next_invoice_number').fill('37');
  await field(page, 'iban').fill(iban);
  if (special) {
    await field(page, 'RF11').check();
    await field(page, 'RF18').check();
  }
  await click(page, 'Continua');
  await expect(page.getByText('12.500,00 €')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Esempio Prove S.r.l.')).toBeVisible();
  const response = page.waitForResponse(r => r.url().endsWith('/v1/companies') && r.request().method() === 'POST');
  await click(page, 'Crea la mia attività');
  const created = await response;
  expect(created.status(), await created.text()).toBe(201);
  return (await created.json()).id as string;
}

async function addBuyer(page: Page) {
  await click(page, 'Nuovo cliente');
  await page.getByRole('radio', { name: /^Azienda o professionista/ }).check();
  for (const [label, value] of Object.entries({
    'Nome o ragione sociale': 'Cliente di prova SRL', 'Partita IVA': buyer, 'Via o piazza': 'Via Esempio',
    CAP: '20100', Comune: 'Milano', Provincia: 'MI',
  })) await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole('radio', { name: /^Con un codice destinatario/ }).check();
  await page.getByLabel('Codice destinatario', { exact: true }).fill('RC00000');
  await click(page, 'Salva il cliente');
  await expect(page.locator('.chosen-customer')).toContainText('Cliente di prova SRL');
}

const headers = (company: string) => ({
  authorization: 'Bearer demo', 'OpenFatture-Company': company, 'OpenFatture-Mode': 'test', 'OpenFatture-Version': '2026-12-01',
});

test('S.r.l. registration and validation in both languages on mobile', async ({ api, page }) => {
  test.setTimeout(60_000);
  expect(api).toContain('127.0.0.1');
  await page.setViewportSize({ width: 360, height: 810 });
  await start(page);
  await click(page, 'Continua');
  await expect(field(page, 'denomination')).toBeFocused();
  await field(page, 'legal_form').selectOption('srls');
  await field(page, 'denomination').fill('Esempio Prove S.r.l.s.');
  await field(page, 'share_capital').fill('1.234,56');
  await accessible(page, 'S.r.l. validation');
  await inLanguage(page, 'it', 'company details');
  await fits(page);
  await page.getByRole('button', { name: /English/ }).click();
  await expect(page.getByRole('heading', { name: 'Company details' })).toBeVisible();
  await accessible(page, 'S.r.l.s. registration');
  await inLanguage(page, 'en', 'company details');
  await fits(page);
  await page.reload();
  await expect(field(page, 'share_capital')).toHaveValue('1.234,56');
  await expect(field(page, 'legal_form')).toHaveValue('srls');
});

test('RF01 registration, edited test profile, numbered series, mixed VAT, validation and simulated issuance', async ({ api, page, request }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => {
    if (req.headers()['openfatture-mode'] === 'live' || req.url().includes('/lookups/vat')) errors.push(req.url());
  });
  const company = await register(page);
  const get = async (path: string) => {
    const response = await request.get(api + '/v1/' + path, { headers: headers(company) });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  expect((await get('company/profile')).profile).toMatchObject({
    segment: 'societa', legal_form: 'srl', tax_regime: 'RF01', identity: { vat_number: issuer, tax_code: issuer },
    rea: { share_capital: '12500.00', number: '0073' }, ordinario: { vat_default_rate: '22.00' },
  });
  await page.getByRole('link', { name: 'Vai alla tua attività' }).click();
  await page.getByRole('link', { name: 'Profilo', exact: true }).click();
  await expect(page.getByText('Prossimo numero previsto 37', { exact: true })).toBeVisible();
  await click(page, 'Modifica il profilo');
  await expect(field(page, 'denomination')).toHaveAttribute('readonly');
  await field(page, 'street_number').fill('8');
  const patch = page.waitForRequest(req => req.method() === 'PATCH' && req.url().includes('/v1/company/profile'));
  await click(page, 'Salva le modifiche');
  expect((await patch).postDataJSON()).toEqual({ seat: { street_number: '8' } });
  await click(page, 'Aggiungi sezionale');
  await field(page, 'code').fill('01');
  await field(page, 'next_invoice_number').fill('17');
  await field(page, 'digits').fill('4');
  await click(page, 'Aggiungi sezionale');
  await expect(page.getByText('Sezionale 01 aggiunto.')).toBeVisible();
  await expect(page.getByText('Prossimo numero previsto 0017/01')).toBeVisible();
  await accessible(page, 'S.r.l. test profile and series');
  await page.screenshot({ path: 'test-results/srl-profile.png', fullPage: true });

  // The selector must never silently use FV if the register read fails.
  const endpoint = '**/v1/numbering_series*';
  await page.route(endpoint, route => route.fulfill({ status: 503, json: { code: 'service_unavailable', detail: 'Riprova.' } }));
  await page.locator('.workspace-nav a[href="/fatture"]').click();
  await page.getByRole('link', { name: /Nuova fattura|Crea la prima fattura/ }).first().click();
  await expect(page.getByRole('button', { name: 'Riprova' })).toBeVisible({ timeout: 15_000 });
  await expect(field(page, 'series')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Salva la bozza' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Finalizza…' })).toBeDisabled();
  await page.unroute(endpoint);
  await click(page, 'Riprova');
  await addBuyer(page);
  await field(page, 'series').selectOption('01');
  const lines = page.locator('.editor-line');
  const line = async (i: number, description: string, rate: string) => {
    if (i) await click(page, 'Aggiungi una riga');
    await lines.nth(i).getByLabel('Descrizione').fill(description);
    await lines.nth(i).getByLabel('Prezzo unitario (euro)').fill('100,00');
    if (rate) await lines.nth(i).getByLabel('Aliquota IVA').selectOption(rate);
  };
  await line(0, 'Prima voce', '');
  await line(1, 'Seconda voce', '10.00');
  await lines.nth(1).getByRole('button', { name: /Salva nel listino/ }).click();
  await expect(lines.nth(1)).toContainText('Salvata nel listino');
  expect((await get('products')).data[0]).toMatchObject({ name: 'Seconda voce', vat: { rate: '10.00' } });
  await click(page, 'Dal listino');
  const catalogue = page.getByRole('dialog');
  await expect(catalogue).toContainText('IVA 10%');
  await catalogue.getByRole('button', { name: /Inserisci Seconda voce/ }).click();
  await expect(lines).toHaveCount(3);
  await expect(lines.last().getByLabel('Aliquota IVA')).toHaveValue('10.00');
  await lines.last().getByRole('button', { name: /Rimuovi/ }).click();
  await line(2, 'Terza voce', '0.00');
  await click(page, 'Salva la bozza');
  await expect(lines.last().getByLabel('Natura IVA')).toBeFocused();
  await lines.last().getByLabel('Natura IVA').selectOption('N6.1');
  await click(page, 'Salva la bozza');
  await expect(lines.last().getByLabel('Riferimento normativo')).toBeFocused();
  await lines.last().getByLabel('Riferimento normativo').fill('Riferimento precedente');
  await lines.last().getByLabel('Natura IVA').selectOption('N4');
  await expect(lines.last().getByLabel('Riferimento normativo')).toHaveValue('');
  await lines.last().getByLabel('Riferimento normativo').fill('Riferimento di prova');
  await expect(page.locator('.preview-actions')).toContainText('332,00');
  await expect(page.locator('.document-vat')).toContainText('N4');
  await click(page, 'Controlla il file');
  await expect(page.locator('.file-ok')).toBeVisible({ timeout: 30_000 });
  await click(page, 'Salva la bozza');
  await expect(page).toHaveURL(/\/fatture\/inv_/);
  const path = 'invoices/' + page.url().split('/').pop();
  expect(await get(path)).toMatchObject({
    status: 'draft', tax_regime: 'RF01', series: '01', number: null, payment: { iban: iban, amount: '332.00' },
    totals: { document_total: '332.00', vat: '32.00' },
  });
  await page.reload();
  await expect(field(page, 'series')).toHaveValue('01');
  await expect(lines.last().getByLabel('Riferimento normativo')).toHaveValue('Riferimento di prova');
  await expect(page.locator('.preview-actions')).toContainText('332,00');
  await accessible(page, 'RF01 editor');
  await inLanguage(page, 'it', 'RF01 editor');
  await page.screenshot({ path: 'test-results/srl-editor.png', fullPage: true });
  await page.setViewportSize({ width: 360, height: 810 });
  await fits(page);
  await page.getByRole('button', { name: /English/ }).click();
  await expect(lines.last().getByLabel('VAT nature')).toHaveValue('N4');
  await inLanguage(page, 'en', 'RF01 editor');
  await fits(page);
  await page.screenshot({ path: 'test-results/srl-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: /Italiano/ }).click();
  await click(page, 'Finalizza…');
  await expect(page.getByRole('dialog')).toContainText('0017/01');
  const sent = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/send'));
  await click(page, 'Finalizza e invia la prova');
  expect((await sent).postDataJSON()).toMatchObject({ expected_number: '0017/01', expected_total: '332.00', expected_review_hash: expect.stringMatching(/^[0-9a-f]{64}$/), expected_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  await expect(page.locator('.status-summary')).toContainText('Consegna simulata', { timeout: 30_000 });
  expect(await get(path)).toMatchObject({ number: '0017/01', status: 'delivered', livemode: false, fiscal_issuance: 'issued' });
  expect(errors).toEqual([]);
});

test('RF11 and RF18 are opt-in per document and require an explicit VAT treatment', async ({ api, page, request }) => {
  test.setTimeout(120_000);
  const company = await register(page, true);
  await page.getByRole('link', { name: 'Crea la prima fattura' }).click();
  await addBuyer(page);
  await expect(field(page, 'operation')).toHaveValue('');
  await field(page, 'document').selectOption('TD02');
  await expect(field(page, 'operation').locator('option[value="RF11"]')).toBeDisabled();
  await field(page, 'document').selectOption('TD01');
  await field(page, 'operation').selectOption('RF11');
  await expect(field(page, 'document').locator('option[value="TD02"]')).toBeDisabled();
  await page.getByLabel('Descrizione').fill('Servizio di prova');
  await page.getByLabel('Prezzo unitario (euro)').fill('500');
  const rate = page.getByLabel('Aliquota IVA', { exact: true });
  const nature = page.getByLabel('Natura IVA', { exact: true });
  const reference = page.getByLabel('Riferimento normativo', { exact: true });
  await expect(rate).toHaveValue('');
  await rate.selectOption('0.00');
  await expect(nature).toHaveValue('');
  await nature.selectOption('N3.6');
  await reference.fill('Riferimento di prova');
  await click(page, 'Salva la bozza');
  await expect(field(page, 'duty')).toBeFocused();
  await field(page, 'duty').selectOption('no');
  await expect(page.locator('.preview-actions')).toContainText('500,00');
  await click(page, 'Controlla il file');
  await expect(page.locator('.file-ok')).toBeVisible({ timeout: 30_000 });
  await click(page, 'Salva la bozza');
  await expect(page).toHaveURL(/\/fatture\/inv_/);
  const url = api + '/v1/invoices/' + page.url().split('/').pop();
  const saved = async () => (await request.get(url, { headers: headers(company) })).json();
  expect(await saved()).toMatchObject({
    tax_regime: 'RF11', operation_regime: 'RF11', overrides: { stamp_duty: { applies: false } },
    lines: [{ vat: { rate: '0.00', nature: 'N3.6', legal_reference: 'Riferimento di prova' } }],
  });
  await page.reload();
  await expect(field(page, 'duty')).toHaveValue('no');
  await field(page, 'operation').selectOption('RF18');
  await field(page, 'duty').selectOption('');
  await nature.selectOption('N4');
  await reference.fill('Norma di prova');
  await expect(field(page, 'nb1')).not.toBeChecked();
  await field(page, 'nb1').check();
  await expect(page.locator('.document-vat')).toContainText('N4');
  await accessible(page, 'RF18 test invoice');
  await click(page, 'Controlla il file');
  await expect(page.locator('.file-ok')).toBeVisible({ timeout: 30_000 });
  const response = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().includes('/v1/invoices/'));
  await click(page, 'Salva la bozza');
  expect((await response).ok()).toBe(true);
  expect(await saved()).toMatchObject({
    tax_regime: 'RF18', operation_regime: 'RF18', altri_dati_gestionali: [{ type: 'NB1' }],
    lines: [{ vat: { nature: 'N4', legal_reference: 'Norma di prova' } }], stamp_duty: { applies: false },
  });

  // Another operator finalizes a TD02 while the confirmation is open. The register check must stop a silent renumber.
  await click(page, 'Finalizza…');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('numero previsto 37');
  const advance = await request.post(api + '/v1/invoices', {
    headers: headers(company), data: { customer: (await saved()).customer, document_type: 'TD02', lines: [{ description: 'Anticipo di prova', unit_price: '100.00' }] },
  });
  expect(advance.status(), await advance.text()).toBe(201);
  const completed = await request.post(api + '/v1/invoices/' + (await advance.json()).id + '/finalize', { headers: headers(company) });
  expect(completed.status(), await completed.text()).toBe(200);
  expect(await completed.json()).toMatchObject({ number: '37', document_type: 'TD02' });
  await click(page, 'Finalizza senza inviare');
  await expect(dialog.getByRole('alert')).toContainText('Il numero non coincide');
  expect(await saved()).toMatchObject({ status: 'draft', number: null });
  await click(page, 'Annulla');
  await expect(page.getByText('Prossimo numero previsto 38')).toBeVisible();
  await click(page, 'Finalizza…');
  await expect(dialog).toContainText('numero previsto 38');
  await click(page, 'Finalizza senza inviare');
  await expect(dialog).toHaveCount(0);
  expect(await saved()).toMatchObject({ status: 'finalized', number: '38', tax_regime: 'RF18' });
});

test('issued RF11 invoices create linked credit and debit drafts with immutable recipient and regime', async ({ api, page, request }) => {
  test.setTimeout(120_000);
  const company = await register(page, true);
  const opts = { headers: headers(company) };
  const path = api + '/v1/invoices';
  const original = await request.post(path, { ...opts, data: {
    operation_regime: 'RF11',
    customer: { type: 'it_business', name: 'Cliente di prova SRL', vat_number: buyer,
      address: { street: 'Via delle Prove', city: 'Milano', postal_code: '20100', province: 'MI' }, delivery: { recipient_code: 'RC00000' } },
    lines: [{ description: 'Operazione di prova', unit_price: '500.00', vat: { rate: '0.00', nature: 'N5', legal_reference: 'Riferimento di prova' } }],
  } });
  expect(original.status(), await original.text()).toBe(201);
  const originalId = (await original.json()).id;
  const sent = await request.post(`${path}/${originalId}/send`, { ...opts, data: { finalize: true, expected_number: '37', test_scenario: { outcome: 'MC' } } });
  expect(sent.ok(), await sent.text()).toBe(true);
  const source = `${origin}/fatture/${originalId}`;
  for (const [type, td, title] of [['credit_note', 'TD04', 'TD04 · Nota di credito'], ['debit_note', 'TD05', 'TD05 · Nota di debito']]) {
    await page.goto(source);
    const button = page.getByRole('button', { name: title });
    await expect(button).toBeVisible({ timeout: 30_000 });
    // Simulate a gateway dropping the reply after the server committed the debit draft.
    let committed: string | undefined;
    if (type === 'debit_note') {
      await page.route('**/v1/invoices/*/debit_note', async route => {
        const response = await route.fetch({ url: api + new URL(route.request().url()).pathname });
        expect(response.status(), await response.text()).toBe(201);
        committed = (await response.json()).id;
        await route.fulfill({ status: 503, json: { code: 'service_unavailable', detail: 'Riprova.' } });
      }, { times: 1 });
    }
    const create = () => page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/' + type));
    const first = create();
    await button.click();
    const reference = (await first).postDataJSON().client_reference_id;
    expect(reference).toMatch(/^[a-z0-9-]+$/);
    if (type === 'debit_note') {
      await expect(page.locator('[aria-labelledby="adjust-title"] [role="alert"]')).toBeVisible();
      const retry = create();
      await button.click();
      expect((await retry).postDataJSON().client_reference_id).toBe(reference);
      await expect(page).toHaveURL(`${origin}/fatture/${committed}`);
    }
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(page.locator('.editor-form')).toContainText('Cliente di prova SRL');
    await expect(page.locator('.editor-form')).toContainText('Documento collegato · 37');
    await expect(page.getByRole('button', { name: 'Cambia cliente' })).toHaveCount(0);
    await expect(field(page, 'operation')).toHaveValue('RF11');
    await expect(field(page, 'operation')).toBeDisabled();
    await expect(field(page, 'document')).toHaveValue(td);
    await expect(field(page, 'document')).toBeDisabled();
    await expect(page.getByLabel('Natura IVA')).toHaveValue('N5');
    if (type === 'credit_note') {
      await page.getByLabel('Prezzo unitario (euro)').fill('600');
      await click(page, 'Salva la bozza');
      await expect(page.getByRole('alert')).toContainText('Lo storno supera l’importo originale');
    }
    await page.getByLabel('Prezzo unitario (euro)').fill('10');
    await expect(page.locator('.preview-actions')).toContainText('10,00');
    await click(page, 'Controlla il file');
    await expect(page.locator('.file-ok')).toBeVisible({ timeout: 30_000 });
    const patch = page.waitForRequest(req => req.method() === 'PATCH' && req.url().includes('/v1/invoices/'));
    await click(page, 'Salva la bozza');
    const changed = await patch;
    for (const key of ['customer', 'type', 'operation_regime', 'document_type', 'related_document', 'origin_invoice']) expect(changed.postDataJSON()).not.toHaveProperty(key);
    expect((await changed.response())?.status()).toBe(200);
    const note = await request.get(path + '/' + page.url().split('/').pop(), opts);
    const reviewed = await note.json();
    expect(reviewed).toMatchObject({ type, client_reference_id: reference, document_type: td, operation_regime: 'RF11', origin_invoice: originalId,
      related_document: { number: '37' }, totals: { document_total: '10.00' } });
    if (type === 'credit_note') {
      await click(page, 'Finalizza…');
      const posted = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/finalize'));
      await click(page, 'Finalizza senza inviare');
      expect((await posted).postDataJSON().expected_review_hash).toBe(reviewed.review_hash);
      await expect(page.getByRole('heading', { name: /TD04 · Nota di credito · 38/ })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Rettifica questa fattura' })).toHaveCount(0);
    }
  }
});

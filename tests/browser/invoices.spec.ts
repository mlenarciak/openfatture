import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { accessible, chooseLanguage, inLanguage, type Locale } from './support/language';
import { mockSession } from './support/session';
import { CUSTOMER_VAT, mockInvoicesApi, seedInvoice, type InvoicesApi } from './support/invoices-api';

// PR-40, the end of the M1 path (roadmap §7 phase 1, §8.1): an onboarded forfettario creates a customer, drafts an
// invoice, previews it with the stamp duty and the INPS surcharge, finalizes it, sends it to the simulated SdI and sees
// `delivered` on the status timeline, in the web app. The /v1 API is mocked (support/invoices-api.ts) with the domain
// engine deriving every draft, as the API does. Every identifier is synthetic.
const origin = `http://localhost:${process.env.E2E_WEB_PORT || 5173}`;
const cognito = `http://127.0.0.1:${process.env.E2E_COGNITO_PORT || Number(process.env.E2E_API_PORT || 3001) + 5}`;
const config = {
  apiBaseUrl: '', apiV1BaseUrl: '/v1', features: { multiTenant: true },
  auth: { mode: 'cognito', domain: cognito, clientId: 'e2e-web-client', redirectUri: `${origin}/auth/callback`, logoutUri: `${origin}/`, signUpEndpoint: `${cognito}/` },
};
type Tree = { [key: string]: string | Tree };
const catalogue = (locale: Locale) => JSON.parse(readFileSync(path.join(process.cwd(), 'apps/web/src/i18n', `${locale}.json`), 'utf8')) as { invoices: { status: Record<string, string>; statusTest: Record<string, string>; explain: Record<string, string>; explainTest: Record<string, string> } } & Tree;
const money = (text: string) => new RegExp(`^${text.replace(/[.]/g, '\\.').replace(' ', '\\s')}$`);
const totalOf = (page: Page, label: string) => page.locator('.editor-preview .document-totals dt', { hasText: new RegExp(`^${label}$`) }).locator('xpath=following-sibling::dd[1]');
const noOverflow = async (page: Page, where: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${where}: overflow in px`).toBeLessThanOrEqual(0);

async function signedIn(page: Page, seed?: (api: InvoicesApi) => void) {
  await page.route('**/config.json', route => route.fulfill({ json: config }));
  await mockSession(page, 'synthetic-browser-token', origin);
  return mockInvoicesApi(page, { seed });
}

test('the M1 path on a phone, by keyboard alone: a customer from a pasted partita IVA, the preview, a rejection corrected and sent again, delivered', async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  const api = await signedIn(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Mario Xx' })).toBeVisible();
  // The test-mode banner is on every workspace screen.
  await expect(page.locator('.test-banner')).toContainText('Niente arriva all’Agenzia delle Entrate né ai tuoi clienti.');
  await accessible(page, 'company home with the test banner (390 px)');
  await page.getByRole('link', { name: 'Crea la prima fattura' }).press('Enter');
  await expect(page).toHaveURL(`${origin}/fatture/nuova`);
  await expect(page.getByRole('heading', { level: 1, name: 'Nuova fattura' })).toBeFocused();
  await expect(page.locator('.test-banner')).toBeVisible();
  // One column on a phone: the form first, the preview is its own step.
  await expect(page.getByRole('heading', { level: 2, name: 'Anteprima' })).toBeHidden();
  await expect(page.getByRole('list', { name: 'Le regole che OpenFatture applica, dal tuo profilo' })).toContainText('Regime forfettario');
  await expect(page.getByLabel('Aliquota IVA'), 'a forfettario never sees a VAT field').toHaveCount(0);
  const toPreview = page.getByRole('button', { name: 'Vai all’anteprima' });
  await toPreview.press('Enter');
  await expect(page.getByText('Scegli o crea il cliente.')).toBeVisible();
  await expect(page.getByLabel('Cliente', { exact: true })).toBeFocused();
  await accessible(page, 'editor with its errors (390 px)');
  // A pasted partita IVA: a new business customer, VIES suggests the name.
  await page.getByLabel('Cliente', { exact: true }).pressSequentially(CUSTOMER_VAT);
  await expect(page.getByText('È una partita IVA: crea il cliente, VIES suggerirà il nome.')).toBeVisible();
  await page.getByRole('button', { name: `Nuovo cliente da «${CUSTOMER_VAT}»` }).press('Enter');
  await expect(page.locator('.customer-form h3'), 'the form that opens takes the focus').toBeFocused();
  await expect(page.getByLabel('Nome o ragione sociale')).toHaveValue('CLIENTE SINTETICO SRL');
  await expect(page.getByText(/^VIES: partita IVA attiva, CLIENTE SINTETICO SRL/)).toBeVisible();
  for (const [label, value] of Object.entries({ 'Via o piazza': 'Via degli Esempi', 'Numero civico': '3', CAP: '20100', Comune: 'Milano', Provincia: 'mi' })) await page.getByLabel(label, { exact: true }).pressSequentially(value);
  await page.getByRole('button', { name: 'Salva il cliente' }).press('Enter');
  await expect(page.getByText('Scegli come il cliente riceve le fatture.')).toBeVisible();
  await page.getByRole('radio', { name: /^Con un codice destinatario/ }).press('Space');
  await page.getByLabel('Codice destinatario', { exact: true }).pressSequentially('rc00000');
  for (const summary of await page.locator('.customer-form .why > summary').all()) await summary.press('Enter');
  await accessible(page, 'new customer inside the editor (390 px)');
  await page.getByRole('button', { name: 'Salva il cliente' }).press('Enter');
  await expect(page.locator('.chosen-customer')).toContainText('CLIENTE SINTETICO SRL');
  // The saved customer replaces the form: the focus continues from it, and Tab walks on in order.
  await expect(page.getByRole('button', { name: /^Cambia cliente/ })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: /^Modifica il cliente/ })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Descrizione')).toBeFocused();
  expect(api.customers).toEqual([expect.objectContaining({ type: 'it_business', vat_number: CUSTOMER_VAT, address: expect.objectContaining({ province: 'MI' }), delivery: { recipient_code: 'RC00000' } })]);
  // One line, the price written the Italian way.
  await page.getByLabel('Descrizione').pressSequentially('Consulenza di dicembre');
  const price = page.getByLabel('Prezzo unitario (euro)');
  await price.pressSequentially('1000');
  await price.press('Tab');
  await expect(price, 'written back in the Italian format').toHaveValue('1.000,00');
  await toPreview.press('Enter');
  await expect(page.getByRole('heading', { level: 2, name: 'Anteprima' })).toBeFocused();
  await expect(page.locator('.editor-form')).toBeHidden();
  // The preview: the stamp-duty recharge and the INPS surcharge added and explained, the totals.
  const preview = page.locator('.editor-preview');
  await expect(preview.locator('.document-lines li[data-derived]').filter({ hasText: 'Rimborso imposta di bollo' })).toContainText('in automatico');
  await expect(preview.locator('.document-lines li[data-derived]').filter({ hasText: 'Rivalsa INPS 4%' })).toContainText('40,00');
  await expect(totalOf(page, 'Totale delle righe')).toHaveText(money('1.000,00 €'));
  await expect(totalOf(page, 'Rivalsa INPS e contributi')).toHaveText(money('40,00 €'));
  await expect(totalOf(page, 'Rimborso del bollo')).toHaveText(money('2,00 €'));
  await expect(totalOf(page, 'IVA')).toHaveText('non applicata (regime forfettario)');
  await expect(totalOf(page, 'Totale documento')).toHaveText(money('1.042,00 €'));
  await expect(totalOf(page, 'Da pagare')).toHaveText(money('1.042,00 €'));
  await expect(preview.getByText(/^Imposta di bollo di 2,00\s€ \(bollo virtuale\)/)).toBeVisible();
  await expect(preview.getByText(/^Operazione effettuata in regime forfettario/)).toBeVisible();
  for (const summary of await preview.locator('.why > summary').all()) await summary.press('Enter');
  await expect(preview.getByText(/^Imposta di bollo di 2 euro sulle fatture/).first()).toBeVisible();
  // The FatturaPA file, checked as finalize would, is the test file.
  await preview.getByRole('button', { name: 'Controlla il file' }).press('Enter');
  await expect(preview.getByText('Il file è valido (FatturaPA 1.2.3, regole SdI sdi-1.8.4).')).toBeVisible();
  await expect(preview.locator('.checks')).toContainText('Formato SdI: il file supera i controlli');
  await preview.getByText('Mostra il file XML').press('Enter');
  await expect(preview.locator('.xml-preview pre')).toContainText('DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI');
  await accessible(page, 'preview step with every reason open (390 px)');
  await noOverflow(page, 'preview step at 390 px');
  // Finalize: the draft is saved, then the "va inviata" explanation; the simulated SdI rejects this first send.
  await preview.getByRole('button', { name: 'Finalizza…' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Finalizzare la fattura di prova?' });
  await expect(dialog).toContainText('Una volta finalizzata, la fattura va inviata: il numero non si può liberare se ne emetti altre dopo.');
  await expect(dialog.locator('.test-strip')).toContainText('Modalità test: numero e invio sono di prova.');
  await expect(dialog).toContainText(/Totale documento: 1\.042,00\s€, come nell’anteprima/);
  await expect(page).toHaveURL(/\/fatture\/inv_/);
  await accessible(page, 'finalize dialog (390 px)');
  await dialog.getByRole('radio', { name: /^Scartata/ }).press('Space');
  await dialog.getByRole('button', { name: 'Finalizza e invia la prova' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Fattura n. 1' })).toBeFocused();
  const summary = page.locator('.status-summary');
  await expect(summary, 'the test fact comes first').toContainText(/^Scarto simulato\. Prova: il simulatore ha scartato il file \(NS\)/, { timeout: 30_000 });
  await expect(page.getByText('Tentativo 1 di 1')).toBeVisible();
  await expect(page.locator('.sdi-errors')).toContainText('00305 1.4.1.1.2 <IdCodice> non valido');
  await expect(page.locator('.timeline li[data-state=failed]')).toContainText('Scarto simulato (NS)');
  await accessible(page, 'rejected invoice (390 px)');
  // "Correggi e reinvia": the same number and date; attempt 2 is delivered.
  await page.getByRole('button', { name: 'Correggi e reinvia' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Fattura n. 1, da correggere' })).toBeFocused();
  await expect(page.getByLabel('Data della fattura')).toHaveAttribute('readonly', '');
  await expect(page.getByText(/^OpenFatture la reinvia con lo stesso numero e la stessa data/)).toBeVisible();
  await expect(page.locator('.editor .sdi-errors'), 'the SdI error stays in sight while correcting').toContainText('00305');
  const description = page.getByLabel('Descrizione');
  await description.press('End');
  await description.pressSequentially(' 2026');
  await toPreview.press('Enter');
  await expect(page.locator('.document-lines')).toContainText('2026');
  await page.getByRole('button', { name: 'Finalizza…' }).press('Enter');
  const again = page.getByRole('dialog', { name: 'Finalizzare la fattura di prova corretta?' });
  await expect(again).toContainText('La fattura tiene il numero 1');
  expect(await again.evaluate(element => element.scrollWidth - element.clientWidth), 'the dialog fits at 390 px').toBeLessThanOrEqual(0);
  await again.getByRole('button', { name: 'Finalizza e invia di nuovo la prova' }).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Fattura n. 1' })).toBeFocused();
  await expect(summary).toContainText(/^Consegna simulata\. Prova: il simulatore ha risposto con una ricevuta di consegna \(RC\)\./, { timeout: 30_000 });
  await expect(page.locator('.timeline li[data-state=done]').last()).toContainText('Consegna simulata (RC)');
  await expect(page.getByText('Tentativo 2 di 2')).toBeVisible();
  expect(api.invoices).toHaveLength(1);
  expect(api.invoices[0]!.attempts.map(attempt => attempt.state)).toEqual(['rejected', 'delivered']);
  const sends = api.requests.filter(item => item.path.endsWith('/send'));
  // The total the preview showed goes with each finalize (`expected_total`): checked before a number is taken.
  expect(sends.map(item => item.body)).toEqual([{ finalize: true, expected_total: '1042.00', test_scenario: { outcome: 'NS', errors: ['00305'] } }, { finalize: true, expected_total: '1042.00' }]);
  expect(sends.every(item => /^"\d+"$/.test(item.ifMatch ?? '')), 'every send names the version it read').toBe(true);
  expect(api.requests.find(item => item.method === 'PATCH')?.body).toMatchObject({ lines: [{ description: 'Consulenza di dicembre 2026', unit_price: '1000.00' }], payment: { method: 'MP05', iban: 'IT60X0542811101000000123456' } });
  await accessible(page, 'delivered invoice with its timeline (390 px)');
  await noOverflow(page, 'invoice page at 390 px');
  // The file: a short-lived link the browser opens.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Scarica il file XML' }).press('Enter');
  expect((await download).suggestedFilename()).toBe('FV-1.xml');
  expect(api.requests.some(item => item.path.endsWith('/xml?redirect=false'))).toBe(true);
  // Nothing of the session reaches storage or a URL.
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain('synthetic-browser-token');
  expect(api.requests.every(item => !item.path.includes('token'))).toBe(true);
  expect(errors).toEqual([]);
});

test('one form per invoice: a history jump never carries one draft\'s form onto another', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const api = await signedIn(page, api => { seedInvoice(api, 'delivered'); });
  page.on('dialog', dialog => void dialog.accept());
  await page.goto('/fatture/nuova');
  await page.getByLabel('Cliente', { exact: true }).fill('Cliente');
  await page.getByRole('button', { name: /^Cliente Sintetico S\.r\.l\..*Scegli$/ }).first().click();
  await page.getByLabel('Descrizione').fill('Fattura A');
  await page.getByLabel('Prezzo unitario (euro)').fill('100');
  // The skip link adds a history entry (#signed-in-content), which the save then replaces with the new draft.
  await page.locator('.skip-link').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Salva la bozza' }).click();
  await expect(page).toHaveURL(/\/fatture\/inv_/);
  const draft = new URL(page.url()).pathname;
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: 'Nuova fattura' })).toBeVisible();
  await expect(page.getByLabel('Descrizione')).toHaveValue('');
  await page.getByLabel('Descrizione').fill('Fattura B');
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`${draft}$`));
  await expect(page.getByLabel('Descrizione'), 'the draft shows its own lines, not the other form').toHaveValue('Fattura A');
  await page.getByRole('button', { name: 'Salva la bozza' }).click();
  await expect(page.getByText('Bozza salvata.')).toBeVisible();
  const patches = api.requests.filter(item => item.method === 'PATCH' && item.path === `/v1/invoices/${draft.split('/').pop()}`);
  expect(patches.map(item => (item.body as { lines: { description: string }[] }).lines[0]!.description)).toEqual(['Fattura A']);
});

const STATUSES = ['finalized', 'submitting', 'submitted', 'delivered', 'not_delivered', 'rejected', 'transmission_failed'] as const;

for (const locale of ['it', 'en'] as const) {
  test.describe(`invoice workspace (${locale})`, () => {
    test.use({ locale: locale === 'it' ? 'it-IT' : 'en-GB' });

    test(`is written in the page's language, passes axe on a wide screen, and says what each status means (${locale})`, async ({ page }) => {
      test.setTimeout(180_000);
      const copy = catalogue(locale);
      const words = locale === 'it'
        ? { customers: 'Clienti', newCustomer: 'Nuovo cliente', saveCustomer: 'Salva il cliente', invoices: 'Fatture', newInvoice: 'Nuova fattura', save: 'Salva la bozza', customerError: 'Scegli o crea il cliente.', customer: 'Cliente', description: 'Descrizione', price: 'Prezzo unitario (euro)', finalize: 'Finalizza…', dialog: 'Finalizzare la fattura di prova?', document: 'Totale documento', choose: 'Scegli', api: 'Vedi come API' }
        : { customers: 'Customers', newCustomer: 'New customer', saveCustomer: 'Save the customer', invoices: 'Invoices', newInvoice: 'New invoice', save: 'Save the draft', customerError: 'Choose or create the customer.', customer: 'Customer', description: 'Description', price: 'Unit price (euro)', finalize: 'Finalize…', dialog: 'Finalize the test invoice?', document: 'Document total', choose: 'Choose', api: 'See it as an API call' };
      await page.setViewportSize({ width: 1280, height: 900 });
      if (locale === 'en') await chooseLanguage(page, 'en');
      const seeded: Record<string, string> = {};
      await signedIn(page, api => { for (const status of STATUSES) seeded[status] = seedInvoice(api, status, status === 'not_delivered' ? 'MC' : status === 'rejected' ? 'NS' : 'RC').id; });
      await page.goto('/fatture');
      await expect(page.getByRole('heading', { level: 1, name: words.invoices })).toBeVisible();
      await expect(page.locator('.invoice-list li')).toHaveCount(STATUSES.length);
      await inLanguage(page, locale, 'invoice list');
      await accessible(page, 'invoice list');
      // Customers: the form refuses an empty answer, field by field.
      await page.getByRole('navigation').getByRole('link', { name: words.customers }).click();
      await expect(page.getByRole('heading', { level: 1, name: words.customers })).toBeFocused();
      await page.getByRole('button', { name: words.newCustomer }).click();
      await page.getByRole('radio').first().check();
      await page.getByRole('button', { name: words.saveCustomer }).click();
      await expect(page.locator('.customer-form [aria-invalid=true]').first()).toBeFocused();
      for (const summary of await page.locator('.why > summary').all()) await summary.click();
      await inLanguage(page, locale, 'customer form with errors');
      await accessible(page, 'customer form with errors');
      // Leaving an unfinished customer asks before discarding the answers.
      page.once('dialog', dialog => dialog.accept());
      // The editor on a wide screen: the form and the live preview side by side, the same validation as on a phone.
      await page.getByRole('navigation').getByRole('link', { name: words.invoices, exact: true }).click();
      await page.getByRole('link', { name: words.newInvoice }).click();
      await expect(page.getByRole('heading', { level: 1, name: words.newInvoice })).toBeFocused();
      await expect(page.getByRole('button', { name: locale === 'it' ? 'Vai all’anteprima' : 'Go to the preview' })).toBeHidden();
      await page.getByRole('button', { name: words.save }).click();
      await expect(page.getByText(words.customerError)).toBeVisible();
      await page.getByLabel(words.customer, { exact: true }).fill('Cliente');
      await page.getByRole('button', { name: new RegExp(`^Cliente Sintetico S\\.r\\.l\\..*${words.choose}$`) }).first().click();
      await page.getByLabel(words.description).fill('Consulenza di dicembre');
      // Unsaved changes: the skip link (a #fragment) is not leaving the page, so nothing asks.
      let prompts = 0;
      page.on('dialog', dialog => { prompts += 1; void dialog.dismiss(); });
      await page.locator('.skip-link').focus();
      await page.keyboard.press('Enter');
      expect(prompts).toBe(0);
      // UX-11: a refused save focuses the wrong field itself, not a valid one in the same line.
      await page.getByRole('button', { name: words.save }).click();
      await expect(page.getByLabel(words.price)).toBeFocused();
      await page.getByLabel(words.price).fill(locale === 'it' ? '1.000,00' : '1,000.00');
      await expect(page.locator('.editor-preview .document-totals dt', { hasText: words.document }).locator('xpath=following-sibling::dd[1]')).toHaveText(locale === 'it' ? /^1\.042,00\s€$/ : '€1,042.00');
      await expect(page.locator('.editor-form')).toBeVisible();
      await inLanguage(page, locale, 'editor with the live preview');
      // The reasons are the API's text (localised by Accept-Language; the English one names the "Gestione separata").
      for (const summary of await page.locator('.why > summary').all()) await summary.click();
      await expect(page.locator('.editor-form .api-snippet')).toContainText('$OPENFATTURE_TOKEN');
      await expect(page.locator('.editor-form .api-snippet')).not.toContainText('synthetic-browser-token');
      await accessible(page, 'editor with the live preview and every reason open');
      const open = page.locator('.why[open] > summary');
      while (await open.count()) await open.first().click();
      await page.getByRole('button', { name: words.finalize }).click();
      await expect(page.getByRole('dialog', { name: words.dialog })).toBeVisible();
      await inLanguage(page, locale, 'finalize dialog');
      await accessible(page, 'finalize dialog');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      // Every status, in words: what it means and what to do.
      for (const status of STATUSES) {
        await page.goto(`/fatture/${seeded[status]}`);
        const summary = page.locator('.status-summary');
        // In test mode a sent invoice's explanation starts from the simulator (`explainTest`).
        await expect(summary).toContainText(`${status === 'finalized' ? copy.invoices.status[status] : copy.invoices.statusTest[status]}. ${copy.invoices.explainTest[status]}`);
        await inLanguage(page, locale, `invoice ${status}`);
        await accessible(page, `invoice ${status}`);
      }
      // The same screens on a phone, in this language: axe and no sideways scrolling.
      await page.setViewportSize({ width: 390, height: 844 });
      for (const where of [`/fatture/${seeded.rejected}`, '/fatture/nuova', '/clienti']) {
        await page.goto(where);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await accessible(page, `${where} at 390 px`);
        await noOverflow(page, `${where} at 390 px`);
      }
    });
  });
}

test('a viewer can review a draft without a fictitious timeline or a write action', async ({ page }) => {
  await page.route('**/config.json', route => route.fulfill({ json: config }));
  await mockSession(page, 'synthetic-browser-token', origin);
  const api = await mockInvoicesApi(page, { role: 'viewer', seed: data => { seedInvoice(data, 'draft'); seedInvoice(data, 'finalized'); } });
  await page.goto('/fatture/' + api.invoices[0]!.id);
  await expect(page.getByText('Il tuo ruolo consente solo la consultazione delle fatture.')).toBeVisible();
  await expect(page.locator('.document-totals')).toBeVisible();
  await expect(page.locator('.timeline, .editor, .send-panel')).toHaveCount(0);
  await page.goto('/fatture/' + api.invoices[1]!.id);
  await expect(page.locator('.timeline')).toBeVisible();
  await expect(page.locator('.send-panel, .next-step')).toHaveCount(0);
  await page.goto('/fatture/nuova');
  await expect(page.getByRole('heading', { name: /solo la consultazione/ })).toBeVisible();
  await page.locator('.workspace-nav a[href="/clienti"]').click();
  await expect(page.locator('.customer-list')).toBeVisible();
  await expect(page.locator('.invoice-page button')).toHaveCount(0);
  await page.locator('.workspace-nav a[href="/profilo"]').click();
  await expect(page.locator('.profile-page .profile-details, .profile-page dl').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Modifica il profilo' })).toHaveCount(0);
  expect(api.requests.some(call => call.method !== 'GET')).toBe(false);
});

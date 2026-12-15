import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { codiceFiscaleCheckCharacter, createSyntheticIdentifiers } from '@openfatture/domain';
import { accessible } from './support/language';

// The only substitutes are identity (Cognito's test pool and its local "demo" bearer) and the legacy workspace.
// Real HTTP calls for consents, membership, profile, customer, invoice, WASM validation, artifacts and sandbox jobs.
const origin = `http://localhost:${process.env.E2E_WEB_PORT || 5173}`;
const pool = `http://127.0.0.1:${process.env.E2E_COGNITO_PORT || Number(process.env.E2E_API_PORT || 3001) + 5}`;
const identifiers = createSyntheticIdentifiers(1214);
const issuer = identifiers.partitaIva();
const customer = identifiers.partitaIva();
const taxCode = 'XXXMRA80A01H501' + codiceFiscaleCheckCharacter('XXXMRA80A01H501');

test('RF19 through the HTTP API, from invite to rejected, corrected and delivered XML', async ({ context, page, request }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  const calls: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith('/v1/')) {
      calls.push(response.request().method() + ' ' + path);
      if (response.status() >= 400) errors.push(path + ' ' + response.status());
    }
  });
  await context.route('**/config.json', route => route.fulfill({ json: {
    apiBaseUrl: '', apiV1BaseUrl: '/v1', features: { publicDemo: true, multiTenant: true },
    auth: { mode: 'cognito', domain: pool, clientId: 'e2e-web-client', redirectUri: origin + '/auth/callback', logoutUri: origin + '/', signUpEndpoint: pool + '/' },
  } }));
  await context.route('**/api/companies', route => route.fulfill({ json: [] }));
  await context.route('**/v1/**', async route => {
    const req = route.request();
    if (new URL(req.url()).pathname.startsWith('/v1/session')) return route.continue();
    expect(await req.headerValue('authorization')).toMatch(/^Bearer e2e-access-/);
    expect(await req.headerValue('openfatture-version')).toBe('2026-12-01');
    expect(await req.headerValue('openfatture-mode')).not.toBe('live');
    return route.continue({ headers: { ...req.headers(), authorization: 'Bearer demo' } });
  });

  await page.goto('/signup');
  const fill = async (label: string, value: string) => page.getByLabel(label, { exact: true }).fill(value);
  const click = async (name: string) => page.getByRole('button', { name, exact: true }).click();
  await fill('Codice d’invito', 'E2E-INVITE');
  await fill('Email', 'pilot-' + Date.now() + '@example.invalid');
  await fill('Password', 'synthetic for browser tests only');
  for (const box of await page.getByRole('checkbox').all()) await box.check();
  await click('Crea l’account');
  await fill('Codice di verifica', '12 34 56');
  await click('Conferma l’email');
  await click('Accedi e continua');
  // The fake pool has no pre-sign-up Lambda: this is the real first-acceptance API path.
  await expect(page.getByRole('heading', { name: 'Accetta i testi legali' })).toBeVisible();
  for (const box of await page.getByRole('checkbox').all()) await box.check();
  await click('Conferma e continua');
  await page.getByRole('radio', { name: /^Partita IVA forfettaria/ }).check();
  await click('Continua');
  for (const [label, value] of Object.entries({
    'Partita IVA': 'IT ' + issuer, 'Codice fiscale': taxCode, Nome: 'Mario', Cognome: 'Xx',
    'Via o piazza': 'Via di Prova', CAP: '00100', Comune: 'Roma', Provincia: 'rm',
  })) await fill(label, value);
  await page.getByRole('radio', { name: /^Professionista/ }).check();
  await click('Continua');
  await expect(page.locator('[aria-current=step]')).toHaveText('2Fatture');
  await page.goto('/');
  await click('Riprendi la configurazione');
  await page.getByRole('radio', { name: /^Gestione separata INPS/ }).check();
  await page.getByRole('radio', { name: /^Sì, aggiungo il 4%/ }).check();
  await fill('Numero della prossima fattura', '7');
  await page.locator('[name=iban]').fill('IT60 X054 2811 1010 0000 0123 456');
  await page.screenshot({ path: 'test-results/rf19-onboarding.png', fullPage: true });
  await click('Continua');
  const created = page.waitForResponse(r => r.url().endsWith('/v1/companies') && r.status() === 201);
  await click('Crea la mia attività');
  const company = (await (await created).json()).id;
  await page.getByRole('link', { name: 'Crea la prima fattura' }).click();
  const headers = { Authorization: 'Bearer demo', 'OpenFatture-Company': company, 'OpenFatture-Mode': 'test', 'OpenFatture-Version': '2026-12-01' };
  const get = async (path: string) => {
    const response = await request.get(origin + '/v1/' + path, { headers });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  expect((await get('company/profile')).profile).toMatchObject({
    tax_regime: 'RF19', identity: { vat_number: issuer }, forfettario: { inps_recharge: { enabled: true } },
  });
  // Choose manually. Pasting a VAT number into search intentionally requests an external VIES lookup.
  await click('Nuovo cliente');
  await page.getByRole('radio', { name: /^Azienda o professionista/ }).check();
  for (const [label, value] of Object.entries({
    'Nome o ragione sociale': 'Cliente di prova SRL', 'Partita IVA': customer,
    'Via o piazza': 'Via Esempio', CAP: '20100', Comune: 'Milano', Provincia: 'MI',
  })) await fill(label, value);
  await page.getByRole('radio', { name: /^Con un codice destinatario/ }).check();
  await fill('Codice destinatario', 'RC00000');
  await click('Salva il cliente');
  await expect(page.locator('.chosen-customer')).toContainText('Cliente di prova SRL');
  await fill('Descrizione', 'Consulenza di prova');
  await fill('Prezzo unitario (euro)', '1.000,00');
  await expect(page.locator('.document-totals')).toContainText(/1\.042,00/);
  await page.screenshot({ path: 'test-results/rf19-editor.png', fullPage: true });
  await click('Controlla il file');
  await expect(page.locator('.file-ok')).toBeVisible({ timeout: 30_000 });
  await click('Salva la bozza');
  await expect(page).toHaveURL(/\/fatture\/inv_/);
  const path = 'invoices/' + page.url().split('/').pop();
  const draft = await get(path);
  expect(draft).toMatchObject({ status: 'draft', number: null, totals: { document_total: '1042.00' }, payment: { iban: 'IT60X0542811101000000123456' } });
  expect(draft.lines[0].vat.nature).toBe('N2.2');
  await page.reload();
  await expect(page.getByLabel('Descrizione')).toHaveValue('Consulenza di prova');
  await expect(page.locator('.document-totals')).toContainText(/1\.042,00/);
  await click('Finalizza…');
  await page.getByRole('radio', { name: /^Scartata/ }).check();
  await click('Finalizza e invia la prova');
  await expect(page.locator('.status-summary')).toContainText('Scarto simulato', { timeout: 30_000 });
  await expect(page.locator('.sdi-errors a').first()).toHaveAttribute('href', '/docs/it/reference/scarti/00305/');
  const rejected = await get(path);
  expect(rejected).toMatchObject({ number: '7', fiscal_issuance: 'not_issued' });
  // Numbered documents count even without fiscal issuance or payment. A reopened draft drops out again.
  const summaryPath = 'invoices/summary?year=' + rejected.date.slice(0, 4);
  expect(await get(summaryPath)).toMatchObject({ complete: true, count: 1, document_total: '1042.00' });
  await click('Correggi e reinvia');
  await fill('Descrizione', 'Consulenza corretta');
  expect(await get(summaryPath)).toMatchObject({ complete: true, count: 0, document_total: '0.00' });
  await expect(page.locator('.document-lines')).toContainText('Consulenza corretta');
  await click('Finalizza…');
  await click('Finalizza e invia di nuovo la prova');
  await expect(page.locator('.status-summary')).toContainText('Consegna simulata', { timeout: 30_000 });
  await expect(page.locator('.attempts')).toContainText('Tentativo 2 di 2');
  const delivered = await get(path);
  expect(delivered).toMatchObject({ number: rejected.number, date: rejected.date, livemode: false, status: 'delivered', sdi: { attempts: 2 } });
  expect((await get(path + '/transmissions')).data.map((attempt: { state: string }) => attempt.state)).toEqual(['rejected', 'delivered']);
  const downloaded = page.waitForEvent('download');
  await click('Scarica il file XML');
  const file = await downloaded;
  expect(file.suggestedFilename()).toMatch(/^FV-\d{4}-7\.xml$/);
  const xml = await readFile(await file.path(), 'utf8');
  for (const fragment of ['DOCUMENTO DI PROVA', 'Consulenza corretta', '<Numero>7</Numero>', '<ImportoTotaleDocumento>1042.00</ImportoTotaleDocumento>', '<Natura>N2.2</Natura>']) expect(xml).toContain(fragment);
  expect(calls).toContain('POST /v1/me/consents');
  expect(calls).toContain('PATCH /v1/' + path);
  expect(calls).not.toContain('POST /v1/lookups/vat');
  await accessible(page, 'real sandbox delivery');
  await page.screenshot({ path: 'test-results/rf19-delivery.png', fullPage: true });
  expect(errors).toEqual([]);
});

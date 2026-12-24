import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { hostedOwner } from './support/personal';
import { fits, withLocalApi } from './support/teams';

const authorization = 'Bearer user:owner';

async function downloadPdf(page: Page, label: RegExp, name: RegExp) {
  const request = page.waitForEvent('download', { timeout: 15_000 });
  await page.getByRole('button', { name: label }).press('Enter');
  const saved = await request;
  expect(saved.suggestedFilename()).toMatch(name);
  const bytes = await readFile(await saved.path());
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  expect(bytes.subarray(-16).toString().trimEnd()).toMatch(/%%EOF$/);
  await saved.delete();
}

async function connect(page: Page, api: string) {
  const writes: { method: string; path: string; mode: string }[] = [];
  await hostedOwner(page);
  await page.route(/\/v1\/(?:company|me|invoices|customers|products|open_items|transmission_exceptions|live_workspace|purchase_inbox|invoice_submissions|invoice_imports|exports)(?:[/?]|$)/, async route => {
    const current = route.request();
    const { pathname, search } = new URL(current.url());
    if (pathname === '/v1/me/consents') return route.fallback();
    const response = await route.fetch({ url: api + pathname + search, headers: { ...current.headers(), authorization }, maxRedirects: 0 });
    if (current.method() !== 'GET') writes.push({ method: current.method(), path: pathname, mode: current.headers()['openfatture-mode'] });
    await route.fulfill({ response });
  });
  return writes;
}

test('real API presents an unverified RF19 owner with a minimal reference and makes no writes', async ({ request, page }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const headers = { authorization, 'openfatture-company': company, 'openfatture-mode': 'live' };
    const current = async () => (await request.get(api + '/v1/company', { headers })).json();
    const before = await current();
    const profile = await (await request.get(api + '/v1/company/profile?mode=live', { headers })).json();
    const writes = await connect(page, api);
    await page.goto('/');
    await page.getByRole('link', { name: 'Verifica per l’invio reale' }).click();
    const trigger = page.getByRole('button', { name: 'Scarica il riferimento' });
    await expect(trigger).toBeVisible();
    await expect(page.getByRole('button', { name: 'Apri le fatture reali' })).toHaveCount(0);
    const download = page.waitForEvent('download');
    await trigger.click();
    const reference = JSON.parse(await readFile(await (await download).path(), 'utf8'));
    expect(reference).toEqual({ object: 'personal_review_reference.v1', account: before.account, company, profileVersion: profile.version });
    expect(before).toMatchObject({ live_status: 'inactive', live_adapter: null, vat_verification: { state: 'unverified' } });
    expect(await current()).toEqual(before);
    expect(writes).toEqual([]);
    await page.unrouteAll({ behavior: 'wait' });
  });
});

test('RF19 owner numbers a draft and enqueues it once with the local API and XML renderer', async ({ request, page }) => {
  test.setTimeout(60_000);
  await withLocalApi('personal', page.context(), async (api, company) => {
    const headers = { authorization, 'openfatture-company': company, 'openfatture-mode': 'live' };
    const created = await request.post(api + '/v1/invoices', { headers, data: {
      customer: { type: 'it_business', name: 'Cliente Esempio', vat_number: '01234567897',
        address: { street: 'Via Esempio', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' },
        delivery: { recipient_code: 'ABC1234' } },
      lines: [{ description: 'Consulenza', unit_price: '1000.00' }],
    } });
    expect(created.status(), await created.text()).toBe(201);
    const draft = await created.json();
    const path = '/v1/invoices/' + draft.id;
    const keys: string[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().includes(path + '/')) keys.push(request.headers()['idempotency-key']);
    });
    const writes = await connect(page, api);
    await page.goto('/');
    await expect(page.locator('.direct-bar')).toContainText('Invio SdI attivo');
    await page.locator('.invoice-row').click();
    await expect(page.locator('.editor-preview')).toContainText('Cliente Esempio');
    await downloadPdf(page, /^Scarica pro forma$/, /^Pro-forma-\w{8}\.pdf$/);
    await page.getByRole('button', { name: 'Calcola dal totale' }).click();
    const calculator = page.getByRole('dialog');
    await calculator.getByLabel('Totale del documento (euro)').fill('1042');
    await calculator.getByRole('button', { name: 'Calcola il prezzo' }).click();
    await expect(calculator.getByRole('button', { name: 'Usa questo prezzo' })).toBeVisible();
    await calculator.getByRole('button', { name: 'Annulla' }).click();
    await page.getByRole('button', { name: 'Finalizza…' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('ABC1234');
    await fits(page);
    await dialog.getByRole('checkbox').check();
    await dialog.getByRole('button', { name: 'Assegna il numero' }).click();
    await downloadPdf(page, /^Scarica PDF$/, /7\.pdf$/);
    await page.getByRole('button', { name: 'Controlla e invia…' }).click();
    const numbered = await (await request.get(api + path, { headers })).json();
    expect(numbered).toMatchObject({ status: 'finalized', livemode: true, number: '7', fiscal_issuance: 'not_issued', sdi: null });
    expect(numbered.artifacts.canonical.downloaded_at).toBeNull();
    await expect(dialog).toContainText('Cliente Esempio');
    await dialog.getByRole('checkbox').check();
    await dialog.getByRole('button', { name: 'Invia allo SdI' }).click();
    await expect(dialog).toBeHidden();
    const queued = await (await request.get(api + path, { headers })).json();
    expect(queued).toMatchObject({ livemode: true, status: 'submitting', sdi: { adapter: 'sdi-direct', attempts: 1, phase: 'queued' } });
    await expect(page.locator('.attempts')).toBeVisible();
    await expect(page.locator('.status-summary')).toContainText('Puoi chiudere');
    await page.getByRole('link', { name: 'Vai all’elenco fatture' }).click();
    await expect(page.locator('.invoice-row')).toContainText('In invio');
    await page.reload();
    await expect(page.locator('.invoice-row')).toContainText('In invio');
    await page.setViewportSize({ width: 360, height: 800 });
    await fits(page);
    await downloadPdf(page, /Scarica PDF · 7 · Cliente Esempio/, /7\.pdf$/);
    await expect(page).toHaveURL(/\/reale\/fatture$/);
    expect(await (await request.get(api + path, { headers })).json()).toMatchObject({
      version: queued.version, status: 'submitting', sdi: { attempts: 1 }, artifacts: { canonical: { downloaded_at: null } },
    });
    expect(keys).toEqual([expect.stringContaining(draft.id), expect.stringContaining(draft.id)]);
    expect(new Set(keys).size).toBe(2);
    expect(writes.filter(item => item.path.startsWith(path))).toEqual([
      { method: 'PATCH', path, mode: 'live' },
      { method: 'POST', path: path + '/finalize', mode: 'live' },
      { method: 'POST', path: path + '/send', mode: 'live' },
    ]);
    expect((await request.get(api + path, { headers: { ...headers, 'openfatture-mode': 'test' } })).status()).toBe(404);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--active');
});

test('production navigation, profile edits, catalogue and studio use the live ledger only', async ({ request, page }) => {
  test.setTimeout(75_000);
  await withLocalApi('personal', page.context(), async (api, company) => {
    const headers = { authorization, 'openfatture-company': company, 'openfatture-mode': 'live' };
    const get = async (path: string, mode = 'live') => {
      const response = await request.get(api + '/v1/' + path, { headers: { ...headers, 'openfatture-mode': mode } });
      expect(response.status()).toBe(200);
      return response.json();
    };
    const practice = await get('company/profile', 'test');
    const before = await get('company/profile');
    const writes = await connect(page, api);
    const modes: (string | undefined)[] = [];
    page.on('request', request => {
      if (/^\/v1\/(company|products|invoices|customers|open_items|live_workspace|purchase_inbox|transmission_exceptions)(\/|$)/.test(new URL(request.url()).pathname)) {
        modes.push(request.headers()['openfatture-mode']);
      }
    });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/');
    const nav = page.locator('.direct-nav');
    await expect(nav.getByRole('link')).toHaveText([
      'Inizio', 'Fatture', 'Preventivi', 'Fatture ricevute', 'Acquisti esteri', 'Scadenziario', 'Clienti', 'Catalogo', 'Profilo', 'Persone', 'Sviluppatori', 'Studio',
    ]);
    await expect(page.locator('.year-summary')).toContainText('Riepilogo');
    await fits(page);
    const open = async (name: string) => {
      await nav.getByRole('link', { name, exact: true }).click();
      await expect(nav.locator('a[aria-current=page]')).toHaveText(name);
      await expect(page.locator('.test-banner')).toHaveCount(0);
    };
    await open('Preventivi');
    await expect(page).toHaveURL(/\/reale\/preventivi$/);
    await expect(page.getByRole('link', { name: 'Nuovo preventivo', exact: true })).toBeVisible();
    await fits(page);
    await open('Scadenziario');
    await expect(page.locator('.cash .next-step')).toHaveText('Nessun documento corrispondente in questa pagina.');
    await fits(page);
    await open('Profilo');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Profilo fiscale', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Modifica il profilo' }).click();
    await expect(page.getByLabel('Partita IVA', { exact: true })).not.toBeEditable();
    await page.getByRole('radio', { name: 'La pago io' }).check();
    const update = page.waitForRequest(r => r.method() === 'PATCH' && r.url().includes('/v1/company/profile'));
    await page.getByRole('button', { name: 'Salva le modifiche' }).click();
    const saved = await update;
    expect(new URL(saved.url()).searchParams.get('mode')).toBe('live');
    expect(saved.headers()['if-match']).toBe('"' + before.version + '"');
    expect(saved.postDataJSON()).toEqual({ forfettario: { stamp_duty_policy: 'absorb' } });
    await expect(page.getByText('Profilo fiscale aggiornato.')).toBeVisible();
    expect((await get('company/profile')).profile.forfettario.stamp_duty_policy).toBe('absorb');
    expect(await get('company/profile', 'test')).toEqual(practice);
    await open('Catalogo');
    await page.getByRole('button', { name: 'Nuova voce' }).click();
    await page.getByLabel('Descrizione', { exact: true }).fill('Prestazione di esempio');
    await page.getByLabel('Prezzo unitario (euro)').fill('90');
    await page.getByRole('button', { name: 'Nuova voce' }).click();
    await expect(page.locator('.catalogue-page strong').filter({ hasText: 'Prestazione di esempio' })).toBeVisible();
    expect((await get('products')).data).toMatchObject([{ livemode: true, name: 'Prestazione di esempio' }]);
    expect((await get('products', 'test')).data).toEqual([]);
    await open('Studio');
    await expect(page.locator('.studio-row dl')).toBeVisible();
    await expect(page.locator('.studio-row .work-figures')).toHaveCount(2);
    await fits(page);
    await open('Inizio');
    await page.getByRole('link', { name: 'Nuova fattura' }).click();
    await page.getByRole('button', { name: 'Dal listino' }).click();
    await page.getByRole('button', { name: /Inserisci.*Prestazione/ }).click();
    await expect(page.getByLabel('Descrizione', { exact: true })).toHaveValue('Prestazione di esempio');
    expect(modes.length).toBeGreaterThan(5);
    expect(new Set(modes)).toEqual(new Set(['live']));
    expect(writes).toEqual([
      { method: 'PATCH', path: '/v1/company/profile', mode: 'live' },
      { method: 'POST', path: '/v1/products', mode: 'live' },
    ]);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--active');
});

test('live follow-up takes responsibility without changing any invoice or transmission', async ({ request, page }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const headers = { authorization, 'openfatture-company': company, 'openfatture-mode': 'live' };
    const created = await request.post(api + '/v1/invoices', { headers, data: {
      customer: { type: 'it_business', name: 'Cliente Esempio', vat_number: '01234567897',
        address: { street: 'Via Esempio', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' },
        delivery: { recipient_code: 'ABC1234' } },
      lines: [{ description: 'Consulenza', unit_price: '1000.00' }],
    } });
    expect(created.status()).toBe(201);
    const id = (await created.json()).id;
    const invoice = api + '/v1/invoices/' + id;
    expect((await request.post(invoice + '/finalize', { headers })).status()).toBe(200);
    expect((await request.post(invoice + '/send', { headers, data: {} })).status()).toBe(200);
    const before = await (await request.get(invoice, { headers })).json();
    const writes = await connect(page, api);
    await page.goto('/');
    await page.locator('.workspace-nav a[href="/reale/fatture"]').click();
    await page.getByRole('button', { name: 'Da verificare', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Invii da verificare' });
    await expect(panel).toContainText('Invio in sospeso da almeno 30 minuti');
    await page.setViewportSize({ width: 390, height: 800 });
    await fits(page);
    await panel.getByRole('button', { name: 'Prendi in carico' }).click();
    await expect(panel).toContainText('In carico a');
    await expect(panel.getByRole('button', { name: 'Prendi in carico' })).toHaveCount(0);
    expect(writes).toEqual([{ method: 'POST', mode: 'live', path: expect.stringMatching(/^\/v1\/transmission_exceptions\/tex_.*\/acknowledge$/) }]);
    expect(await (await request.get(invoice, { headers })).json()).toEqual(before);
    const attempts = page.waitForResponse(res => res.url().endsWith('/invoices/' + id + '/transmissions'));
    await panel.getByRole('link').click();
    await expect(page).toHaveURL(new RegExp('/reale/fatture/' + id));
    expect((await attempts).status()).toBe(200);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--active', '--age-queue');
});

test('live XML comparison flags an unrelated issuer and test marker without storing or submitting a file', async ({ page }) => {
  await withLocalApi('personal', page.context(), async api => {
    const writes = await connect(page, api);
    const input = (await readFile('packages/fatturapa/test/fixtures/golden/srl-22.xml', 'utf8'))
      .replace('</DatiGeneraliDocumento>', '<Causale>DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI</Causale></DatiGeneraliDocumento>');
    await page.goto('/');
    await page.locator('.workspace-nav a[href="/reale/fatture"]').click();
    await page.getByRole('button', { name: 'Confronta XML' }).click();
    const panel = page.getByRole('region', { name: 'Confronta un file già numerato' });
    const picker = panel.getByLabel(/XML originale/);
    const file = { name: 'invoice.xml', mimeType: 'application/xml', buffer: Buffer.from(input) };
    await picker.setInputFiles({ ...file, buffer: Buffer.alloc(0) });
    await expect(panel.getByRole('button', { name: 'Verifica file' })).toBeDisabled();
    await picker.setInputFiles(file);
    expect(writes).toEqual([]);
    await panel.getByRole('button', { name: 'Verifica file' }).click();
    await expect(panel).toContainText('Verifica il cedente');
    await expect(panel).toContainText('file di prova');
    await expect(panel).toContainText('FV-12/2026');
    await expect(panel).toContainText('1878.80 EUR');
    await panel.getByText('Codici e impronte').click();
    await expect(panel).toContainText('test_marker');
    await page.setViewportSize({ width: 390, height: 800 });
    await fits(page);
    await panel.getByRole('checkbox').check();
    await expect(panel).not.toContainText('1878.80');
    await picker.setInputFiles({ ...file, name: 'other.xml' });
    await expect(panel.getByRole('checkbox')).not.toBeChecked();
    expect(writes).toEqual([{ method: 'POST', mode: 'live', path: '/v1/invoice_submissions/preview' }]);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--active');
});

test('live historical files stay outside the invoice list and can be verified and downloaded on a phone', async ({ page }) => {
  await withLocalApi('personal', page.context(), async api => {
    const writes = await connect(page, api);
    const input = (await readFile('packages/fatturapa/test/fixtures/golden/srl-22.xml', 'utf8')).replaceAll('20150261996', '12345678903');
    await page.goto('/');
    await page.locator('.workspace-nav a[href="/reale/fatture"]').click();
    await page.getByRole('button', { name: 'Storico', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Fatture importate' });
    await expect(panel).toContainText('Nessun documento importato');
    await panel.getByRole('button', { name: 'Importa da Aruba' }).click();
    await panel.getByLabel('Identificativo Aruba').fill('sale:1');
    await panel.getByLabel(/XML originale/).setInputFiles({ name: 'source.xml', mimeType: 'application/xml', buffer: Buffer.from(input) });
    await expect(panel.getByRole('button', { name: 'Salva senza inviare' })).toBeDisabled();
    await panel.getByRole('checkbox').check();
    await page.setViewportSize({ width: 390, height: 800 });
    await fits(page);
    await panel.getByRole('button', { name: 'Salva senza inviare' }).click();
    await expect(panel).toContainText('FV-12/2026');
    await panel.getByText(/File e controlli/).click();
    await expect(panel).toContainText('missing_notice');
    await fits(page);
    const original = page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Scarica file 0' }).click();
    const saved = await original;
    expect(await readFile(await saved.path(), 'utf8')).toBe(input);
    await saved.delete();
    const manifest = page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Scarica manifesto' }).click();
    const report = await manifest;
    const [snapshot, part] = (await readFile(await report.path(), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(snapshot).toMatchObject({ entries: 1, livemode: true });
    expect(part.data[0].record_sha256).toBe(snapshot.root_sha256);
    expect(part.data[0].dispatch_allowed).toBe(false);
    await report.delete();
    expect(writes).toEqual([{ method: 'POST', mode: 'live', path: '/v1/invoice_imports' }, { method: 'POST', mode: 'live', path: '/v1/exports' }]);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--active');
});

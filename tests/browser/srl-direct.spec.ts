import { expect, test, type Page } from '@playwright/test';
import { accessible, chooseLanguage, inLanguage, type Locale } from './support/language';
import { hostedOwner } from './support/personal';
import { fits, withLocalApi } from './support/teams';

const headers = (company: string) => ({
  authorization: 'Bearer user:owner', 'openfatture-company': company, 'openfatture-mode': 'live',
});
const draft = {
  customer: { type: 'it_business', name: 'Cliente Esempio', vat_number: '01234567897',
    address: { street: 'Via Esempio', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' },
    delivery: { recipient_code: 'ABC1234' } },
  lines: [{ description: 'Consulenza', unit_price: '100.00', vat: { rate: '22.00' } }],
};
const menu = (page: Page, name: string) => page.locator(`.workspace-nav a[href="/reale/${name}"]`);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
async function connect(page: Page, api: string, company: string, locale: Locale) {
  const calls: { method: string; path: string; status: number; body?: Record<string, unknown> }[] = [];
  const controls = { wrongMode: false, stale: false };
  await chooseLanguage(page, locale);
  await hostedOwner(page);
  await page.route(/\/v1\/.*/, async route => {
    const current = route.request();
    const { pathname, search } = new URL(current.url());
    if (pathname === '/v1/me/consents' || pathname.startsWith('/v1/session/')) return route.fallback();
    const actual = current.headers();
    if (!pathname.startsWith('/v1/me') && !pathname.startsWith('/v1/meta/')) {
      expect(actual['openfatture-mode'], pathname).toBe('live');
      expect(actual['openfatture-company'], pathname).toBe(company);
    }
    const response = await route.fetch({ url: api + pathname + search, headers: { ...actual, authorization: 'Bearer user:owner' }, maxRedirects: 0 });
    calls.push({ method: current.method(), path: pathname, status: response.status(), body: current.postData() ? current.postDataJSON() : undefined });
    if (controls.wrongMode && current.method() === 'GET' && pathname.endsWith('/numbering_series')) {
      const result = await response.json();
      result.data[0].livemode = false;
      return route.fulfill({ json: result });
    }
    if (controls.stale && pathname.endsWith('/receiving_route')) {
      return route.fulfill({ json: { ...await response.json(), activated_at: '2025-01-03T12:00:00.000Z' } });
    }
    await route.fulfill({ response });
  });
  await page.goto('/');
  await expect(page.locator('.direct-bar')).toContainText('12345678903');
  await expect(page.locator('.test-banner')).toHaveCount(0);
  return { calls, controls };
}

test('verified S.r.l. opens a live series, detects a numbering race and reviews the numbered TD02 separately', async ({ request, page }) => {
  test.setTimeout(100_000);
  await withLocalApi('personal', page.context(), async (api, company) => {
    const auth = headers(company);
    const save = async (data: object) => {
      const response = await request.post(api + '/v1/invoices', { headers: auth, data });
      expect(response.status(), await response.text()).toBe(201);
      return response.json();
    };
    const first = await save(draft);
    const path = '/v1/invoices/' + first.id;
    const { calls, controls } = await connect(page, api, company, 'it');
    await menu(page, 'profilo').click();
    const section = page.locator('section[aria-labelledby="series-title"]');
    await expect(section).toContainText('Sezionali fiscali');
    await expect(page.locator('main')).not.toContainText('Modalità test');
    await expect(page.locator('main')).toContainText('Esempio SRL');
    const add = section.getByRole('button', { name: 'Aggiungi sezionale' });
    await add.click();
    await section.locator('[name=code]').fill('01');
    await expect(add).toBeDisabled();
    await section.getByRole('checkbox').check();
    await section.locator('[name=digits]').fill('3');
    await expect(add).toBeDisabled();
    await section.getByRole('checkbox').check();
    await page.setViewportSize({ width: 360, height: 900 });
    await fits(page);
    await accessible(page, 'live series');
    await add.click();
    await expect(section).toContainText('001/01');
    await menu(page, 'fatture').click();
    await page.locator('.invoice-row').click();
    await page.locator('[name=series]').selectOption('01');
    await page.locator('[name=document]').selectOption('TD02');
    await expect(page.locator('[name=operation] option[value=RF11]')).toBeDisabled();
    await button(page, 'Vai all’anteprima').click();
    await button(page, 'Finalizza…').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('001/01');
    await expect(dialog).toContainText('TD02');
    await expect(dialog).toContainText('RF01');
    await expect(dialog).toContainText('122,00');
    await fits(page);
    await inLanguage(page, 'it', 'live number');
    await accessible(page, 'live number');
    const confirmNumber = async () => {
      await dialog.getByRole('checkbox').check();
      await button(page, 'Assegna il numero').click();
    };
    const other = await save({ ...draft, series: '01' });
    const raced = await request.post(api + '/v1/invoices/' + other.id + '/finalize', { headers: auth, data: {} });
    expect(raced.status(), await raced.text()).toBe(200);
    expect((await raced.json()).number).toBe('001/01');
    await confirmNumber();
    await expect(dialog.getByRole('alert')).toBeVisible();
    const stored = async () => (await request.get(api + path, { headers: auth })).json();
    expect(await stored()).toMatchObject({ status: 'draft', number: null, document_type: 'TD02' });
    await button(page, 'Annulla').click();
    await button(page, 'Finalizza…').click();
    await expect(dialog).toContainText('002/01');
    await confirmNumber();
    await expect(dialog).toHaveCount(0);
    const numbered = await stored();
    expect(numbered).toMatchObject({ number: '002/01', status: 'finalized', sdi: null });
    await button(page, 'Controlla e invia…').click();
    await expect(dialog).toContainText('002/01');
    controls.stale = true;
    await dialog.getByRole('checkbox').check();
    await button(page, 'Invia allo SdI').click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    expect(calls.filter(r => r.path.endsWith('/send'))).toHaveLength(0);
    await button(page, 'Annulla').click();
    controls.stale = false;
    await button(page, 'Controlla e invia…').click();
    await dialog.getByRole('checkbox').check();
    await button(page, 'Invia allo SdI').click();
    await expect(dialog).toHaveCount(0);
    expect(await stored()).toMatchObject({ status: 'submitting', sdi: { attempts: 1, phase: 'queued' } });
    expect(calls.filter(r => r.path.endsWith('/send'))).toHaveLength(1);
    expect(calls.filter(r => r.path.endsWith('/finalize')).map(r => r.body?.expected_number)).toEqual(['001/01', '002/01']);
    for (const call of calls.filter(r => r.status < 300 && /\/(send|finalize)$/.test(r.path))) {
      expect(call.body).toEqual({ expected_number: '002/01', expected_review_hash: numbered.review_hash,
        expected_date: numbered.date, expected_total: '122.00' });
    }
    const otherMode = await request.get(api + '/v1/numbering_series', { headers: { ...auth, 'openfatture-mode': 'test' } });
    expect((await otherMode.json()).data.map((v: { code: string }) => v.code)).toEqual(['FV']);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--srl', '--active');
});

test('a live SRL owner reviews a linked correction with a simulated direct receipt and cannot submit the original again', async ({ request, page }) => {
  test.setTimeout(90_000);
  await withLocalApi('activity', page.context(), async (api, company) => {
    const { calls } = await connect(page, api, company, 'en');
    await menu(page, 'fatture').click();
    await page.locator('.invoice-row').first().click();
    const id = page.url().split('/').pop()!;
    const auth = headers(company);
    const source = api + '/v1/invoices/' + id;
    const before = await (await request.get(source, { headers: auth })).json();
    expect(before.status).toBe('delivered');
    const original = before.number;
    await button(page, 'TD04 · Credit note').click();
    await expect(page.getByRole('heading', { name: 'TD04 · Credit note' })).toBeVisible();
    const link = page.getByRole('link', { name: /Linked document/ });
    await expect(link).toHaveAttribute('href', '/reale/fatture/' + id);
    await expect(page.locator('[name=document]')).toBeDisabled();
    await expect(page.locator('[name=operation]')).toBeDisabled();
    await expect(page.locator('.editor-preview')).toContainText('61.00');
    await button(page, 'Finalize…').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('432123456789');
    await expect(dialog).toContainText('TD04');
    await inLanguage(page, 'en', 'live note');
    await dialog.getByRole('checkbox').check();
    await button(page, 'Assign number').click();
    await button(page, 'Review and send…').click();
    await expect(dialog).toContainText('Send the note to SdI');
    await expect(dialog).toContainText('432123456789');
    await dialog.getByRole('checkbox').check();
    await button(page, 'Send to SdI').click();
    await expect(dialog).toHaveCount(0);
    const note = (await (await request.get(api + '/v1/invoices/' + page.url().split('/').pop(), { headers: auth })).json());
    expect(note).toMatchObject({ origin_invoice: id, related_document: { number: original }, status: 'submitting', sdi: { attempts: 1 } });
    expect(note.number).not.toEqual(original);
    await link.click();
    await expect(page).toHaveURL(new RegExp('/reale/fatture/' + id + '$'));
    await expect(button(page, 'Review and send…')).toHaveCount(0);
    expect(await (await request.get(source, { headers: auth })).json()).toEqual(before);
    expect(calls.filter(r => r.path.endsWith('/send')).map(r => r.path)).toEqual(['/v1/invoices/' + note.id + '/send']);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--srl', '--active');
});

test('refuses a crossed test register and reviews the enabled travel regime after refreshing', async ({ request, page }) => {
  test.setTimeout(80_000);
  await withLocalApi('personal', page.context(), async (api, company) => {
    const response = await request.post(api + '/v1/invoices', { headers: headers(company), data: {
      ...draft, operation_regime: 'RF11', lines: [{ description: 'Quota viaggio', unit_price: '600.50',
        vat: { rate: '0.00', nature: 'N5', legal_reference: 'Art. 74-ter' } }],
    } });
    expect(response.status(), await response.text()).toBe(201);
    const { controls, calls } = await connect(page, api, company, 'en');
    controls.wrongMode = true;
    await page.locator('.invoice-row').click();
    const finalize = button(page, 'Finalize…');
    await expect(page.locator('.editor-form [role=alert]')).toBeVisible({ timeout: 20_000 });
    await expect(finalize).toBeDisabled();
    controls.wrongMode = false;
    await page.reload();
    await expect(page.locator('[name=operation]')).toHaveValue('RF11');
    await expect(page.locator('.editor-preview')).toContainText('600.50');
    await finalize.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('RF11');
    await expect(dialog).toContainText('TD01');
    await dialog.getByRole('checkbox').check();
    await button(page, 'Assign number').click();
    await expect(button(page, 'Review and send…')).toBeVisible();
    expect(calls.filter(row => row.path.endsWith('/send'))).toHaveLength(0);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--srl', '--active');
});

test('edits the live fiscal profile, creates a new RF18 draft and checks NB1 without sending it', async ({ request, page }) => {
  test.setTimeout(75_000);
  await withLocalApi('personal', page.context(), async (api, company) => {
    const auth = headers(company);
    const practice = async () => (await request.get(api + '/v1/company/profile?mode=test', {
      headers: { ...auth, 'openfatture-mode': 'test' },
    })).json();
    const before = await practice();
    const buyer = await request.post(api + '/v1/customers', { headers: auth, data: draft.customer });
    expect(buyer.status(), await buyer.text()).toBe(201);
    const { calls } = await connect(page, api, company, 'it');
    await menu(page, 'profilo').click();
    await button(page, 'Modifica il profilo').click();
    await expect(page.locator('[name=denomination]')).toHaveAttribute('readonly');
    await page.locator('[name=street_number]').fill('63');
    await button(page, 'Salva le modifiche').click();
    await expect(button(page, 'Modifica il profilo')).toBeVisible();
    expect(calls.find(c => c.method === 'PATCH' && c.path === '/v1/company/profile')?.body).toEqual({ seat: { street_number: '63' } });
    expect(await practice()).toEqual(before);
    await menu(page, 'fatture').click();
    await page.getByRole('link', { name: /Nuova fattura|Crea la prima fattura/ }).first().click();
    await page.locator('[name=customer]').fill('Cliente');
    await page.locator('.customer-results button').filter({ hasText: 'Cliente Esempio' }).click({ timeout: 8000 });
    await page.locator('[name=operation]').selectOption('RF18');
    await page.getByLabel('Descrizione').fill('Copertura');
    await page.getByLabel('Prezzo unitario (euro)').fill('120');
    await page.getByLabel('Aliquota IVA', { exact: true }).selectOption('0.00');
    await page.getByLabel('Natura IVA', { exact: true }).selectOption('N4');
    await page.getByLabel('Riferimento normativo', { exact: true }).fill('Art. 10');
    await page.locator('[name=nb1]').check();
    await button(page, 'Controlla il file').click();
    await expect(page.locator('.file-ok')).toBeVisible({ timeout: 15_000 });
    await button(page, 'Salva la bozza').click();
    await expect(page).toHaveURL(/\/reale\/fatture\/inv_/);
    const id = page.url().split('/').pop()!;
    const saved = await request.get(api + '/v1/invoices/' + id, { headers: auth });
    expect(await saved.json()).toMatchObject({
      status: 'draft', number: null, operation_regime: 'RF18', tax_regime: 'RF18', livemode: true, sdi: null,
      altri_dati_gestionali: [{ type: 'NB1' }], totals: { document_total: '120.00' },
    });
    expect(calls.some(r => /\/(send|finalize|xml)$/.test(r.path))).toBe(false);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--srl', '--active');
});

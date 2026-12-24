import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { liveTeam, sale } from './support/live-team';
import { fits, test, withLocalApi } from './support/teams';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const nav = (page: Page, live = false) => page.locator('.workspace-nav a[href="' + (live ? '/reale' : '') + '/preventivi"]');
const valid = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(new Date(Date.now() + 14 * 86400_000));
const proof = Buffer.from('Synthetic buyer accepted these terms.');
const sha = createHash('sha256').update(proof).digest('hex');
const file = { name: 'local-evidence.txt', mimeType: 'text/plain', buffer: proof };

async function decide(page: Page, en: boolean) {
  const panel = page.getByRole('form', { name: en ? 'Record a decision' : 'Registra l’esito' });
  await expect(panel).toBeVisible();
  const submit = panel.getByRole('button', { name: en ? 'Record a decision' : 'Registra l’esito' });
  await expect(submit).toBeDisabled();
  await panel.getByRole('combobox').nth(0).selectOption('accept');
  await panel.getByRole('combobox').nth(1).selectOption('email');
  await panel.locator('[name=offerEvidence]').setInputFiles(file);
  await expect(panel.locator('code')).toHaveText(sha);
  await panel.getByRole('checkbox').check();
  await panel.getByRole('combobox').nth(1).selectOption('signed_form');
  await expect(submit).toBeDisabled();
  await panel.getByRole('checkbox').check();
  await submit.click();
}

for (const locale of ['it', 'en'] as const) test(locale + ' · quote, original PDF, local evidence and a single commercial draft on mobile', async ({ team, page }) => {
  test.setTimeout(110_000);
  const en = locale === 'en';
  const { id } = await team.post('owner', '/companies', { display_name: 'Studio', sandbox_only: true, preset: 'srl' });
  const customer = await team.post('owner', '/customers', sale.customer, id);
  const calls = await team.browser(page, 'owner', locale);
  await page.setViewportSize({ width: 360, height: 840 });
  await nav(page).click();
  await page.getByRole('link', { name: en ? 'New quote' : 'Nuovo preventivo', exact: true }).click();
  await page.locator('.customer-results button').first().click();
  await page.locator('.editor-line').getByLabel(en ? 'Description' : 'Descrizione').fill('Assistenza');
  await page.locator('.editor-line').getByLabel(en ? 'Unit price (euro)' : 'Prezzo unitario (euro)').fill('100');
  await page.getByLabel(en ? 'VAT rate' : 'Aliquota IVA', { exact: true }).selectOption('22.00');
  await page.locator('#payment-method').selectOption('MP01');
  await expect(page.locator('[name=series]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /(?:Save draft|Salva la bozza|Finalizz|Finalize)/ })).toHaveCount(0);
  await button(page, en ? 'Go to the preview' : 'Vai all’anteprima').click();
  const form = page.locator('form.trade-form');
  await form.locator('[name=offerReference]').fill('OFF-2026/42');
  await form.locator('[name=offerExpiry]').fill(valid());
  await expect(form).toContainText('122');
  await form.getByRole('checkbox').check();
  await form.locator('[name=offerReference]').fill('OFF-2026/43');
  await expect(form.getByRole('button')).toBeDisabled();
  await form.getByRole('checkbox').check();
  await fits(page);
  await accessible(page, 'review quote');
  const sent = page.waitForResponse(r => r.url().endsWith('/v1/quotes') && r.request().method() === 'POST');
  await form.getByRole('button').click();
  const response = await sent;
  expect(response.status(), await response.text()).toBe(201);
  const quote = await response.json();
  expect(quote).toMatchObject({ company: id, livemode: false, offer: { customer: customer.id } });
  await expect(page.locator('.trade-sheet')).toContainText('Assistenza');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('OFF-2026/43');
  await fits(page);
  await inLanguage(page, locale, 'commercial offer');
  await accessible(page, 'commercial offer');
  if (!en) await page.locator('.trade-grid').screenshot({ path: 'test-results/quote-it.png' });
  const download = page.waitForEvent('download');
  await button(page, en ? 'Download quote PDF' : 'Scarica PDF del preventivo').click();
  const pdf = await download;
  expect(pdf.suggestedFilename()).toMatch(/^TEST-Preventivo-[A-Z0-9]{8}\.pdf$/);
  expect((await readFile(await pdf.path())).subarray(0, 5).toString()).toBe('%PDF-');
  const reported = page.waitForRequest(r => r.url().endsWith('/decisions'));
  await decide(page, en);
  const decision = (await reported).postDataJSON();
  expect(decision).toMatchObject({ evidence_sha256: sha, quote_sha256: quote.quote_sha256, channel: 'signed_form' });
  expect(JSON.stringify(decision)).not.toMatch(/Synthetic buyer|local-evidence|base64/);
  const name = en ? 'Create invoice draft' : 'Crea bozza di fattura';
  const conversion = page.getByRole('form', { name });
  await expect(conversion).toBeVisible();
  expect(calls.some(r => r.path === '/v1/invoices' && r.method === 'POST')).toBe(false);
  await conversion.getByRole('checkbox').check();
  const linked = page.waitForResponse(r => r.url().endsWith('/draft'));
  await conversion.getByRole('button').click();
  const reply = await linked;
  expect(reply.status(), await reply.text()).toBe(200);
  const result = await reply.json();
  await page.getByRole('link', { name: en ? 'Open invoice' : 'Apri fattura' }).click();
  await expect(page).toHaveURL(new RegExp('/fatture/' + result.conversion.invoice + '$'));
  await page.locator('.quote-origin a').click();
  await expect(page.locator('[data-quote=converted]')).toBeVisible();
  await expect(conversion).toHaveCount(0);
  await nav(page).click();
  const filter = page.locator('.trade-tools select');
  await filter.selectOption('accepted');
  await expect(page.locator('.trade-list')).toHaveCount(0);
  await filter.selectOption('converted');
  await expect(page.locator('.trade-list a')).toHaveCount(1);
  await fits(page);
  expect(calls.filter(r => r.path.endsWith('/draft'))).toHaveLength(1);
  expect(calls.some(r => r.mode === 'live' || /\/(send|finalize)$/.test(r.path))).toBe(false);
});

test('a live quote reviewer can decide without fetching the invoice directory or editing the offer', async ({ request, page }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    await t.join('reviewer', 'member', ['quotes:decide']);
    const headers = t.headers('owner');
    const preview = await request.post(t.root + '/invoices/preview', { headers, data: sale });
    expect(preview.status()).toBe(200);
    const offer = await request.post(t.root + '/quotes', { headers, data: {
      offer: sale, reference: 'LIVE-42', valid_until: valid(), review_hash: (await preview.json()).review_hash,
    } });
    expect(offer.status(), await offer.text()).toBe(201);
    const { enter, calls } = await t.connect(page, 'reviewer', 'en');
    await enter();
    await nav(page, true).click();
    await expect(page.locator('.workspace-nav a[href="/reale/fatture"]')).toHaveCount(0);
    await expect(page.locator('[href$="/preventivi/nuovo"]')).toHaveCount(0);
    await page.locator('.trade-list a').click();
    await decide(page, true);
    await expect(page.locator('[data-quote=accepted]')).toHaveCount(1);
    await expect(button(page, 'Create invoice draft')).toHaveCount(0);
    expect(calls.filter(r => r.path.startsWith('/v1/quotes')).every(r => r.mode === 'live' && r.company === company)).toBe(true);
    expect(calls.some(r => /^\/v1\/(invoices|customers|company\/profile|received_invoices)/.test(r.path))).toBe(false);
    expect(calls.filter(r => r.method === 'POST').map(r => r.path)).toEqual(['/v1/quotes/' + (await offer.json()).id + '/decisions']);
  }, '--srl', '--active');
});

test('a live preparer with no directory or profile can quote an inline buyer, and must review a changed grant', async ({ request, page }) => {
  test.setTimeout(75_000);
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    await t.join('preparer', 'member', ['quotes:write', 'invoices:read']);
    const { enter, calls, control } = await t.connect(page, 'preparer', 'it');
    await enter();
    await nav(page, true).click();
    await page.getByRole('link', { name: 'Nuovo preventivo', exact: true }).click();
    await button(page, 'Inserisci destinatario').click();
    await page.getByRole('radio', { name: /Azienda o professionista/ }).check();
    const { name, vat_number, address } = sale.customer;
    for (const [field, value] of Object.entries({ name, vat_number, ...address })) {
      await page.locator(`.customer-form input[name="${field}"]`).fill(value);
    }
    await page.getByRole('radio', { name: /Con un codice destinatario/ }).check();
    await page.getByLabel('Codice destinatario', { exact: true }).fill('RC00000');
    await button(page, 'Usa nel preventivo').click();
    await page.locator('.editor-line').getByLabel('Descrizione').fill('Assistenza');
    await page.locator('.editor-line').getByLabel('Prezzo unitario (euro)').fill('100');
    await page.locator('#payment-method').selectOption('MP01');
    await page.getByLabel('Aliquota IVA', { exact: true }).selectOption('22.00');
    const form = page.locator('form.trade-form');
    await form.locator('[name=offerReference]').fill('OFF-2026/44');
    await form.locator('[name=offerExpiry]').fill(valid());
    await expect(form).toContainText('122');
    await form.getByRole('checkbox').check();
    control.change = true;
    await form.getByRole('button').click();
    await expect(form.getByRole('alert')).toBeVisible();
    expect(calls.some(r => /^\/v1\/(customers|company\/profile|numbering_series)/.test(r.path))).toBe(false);
    expect(calls.some(r => r.method === 'POST' && r.path !== '/v1/invoices/preview')).toBe(false);
    expect(calls.some(r => r.path === '/v1/invoices/preview' && r.status === 200 && r.mode === 'live')).toBe(true);
  }, '--srl', '--active');
});

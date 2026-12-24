import { expect, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { liveTeam } from './support/live-team';
import { day, nav, proposal, registerLive, registerTeam } from './support/deliveries';
import { fits, test, withLocalApi } from './support/teams';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const form = (page: Page) => page.locator('.shipment-form');
const field = (page: Page, name: string) => form(page).locator('[name="' + name + '"]');
async function enter(page: Page, en: boolean, ref: string) {
  await field(page, 'reference').fill(ref);
  await page.locator('.customer-results button').first().click();
  await expect(field(page, 'to_street')).toHaveValue('Via Esempio');
  await field(page, 'to_street').fill('Via Prima');
  await button(page, en ? 'Use buyer address' : 'Usa indirizzo del cliente').click();
  await expect(field(page, 'to_street')).toHaveValue('Via Esempio');
  await field(page, 'to_street').fill('Via Magazzino');
  await field(page, 'appearance').fill('Scatole');
  await field(page, 'description-0').fill('Carta');
  await field(page, 'qty-0').fill(en ? '3.25' : '3,25');
  await field(page, 'price-0').fill(en ? '8.20' : '8,20');
  await field(page, 'vat-0').selectOption('22.00');
}

for (const lang of ['it', 'en'] as const) test(lang + ' · prepare and revise a shipment with a saved business, separate destination and carrier', async ({ team, page }) => {
  test.setTimeout(120_000);
  const en = lang === 'en';
  const t = await registerTeam(team);
  const calls = await team.browser(page, 'owner', lang);
  await page.setViewportSize({ width: 360, height: 840 });
  await nav(page).click();
  const link = page.getByRole('link', { name: en ? 'New delivery note' : 'Nuovo DDT', exact: true });
  await link.click();
  const submit = form(page).locator('button[type=submit]');
  await submit.click();
  await expect(field(page, 'reference')).toBeFocused();
  await expect(form(page).getByRole('alert')).toBeVisible();
  expect(calls.filter(r => r.method === 'POST' && r.path === '/v1/delivery_notes')).toHaveLength(0);
  await enter(page, en, 'R-6401');
  page.once('dialog', dialog => dialog.dismiss());
  await nav(page).click();
  await expect(field(page, 'reference')).toHaveValue('R-6401');
  await field(page, 'transport_by').selectOption('carrier');
  await field(page, 'carrier_name').fill('Spedizioni di Prova');
  await field(page, 'carrier_vat').fill('12352081991');
  for (const [k, v] of Object.entries({ street: 'Via delle Prove', street_number: '18', city: 'Milano', postal_code: '20100', province: 'mi' })) {
    await field(page, 'carrier_' + k).fill(v);
  }
  await field(page, 'freight').selectOption('collect');
  await field(page, 'packages').fill('7');
  await field(page, 'weight').fill(en ? '9.5' : '9,5');
  await button(page, en ? 'Add a line' : 'Aggiungi una riga').click();
  await field(page, 'description-1').fill('Scatola');
  await field(page, 'price-1').fill('1');
  await field(page, 'vat-1').selectOption('10.00');
  await fits(page);
  await accessible(page, 'delivery editor');
  await inLanguage(page, lang, 'delivery editor');
  if (en) await form(page).screenshot({ path: 'test-results/delivery-editor-en.png' });
  const saved = page.waitForResponse(r => r.url().endsWith('/v1/delivery_notes') && r.request().method() === 'POST');
  await submit.click();
  const response = await saved;
  expect(response.status(), await response.text()).toBe(201);
  const record = await response.json();
  expect(record).toMatchObject({
    status: 'draft', number: null, version: 1, livemode: false, company: t.company, reference: 'R-6401',
    details: { customer: t.customer, date: day(), lines: [
      { quantity: '3.25', unit_price: '8.20', vat_rate: '22.00' }, { quantity: '1.00', unit_price: '1.00', vat_rate: '10.00' },
    ], shipping: { destination: { street: 'Via Magazzino' }, packages: 7, weight_kg: '9.50', carrier: { address: { province: 'MI' } } } },
  });
  await expect(page.locator('.trade-sheet')).toContainText('Spedizioni di Prova');
  await button(page, en ? 'Edit DDT draft' : 'Modifica bozza DDT').click();
  await expect(field(page, 'reference')).toHaveAttribute('readonly', '');
  await field(page, 'transport_by').selectOption('buyer');
  await expect(field(page, 'carrier_name')).toHaveCount(0);
  await button(page, en ? 'Remove item 2' : 'Rimuovi riga 2').click();
  await field(page, 'qty-0').fill('4');
  const revision = page.waitForResponse(r => r.url().endsWith('/revisions'));
  await submit.click();
  const updated = await revision;
  expect(updated.status(), await updated.text()).toBe(200);
  expect(updated.request().postDataJSON()).toMatchObject({ version: 1, state_sha256: record.state_sha256 });
  const current = await updated.json();
  expect(current).toMatchObject({ reference: 'R-6401', number: null, version: 2, next_number: record.next_number,
    details: { shipping: { transport_by: 'buyer' }, lines: [{ quantity: '4.00' }] } });
  expect(current.details.shipping).not.toHaveProperty('carrier');
  await expect(page.locator('.trade-sheet')).not.toContainText('Spedizioni di Prova');
  await expect(page.locator('.ddt-lines li')).toHaveCount(1);
  expect(calls.filter(r => r.method === 'POST').map(r => r.path)).toEqual(['/v1/delivery_notes', '/v1/delivery_notes/' + record.id + '/revisions']);
  await fits(page);
});

test('rejects a competing draft revision before a second save and leaves the original edit visible', async ({ team, page }) => {
  const t = await registerTeam(team);
  const note = await t.register('R-6402');
  const calls = await team.browser(page, 'owner', 'en');
  await nav(page).click();
  await page.locator('.trade-list a').click();
  await button(page, 'Edit DDT draft').click();
  await field(page, 'qty-0').fill('8');
  await t.post('/delivery_notes/' + note.id + '/revisions', {
    version: note.version, state_sha256: note.state_sha256, details: proposal(t.customer, note.reference, '7').details,
  });
  await button(page, 'Save changes').click();
  await expect(form(page).getByRole('alert')).toContainText('Refresh the list');
  await expect(field(page, 'qty-0')).toHaveValue('8');
  expect(calls.some(r => r.method === 'POST')).toBe(false);
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Back without saving').click();
  await expect(page.locator('.ddt-lines')).toContainText('7 PZ');
});

test('a production preparer can save the draft without number, profile or invoicing access', async ({ request, page }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    await registerLive(t, company, request);
    await t.join('preparer', 'member', ['delivery_notes:write', 'customers:read']);
    const { enter: open, calls } = await t.connect(page, 'preparer', 'en');
    await open();
    await nav(page, true).click();
    await page.getByRole('link', { name: 'New delivery note' }).click();
    await enter(page, true, 'LIVE-64');
    await button(page, 'Save DDT draft').click();
    await expect(page.locator('[data-ddt=draft]')).toBeVisible();
    await expect(page.locator('.trade-form option[value=issue]')).toHaveCount(0);
    expect(calls.filter(r => r.method === 'POST')).toMatchObject([{ path: '/v1/delivery_notes', mode: 'live', company }]);
    expect(calls.some(r => /^\/v1\/(?:invoices|company\/profile)/.test(r.path))).toBe(false);
  }, '--srl', '--active');
});

test('a buyer address change between selection and save requires a fresh selection', async ({ team, request, page }) => {
  const t = await registerTeam(team);
  const calls = await team.browser(page, 'owner', 'en');
  await nav(page).click();
  await page.getByRole('link', { name: 'New delivery note' }).click();
  await enter(page, true, 'BUYER-64');
  const changed = await request.patch(team.api + '/v1/customers/' + t.customer, {
    headers: { authorization: 'Bearer user:owner', 'openfatture-company': t.company, 'openfatture-mode': 'test' },
    data: { address: { street: 'Via Aggiornata' } },
  });
  expect(changed.ok(), await changed.text()).toBe(true);
  await button(page, 'Save DDT draft').click();
  await expect(form(page).getByRole('alert')).toContainText('The saved buyer has changed');
  expect(calls.filter(r => r.method === 'POST')).toHaveLength(0);
  await form(page).locator('.chosen-customer button').click();
  await page.locator('.customer-results button').first().click();
  await expect(field(page, 'to_street')).toHaveValue('Via Aggiornata');
  await button(page, 'Save DDT draft').click();
  await expect(page.locator('[data-ddt=draft]')).toBeVisible();
  expect(calls.filter(r => r.method === 'POST')).toHaveLength(1);
});

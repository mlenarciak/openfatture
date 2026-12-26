import { expect, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { fits, origin, test } from './support/teams';

const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const nav = (page: Page, path: string) => page.locator(`.workspace-nav a[href="${path}"]`);
const dialog = (page: Page) => page.getByRole('dialog');
const testClient = {
  type: 'it_business', name: 'Cliente Esempio', vat_number: '73251871999',
  address: { street: 'Via degli Esempi', postal_code: '20100', city: 'Milano', province: 'MI' },
  delivery: { recipient_code: 'RC00000' },
};
const draft = { customer: testClient, lines: [{ description: 'Consulenza', unit_price: '105.00' }], payment: { method: 'MP01' } };

test('an owner invites an employee, who accepts before onboarding, then changes and loses access', async ({ team, page, context }) => {
  test.setTimeout(100_000);
  const api = await team.browser(page, 'anna');
  await nav(page, '/team').click();
  await expect(page.locator('.account-access')).toBeVisible();
  await expect(page.getByRole('button', { name: /Modifica accesso/ })).toHaveCount(0);
  await click(page, 'Invita una persona');
  await expect(dialog(page).getByRole('option', { name: 'Titolare' })).toHaveCount(0);
  await page.getByLabel('Email di lavoro').fill('bea@example.invalid');
  await expect(page.getByLabel('Modello di permessi')).toHaveValue('draft');
  await page.getByLabel('Clienti', { exact: true }).selectOption('customers:write');
  await page.getByRole('checkbox', { name: 'Invia anche una notifica via email' }).uncheck();
  await accessible(page, 'team invite');
  await inLanguage(page, 'it', 'team invite');
  await page.screenshot({ path: 'test-results/teams-invite.png' });
  await page.setViewportSize({ width: 360, height: 760 });
  await fits(page);
  await dialog(page).getByRole('button', { name: 'Invita una persona' }).click();
  await expect(page.getByText('Invito disponibile nell’app.')).toBeVisible();
  await expect(page.locator('.access-list')).toContainText('bea@example.invalid');
  await fits(page);

  const employee = await context.newPage();
  const log = await team.browser(employee, 'bea');
  await expect(employee.locator('.invite-inbox')).toContainText('Studio Navigli');
  await click(employee, 'Accetta e apri');
  await expect(employee.locator('.company-heading')).toContainText('Collaboratore');
  await expect(nav(employee, '/team')).toHaveCount(0);
  await nav(employee, '/clienti').click();
  await expect(employee.getByRole('button', { name: 'Nuovo cliente' })).toBeVisible();
  await employee.goto(origin + '/team');
  await expect(employee.getByText('Non hai accesso a questa sezione')).toBeVisible();
  expect(log.some(call => call.path.includes('/members'))).toBe(false);

  await page.getByRole('button', { name: 'Persone', exact: true }).click();
  await click(page, 'Modifica accesso bea@example.invalid');
  await page.getByLabel('Ruolo', { exact: true }).selectOption('viewer');
  await click(page, 'Salva permessi');
  await expect(page.locator('.access-list')).toContainText('Lettore');
  await employee.goto(origin + '/clienti');
  await expect(employee.locator('.invoice-page')).toBeVisible();
  await expect(employee.getByRole('button', { name: 'Nuovo cliente' })).toHaveCount(0);
  await click(page, 'Rimuovi accesso bea@example.invalid');
  await click(page, 'Rimuovi accesso');
  await expect(page.locator('.access-list')).not.toContainText('bea@example.invalid');
  await employee.reload();
  await expect(employee.locator('.onboarding')).toBeVisible();
  await click(page, 'Attività recenti');
  await expect(page.locator('.access-page ol')).toContainText('Accesso rimosso');
  await expect(page.locator('.access-page ol')).toContainText('Accesso accettato');
  await expect(page.locator('.access-page ol')).not.toContainText('@example');
  await fits(page);
  expect(api.filter(item => item.path.includes('/companies/') && (item.company || item.mode || item.status >= 400))).toEqual([]);
});

test('Studio keeps a personal activity and two client roles separate, including direct links and Back', async ({ team, page }) => {
  const personal = await team.sandbox('bea', 'Personal practice');
  const limited = await team.sandbox('carlo', 'Client directory');
  await team.join('bea', 'accountant');
  await team.join('bea', 'member', ['customers:write'], limited, 'carlo');
  await team.post('anna', '/invoices', draft, team.company);
  await team.post('anna', '/invoices', draft, team.company);
  const log = await team.browser(page, 'bea', 'en');
  await nav(page, '/studio').click();
  const row = (name: string) => page.locator('.studio-list .studio-row').filter({ hasText: name });
  await expect(row('Personal practice').locator('dd').first()).toHaveText('0');
  await expect(row('Studio Navigli').locator('dd').first()).toHaveText('2');
  await expect(row('Client directory')).toContainText('Invoices restricted');
  await accessible(page, 'Studio, desktop');
  await inLanguage(page, 'en', 'Studio, desktop');
  await page.screenshot({ path: 'test-results/teams-studio.png', fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  await fits(page);
  await page.screenshot({ path: 'test-results/teams-studio-mobile.png', fullPage: true });
  await page.getByLabel('Your role').selectOption('accountant');
  await expect(page.locator('.studio-list .studio-row')).toHaveCount(1);
  await page.getByRole('searchbox').fill('nonexistent');
  await expect(page.locator('.studio-list .studio-row')).toHaveCount(0);
  await page.getByRole('searchbox').fill(team.company);
  await row('Studio Navigli').getByRole('link', { name: /Open Studio Navigli/ }).click();
  await expect(page.locator('#company-switcher')).toHaveValue(team.company);
  await expect(nav(page, '/team')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'New invoice' })).toHaveCount(0);
  await page.locator('.recent-invoices li a').first().click();
  await expect(page.locator('.invoice-detail')).toBeVisible();
  await expect(page.locator('.editor,.discard-invoice,.send-panel')).toHaveCount(0);
  await page.goBack();
  await expect(page.locator('#company-switcher')).toHaveValue(team.company);
  await page.locator('#company-switcher').selectOption(limited);
  await expect(page.locator('.year-summary')).toHaveCount(0);
  await expect(nav(page, '/fatture')).toHaveCount(0);
  await nav(page, '/clienti').click();
  await expect(page.getByRole('button', { name: 'New customer' })).toBeVisible();
  await page.goBack();
  await page.locator('#company-switcher').selectOption(personal);
  await expect(nav(page, '/team')).toBeVisible();
  await page.reload();
  await expect(page.locator('#company-switcher')).toHaveValue(personal);
  const requests = log.filter(item => item.path.startsWith('/v1/invoices'));
  expect(requests.every(item => item.mode === 'test' && [personal, team.company].includes(item.company!) && item.status === 200)).toBe(true);
});

async function inlineInvoice(page: Page) {
  await page.getByRole('link', { name: 'Crea la prima fattura' }).click();
  await click(page, 'Inserisci destinatario');
  await page.getByRole('radio', { name: /Azienda o professionista/ }).check();
  for (const [field, value] of Object.entries({ name: testClient.name, vat_number: testClient.vat_number, ...testClient.address })) {
    await page.locator(`.customer-form input[name="${field}"]`).fill(value);
  }
  await page.getByRole('radio', { name: /Con un codice destinatario/ }).check();
  await page.getByLabel('Codice destinatario', { exact: true }).fill('RC00000');
  await click(page, 'Usa in questa fattura');
  await page.getByLabel('Descrizione').fill('Supporto');
  await page.getByLabel('Prezzo unitario (euro)').fill('250');
  await page.locator('#payment-method').selectOption('MP01');
}

test('an S.r.l. drafter can price and select a series without profile access, then a reviewer and dispatcher act separately', async ({ team, page, context }) => {
  test.setTimeout(120_000);
  const { id: company } = await team.post('anna', '/companies', { display_name: 'Società Esempio', sandbox_only: true, preset: 'srl' });
  const year = Number(new Intl.DateTimeFormat('it', { timeZone: 'Europe/Rome', year: 'numeric' }).format(new Date()));
  await team.post('anna', '/numbering_series', { code: '02', next_invoice_number: 14, year }, company);
  await team.join('bea', 'member', ['invoices:write'], company);
  await team.join('carlo', 'member', ['invoices:issue'], company);
  await team.join('daria', 'member', ['invoices:read', 'invoices:send'], company);

  const log = await team.browser(page, 'bea');
  await inlineInvoice(page);
  await page.getByLabel('Aliquota IVA', { exact: true }).selectOption('10.00');
  await page.getByLabel('Sezionale', { exact: true }).selectOption('02');
  await expect(page.locator('.preview-actions')).toContainText('275,00');
  await expect(page.getByRole('button', { name: /Finalizza/ })).toHaveCount(0);
  await click(page, 'Salva la bozza');
  await expect(page).toHaveURL(/\/fatture\/inv_/);
  const invoice = page.url();
  expect(log.filter(item => /^\/v1\/(customers|company|products)/.test(item.path))).toEqual([]);

  const reviewer = await context.newPage();
  const reviewed = await team.browser(reviewer, 'carlo');
  await reviewer.goto(invoice);
  await click(reviewer, 'Finalizza…');
  await expect(dialog(reviewer)).toContainText('numero previsto 14/02');
  await expect(dialog(reviewer).getByText('Finalizza e invia la prova')).toHaveCount(0);
  const complete = reviewer.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/finalize'));
  await click(reviewer, 'Finalizza senza inviare');
  const expected = (await complete).postDataJSON();
  expect(expected).toMatchObject({ expected_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), expected_number: '14/02', expected_total: '275.00', expected_review_hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  await expect(dialog(reviewer)).toHaveCount(0);
  await expect(reviewer.locator('.send-panel')).toHaveCount(0);
  expect(reviewed.some(item => item.path === '/v1/numbering_series' && item.status === 200)).toBe(true);

  const dispatcher = await context.newPage();
  await team.browser(dispatcher, 'daria');
  await dispatcher.goto(invoice);
  const sent = dispatcher.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/send'));
  await click(dispatcher, 'Invia la prova');
  const response = await sent;
  expect(response.request().postDataJSON()).toEqual(expected);
  expect(response.status(), await response.text()).toBe(200);
  // Finish the post-send reads before the isolated API and Playwright's request context close.
  await Promise.all([page, reviewer, dispatcher].map(browser => browser.unrouteAll({ behavior: 'wait' })));
});

test('a drafter without directory access can save an inline party, an issuer can number and a dispatcher can submit by ID', async ({ team, page, context }) => {
  test.setTimeout(100_000);
  await team.join('bea', 'member', ['invoices:write']);
  await team.join('carlo', 'member', ['invoices:issue']);
  await team.join('daria', 'member', ['invoices:send']);
  const log = await team.browser(page, 'bea');
  await inlineInvoice(page);
  await expect(page.getByRole('button', { name: /Finalizza/ })).toHaveCount(0);
  await click(page, 'Salva la bozza');
  await expect(page).toHaveURL(/\/fatture\/inv_/);
  const id = page.url().split('/').pop()!;
  expect(log.filter(item => /^\/v1\/(customers|company|products)/.test(item.path))).toEqual([]);
  const issuer = await context.newPage();
  await team.browser(issuer, 'carlo');
  await issuer.locator('.recent-invoices li a').first().click();
  await expect(issuer.locator('.editor')).toHaveCount(0);
  await click(issuer, 'Finalizza…');
  await expect(dialog(issuer).getByText('Finalizza e invia la prova')).toHaveCount(0);
  await click(issuer, 'Finalizza senza inviare');
  await expect(dialog(issuer)).toHaveCount(0);
  await expect(issuer.locator('.send-panel')).toHaveCount(0);
  const dispatcher = await context.newPage();
  const calls = await team.browser(dispatcher, 'daria');
  await expect(nav(dispatcher, '/fatture')).toHaveCount(0);
  await dispatcher.getByLabel('ID fattura numerata').fill(id);
  dispatcher.once('dialog', popup => popup.accept());
  await click(dispatcher, 'Invia la prova');
  await expect(dispatcher.getByText(/Richiesta di invio simulato accettata/)).toBeVisible();
  expect(calls.filter(item => item.path.startsWith('/v1/invoices')).map(item => item.method + ' ' + item.path)).toEqual(['POST /v1/invoices/' + id + '/send']);
});

test('admins can withdraw ordinary invitations and only an owner can grant co-ownership to an accepted member', async ({ team, page, context }) => {
  test.setTimeout(75_000);
  await team.join('bea', 'admin');
  await team.join('carlo', 'viewer');
  await team.browser(page, 'bea', 'en');
  await nav(page, '/team').click();
  await click(page, 'Invite a person');
  await expect(page.locator('#access-role option[value=admin],#access-role option[value=owner]')).toHaveCount(0);
  await page.getByLabel('Work email').fill('daria@example.invalid');
  await page.locator('#access-role').selectOption('accountant');
  await dialog(page).getByRole('button', { name: 'Invite a person' }).click();
  await expect(page.getByText(/Email failed/)).toBeVisible();
  await click(page, 'Withdraw invitation daria@example.invalid');
  await click(page, 'Withdraw invitation');
  await expect(page.getByText('No invitations are pending.')).toBeVisible();
  await click(page, 'People');
  await click(page, 'Edit access carlo@example.invalid');
  await expect(page.locator('#access-role option[value=admin],#access-role option[value=owner]')).toHaveCount(0);
  await click(page, 'Cancel');
  const owner = await context.newPage();
  await team.browser(owner, 'anna', 'en');
  await nav(owner, '/team').click();
  await click(owner, 'Edit access carlo@example.invalid');
  await owner.locator('#access-role').selectOption('owner');
  await expect(owner.getByRole('button', { name: 'Save permissions' })).toBeDisabled();
  await owner.getByLabel(/I confirm/).check();
  await click(owner, 'Save permissions');
  await expect(owner.locator('.access-list li').filter({ hasText: 'carlo@example.invalid' })).toContainText('Owner');
  await page.reload();
  await expect(page.locator('.access-list li').filter({ hasText: 'carlo@example.invalid' })).toContainText('Owner');
  await expect(page.getByRole('button', { name: /Edit access|Remove access/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  await expect(page.getByText('Invitation withdrawn')).toBeVisible();
  await accessible(page, 'team activity');
  await inLanguage(page, 'en', 'team activity');
});

test('a catalogue manager can maintain services independently of customers, draft access and account roles', async ({ page, team }) => {
  await team.join('bea', 'member', ['products:write']);
  await team.join('carlo', 'member', ['products:read']);
  const calls = await team.browser(page, 'bea');
  await expect(nav(page, '/clienti')).toHaveCount(0);
  await nav(page, '/catalogo').click();
  await click(page, 'Nuova voce');
  await page.getByLabel('Descrizione').fill('Revisione annuale');
  await page.getByLabel('Prezzo unitario (euro)').fill('495,00');
  await click(page, 'Nuova voce');
  await expect(page.locator('.catalogue-page li')).toContainText('Revisione annuale');
  const reader = await page.context().newPage();
  await team.browser(reader, 'carlo');
  await nav(reader, '/catalogo').click();
  await expect(reader.locator('.catalogue-page li')).toContainText('Revisione annuale');
  await expect(reader.locator('.catalogue-page button')).toHaveCount(0);
  expect(calls.filter(item => /\/(invoices|customers|profile|members|api_keys)/.test(item.path))).toEqual([]);
  expect(calls.filter(item => item.path === '/v1/products').every(item => item.status < 400 && item.company === team.company)).toBe(true);
});

test('a scoped S.r.l. editor reviews the buyer snapshot and numbers the draft without unlinking its customer', async ({ team, page }) => {
  const { id } = await team.post('anna', '/companies', { display_name: 'Società Esempio', sandbox_only: true, preset: 'srl' });
  const buyer = await team.post('anna', '/customers', testClient, id);
  const original = await team.post('anna', '/invoices', { ...draft, customer: buyer.id, client_reference_id: 'sale-A' }, id);
  await team.join('bea', 'member', ['invoices:write', 'invoices:issue'], id);
  const log = await team.browser(page, 'bea');
  await page.goto(origin + '/fatture/' + original.id);
  const description = 'Consulenza aggiornata';
  const preview = page.waitForResponse(res => res.url().endsWith('/invoices/preview') && res.request().postDataJSON().lines[0].description === description);
  await page.locator('input[name$=":description"]').fill(description);
  const response = await preview;
  expect(response.request().postDataJSON().customer).toEqual(original.customer_details);
  const reviewed = await response.json();
  await expect(page.locator('.live-preview')).toContainText(description);
  const patch = page.waitForRequest(req => req.method() === 'PATCH' && req.url().endsWith('/invoices/' + original.id));
  await click(page, 'Finalizza…');
  expect((await patch).postDataJSON()).not.toHaveProperty('customer');
  const sealed = page.waitForResponse(res => res.url().endsWith('/finalize'));
  await click(page, 'Finalizza senza inviare');
  const done = await sealed;
  expect(done.request().postDataJSON().expected_review_hash).toBe(reviewed.review_hash);
  expect(done.status(), await done.text()).toBe(200);
  expect(await done.json()).toMatchObject({ customer: buyer.id, client_reference_id: 'sale-A', review_hash: reviewed.review_hash, status: 'finalized' });
  await expect(dialog(page)).toHaveCount(0);
  expect(log.filter(item => /^\/v1\/(customers|company|products)/.test(item.path))).toEqual([]);
});

test('a stale S.r.l. draft returns to the drafter for review before the issuer can assign a number', async ({ team, page, context, request }) => {
  test.setTimeout(120_000);
  const { id } = await team.post('anna', '/companies', { display_name: 'Società Esempio', sandbox_only: true, preset: 'srl' });
  const buyer = await team.post('anna', '/customers', testClient, id);
  const original = await team.post('anna', '/invoices', { ...draft, customer: buyer.id }, id);
  await team.join('bea', 'member', ['invoices:issue'], id);
  await team.join('carlo', 'member', ['invoices:write'], id);
  const log = await team.browser(page, 'bea');
  const url = origin + '/fatture/' + original.id;
  await page.goto(url);
  await click(page, 'Finalizza…');
  const changed = await request.patch(team.api + '/v1/customers/' + buyer.id, {
    headers: { authorization: 'Bearer user:anna', 'openfatture-company': id, 'openfatture-mode': 'test' },
    data: { name: 'Esempio aggiornato' },
  });
  expect(changed.status(), await changed.text()).toBe(200);
  const refused = page.waitForResponse(res => res.url().endsWith('/finalize'));
  await click(page, 'Finalizza senza inviare');
  expect((await refused).status()).toBe(422);
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('La bozza non è aggiornata');
  await expect(page.getByRole('button', { name: 'Finalizza…' })).toHaveCount(0);
  const writer = await context.newPage();
  const writes = await team.browser(writer, 'carlo');
  await writer.goto(url);
  await expect(writer.getByText(/L’anteprima usa il destinatario salvato/)).toBeVisible();
  await click(writer, 'Salva la bozza');
  await expect(writer.locator('.chosen-customer')).toContainText('Esempio aggiornato');
  await expect(writer.locator('.live-preview')).toContainText('Esempio aggiornato');
  await click(page, 'Ricarica la bozza');
  await expect(page.locator('.invoice-content')).toContainText('Esempio aggiornato');
  await click(page, 'Finalizza…');
  await click(page, 'Finalizza senza inviare');
  await expect(dialog(page)).toHaveCount(0);
  expect(log.filter(item => item.path.endsWith('/finalize')).map(item => item.status)).toEqual([422, 200]);
  expect([...log, ...writes].filter(item => /^\/v1\/(customers|company|products)/.test(item.path))).toEqual([]);
});

for (const regime of ['RF01', 'RF19']) test(regime + ' foreign business draft without customer or company read access', async ({ team, page }) => {
  test.setTimeout(100_000);
  const company = regime === 'RF19' ? team.company : (await team.post('anna', '/companies', {
    display_name: 'Società Esempio', sandbox_only: true, preset: 'srl',
  })).id;
  await team.join('bea', 'member', ['invoices:write'], company);
  const log = await team.browser(page, 'bea');
  await page.getByRole('link', { name: 'Crea la prima fattura' }).click();
  await click(page, 'Inserisci destinatario');
  await page.getByRole('radio', { name: /Azienda estera/ }).check();
  for (const [field, value] of Object.entries({ name: 'Example GmbH', country: 'DE', tax_id: '123456789', street: 'Teststrasse', city: 'Berlin' })) {
    await page.locator('.customer-form input[name="' + field + '"]').fill(value);
  }
  await click(page, 'Usa in questa fattura');
  await page.getByLabel('Descrizione').fill('Supporto');
  await page.locator('#payment-method').selectOption('MP01');
  await page.getByLabel('Prezzo unitario (euro)').fill('250');
  const rate = page.locator('select[name$=":vat"]');
  if (regime === 'RF01') {
    await expect(rate).toHaveValue('');
    await expect(page.locator('select[name="operation"]')).toHaveCount(0);
    await rate.selectOption('0.00');
    await page.locator('select[name$=":nature"]').selectOption('N2.1');
  }
  await expect(page.locator('.live-preview .invoice-document')).toContainText('Example GmbH');
  if (regime === 'RF19') await expect(rate).toHaveCount(0);
  const saved = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/invoices'));
  await click(page, 'Salva la bozza');
  const response = await saved;
  expect(response.status(), await response.text()).toBe(201);
  const invoice = await response.json();
  expect(invoice.tax_regime).toBe(regime);
  expect(invoice.lines[0].vat_source).toBe(regime === 'RF01' ? 'input' : 'regime');
  expect(log.filter(item => /^\/v1\/(customers|company|products)/.test(item.path))).toEqual([]);
});

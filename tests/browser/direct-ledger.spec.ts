import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { hostedOwner } from './support/personal';
import { fits, withLocalApi } from './support/teams';

const authorization = 'Bearer user:owner';

async function connect(page: Page, api: string) {
  const writes: { method: string; path: string; mode: string }[] = [];
  await hostedOwner(page);
  await page.route(/\/v1\/(?:company|me|invoices|customers)(?:[/?]|$)/, async route => {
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
  await withLocalApi('personal', async (api, company) => {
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
  await withLocalApi('personal', async (api, company) => {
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
    const writes = await connect(page, api);
    await page.goto('/');
    await page.getByRole('link', { name: 'Passa alla modalità reale' }).click();
    await page.getByRole('button', { name: 'Apri le fatture reali' }).click();
    await page.locator('.invoice-row').click();
    await expect(page.locator('.editor-preview')).toContainText('Cliente Esempio');
    await page.getByRole('button', { name: 'Finalizza…' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('ABC1234');
    await fits(page);
    await dialog.getByRole('checkbox').check();
    await dialog.getByRole('button', { name: 'Assegna il numero' }).click();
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
    expect(writes.filter(item => item.path.startsWith(path))).toEqual([
      { method: 'PATCH', path, mode: 'live' },
      { method: 'POST', path: path + '/finalize', mode: 'live' },
      { method: 'POST', path: path + '/send', mode: 'live' },
    ]);
    expect((await request.get(api + path, { headers: { ...headers, 'openfatture-mode': 'test' } })).status()).toBe(404);
    await page.unrouteAll({ behavior: 'wait' });
  }, '--active');
});

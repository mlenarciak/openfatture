import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { accessible, inLanguage } from './support/language';

const origin = 'http://localhost:' + (process.env.E2E_PILOT_PORT || Number(process.env.E2E_WEB_PORT || 5173) + 1);
const apiPort = process.env.E2E_PILOT_API_PORT || String(Number(process.env.E2E_API_PORT || 3001) + 1);

test('the local pilot rejects a regular demo API before loading any account or posting examples', async ({ request, page }) => {
  const normal = process.env.E2E_API_PORT || '3001';
  const response = await request.get('http://127.0.0.1:' + normal + '/health');
  const normalHealth = await response.json();
  expect(normalHealth.mode).toBe('demo');
  expect(normalHealth.localPilot).toBeUndefined();
  await page.route(origin + '/health', route => route.fulfill({ json: normalHealth }));
  const paths: string[] = [];
  page.on('request', req => { if (req.url().includes('/v1/')) paths.push(req.url()); });
  await page.goto(origin);
  await expect(page.getByText(/Avvia npm run dev:pilot/)).toBeVisible();
  expect(paths).toEqual([]);
  const options = { env: { ...process.env, API_PORT: normal }, timeout: 10_000 };
  await expect(promisify(execFile)(process.execPath, ['apps/docs/public/examples/forfettario.mjs'], options)).rejects.toThrow('Start npm run dev:pilot first');
  await expect(promisify(execFile)(process.execPath, ['apps/docs/public/examples/team-keys.mjs'], options)).rejects.toThrow('Start npm run dev:pilot first');
  await expect(promisify(execFile)('bash', ['apps/docs/src/examples/forfettario.sh'], options)).rejects.toThrow('Start npm run dev:pilot first');
});

test('the scoped key download hands off a sandbox invoice and leaves no active credentials or invitations', async ({ request }) => {
  test.setTimeout(75_000);
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ['apps/docs/public/examples/team-keys.mjs'], {
    env: { ...process.env, API_PORT: apiPort, OPENFATTURE_API_KEY: 'must-be-ignored' }, timeout: 60_000,
  });
  expect(stdout + stderr).not.toMatch(/of_(test|live|manage)_|must-be-ignored/);
  const result = JSON.parse(stdout.trim().split('\n').pop()!);
  expect(result).toMatchObject({ status: 'delivered', livemode: false, total: '1042.00' });
  const headers = { Authorization: 'Bearer demo', 'OpenFatture-Company': result.company };
  const keys = await request.get(origin + '/v1/api_keys', { headers });
  expect(keys.status()).toBe(200);
  const { data } = await keys.json();
  expect(data).toHaveLength(6);
  expect(data).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'management', status: 'revoked' }),
    expect.objectContaining({ name: 'Archive', status: 'revoked', version: 3 }),
  ]));
  expect(data.filter((key: { status: string }) => key.status === 'disabled')).toHaveLength(4);
  const pending = await request.get(origin + '/v1/companies/' + result.company + '/invitations', { headers });
  expect(pending.status()).toBe(200);
  expect(await pending.json()).toMatchObject({ data: [], has_more: false });
});

test('the published Node example creates a test invoice visible in the offline local pilot', async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const { stdout } = await promisify(execFile)(process.execPath, ['apps/docs/public/examples/forfettario.mjs'], {
    env: { ...process.env, API_PORT: apiPort }, timeout: 60_000,
  });
  const result = JSON.parse(stdout.trim().split('\n').pop()!);
  expect(result).toMatchObject({ status: 'delivered', livemode: false, number: '7', total: '1042.00' });
  const vies = await request.post(origin + '/v1/lookups/vat', {
    headers: { authorization: 'Bearer demo', 'OpenFatture-Version': '2026-12-01' }, data: { vat_number: '73251871999' },
  });
  expect(await vies.json()).toMatchObject({ result: 'unavailable' });
  await page.goto(origin);
  await expect(page.locator('.pilot-strip')).toContainText('dati inventati');
  await expect(page.getByRole('heading', { name: 'Accetta i testi legali' }).or(page.locator('.company-heading'))).toBeVisible();
  if (await page.locator('.consent-update').count()) {
    for (const box of await page.getByRole('checkbox').all()) await box.check();
    await page.getByRole('button', { name: 'Conferma e continua' }).click();
  }
  await expect(page.locator('.company-heading')).toBeVisible();
  // A retry can create another company in this same in-memory server.
  if (await page.locator('#company-switcher').count()) await page.locator('#company-switcher').selectOption(result.company);
  await expect(page.locator('.company-heading')).toContainText('Mario');
  await page.locator('.workspace-nav a[href="/fatture"]').click();
  await page.locator('a[href="/fatture/' + result.invoice + '"]').first().click();
  await expect(page.locator('.status-summary')).toContainText('Consegna simulata');
  await expect(page.locator('.document-totals')).toContainText('1.042,00');
  // The invoice stays frozen while its company's test defaults change. Reject a concurrent edit without losing it.
  await page.getByRole('link', { name: 'Profilo', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Profilo fiscale di prova' })).toBeVisible();
  await expect(page.getByText('24729231993')).toBeVisible();
  await page.getByRole('button', { name: 'Modifica il profilo' }).click();
  await page.getByRole('radio', { name: 'La pago io' }).check();
  const headers = { Authorization: 'Bearer demo', 'OpenFatture-Company': result.company, 'OpenFatture-Mode': 'test', 'OpenFatture-Version': '2026-12-01' };
  const other = await request.patch(origin + '/v1/company/profile', { headers, data: { seat: { street_number: '15' } } });
  expect(other.status()).toBe(200);
  const save = page.getByRole('button', { name: 'Salva le modifiche' });
  await save.click();
  await expect(page.getByRole('alert')).toContainText('Il profilo è cambiato');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Ricarica il profilo' }).click();
  await expect(page.getByText(/Via di Prova 15/)).toBeVisible();
  await page.getByRole('button', { name: 'Modifica il profilo' }).click();
  await page.getByRole('radio', { name: 'La pago io' }).check();
  await page.locator('[name=inps_recharge][value=no]').check();
  const saved = page.waitForRequest(r => r.method() === 'PATCH' && r.url().includes('/v1/company/profile'));
  await save.click();
  expect((await saved).postDataJSON()).toEqual({ forfettario: { stamp_duty_policy: 'absorb', inps_recharge: { enabled: false } } });
  expect(await (await saved).headerValue('if-match')).toBe('"2"');
  await expect(page.getByText('Profilo di prova aggiornato.')).toBeVisible();
  const invoice = await request.get(origin + '/v1/invoices/' + result.invoice, { headers });
  expect((await invoice.json()).totals.document_total).toBe('1042.00');
  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('heading', { name: 'Test fiscal profile' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit profile' }).click();
  await inLanguage(page, 'en', 'test profile');
  await accessible(page, 'test profile');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('the curl guide can be followed as one script against the real test API', async ({ request }) => {
  test.setTimeout(75_000);
  const { stdout } = await promisify(execFile)('bash', ['apps/docs/src/examples/forfettario.sh'], {
    env: { ...process.env, API_PORT: apiPort }, timeout: 60_000,
  });
  expect(stdout).toContain('"status": "delivered"');
  expect(stdout).toContain('"livemode": false');
  const response = await request.get(origin + '/v1/me', { headers: { Authorization: 'Bearer demo' } });
  expect((await response.json()).memberships.companies).toContainEqual(expect.objectContaining({ display_name: 'Studio API', sandbox_only: true }));
});

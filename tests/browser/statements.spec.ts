import { createHash } from 'node:crypto';
import { expect, test as local } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { liveTeam } from './support/live-team';
import { bank, file, grants, statementFile } from './support/statements';
import { fits, test, withLocalApi } from './support/teams';

const route = '/v1/statement_movements';
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

for (const locale of ['it', 'en'] as const) test(locale + ' · review a private CSV, import once, filter and verify evidence on a phone', async ({ team, page }) => {
  const en = locale === 'en';
  const log = await team.browser(page, 'anna', locale);
  const bodies: string[] = [];
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith(route)) bodies.push(request.postData()!); });
  const panel = await bank(page);
  await expect(panel.locator('.bank-import a')).toHaveAttribute('href', '/docs/examples/statement-example.csv');
  const pick = panel.getByRole('button', { name: en ? 'Choose CSV' : 'Scegli CSV', exact: true });
  await expect(pick).toBeDisabled();
  await panel.locator('input[name=account]').fill('main');
  const picking = page.waitForEvent('filechooser');
  await pick.click();
  await (await picking).setFiles({
    name: 'sensitive-name.csv', mimeType: 'text/csv', buffer: Buffer.from(statementFile.replace('PrivateB', 'PrivateA')),
  });
  await expect(panel.getByRole('alert')).toContainText(en ? 'Line 3' : 'Riga 3');
  await expect(panel.getByRole('alert')).not.toContainText('Private');
  await file(panel);
  const preview = panel.locator('.bank-preview');
  await expect(preview).toContainText(en ? 'Entries in file 2' : 'Movimenti nel file 2');
  await expect(panel.getByRole('button', { name: en ? 'Choose a different CSV' : 'Scegli un altro CSV' })).toBeVisible();
  await preview.locator('summary').click();
  await expect(preview).toContainText(digest(statementFile));
  await expect(preview).not.toContainText('Private');
  const submit = preview.getByRole('button', { name: en ? 'Import to test' : 'Importa in test' });
  await expect(submit).toBeDisabled();
  await preview.getByRole('checkbox').check();
  await fits(page);
  await accessible(page, 'bank statement preview');
  if (!en) await panel.locator('.bank-import').screenshot({ path: 'test-results/statement-preview.png' });
  await inLanguage(page, locale, 'bank statement');
  await panel.locator('input[name=account]').fill('changed');
  await expect(preview).toHaveCount(0);
  await file(panel);
  await expect(preview.getByRole('checkbox')).not.toBeChecked();
  expect(bodies).toEqual([]);
  await preview.getByRole('checkbox').check();
  await submit.click();
  const rows = panel.locator('.bank-row');
  await expect(rows).toHaveCount(2);
  await expect(panel.locator('.bank-result')).toContainText(en ? 'New 2' : 'Nuovi 2');
  expect(bodies).toHaveLength(2);
  expect(JSON.stringify(bodies)).not.toContain('Private');
  expect(JSON.stringify(bodies)).not.toContain('sensitive-name');
  expect(JSON.parse(bodies[1]!)).toEqual({ direction: 'debit', amount: '40.50', account: 'main', currency: 'EUR', date: '2026-12-02',
    reference_sha256: digest('PrivateB'), evidence_sha256: digest(statementFile) });
  await file(panel);
  await preview.getByRole('checkbox').check();
  await submit.click();
  await expect(panel.locator('.bank-result')).toContainText(en ? 'Already present 2' : 'Già presenti 2');
  await panel.locator('[name=account-filter]').fill('main');
  await panel.locator('[name=booking-month]').fill('2026-12');
  await panel.getByLabel(en ? 'Money in or out' : 'Entrate o uscite').selectOption('debit');
  await panel.locator('form button[type=submit]').click();
  await expect(rows).toHaveCount(1);
  await rows.first().locator('.bank-origin summary').click();
  await expect(rows.first()).toContainText(digest('PrivateB'));
  await expect(rows.first()).toContainText(en ? '40.50' : '40,50');
  await expect(rows.first()).not.toContainText('Private');
  await fits(page);
  await accessible(page, 'bank ledger');
  if (!en) await panel.locator('.bank-ledger').screenshot({ path: 'test-results/statement-ledger.png' });
  expect(log.filter(item => item.path === route && item.method === 'POST').map(item => item.status)).toEqual([201, 201, 200, 200]);
  expect(log.filter(item => item.path === route).every(item => item.company === team.company && item.mode === 'test')).toBe(true);
});

test('stopping after a lost reply preserves the committed row and retrying the same file recovers it', async ({ team, page }) => {
  await team.browser(page, 'anna', 'en');
  const panel = await bank(page);
  let interrupted = false;
  await page.route('**/v1/statement_movements', async browser => {
    const current = browser.request();
    if (interrupted || current.method() !== 'POST') return browser.fallback();
    interrupted = true;
    const committed = await browser.fetch({ url: team.api + route, headers: { ...current.headers(), authorization: 'Bearer user:anna' } });
    expect(committed.status()).toBe(201);
    await browser.abort('failed');
  });
  const send = async (text?: string) => {
    await file(panel, text);
    await panel.getByRole('checkbox').check();
    await panel.getByRole('button', { name: 'Import to test' }).click();
  };
  await send();
  await expect(panel.getByRole('alert')).toContainText('Line 2 could not be verified');
  await expect(panel.locator('.bank-row')).toHaveCount(1);
  await send();
  await expect(panel.locator('.bank-result')).toContainText('New 1 · Already present 1');
  await expect(panel.locator('.bank-row')).toHaveCount(2);
  await send(statementFile.replace('54,00', '55,00'));
  await expect(panel.getByRole('alert')).toContainText('Line 2 conflicts');
  await expect(panel.locator('.bank-row')).toHaveCount(2);
});

test('accountants review entries, cash-only employees do not see the journal and an explicit importer has no payment grant', async ({ team, page, context }) => {
  await team.join('advisor', 'accountant');
  await team.join('staff', 'member', grants.slice(1));
  await team.join('importer', 'member', grants);
  const log = await team.browser(page, 'importer', 'en');
  const panel = await bank(page);
  await file(panel);
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button', { name: 'Import to test' }).click();
  await expect(panel.locator('.bank-row')).toHaveCount(2);
  expect(log.filter(item => item.path.endsWith('/payments') && item.method === 'POST')).toEqual([]);
  const accountant = await context.newPage();
  await team.browser(accountant, 'advisor', 'en');
  const read = await bank(accountant);
  await expect(read.locator('.bank-row')).toHaveCount(2);
  await expect(read.locator('input[type=file]')).toHaveCount(0);
  await accountant.close();
  const staff = await context.newPage();
  const seen = await team.browser(staff, 'staff', 'it');
  await staff.locator('.workspace-nav a[href="/scadenziario"]').click();
  await expect(staff.locator('.cash-tools')).toBeVisible();
  await expect(staff.locator('.statement-panel')).toHaveCount(0);
  expect(seen.filter(item => item.path === route)).toEqual([]);
  await staff.close();
});

local('a changed live membership stops a reviewed import before the first POST', async ({ page, request }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    await t.join('importer', 'member', grants);
    const { calls, control, enter } = await t.connect(page, 'importer', 'en');
    await enter();
    const panel = await bank(page, true);
    await file(panel);
    await expect(panel.locator('.bank-preview')).toContainText('Production · main');
    await expect(panel.locator('.bank-import a')).toHaveCount(0);
    await expect(panel.locator('.bank-rows')).toContainText('No entries here');
    control.change = true;
    await panel.getByRole('checkbox').check();
    await panel.getByRole('button', { name: 'Import to production' }).click();
    await expect(panel.locator('.bank-result')).toContainText('Line 2 could not be verified');
    await expect(panel.locator('.bank-rows [role=alert]')).toBeVisible();
    expect(calls.filter(item => item.path === route && item.method === 'POST')).toEqual([]);
  }, '--srl', '--active');
});

test('stop after the in-flight row without sending any later entries', async ({ team, page }) => {
  await team.browser(page, 'anna', 'en');
  const panel = await bank(page);
  let release!: () => void;
  const proceed = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route('**/v1/statement_movements', async browser => {
    if (browser.request().method() === 'POST') {
      calls++;
      await proceed;
    }
    await browser.fallback();
  });
  await file(panel);
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button', { name: 'Import to test' }).click();
  try {
    await expect.poll(() => calls).toBe(1);
    await panel.getByRole('button', { name: 'Stop after this entry' }).click();
  } finally { release(); }
  await expect(panel.locator('.bank-result')).toContainText('Import stopped');
  await expect(panel.locator('.bank-row')).toHaveCount(1);
  expect(calls).toBe(1);
});

import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { accessible, chooseLanguage, inLanguage } from './support/language';
import { hostedOwner } from './support/personal';
import { fits, test, withLocalApi } from './support/teams';

const synthetic = (bytes: string | Buffer) => ({
  name: 'private-test-file.bin', mimeType: 'application/octet-stream',
  buffer: typeof bytes === 'string' ? Buffer.from(bytes) : bytes,
});
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
async function open(page: Page) {
  const panel = page.locator('.preservation-fold');
  await panel.locator(':scope > summary').click();
  return panel;
}

test('the Profile guide estimates AdE dates locally, clears provider changes and never opens a real portal in test', async ({ team, page }) => {
  const log = await team.browser(page, 'anna', 'it');
  await page.locator('.workspace-nav a[href="/profilo"]').click();
  await page.setViewportSize({ width: 360, height: 800 });
  const panel = await open(page);
  await expect(panel.locator('a[href="/docs/it/guides/conservazione/"]')).toBeVisible();
  await expect(panel.locator('a[href*="agenziaentrate.gov.it"]')).toHaveCount(0);
  await panel.locator('details > summary').click();
  const provider = panel.getByRole('combobox').first();
  await provider.selectOption('agenzia_entrate');
  await panel.getByLabel(/Data di adesione/).fill('2024-12-31');
  await expect(panel).toContainText('1 gennaio 2022');
  await expect(panel).toContainText('fino al 31 dicembre 2024 incluso');
  const start = panel.getByLabel('Inizio copertura');
  await expect(start).toHaveValue('');
  await panel.getByRole('button', { name: /Usa 1 gennaio 2025/ }).click();
  await expect(start).toHaveValue('2025-01-01');
  const backfill = panel.locator('input[type=date]').last();
  await expect(backfill).toHaveValue('');
  await expect(backfill).toHaveAttribute('min', '2022-01-01');
  await expect(backfill).toHaveAttribute('max', '2024-12-30');
  await expect(panel.getByRole('checkbox')).toBeDisabled();
  await panel.getByRole('textbox', { name: /Riferimento dell’accordo/ }).fill('sample-01');
  await panel.getByRole('combobox').nth(1).selectOption('both');
  await panel.locator('[name=agreement]').setInputFiles(synthetic('sample agreement'));
  for (const invalid of ['2021-12-31', '2024-12-31']) {
    await backfill.fill(invalid);
    await expect(panel.getByRole('checkbox')).toBeDisabled();
    await expect(panel).toContainText('prima dell’adesione');
  }
  await backfill.fill('2022-01-01');
  await panel.getByRole('checkbox').check();
  await panel.getByLabel(/Data di adesione/).fill('2025-01-01');
  await expect(start).toHaveValue('');
  await expect(backfill).toHaveAttribute('min', '2023-01-01');
  await expect(panel.getByRole('checkbox')).toBeDisabled();
  await expect(panel.getByRole('checkbox')).not.toBeChecked();
  await fits(page);
  await accessible(page, 'AdE planning');
  await provider.selectOption('external');
  await expect(backfill).toHaveValue('');
  await expect(backfill).not.toHaveAttribute('min');
  await expect(backfill).not.toHaveAttribute('max');
  await expect(start).toHaveValue('');
  await expect(panel).not.toContainText(sha('sample agreement'));
  await expect(panel.getByRole('textbox', { name: /Riferimento dell’accordo/ })).toHaveValue('');
  await expect(panel.getByLabel(/Data di adesione/)).toHaveCount(0);
  expect(log.filter(entry => entry.method !== 'GET' && entry.path.startsWith('/v1/preservation'))).toEqual([]);
});

test('records only the confirmed ordinary and backfill starts, keeping the enrolment estimate local', async ({ team, page }) => {
  await team.browser(page, 'anna', 'en');
  await page.locator('.workspace-nav a[href="/profilo"]').click();
  const panel = await open(page);
  await panel.locator('details > summary').click();
  await panel.getByRole('combobox').first().selectOption('agenzia_entrate');
  await panel.getByLabel(/Enrolment date/).fill('2024-12-31');
  await expect(panel).toContainText(/through 31 December 2024 inclusive/);
  await panel.getByRole('button', { name: /Use 1 January 2025/ }).click();
  await panel.getByRole('textbox', { name: /Agreement reference/ }).fill('test-portal');
  await panel.getByRole('combobox').nth(1).selectOption('both');
  await panel.locator('input[type=date]').last().fill('2024-12-30');
  await panel.locator('[name=agreement]').setInputFiles(synthetic('test agreement'));
  await panel.getByRole('checkbox').check();
  const posted = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/v1/preservation/policies'));
  await panel.locator('button[type=submit]').click();
  expect((await posted).postDataJSON()).toEqual({
    policy_token: expect.stringMatching(/^[0-9a-f]{64}$/), provider: 'agenzia_entrate', direction: 'both',
    provider_reference: 'test-portal', agreement_sha256: sha('test agreement'), responsibility_reviewed: true,
    coverage_from: '2025-01-01', backfill_from: '2024-12-30', coverage_through: null,
  });
  await expect(panel.locator('.preservation-records li')).toHaveCount(1);
});

for (const locale of ['it', 'en'] as const) test(locale + ' records the first AdE package from the received original without a deposit report', async ({ team, page, request }) => {
  const en = locale === 'en';
  const file = await team.post('anna', '/test_helpers/received_invoices', {
    sdi_id: '18201', sample: 'domestic', file_name: 'example.xml',
  }, team.company);
  const get = async (path: string) => {
    const response = await request.get(team.api + '/v1' + path, { headers: {
      authorization: 'Bearer user:anna', 'openfatture-company': team.company, 'openfatture-mode': 'test',
    } });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  await team.post('anna', '/preservation/policies', {
    policy_token: (await get('/preservation')).policy_token, agreement_sha256: sha('demo agreement'),
    direction: 'both', coverage_from: '2025-01-01', coverage_through: null, backfill_from: null,
    provider: 'agenzia_entrate', provider_reference: 'agency-1', responsibility_reviewed: true,
  }, team.company);
  const bytes = Buffer.from((await get('/received_invoices/' + file.id + '/files/original')).content_base64, 'base64');
  const sent: string[] = [];
  page.on('request', req => {
    if (req.url().includes('/v1/preservation') && req.method() === 'POST') sent.push(req.postData()!);
  });
  await team.browser(page, 'anna', locale);
  await page.locator('.workspace-nav a[href="/ricevute"]').click();
  await page.getByRole('button', { name: en ? 'Review' : 'Controlla', exact: true }).click();
  await page.setViewportSize({ width: 360, height: 800 });
  const panel = await open(page);
  await expect(panel).toContainText(en ? 'wait for the outcome' : 'aspetta l’esito');
  const action = panel.getByRole('combobox');
  await action.selectOption('retrieval_failed');
  await expect(panel.getByLabel(/Agency error notice|Comunicazione di anomalia/)).toBeVisible();
  const code = panel.getByRole('textbox', { name: /Internal reference|Codice interno/ });
  await code.fill('other-file');
  await panel.locator('[name=evidence]').setInputFiles(synthetic('demo notice'));
  await panel.getByRole('checkbox').check();
  await action.selectOption('retrieved');
  await expect(panel.getByRole('checkbox')).not.toBeChecked();
  await expect(code).toHaveValue('');
  await code.fill('case-2');
  await panel.locator('[name=evidence]').setInputFiles(synthetic('demo agreement'));
  await expect(panel.getByRole('alert')).toContainText(en ? 'differ from the agreement' : 'diverso dall’accordo');
  await panel.locator('[name=evidence]').setInputFiles(synthetic('demo package'));
  await panel.locator('[name=original]').setInputFiles(synthetic('wrong file'));
  await expect(panel.getByRole('alert')).toContainText(en ? 'differs' : 'diverso');
  await expect(panel.getByRole('checkbox')).toBeDisabled();
  await panel.locator('[name=original]').setInputFiles(synthetic(bytes));
  await panel.getByRole('checkbox').check();
  await fits(page);
  await inLanguage(page, locale, 'Agency retrieval');
  await accessible(page, 'Agency retrieval');
  await panel.locator('button[type=submit]').click();
  await expect(panel).toContainText(en ? 'Entry 2 recorded' : 'Voce 2 registrata');
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0]!)).toMatchObject({
    action: 'retrieved', deposit_reference: 'case-2', evidence_sha256: sha('demo package'), retrieved_original_sha256: sha(bytes),
  });
  expect(sent[0]).not.toMatch(/demo |private-test-file|base64/);
  expect((await get('/preservation')).preservation_verified).toBe(false);
  expect((await get('/preservation/records')).data.map((r: { observation?: { action: string } }) => r.observation?.action)).toEqual(['retrieved', undefined]);
});

for (const locale of ['it', 'en'] as const) test(locale + ' checks a supplier original locally and exports the preservation journal as an accountant', async ({ team, page, context, request }) => {
  const en = locale === 'en';
  const file = await team.post('anna', '/test_helpers/received_invoices', {
    sdi_id: '18200', sample: 'domestic', file_name: 'example.xml',
  }, team.company);
  await team.join('books', 'accountant');
  const res = await request.get(team.api + '/v1/received_invoices/' + file.id + '/files/original', { headers: {
    authorization: 'Bearer user:anna', 'openfatture-company': team.company, 'openfatture-mode': 'test',
  } });
  expect(res.ok()).toBe(true);
  const bytes = Buffer.from((await res.json()).content_base64, 'base64');
  const log = await team.browser(page, 'anna', locale);
  const sent: string[] = [];
  page.on('request', req => {
    if (req.url().includes('/v1/preservation') && req.method() === 'POST') sent.push(req.postData()!);
  });
  await page.locator('.workspace-nav a[href="/scadenziario"]').click();
  await page.setViewportSize({ width: 360, height: 800 });
  const panel = await open(page);
  await panel.locator('details > summary').click();
  await panel.getByRole('combobox').nth(0).selectOption('external');
  await panel.getByRole('textbox', { name: /Agreement reference|Riferimento dell’accordo/ }).fill('provider-6');
  await panel.getByRole('combobox').nth(1).selectOption('received');
  await panel.locator('input[type=date]').first().fill('2026-01-01');
  await panel.locator('[name=agreement]').setInputFiles(synthetic('sensitive agreement'));
  await expect(panel).toContainText(sha('sensitive agreement'));
  const save = panel.locator('button[type=submit]');
  await panel.getByRole('checkbox').check();
  await panel.locator('input[type=date]').last().fill('2026-01-02');
  await expect(save).toBeDisabled();
  await expect(panel.getByRole('checkbox')).not.toBeChecked();
  await panel.locator('input[type=date]').last().fill('2025-01-01');
  await panel.getByRole('checkbox').check();
  await fits(page);
  await accessible(page, 'agreement');
  await save.click();
  await expect(panel.locator('.preservation-records li')).toHaveCount(1);
  await expect(panel.locator(`a[href="/docs/${locale}/api/preservation-integrations/"]`)).toBeVisible();
  await page.locator('.workspace-nav a[href="/ricevute"]').click();
  await page.getByRole('button', { name: en ? 'Review' : 'Controlla', exact: true }).click();
  const original = await open(page);
  await expect(original).toContainText(sha(bytes));
  await original.getByRole('combobox').selectOption('receipt');
  await original.getByRole('textbox', { name: /Deposit reference|Riferimento del versamento/ }).fill('dep-3');
  await original.locator('[name=evidence]').setInputFiles(synthetic('sensitive receipt'));
  await original.getByRole('checkbox').check();
  await original.locator('button[type=submit]').click();
  await expect(original).toContainText(en ? 'Entry 2 recorded' : 'Voce 2 registrata');
  await original.getByRole('combobox').selectOption('retrieved');
  await expect(original.getByRole('textbox', { name: /Deposit reference|Riferimento del versamento/ })).toHaveValue('dep-3');
  await expect(original.getByRole('textbox', { name: /Deposit reference|Riferimento del versamento/ })).not.toBeEditable();
  await original.locator('[name=evidence]').setInputFiles(synthetic('sensitive package'));
  await original.locator('[name=original]').setInputFiles(synthetic('changed!'));
  await expect(original.getByRole('alert')).toContainText(en ? 'differs' : 'diverso');
  await expect(original.getByRole('checkbox')).toBeDisabled();
  await original.locator('[name=original]').setInputFiles(synthetic(bytes));
  await original.getByRole('checkbox').check();
  await fits(page);
  await accessible(page, 'distribution package');
  await inLanguage(page, locale, 'distribution package');
  await original.locator('button[type=submit]').click();
  await expect(original).toContainText(en ? 'Entry 3 recorded' : 'Voce 3 registrata');
  expect(sent).toHaveLength(3);
  expect(sent.join('')).not.toMatch(/sensitive|private-test-file|base64/);
  expect(sent.join('')).not.toContain(bytes.toString('base64').slice(0, 40));
  expect(JSON.parse(sent[2]!)).toMatchObject({ evidence_sha256: sha('sensitive package'), retrieved_original_sha256: sha(bytes) });
  expect(log.filter(entry => entry.method === 'POST' && entry.path.startsWith('/v1/preservation'))
    .map(entry => [entry.status, entry.company, entry.mode])).toEqual(Array(3).fill([201, team.company, 'test']));
  const books = await context.newPage();
  const reads = await team.browser(books, 'books', locale);
  await books.locator('.workspace-nav a[href="/scadenziario"]').click();
  const journal = await open(books);
  await expect(journal.locator('.preservation-records li')).toHaveCount(3);
  await expect(journal.locator('form')).toHaveCount(0);
  const pending = books.waitForEvent('download');
  await journal.getByRole('button', { name: /JSON/ }).click();
  const saved = await pending;
  const path = await saved.path();
  const data = JSON.parse(await readFile(path, 'utf8'));
  expect(data.head).toMatchObject({ sequence: 3, preservation_verified: false, company: team.company, livemode: false });
  await expect(journal).toContainText(data.head.root_sha256);
  const output = execFileSync(process.execPath, ['apps/docs/public/examples/preservation.mjs', 'verify', path, data.head.root_sha256], { encoding: 'utf8' });
  expect(JSON.parse(output)).toMatchObject({ records: 3, distinct_sources: 1, preservation_verified: false });
  expect(reads.filter(r => r.method !== 'GET')).toHaveLength(0);
  await saved.delete();
  await books.route('**/v1/preservation', route => route.fulfill({ json: { ...data.head, sequence: 4 } }));
  await journal.getByRole('button', { name: /JSON/ }).click();
  await expect(journal.getByRole('alert')).toContainText(en ? 'changed' : 'cambiato');
  await books.close();
});

test('live owner rechecks a company-bound agreement and sees a concurrent change without overwriting it', async ({ page }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    await chooseLanguage(page, 'en');
    await hostedOwner(page);
    const writes: number[] = [];
    const scope: (string | undefined)[][] = [];
    await page.route(/\/v1\/(?:company|me|invoices|customers|products|received_invoices|preservation|open_items|transmission_exceptions)(?:[/?]|$)/, async route => {
      const current = route.request();
      const { pathname, search } = new URL(current.url());
      if (pathname === '/v1/me/consents') return route.fallback();
      const headers = current.headers();
      const options = { url: api + pathname + search, headers: { ...headers, authorization: 'Bearer user:owner' }, maxRedirects: 0 };
      if (pathname.startsWith('/v1/preservation')) scope.push([headers['openfatture-company'], headers['openfatture-mode']]);
      if (pathname === '/v1/preservation/policies') {
        const first = await route.fetch({ ...options, postData: { ...current.postDataJSON(), provider_reference: 'other-tab' } });
        writes.push(first.status());
      }
      const response = await route.fetch(options);
      if (current.method() !== 'GET') writes.push(response.status());
      await route.fulfill({ response });
    });
    await page.goto('/');
    await page.locator('.workspace-nav a[href="/reale/scadenziario"]').click();
    const panel = await open(page);
    await expect(panel).toContainText('Production');
    const portal = panel.locator('a[href^="https://www.agenziaentrate.gov.it/portale/"]');
    await expect(portal).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(portal).toHaveAttribute('target', '_blank');
    await expect(portal).toHaveAttribute('href', 'https://www.agenziaentrate.gov.it/portale/schede/comunicazioni/fatture-e-corrispettivi/acc-servizio-fatture-e-corrispettivi');
    await panel.locator('details > summary').click();
    await panel.getByRole('combobox').nth(0).selectOption('in_house');
    await panel.getByRole('textbox', { name: 'Agreement reference' }).fill('my-tab');
    await panel.getByRole('combobox').nth(1).selectOption('both');
    await panel.locator('input[type=date]').first().fill('2026-01-01');
    await panel.locator('[name=agreement]').setInputFiles(synthetic('sensitive agreement'));
    await panel.getByRole('checkbox').check();
    await panel.locator('button[type=submit]').click();
    await expect(panel.getByRole('alert')).toContainText('changed');
    await expect(panel).toContainText('other-tab');
    await expect(panel.locator('.preservation-records li')).toHaveCount(1);
    expect(scope.length).toBeGreaterThan(2);
    expect(scope.every(([id, mode]) => id === company && mode === 'live')).toBe(true);
    expect(writes).toEqual([201, 409]);
  }, '--active');
});

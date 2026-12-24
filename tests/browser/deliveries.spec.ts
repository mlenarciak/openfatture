import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { liveTeam } from './support/live-team';
import { approve, day, nav, registerLive, registerTeam } from './support/deliveries';
import { fits, test, withLocalApi } from './support/teams';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const proof = Buffer.from('Synthetic handover, 10 notebooks');
const sha = createHash('sha256').update(proof).digest('hex');
const file = { name: 'private-proof.txt', mimeType: 'text/plain', buffer: proof };
const issued = (page: Page) => page.locator('[data-ddt=issued]');
const panel = (page: Page) => page.locator('form.trade-form');

async function chooseIssue(page: Page) {
  const box = panel(page);
  await box.getByRole('combobox').selectOption('issue');
  const checks = box.getByRole('checkbox');
  await expect(checks).toHaveCount(3);
  const submit = box.getByRole('button');
  await expect(submit).toBeDisabled();
  await checks.nth(1).check();
  await checks.nth(2).check();
  await expect(submit).toBeDisabled();
  await checks.nth(0).check();
  return submit;
}

for (const locale of ['it', 'en'] as const) test(locale + ' · warehouse review, number, print, handover and remaining quantities on mobile', async ({ team, page }) => {
  test.setTimeout(100_000);
  const en = locale === 'en';
  const t = await registerTeam(team);
  const doc = await t.register('SHIP-001');
  const calls = await team.browser(page, 'owner', locale);
  await page.setViewportSize({ width: 360, height: 840 });
  await nav(page).click();
  await page.locator('.trade-list a').click();
  await expect(page.locator('.trade-sheet')).toContainText('Via delle Prove 17');
  await expect(page.locator('.trade-sheet')).toContainText('Quaderno A4');
  await expect(page.locator('.trade-sheet')).toContainText('Q-A4');
  const submit = await chooseIssue(page);
  await expect(panel(page)).toContainText(doc.next_number!);
  await fits(page);
  await inLanguage(page, locale, 'review delivery');
  await accessible(page, 'review delivery');
  if (!en) await page.locator('.trade-grid').screenshot({ path: 'test-results/delivery-it.png' });
  const issuing = page.waitForRequest(r => r.url().endsWith('/issue'));
  await submit.click();
  expect((await issuing).postDataJSON()).toEqual(approve(doc));
  await expect(issued(page)).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(doc.next_number!);
  const download = page.waitForEvent('download');
  await button(page, en ? 'Download DDT PDF' : 'Scarica PDF del DDT').click();
  const pdf = await download;
  expect(pdf.suggestedFilename()).toBe('TEST-' + doc.next_number + '-v2.pdf');
  expect((await readFile(await pdf.path())).subarray(0, 5).toString()).toBe('%PDF-');
  await expect(issued(page)).toBeVisible();

  const form = panel(page);
  await form.getByRole('combobox').selectOption('cancel_unused');
  await form.locator('[name=deliveryEvidence]').setInputFiles(file);
  await expect(form.locator('code')).toHaveText(sha);
  await form.getByRole('checkbox').check();
  await form.getByRole('combobox').selectOption('dispatched');
  await expect(form.locator('code')).toHaveCount(0);
  await expect(form.locator('button[type=submit]')).toBeDisabled();
  await form.locator('[name=deliveryEvidence]').setInputFiles(file);
  await expect(form.locator('code')).toHaveText(sha);
  await form.getByRole('checkbox').check();
  await fits(page);
  await accessible(page, 'record dispatch');
  const sent = page.waitForRequest(r => r.url().endsWith('/dispatch'));
  await form.locator('button[type=submit]').click();
  const body = (await sent).postDataJSON();
  expect(body).toMatchObject({ version: 2, action: 'dispatched', evidence_checked: true, evidence_sha256: sha });
  expect(JSON.stringify(body)).not.toMatch(/Synthetic handover|private-proof|base64/);
  await expect(page.locator('[data-ddt=dispatched]')).toBeVisible();
  await expect(page.locator('.ddt-lines')).toContainText(en ? 'Available 10 PZ' : 'Disponibili 10 PZ');
  await expect(form).toHaveCount(0);
  await fits(page);
  await nav(page).click();
  const tools = page.locator('.ddt-tools');
  await tools.getByRole('combobox').first().selectOption('draft');
  await expect(page.locator('.trade-list')).toHaveCount(0);
  await tools.getByRole('combobox').first().selectOption('available');
  await tools.locator('[type=month]').fill(day().slice(0, 7));
  await tools.getByRole('searchbox').fill('SHIP-001');
  await tools.getByRole('button').click();
  await expect(page.locator('.trade-list a')).toHaveCount(1);
  await fits(page);
  expect(calls.filter(r => r.method === 'POST' && r.path.startsWith('/v1/delivery_notes'))).toHaveLength(2);
  // This owner opens the invoice dashboard before choosing the register. No invoice reads or
  // writes belong to the shipment flow and the initial dashboard only ever performs GETs.
  expect(calls.filter(r => r.path.startsWith('/v1/invoices')).every(r => r.method === 'GET')).toBe(true);
  const start = calls.findIndex(r => r.path === '/v1/delivery_notes');
  expect(start).toBeGreaterThanOrEqual(0);
  expect(calls.slice(start).some(r => r.path.startsWith('/v1/invoices'))).toBe(false);
});

test('another clerk takes the proposed number before confirmation, then the original clerk can refresh or discard', async ({ team, page }) => {
  const t = await registerTeam(team);
  const other = await t.register('R-2');
  const doc = await t.register('R-1');
  const calls = await team.browser(page, 'owner', 'en');
  await nav(page).click();
  await page.locator('.trade-list a').filter({ hasText: 'R-1' }).click();
  const submit = await chooseIssue(page);
  await t.issue(other);
  await submit.click();
  await expect(panel(page)).toContainText('Refresh the list');
  await expect(submit).toBeDisabled();
  expect(calls.filter(r => r.path.endsWith('/issue'))).toHaveLength(0);
  await button(page, 'Refresh DDT').click();
  await expect(panel(page).getByRole('checkbox')).toHaveCount(0);
  await panel(page).getByRole('combobox').selectOption('discard');
  await panel(page).getByRole('checkbox').check();
  await panel(page).getByRole('button').click();
  await expect(page.locator('[data-ddt=cancelled]')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(doc.reference);
  expect(calls.filter(r => r.path.endsWith('/cancel'))).toHaveLength(1);
});

test('a production dispatch clerk has no buyer or invoice directory and a changed grant stops the write', async ({ request, page }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    const flow = await registerLive(t, company, request);
    const draft = await flow.register('SHIP-42');
    await flow.issue(draft);
    await t.join('clerk', 'member', ['delivery_notes:issue']);
    const { enter, calls, control } = await t.connect(page, 'clerk', 'it');
    await enter();
    await nav(page, true).click();
    await page.locator('.trade-list a').click();
    await expect(issued(page)).toBeVisible();
    await expect(page.locator('.workspace-nav a[href$="/fatture"]')).toHaveCount(0);
    await panel(page).getByRole('combobox').selectOption('dispatched');
    await panel(page).locator('[type=file]').setInputFiles(file);
    await panel(page).getByRole('checkbox').check();
    control.change = true;
    await panel(page).locator('button[type=submit]').click();
    await expect(panel(page).getByRole('alert')).toBeVisible();
    expect(calls.filter(r => r.path.startsWith('/v1/delivery_notes')).every(r => r.company === company && r.mode === 'live')).toBe(true);
    expect(calls.some(r => r.method === 'POST' || /^\/v1\/(?:invoices|customers|company\/profile)/.test(r.path))).toBe(false);
  }, '--srl', '--active');
});

test('a read-only shipping grant opens a production DDT and cannot change it', async ({ request, page }) => {
  await withLocalApi('personal', page.context(), async (api, company) => {
    const t = liveTeam(api, company, request);
    const flow = await registerLive(t, company, request);
    await flow.register('SHIP-43');
    await t.join('reader', 'member', ['delivery_notes:read']);
    const { enter, calls } = await t.connect(page, 'reader', 'en');
    await enter();
    await nav(page, true).click();
    await page.locator('.trade-list a').click();
    await expect(page.locator('[data-ddt=draft]')).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    await expect(button(page, 'Download DDT PDF')).toBeVisible();
    expect(calls.some(r => r.method === 'POST' || /^\/v1\/(?:invoices|customers|company\/profile)/.test(r.path))).toBe(false);
  }, '--srl', '--active');
});

import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import { todayInRome } from '@openfatture/domain';
import { checksum, issuerDigest } from '../../apps/api/src/v1/numbering-report';
import { accessible, inLanguage } from './support/language';
import { fits, test } from './support/teams';

function report(company: string, vat: string, livemode = false, delivered = 212) {
  const today = todayInRome();
  const summary = {
    object: 'register_handover.v1', company, livemode, evidence: 'local_xml', numbering: 'annual', source: 'aruba',
    issuer_sha256: issuerDigest(company, livemode, vat),
    manifest_sha256: '2'.repeat(64),
    counts: { register: delivered, aruba: delivered, delivered, received: 0, missed_delivery: 0, blockers: 0, xml_verified: delivered },
    numbering_series: [{ code: '01', format: '{seq}/{code}', year: Number(today.slice(0, 4)), last_date: today, next_invoice_number: delivered + 1 }],
  };
  return { ...summary, report_sha256: checksum(summary) };
}

const dossier = (page: Page) => page.locator('details.summary-section').filter({ hasText: 'Aruba' });
async function open(page: Page) {
  await page.locator('.workspace-nav a[href="/profilo"]').click();
  await dossier(page).locator(':scope > summary').click();
  await expect(dossier(page).locator('[name="report"]')).toBeVisible();
  return dossier(page);
}
function choose(page: Page, data: unknown) {
  return dossier(page).locator('[name="report"]').setInputFiles({
    name: 'handover.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  });
}
async function confirm(page: Page) {
  const panel = dossier(page);
  const number = panel.locator('[name="expected_next_number"]');
  await number.fill('213');
  const approval = panel.getByRole('button', { name: /Approve test transfer|Approva il passaggio di prova/ });
  await expect(approval).toBeDisabled();
  for (const field of (await panel.getByRole('checkbox').all()).slice(1)) await field.check();
  await expect(approval).toBeDisabled();
  await number.fill('213/01');
  await expect(approval).toBeEnabled();
  return approval;
}

for (const locale of ['en', 'it'] as const) test(locale + ' register hold, separate review and explicit release keep the suffix', async ({ team, page, context, request }) => {
  test.setTimeout(90_000);
  const en = locale === 'en';
  const { id } = await team.post('owner', '/companies', { display_name: 'Esempio', sandbox_only: true, preset: 'srl' });
  await team.join('manager', 'admin', undefined, id, 'owner');
  const profile = await request.get(team.api + '/v1/company/profile?mode=test', {
    headers: { authorization: 'Bearer user:owner', 'openfatture-company': id, 'openfatture-mode': 'test' },
  });
  const vat = (await profile.json()).profile.identity.vat_number as string;
  const data = report(id, vat);
  const log = await team.browser(page, 'manager', locale);
  const panel = await open(page);
  await choose(page, { ...data, xml: '<Invoice />' });
  await expect(panel.getByRole('alert')).toContainText(en ? 'incomplete' : 'incompleto');
  await choose(page, report(id, vat, true));
  await expect(panel.getByRole('alert')).toContainText(en ? 'another company' : 'altra azienda');
  await choose(page, data);
  await expect(panel).toContainText('213/01');
  await page.setViewportSize({ width: 360, height: 800 });
  await fits(page);
  const propose = panel.getByRole('button', { name: /Submit and hold register|Invia e sospendi/ });
  await expect(propose).toBeDisabled();
  await panel.getByRole('checkbox').first().check();
  await panel.getByRole('checkbox').last().check();
  expect(log.filter(row => row.method === 'POST' && row.path.includes('numbering'))).toHaveLength(0);
  await propose.click();
  await expect(panel.getByRole('status')).toContainText('213/01');
  await expect(panel.getByRole('status')).toContainText(en ? 'On hold' : 'sospeso');
  await choose(page, data);
  await expect(panel).toContainText(en ? 'A different owner must approve' : 'Deve approvare un altro titolare');
  await expect(panel.locator('[name="expected_next_number"]')).toHaveCount(0);
  await panel.getByRole('checkbox').check();
  await expect(panel.getByRole('checkbox').nth(1)).toBeDisabled();
  await expect(panel.getByRole('checkbox').nth(1)).toBeChecked();
  const reviewer = await context.newPage();
  const audit = await team.browser(reviewer, 'owner', locale);
  const decisions = await open(reviewer);
  await expect(decisions).toContainText('213/01');
  await choose(reviewer, report(id, vat, false, 214));
  await expect(decisions.getByRole('alert')).toContainText(en ? 'differs' : 'diverso');
  await choose(reviewer, data);
  await expect(decisions).toContainText('manager');
  const approval = await confirm(reviewer);
  await reviewer.setViewportSize({ width: 360, height: 800 });
  await fits(reviewer);
  await inLanguage(reviewer, locale, 'approval');
  await accessible(reviewer, 'approval');
  await approval.click();
  await expect(decisions.getByRole('status')).toContainText(en ? 'Transfer approved' : 'Passaggio approvato');
  await expect(reviewer.getByText(en ? 'Next expected number 213/01' : 'Prossimo numero previsto 213/01')).toBeVisible();
  await decisions.locator('details summary').click();
  const download = reviewer.waitForEvent('download');
  await decisions.getByRole('button', { name: /Save decision|Salva la decisione/ }).click();
  const file = await download;
  expect(JSON.parse(await readFile(await file.path(), 'utf8'))).toMatchObject({
    company: id, livemode: false, status: 'approved', approved_by: 'owner', created_by: 'manager', next_number: '213/01', report_sha256: data.report_sha256,
  });
  await file.delete();
  expect([...log, ...audit].filter(row => row.method === 'POST' && row.path.includes('numbering'))).toMatchObject([
    { company: id, mode: 'test', path: '/v1/numbering_openings', status: 201 },
    { company: id, mode: 'test', status: 200 },
  ]);
  expect([...log, ...audit].some(row => row.method === 'POST' && row.path.includes('invoices'))).toBe(false);
  await fits(reviewer);
});

test('a replaced opening cancels the last click and a lost approval reply recovers by reading', async ({ team, page, request }) => {
  const { id } = await team.post('owner', '/companies', { display_name: 'Esempio', sandbox_only: true, preset: 'srl' });
  const headers = { authorization: 'Bearer user:owner', 'openfatture-company': id, 'openfatture-mode': 'test' };
  const profile = await request.get(team.api + '/v1/company/profile?mode=test', { headers });
  const data = report(id, (await profile.json()).profile.identity.vat_number);
  const input = { report: data, separate_reviewer: false, code: '01', not_before: todayInRome() };
  const original = await team.post('owner', '/numbering_openings', input, id);
  const calls = await team.browser(page, 'owner', 'en');
  const panel = await open(page);
  await choose(page, data);
  const approval = await confirm(page);
  const latest = await team.post('owner', '/numbering_openings', { ...input, supersedes: original.id }, id);
  await approval.click();
  await expect(panel.getByRole('alert')).toContainText('Refresh the page');
  expect(calls.some(item => item.path.endsWith('/approve'))).toBe(false);
  await panel.getByRole('button', { name: 'Reload decisions' }).click();
  await expect(panel.getByText('01 · ' + String(data.numbering_series[0]!.year) + ' · 213/01 · Replaced')).toBeVisible();
  await choose(page, data);
  const again = await confirm(page);
  let commits = 0;
  await page.route('**/v1/numbering_openings/*/approve', async route => {
    const response = await request.post(team.api + '/v1/numbering_openings/' + latest.id + '/approve', {
      headers, data: route.request().postDataJSON(),
    });
    expect(response.status()).toBe(200);
    commits++;
    await route.abort();
  });
  await again.click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(panel.getByText('01 · ' + String(data.numbering_series[0]!.year) + ' · 213/01 · Approved')).toBeVisible();
  await expect(panel.locator('[name="expected_next_number"]')).toHaveCount(0);
  expect(commits).toBe(1);
});

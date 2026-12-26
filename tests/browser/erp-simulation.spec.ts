import { readFile } from 'node:fs/promises';
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { todayInRome } from '@openfatture/domain';
import { accessible, inLanguage } from './support/language';
import { fits, test, type Team } from './support/teams';

const root = '/v1/test_helpers/invoice_submissions';
const headers = (id: string, subject = 'owner') => ({
  authorization: 'Bearer user:' + subject, 'openfatture-company': id, 'openfatture-mode': 'test',
});
async function fixture(team: Team, request: APIRequestContext) {
  const { id } = await team.post('owner', '/companies', { display_name: 'Esempio', sandbox_only: true, preset: 'srl' });
  const date = todayInRome();
  const result = await request.get(team.api + '/v1/company/profile', { headers: headers(id) });
  const vat = (await result.json()).profile.identity.vat_number as string;
  await team.post('owner', '/numbering_series', {
    code: 'ERP', year: Number(date.slice(0, 4)), next_invoice_number: 7, numbering_authority: 'erp', confirm_external_writer: true,
  }, id);
  const template = await readFile('packages/fatturapa/test/fixtures/golden/srl-22.xml', 'utf8');
  const xml = template.replaceAll('20150261996', vat).replace('FV-12/2026', '7/ERP')
    .replaceAll('2026-12-01', date).replace('</DatiGeneraliDocumento>',
      '<Causale>DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI</Causale><Causale>Alpha</Causale></DatiGeneraliDocumento>');
  return { id, xml };
}
async function addTrial(team: Team, id: string, xml: string, reference: string, outcome: 'NS' | 'RC') {
  const source = { series: 'ERP', filing_status: 'not_submitted', xml };
  const reviewed = await team.post('owner', '/invoice_submissions/preview', source, id);
  expect(reviewed.matches).toBe(true);
  const { number, date, document_total } = reviewed.documents[0]!;
  await team.post('owner', root.slice(3), { ...source, client_reference_id: reference, outcome, expected: {
    number, date, document_total, buyer_vat_number: reviewed.buyer.vat_number, review_sha256: reviewed.review_sha256, source_sha256: reviewed.source_sha256,
  } }, id);
}

async function open(page: Page, team: Team, locale: 'it' | 'en', name = 'owner') {
  const calls = await team.browser(page, name, locale);
  await page.locator('.workspace-nav a[href="/fatture"]').click();
  await page.getByRole('button', { name: /^(Confronta XML|Compare XML)$/ }).click();
  const panel = page.locator('[aria-labelledby="compare-heading"]');
  const input = panel.locator('[name=erp_xml]');
  const check = async (xml: string, correction = false) => {
    await input.setInputFiles({ name: 'invoice.xml', mimeType: 'application/xml', buffer: Buffer.from(xml) });
    const register = panel.locator('[name=erp_series]');
    if (correction) {
      await expect(register).toHaveAttribute('readonly');
      await expect(register).toHaveValue('ERP');
    } else await register.fill('erp');
    await panel.getByRole('checkbox').first().check();
    await panel.getByRole('button', { name: /^(Verifica file|Check file)$/ }).click();
    await expect(panel).toContainText('1878.80 EUR');
  };
  return { panel, check, calls };
}

for (const locale of ['it', 'en'] as const) test(locale + ' · confirm ERP terms, keep a rejected number and verify both attempts', async ({ team, page, request }) => {
  test.setTimeout(75_000);
  const it = locale === 'it';
  const { id, xml } = await fixture(team, request);
  const { panel, check, calls } = await open(page, team, locale);
  await page.setViewportSize({ width: it ? 360 : 1040, height: 860 });
  await check(xml);
  const form = panel.getByRole('form');
  const approval = form.getByRole('checkbox');
  const submit = form.getByRole('button', { name: /Registra esito di prova|Record test outcome/ });
  const reference = form.locator('[name=erp_reference]');
  const amount = form.locator('[name=erp_total]');
  await reference.fill('sale-7');
  await form.locator('[name=erp_number]').fill('7/ERP');
  await amount.fill('1878.79');
  await form.locator('[name=erp_outcome]').selectOption('NS');
  await expect(submit).toBeDisabled();
  await expect(approval).toBeDisabled();
  await amount.fill(it ? '1878,80' : '1878.80');
  await approval.check();
  await reference.fill('sale-7a');
  await expect(approval).not.toBeChecked();
  await approval.check();
  await fits(page);
  await inLanguage(page, locale, 'ERP trial');
  await accessible(page, 'ERP XML');
  await panel.screenshot({ path: 'test-results/erp-' + locale + '.png' });
  if (it) {
    await page.route('**' + root, async route => {
      const current = route.request();
      const saved = await route.fetch({ url: team.api + root, headers: { ...current.headers(), ...headers(id) } });
      expect(saved.status()).toBe(201);
      await route.fulfill({ status: 503, json: { code: 'service_unavailable' } });
    }, { times: 1 });
    await submit.click();
    await expect(panel).toContainText('Se hai perso la risposta');
    await expect(submit).toBeEnabled();
  }
  await submit.click();
  const attempts = panel.getByRole('article');
  await expect(attempts).toHaveCount(1);
  await expect(attempts).toContainText('7/ERP · NS');
  await attempts.getByRole('button', { name: /Correggi file di prova|Correct test file/ }).click();
  await check(xml.replace('Alpha', 'Bravo'), true);
  await expect(reference).toHaveAttribute('readonly');
  await expect(reference).toHaveValue('sale-7a');
  await form.locator('[name=erp_number]').fill('7/ERP');
  await amount.fill('1878.80');
  await form.locator('[name=erp_outcome]').selectOption(it ? 'RC' : 'MC');
  await approval.check();
  await submit.click();
  await expect(attempts).toContainText(it ? '7/ERP · RC' : '7/ERP · MC');
  if (it) {
    await panel.getByRole('button', { name: 'Storico prove del gestionale' }).click();
    await expect(attempts).toHaveCount(2);
  } else {
    // Put the correction at the bottom of page one, separating it from its original.
    for (let n = 8; n <= 12; n++) await addTrial(team, id, xml.replace('7/ERP', n + '/ERP'), 'test-' + n, 'RC');
  }
  await panel.getByRole('button', { name: /Verifica un altro file|Check another file/ }).click();
  await expect(panel).not.toContainText('invoice.xml');
  await panel.getByRole('button', { name: /Storico prove del gestionale|ERP test history/ }).click();
  if (!it) {
    await expect(attempts).toHaveCount(6);
    await expect(attempts.last()).toContainText('7/ERP · MC');
    await panel.getByRole('button', { name: 'Next', exact: true }).click();
  }
  await expect(attempts).toHaveCount(it ? 2 : 1);
  await expect(panel.getByRole('button', { name: /Correggi file di prova|Correct test file/ })).toHaveCount(0);
  const download = page.waitForEvent('download');
  await attempts.filter({ hasText: '7/ERP · NS' }).getByRole('button').click();
  expect(await readFile(await (await download).path(), 'utf8')).toBe(xml);
  await fits(page);
  const writes = calls.filter(r => r.method === 'POST' && r.path === root);
  expect(writes.map(r => r.status)).toEqual([it ? 200 : 201, 201]);
  expect(writes.every(r => r.mode === 'test' && r.company === id)).toBe(true);
  expect(calls.some(r => r.path.endsWith('/send'))).toBe(false);
  await page.unrouteAll({ behavior: 'wait' });
});

test('read-only ERP history refuses a changed file before download and cannot exercise a new outcome', async ({ team, page, request }) => {
  const { id, xml } = await fixture(team, request);
  await team.join('reader', 'member', ['invoices:read', 'invoice_submissions:read'], id, 'owner');
  await addTrial(team, id, xml, 'sample-7', 'NS');
  const { panel, check, calls } = await open(page, team, 'en', 'reader');
  await panel.getByRole('button', { name: 'ERP test history' }).click();
  const trial = panel.getByRole('article');
  await expect(trial).toContainText('7/ERP · NS');
  await expect(trial.getByRole('button', { name: 'Correct test file' })).toHaveCount(0);
  const downloads: string[] = [];
  page.on('download', file => { downloads.push(file.suggestedFilename()); });
  await page.route('**' + root + '/*/file', async route => {
    const current = route.request();
    const res = await route.fetch({ url: team.api + new URL(current.url()).pathname, headers: { ...current.headers(), ...headers(id, 'reader') } });
    await route.fulfill({ json: { ...await res.json(), content_base64: Buffer.from(xml.replace('Alpha', 'Bravo')).toString('base64') } });
  });
  await trial.getByRole('button').click();
  await expect(trial).toContainText('its hash did not match');
  expect(downloads).toEqual([]);
  await check(xml.replace('7/ERP', '8/ERP'));
  await expect(panel.getByRole('form')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Remove file' }).click();
  await expect(panel).not.toContainText('invoice.xml');
  await expect(panel.getByRole('button', { name: 'Check file' })).toBeDisabled();
  expect(calls.some(r => r.method === 'POST' && r.path === root)).toBe(false);
  await page.unrouteAll({ behavior: 'wait' });
});

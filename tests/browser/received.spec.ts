import { test, expect, type Page, type Route } from '@playwright/test';
import { presignGet } from '../../apps/api/src/artifacts';
import { COMPANY, seedInvoice } from './support/invoices-api';
import { accessible, chooseLanguage, inLanguage } from './support/language';
import { personalPage } from './support/personal';
import { fits } from './support/teams';

const row = {
  object: 'received_invoice', livemode: true, id: 'rin_01JZ8X2Q4M7N3P5R6S7T8V9W0X', file_name: 'IT01234567897_Z9Q7A.xml',
  received_at: '2026-12-20T23:15:00Z', sdi_id: '003333', sha256: 'a'.repeat(64),
};
const bucket = 'synthetic-archive';
const host = bucket + '.s3.eu-south-1.amazonaws.com';
const receipt = 'IT01234567897_A_RC_001.xml';
const archiveUrl = (artifact: 'received' | 'receipt' | 'fiscal_original' | 'rejected', name: string, company = COMPANY.id, digest = row.sha256) => {
  const now = new Date();
  const url = presignGet({
    bucket, key: 'sdi/' + (artifact === 'receipt' ? 'receipts' : artifact === 'fiscal_original' ? 'issued' : artifact) + '/' + company + '/' + digest + '.xml',
    region: 'eu-south-1', credentials: { accessKeyId: 'test', secretAccessKey: 'fixture' }, expiresIn: 300, now,
    query: { 'response-content-disposition': 'attachment; filename="' + name + '"',
      'response-content-type': 'application/octet-stream', 'response-cache-control': 'private, no-store' },
  });
  return { object: 'artifact_link', url, file_name: name, artifact, sha256: digest, expires_at: new Date(+now + 300_000).toISOString() };
};

async function setup(page: Page, en = false) {
  if (en) await chooseLanguage(page, 'en');
  const data = await personalPage(page);
  const { owner, company } = data;
  owner.live_status = company.live_status = 'active';
  company.live_adapter = 'sdi-direct';
  company.vat_verification.state = 'verified';
  const reads: string[] = [];
  const files: string[] = [];
  const status = { empty: false, wrongCompany: false, wrongMode: false };
  const record = (r: Route) => {
    const req = r.request();
    expect(req.method()).toBe('GET');
    expect(req.headers()['openfatture-company']).toBe(owner.id);
    expect(req.headers()['openfatture-mode']).toBe('live');
    const url = new URL(req.url());
    reads.push(url.pathname + url.search);
    return url;
  };
  await page.route('https://' + host + '/**', async r => {
    const req = r.request();
    expect(req.method()).toBe('GET');
    for (const header of ['authorization', 'cookie', 'referer', 'openfatture-mode', 'openfatture-company']) {
      expect(await req.headerValue(header)).toBeNull();
    }
    const url = new URL(req.url());
    files.push(url.pathname);
    await r.fulfill({ contentType: 'application/octet-stream', headers: { 'content-disposition': url.searchParams.get('response-content-disposition')! }, body: '<synthetic/>' });
  });
  await page.route(/\/v1\/received_invoices(?:[/?]|$)/, async r => {
    const url = record(r);
    if (url.pathname === '/v1/received_invoices/' + row.id + '/xml') {
      return r.fulfill({ json: archiveUrl('received', row.file_name, status.wrongCompany ? 'different' : owner.id) });
    }
    expect(url.pathname).toBe('/v1/received_invoices');
    const second = url.searchParams.has('cursor');
    if (second) expect(url.searchParams.get('cursor')).toBe('opaque+next=');
    const file = second ? { ...row, sdi_id: '000009', file_name: 'IT01234567897_Z9Q7B.xml' } : row;
    await r.fulfill({ json: { object: 'list', data: status.empty ? [] : [{ ...file, livemode: !status.wrongMode }],
      has_more: !second && !status.empty, next_cursor: second || status.empty ? null : 'opaque+next=' } });
  });
  const title = en ? 'Supplier invoices' : 'Fatture ricevute';
  async function enter() {
    await page.goto('/');
    await expect(page.locator('.direct-bar')).toBeVisible();
  }
  async function inbox() {
    await enter();
    expect(reads).toEqual([]);
    await page.getByRole('link', { name: title }).click();
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
  }
  return { ...data, status, reads, files, record, enter, inbox };
}

for (const locale of ['it', 'en'] as const) {
  test('verified owner reads supplier XML on demand, pages and leaves the inbox (' + locale + ')', async ({ page }) => {
    const en = locale === 'en';
    await page.setViewportSize({ width: en ? 1250 : 360, height: 900 });
    const { inbox, status, reads, files } = await setup(page, en);
    await inbox();
    const button = page.getByRole('button', { name: en ? /Download XML/ : /Scarica XML/ });
    await expect(button).toBeVisible();
    await expect(page.locator('.received-files time')).toHaveText(/21.*00:15/);
    await page.getByText(en ? 'SHA-256 checksum' : 'Impronta SHA-256', { exact: true }).click();
    await expect(page.getByText(row.sha256)).toBeVisible();
    await expect(page.getByText(/003333/)).toBeVisible();
    await fits(page);
    await inLanguage(page, locale, 'supplier files');
    await accessible(page, 'supplier files');
    expect(reads).toHaveLength(1);
    expect(files).toHaveLength(0);
    const download = page.waitForEvent('download');
    await button.click();
    const result = await download;
    expect(result.suggestedFilename()).toBe(row.file_name);
    await result.delete();
    expect(files).toEqual(['/sdi/received/' + COMPANY.id + '/' + row.sha256 + '.xml']);
    expect(await page.content()).not.toContain('X-Amz-Signature');
    await page.getByRole('button', { name: en ? 'Next' : 'Avanti', exact: true }).click();
    await expect(page.getByText(/000009/)).toBeVisible();
    status.empty = true;
    await page.getByRole('button', { name: en ? 'Refresh' : 'Aggiorna', exact: true }).click();
    await expect(page.getByText(en ? 'No files received yet' : 'Ancora nessun file ricevuto')).toBeVisible();
    expect(reads.at(-1)).not.toContain('cursor');
    await expect(button).toHaveCount(0);
    await fits(page);
    await page.getByRole('link', { name: en ? 'Invoices' : 'Fatture', exact: true }).click();
    const calls = reads.length;
    await page.goBack();
    await expect(page.getByText(en ? 'No files received yet' : 'Ancora nessun file ricevuto')).toBeVisible();
    expect(reads.length).toBeGreaterThan(calls);
    await expect(page.locator('.test-banner')).toHaveCount(0);
  });
}

test('wrong tenant link, lost owner access and wrong mode fail closed', async ({ page }) => {
  const { inbox, control, status, files, reads } = await setup(page);
  status.wrongCompany = true;
  await inbox();
  const download = page.getByRole('button', { name: /Scarica XML/ });
  await download.click();
  await expect(page.locator('.private-download [role=alert]')).toBeVisible();
  expect(files).toEqual([]);
  const count = reads.length;
  control.subject = 'other-owner';
  await download.click();
  await expect(download).toBeEnabled();
  await expect(page.locator('.private-download [role=alert]')).toBeVisible();
  expect(reads.length).toBe(count);
  expect(files).toEqual([]);
  status.wrongMode = true;
  await page.getByRole('button', { name: 'Aggiorna', exact: true }).click();
  await expect(page.locator('.received-files .form-failure')).toBeVisible();
  await expect(page.getByText(row.file_name)).toHaveCount(0);
});

test('wrong-mode deliveries never enter the live list', async ({ page }) => {
  const { inbox, status, files } = await setup(page);
  status.wrongMode = true;
  await inbox();
  await expect(page.locator('.received-files .form-failure')).toBeVisible();
  await expect(page.getByText(row.file_name)).toHaveCount(0);
  expect(files).toEqual([]);
});

test('a matched outgoing attempt exposes its signed notice without fetching the submitted XML', async ({ page }) => {
  const { enter, live, record, reads, files } = await setup(page);
  const item = seedInvoice(live, 'delivered');
  await page.route('**/v1/invoices/' + item.id + '/transmissions**', async r => {
    const path = record(r).pathname;
    if (path.endsWith('/files/receipt')) return r.fulfill({ json: archiveUrl('receipt', receipt) });
    expect(path).toBe('/v1/invoices/' + item.id + '/transmissions');
    return r.fulfill({ json: { object: 'list', data: [{
      object: 'transmission', number: 1, livemode: true, adapter: 'sdi-direct', invoice: item.id,
      state: 'delivered', errors: [], issues: [], file_name: 'IT01234567897_A.xml', prepared: { sha256: 'f'.repeat(64), bytes: 3900 },
      notifications: [{ type: 'RC', file_name: receipt }], operator_alarm: false, hash_mismatch: false,
    }], has_more: false, next_cursor: null } });
  });
  await enter();
  await page.locator('.invoice-row').first().click();
  const button = page.getByRole('button', { name: /Scarica notifica SdI/ });
  await expect(button).toBeVisible();
  expect(files).toEqual([]);
  const download = page.waitForEvent('download');
  await button.click();
  const result = await download;
  expect(result.suggestedFilename()).toBe(receipt);
  await result.delete();
  expect(files).toEqual(['/sdi/receipts/' + COMPANY.id + '/' + row.sha256 + '.xml']);
  expect(reads.at(-1)).toBe('/v1/invoices/' + item.id + '/transmissions/1/files/receipt');
  expect(live.requests.every(r => r.method === 'GET' && !r.path.includes('/xml'))).toBe(true);
});

test('leaving the supplier screen before a link arrives cancels the download', async ({ page }) => {
  const { inbox, files, record } = await setup(page);
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const linkRequested = new Promise<void>(resolve => { started = resolve; });
  await page.route('**/v1/received_invoices/*/xml', async route => {
    record(route);
    started();
    await waiting;
    await route.fulfill({ json: archiveUrl('received', row.file_name) });
  });
  await inbox();
  const stopped = page.waitForEvent('requestfailed', req => req.url().endsWith(row.id + '/xml'));
  await page.getByRole('button', { name: /Scarica XML/ }).click();
  await linkRequested;
  await page.getByRole('link', { name: 'Fatture', exact: true }).click();
  await expect(page.getByText('Filtra fatture', { exact: true })).toBeVisible();
  release();
  await stopped;
  await page.unrouteAll({ behavior: 'wait' });
  expect(files).toEqual([]);
});

for (const en of [false, true]) {
  test('invoice PDF uses a scoped five-minute download without forwarding credentials, ' + (en ? 'EN' : 'IT'), async ({ page }) => {
    await page.setViewportSize({ width: en ? 1250 : 360, height: 900 });
    const { enter, live, record, reads, files, status } = await setup(page, en);
    const item = seedInvoice(live, 'delivered');
    const name = 'FV-2026-1.pdf';
    const prefix = 'downloads/pdf/' + COMPANY.id + '/';
    await page.route('**/v1/invoices/' + item.id + '/pdf**', async r => {
      expect(record(r).search).toBe('?redirect=false');
      expect(await r.request().headerValue('if-match')).toBe('"' + item.version + '"');
      const now = new Date();
      const url = presignGet({
        bucket, key: (status.wrongMode ? 'test/' : '') + prefix + row.sha256 + '.pdf',
        region: 'eu-south-1', credentials: { accessKeyId: 'test', secretAccessKey: 'fixture' }, expiresIn: 300, now,
        query: { 'response-content-disposition': 'attachment; filename="' + name + '"',
          'response-content-type': 'application/octet-stream', 'response-cache-control': 'private, no-store' },
      });
      return r.fulfill({ json: { object: 'artifact_link', url, file_name: name, artifact: 'pdf', sha256: row.sha256,
        expires_at: new Date(+now + 300_000).toISOString() } });
    });
    await enter();
    await page.locator('a[href="/reale/fatture"]').first().click();
    const button = page.getByRole('button', { name: en ? /^Download PDF · 1/ : /^Scarica PDF · 1/ });
    await expect(button).toBeVisible();
    await fits(page);
    expect(reads).toEqual([]);
    status.wrongMode = true;
    await button.click();
    await expect(page.locator('.invoice-entry [role=alert]')).toBeVisible();
    expect(files).toEqual([]);
    status.wrongMode = false;
    const download = page.waitForEvent('download', { timeout: 12_000 });
    await button.press('Enter');
    const result = await download;
    expect(result.suggestedFilename()).toBe(name);
    await result.delete();
    expect(files).toEqual(['/' + prefix + row.sha256 + '.pdf']);
    await expect(page).toHaveURL(/\/reale\/fatture$/);
    expect(await page.content()).not.toContain('X-Amz-Signature');
    expect(live.requests.every(r => r.method === 'GET' && !r.path.includes('/xml'))).toBe(true);
    await accessible(page, 'PDF downloads in the live invoice list');
  });
}

for (const locale of ['it', 'en'] as const) test(locale + ' live workspace distinguishes a rejected file from a corrected submission and detects a swapped download', async ({ page }) => {
  const en = locale === 'en';
  const { enter, live, record, reads, files } = await setup(page, en);
  const item = seedInvoice(live, 'delivered');
  const prefix = '/v1/invoices/' + item.id + '/transmissions';
  const records = (['NS', 'RC'] as const).map((type, i) => {
    const stem = 'IT01234567897_TST0' + i;
    const invoice = { artifact: i ? 'fiscal_original' as const : 'rejected' as const, file_name: stem + '.xml', sha256: (i ? 'e' : 'f').repeat(64), bytes: 3900 };
    const receipt = { artifact: 'receipt' as const, file_name: stem + '_' + type + '_001.xml', sha256: (i ? 'b' : 'c').repeat(64), bytes: 5200 };
    return {
      object: 'transmission', number: i + 1, livemode: true, adapter: 'sdi-direct', invoice: item.id, sdi_id: '1234' + i,
      state: i ? 'delivered' : 'rejected', errors: [], issues: [], file_name: invoice.file_name,
      prepared: { sha256: invoice.sha256, bytes: invoice.bytes }, created: '2026-12-01T10:01:00Z',
      notifications: [{ type, file_name: receipt.file_name }], operator_alarm: false, hash_mismatch: false,
      evidence: { dispatch_started_at: '2026-12-01T10:03:00Z', provider_accepted_at: null,
        sdi_acknowledged_at: i ? '2026-12-01T10:04:00Z' : null,
        outcome_observed_at: '2026-12-01T10:05:00Z', files: { invoice, receipt } },
    };
  });
  let swapped = false;
  await page.route('**/v1/invoices/' + item.id + '/transmissions**', async r => {
    const path = record(r).pathname;
    if (path === prefix) return r.fulfill({ json: { object: 'list', data: records, has_more: false, next_cursor: null } });
    const kind = path.endsWith('invoice') ? 'invoice' : 'receipt';
    const selected = records[path.includes('/1/files/') ? 0 : 1]!.evidence.files[kind];
    return r.fulfill({ json: archiveUrl(selected.artifact, selected.file_name, COMPANY.id, swapped ? 'd'.repeat(64) : selected.sha256) });
  });
  await enter();
  await page.locator('.invoice-row').first().click();
  await page.setViewportSize({ width: 360, height: 800 });
  const panels = page.locator('.attempt-evidence');
  await expect(panels).toHaveCount(2);
  for (const i of [0, 1]) {
    const current = panels.nth(i);
    const pair = records[i]!.evidence.files;
    await current.locator('summary').click();
    await expect(current).toContainText(pair.invoice.sha256);
    await expect(current).toContainText(pair.receipt.sha256);
    await expect(current.locator('time')).toHaveCount(i ? 4 : 3);
    await expect(current.getByRole('button').first()).toContainText(i ? en ? 'submitted' : 'trasmesso' : en ? 'rejected' : 'rifiutato');
    for (const [index, kind] of [[0, 'invoice'], [1, 'receipt']] as const) {
      const download = page.waitForEvent('download');
      await current.getByRole('button').nth(index).click();
      const result = await download;
      expect(result.suggestedFilename()).toBe(pair[kind].file_name);
      await result.delete();
      expect(reads.at(-1)).toBe(prefix + '/' + (i + 1) + '/files/' + kind);
    }
  }
  expect(files.map(path => path.split('/')[2])).toEqual(['rejected','receipts','issued','receipts']);
  await fits(page);
  await inLanguage(page, locale, 'archived files');
  await accessible(page, 'archived files');
  swapped = true;
  await panels.last().getByRole('button').last().click();
  await expect(panels.last().getByRole('alert')).toBeVisible();
  expect(files).toHaveLength(4);
  expect(reads.some(path => path.endsWith('/xml'))).toBe(false);
});

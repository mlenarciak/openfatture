import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import type { Team } from './teams';

export const statementFile = 'reference;date;direction;amount;currency\r\nPrivateA;2026-12-01;credit;54,00;EUR\r\n' +
  'PrivateB;2026-12-02;debit;40,50;EUR\r\n';
export const grants = ['statements:write', 'collections:read', 'received_invoices:read', 'invoices:read'];
export async function bank(page: Page, live = false) {
  await page.setViewportSize({ width: 360, height: 850 });
  await page.locator('.workspace-nav a[href="' + (live ? '/reale' : '') + '/scadenziario"]').click();
  const panel = page.locator('.statement-panel');
  await panel.locator(':scope > summary').click();
  return panel;
}
export async function file(panel: Locator, text = statementFile) {
  await panel.locator('input[name=account]').fill('main');
  await panel.locator('input[name=statement]').setInputFiles({
    name: 'sensitive-name.csv', mimeType: 'text/csv', buffer: Buffer.from(text),
  });
}

export async function books(team: Team, request: APIRequestContext) {
  const post = (path: string, data: object) => team.post('anna', path, data, team.company);
  async function get(path: string) {
    const reply = await request.get(team.api + '/v1' + path, { headers: {
      authorization: 'Bearer user:anna', 'openfatture-company': team.company, 'openfatture-mode': 'test',
    } });
    expect(reply.ok(), path + ' → ' + reply.status()).toBe(true);
    return reply.json();
  }
  const receipt = await post('/test_helpers/received_invoices', { sdi_id: '41250', file_name: 'purchase.xml', sample: 'domestic' });
  const review = await post('/received_invoices/' + receipt.id + '/reviews', {
    sha256: receipt.sha256, version: 0, body_index: 1, action: 'approve', expected_amount: '122.00',
  });
  const id = review.purchase as string;
  const balance = () => get('/open_items/' + id);
  async function pay(reference: string, amount: string) {
    const item = await balance();
    return post('/purchases/' + id + '/payments', { balance_token: item.balance_token,
      action: 'record', amount, method: 'transfer', date: item.date, reference });
  }
  const payment = await pay('supplier-1', '25.00');
  return { post, get, id, balance, pay, payment };
}

export async function loadStatement(page: Page, en = true) {
  const panel = await bank(page);
  await file(panel);
  const preview = panel.locator('.bank-preview');
  await preview.getByRole('checkbox').check();
  await preview.locator('button').first().click();
  await expect(panel.locator('.bank-row')).toHaveCount(2);
  return panel.locator('.bank-row').filter({ hasText: en ? 'Money out' : 'Uscita' });
}

export async function seed(t: Awaited<ReturnType<typeof books>>) {
  const movement = await t.post('/statement_movements', {
    date: '2026-12-01', direction: 'debit', amount: '45.00', currency: 'EUR', account: 'main',
    reference_sha256: '7'.repeat(64), evidence_sha256: '8'.repeat(64),
  });
  async function allocate(id: string, amount: string) {
    const current = await t.get('/statement_movements/' + movement.id);
    const payment = await t.get('/payments/' + id + '/reconciliation');
    return t.post('/statement_movements/' + movement.id + '/adjustments', {
      version: current.version, review_sha256: current.review_sha256,
      action: 'allocate', payment: id, amount, payment_review_sha256: payment.review_sha256,
    });
  }
  const first = await allocate(t.payment.id, '17.50');
  return { allocate, first, movement };
}

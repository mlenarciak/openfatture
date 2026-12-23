import { expect, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { books, grants } from './support/statements';
import { fits, test } from './support/teams';

async function seed(t: Awaited<ReturnType<typeof books>>) {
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

async function detail(page: Page, en = true) {
  await page.setViewportSize({ width: 360, height: 850 });
  await page.locator('.workspace-nav a[href="/scadenziario"]').click();
  await page.getByRole('button', { name: en ? 'Supplier payments' : 'Pagamenti ai fornitori', exact: true }).click();
  await page.getByRole('button', { name: en ? 'Review' : 'Dettagli', exact: true }).click();
  const entry = page.locator('.cash-panel .cash-entry').filter({ hasText: 'supplier-1' });
  await expect(entry).toBeVisible();
  return entry;
}

for (const locale of ['it', 'en'] as const) test(locale + ' · accountant follows a posting to a verified movement and sees current amounts', async ({ team, page, request }) => {
  const en = locale === 'en';
  const t = await books(team, request);
  const linked = await seed(t);
  const second = await t.pay('supplier-2', '15.00');
  await linked.allocate(second.id, '10.05');
  await team.join('books', 'accountant');
  const log = await team.browser(page, 'books', locale);
  const entry = await detail(page, en);
  const trace = entry.locator('.payment-trace');
  expect(log.some(row => row.path.endsWith('/reconciliation'))).toBe(false);
  await trace.locator(':scope > summary').click();
  await expect(trace.locator('.bank-facts')).toContainText(en ? '7.50' : '7,50');
  const note = trace.locator('.bank-note');
  await expect(note).toContainText(en ? '17.50' : '17,50');
  await expect(entry.getByRole('button', { name: en ? 'Reverse' : 'Storna', exact: true })).toHaveCount(0);
  expect(log.some(row => row.path.endsWith('/adjustments'))).toBe(false);
  await note.locator('.bank-source button').click();
  const source = note.locator('.bank-summary');
  await expect(source).toContainText(en ? '27.55' : '27,55');
  await expect(source).toContainText(en ? '17.45' : '17,45');
  await source.locator('summary').click();
  await expect(source).toContainText(linked.movement.id);
  await expect(source).toContainText(linked.movement.evidence_sha256);
  await fits(page);
  await inLanguage(page, locale, 'payment trace');
  await accessible(page, 'verified statement source');
  if (!en) await trace.screenshot({ path: 'test-results/payment-trace.png' });
  expect(log.filter(row => row.method === 'POST' && /payments|adjustments|statement_movements/.test(row.path))).toHaveLength(0);
});

test('load older movement versions on demand and refuse a different head across pages', async ({ team, page, request }) => {
  const t = await books(team, request);
  const linked = await seed(t);
  const second = await t.pay('supplier-2', '10.00');
  for (let n = 0; n < 20; n++) await linked.allocate(second.id, '0.25');
  await team.browser(page, 'anna', 'en');
  const entry = await detail(page);
  const trace = entry.locator('.payment-trace');
  await trace.locator(':scope > summary').click();
  await trace.getByRole('button', { name: 'Verify statement entry' }).click();
  const more = trace.getByRole('button', { name: 'Check the next 20 earlier changes' });
  await expect(more).toBeVisible();
  await expect(entry.locator('.bank-summary')).toHaveCount(0);
  await linked.allocate(second.id, '0.10');
  await more.click();
  await expect(trace.getByRole('alert')).toBeVisible();
  await expect(entry.locator('.bank-summary')).toHaveCount(0);
  await trace.locator(':scope > summary').click();
  await expect(trace.locator('.bank-work')).toHaveCount(0);
  await trace.locator(':scope > summary').click();
  await trace.getByRole('button', { name: 'Verify statement entry' }).click();
  await more.click();
  await expect(trace.locator('.bank-summary')).toContainText('22.60');
});

test('cash-only staff see the posting without calling any reconciliation API', async ({ team, page, request }) => {
  await seed(await books(team, request));
  await team.join('cash', 'member', grants.slice(1));
  const calls = await team.browser(page, 'cash', 'en');
  const entry = await detail(page);
  await expect(entry.locator('.payment-trace')).toHaveCount(0);
  expect(calls.filter(call => /reconciliation|statement_movements/.test(call.path))).toHaveLength(0);
});

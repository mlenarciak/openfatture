import { expect, type Locator } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { bank, books, grants, loadStatement } from './support/statements';
import { fits, test } from './support/teams';

async function pick(row: Locator, reference = 'supplier-1') {
  await row.locator('.bank-open').click();
  await row.locator('.bank-detail > div button').first().click();
  await row.locator('.bank-choice').filter({ hasText: reference }).getByRole('button').click();
  await expect(row.locator('.bank-confirm')).toContainText(reference);
}
const saved = (panel: Locator) => panel.locator('.bank-rows > [role=status]');
async function commit(form: Locator) {
  await form.getByRole('checkbox').check();
  await form.locator('button[type=submit]').click();
}

for (const locale of ['it', 'en'] as const) test(locale + ' · split one statement over two payments, release one part and keep both postings', async ({ team, page, request }) => {
  const en = locale === 'en';
  const t = await books(team, request);
  const second = await t.pay('supplier-2', '30.50');
  const before = await t.balance();
  const calls = await team.browser(page, 'anna', locale);
  const row = await loadStatement(page, en);
  const panel = page.locator('.bank-ledger');
  const form = row.locator('.bank-confirm');
  const amount = row.locator('input[name=match-value]');
  await pick(row);
  await expect(form).toContainText(before.counterparty);
  await expect(form).toContainText(before.number);
  await expect(amount).toHaveValue('');
  await expect(form.locator('button[type=submit]')).toBeDisabled();
  for (const invalid of ['0', '-1', '25.01']) {
    await amount.fill(invalid);
    await expect(form.getByRole('checkbox')).toBeDisabled();
  }
  await amount.fill('5');
  await form.getByRole('checkbox').check();
  await amount.fill(en ? '10.00' : '10,00');
  await expect(form.getByRole('checkbox')).not.toBeChecked();
  await expect(form).toContainText(en ? '30.50' : '30,50');
  await expect(form).toContainText(en ? '15.00' : '15,00');
  await fits(page);
  await accessible(page, 'reviewing a statement match');
  await inLanguage(page, locale, 'payment and document');
  if (!en) await row.screenshot({ path: 'test-results/statement-match.png' });
  await commit(form);
  await expect(saved(panel)).toContainText(en ? 'Entry 1' : 'Voce 1');
  await expect(row.locator('.bank-state')).toHaveText(en ? 'Partly matched' : 'Abbinamento parziale');
  await pick(row, 'supplier-2');
  await form.getByRole('button', { name: /^(Use|Usa) / }).click();
  await commit(form);
  await expect(saved(panel)).toContainText(en ? 'Entry 2' : 'Voce 2');
  await row.locator('.bank-open').click();
  const notes = row.locator('.bank-note');
  await expect(notes).toHaveCount(2);
  await expect(row.locator('.bank-detail > div button')).toHaveCount(0);
  await notes.last().getByRole('button').click();
  await expect(form).toContainText('supplier-1');
  await expect(form.locator('button[type=submit]')).toBeDisabled();
  await form.locator('select').selectOption('wrong_payment');
  await commit(form);
  await expect(saved(panel)).toContainText(en ? 'Entry 3' : 'Voce 3');
  await row.locator('.bank-open').click();
  await expect(notes).toHaveCount(3);
  await expect(notes.last().getByRole('button')).toHaveCount(0);
  await expect(notes.nth(1).getByRole('button')).toHaveCount(1);
  await notes.nth(1).locator('summary').click();
  await expect(notes.nth(1)).toContainText(second.id);
  await fits(page);
  if (!en) await row.screenshot({ path: 'test-results/statement-history.png' });
  await accessible(page, 'reviewing statement adjustments');
  expect((await t.get('/payments/' + second.id + '/reconciliation')).matched).toBe('30.50');
  expect((await t.get('/payments/' + t.payment.id + '/reconciliation')).matched).toBe('0.00');
  expect(await t.balance()).toEqual(before);
  expect(calls.filter(item => item.method === 'POST' && item.path.endsWith('/adjustments')).map(item => item.status)).toEqual([201, 201, 201]);
  expect(calls.some(item => item.method === 'POST' && item.path.endsWith('/payments'))).toBe(false);
});

test('exclude and reopen an unmatched movement and load earlier journal entries as a reader', async ({ team, page, context }) => {
  await team.join('bookkeeper', 'accountant');
  await team.join('importer', 'member', grants);
  await team.browser(page, 'anna', 'en');
  const row = await loadStatement(page);
  const panel = page.locator('.bank-ledger');
  const form = row.locator('.bank-confirm');
  for (let i = 1; i <= 6; i++) {
    await row.locator('.bank-open').click();
    await row.getByRole('button', { name: i % 2 ? 'Exclude entry' : 'Review exclusion' }).click();
    if (i % 2) await form.locator('select').selectOption('outside_books');
    await commit(form);
    await expect(saved(panel)).toContainText('Entry ' + i);
    await expect(row.locator('.bank-state')).toHaveText(i % 2 ? 'Excluded' : 'Unmatched');
  }
  for (const user of ['bookkeeper', 'importer']) {
    const reader = await context.newPage();
    const calls = await team.browser(reader, user, 'en');
    const entry = (await bank(reader)).locator('.bank-row').filter({ hasText: 'Money out' });
    await entry.getByRole('button', { name: 'Matching history' }).click();
    await expect(entry.locator('.bank-note')).toHaveCount(5);
    await entry.getByRole('button', { name: 'Load earlier changes' }).click();
    await expect(entry.locator('.bank-note')).toHaveCount(6);
    await expect(entry.locator('.bank-note').last()).toContainText('Outside this company');
    await expect(entry.getByRole('button')).toHaveCount(1);
    expect(calls.filter(item => item.method === 'POST' && item.path.endsWith('/adjustments'))).toEqual([]);
    await reader.close();
  }
});

test('reject an outdated payment document even when the movement and payment are still available', async ({ team, page, request }) => {
  const t = await books(team, request);
  const calls = await team.browser(page, 'anna', 'en');
  const row = await loadStatement(page);
  await pick(row);
  const form = row.locator('.bank-confirm');
  await form.locator('input[name=match-value]').fill('8.50');
  await t.pay('newly-booked', '5.00');
  await commit(form);
  await expect(row.getByRole('alert')).toContainText('Check the latest history');
  expect(calls.filter(item => item.method === 'POST' && item.path.endsWith('/adjustments'))).toEqual([]);
  expect((await t.get('/payments/' + t.payment.id + '/reconciliation')).matched).toBe('0.00');
});

test('lost reply reloads the committed match without repeating the action', async ({ team, page, request }) => {
  const t = await books(team, request);
  await team.browser(page, 'anna', 'en');
  const row = await loadStatement(page);
  await pick(row);
  let writes = 0;
  await page.route('**/v1/statement_movements/*/adjustments', async browser => {
    const current = browser.request();
    if (current.method() !== 'POST') return browser.fallback();
    writes++;
    const committed = await browser.fetch({
      url: team.api + new URL(current.url()).pathname, headers: { ...current.headers(), authorization: 'Bearer user:anna' },
    });
    expect(committed.status()).toBe(201);
    await browser.abort('failed');
  });
  const form = row.locator('.bank-confirm');
  await form.locator('input[name=match-value]').fill('5.50');
  await commit(form);
  await expect(row.getByRole('alert')).toContainText('Check the latest history');
  await row.getByRole('button', { name: 'Refresh entries' }).click();
  await expect(row.locator('.bank-state')).toHaveText('Partly matched');
  await row.locator('.bank-open').click();
  await expect(row.locator('.bank-note')).toHaveCount(1);
  expect((await t.get('/payments/' + t.payment.id + '/reconciliation')).matched).toBe('5.50');
  expect(writes).toBe(1);
});

import { expect, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { fits, test } from './support/teams';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const outcomes = (page: Page, state: string) => page.locator(`.batch-summary [data-outcome="${state}"]`);
const invitations = (id: string) => '/companies/' + id + '/invitations';
const teamScreen = (page: Page) => page.locator('.workspace-nav a[href="/team"]').click();
const confirm = (page: Page) => page.getByRole('checkbox', { name: /I checked each address/ }).check();
const preview = (page: Page) => button(page, 'Preview invitations').click();
const phone = { width: 360, height: 780 };

test('reviews a scoped assignment across firms, skips known addresses and rechecks before sending each invitation', async ({ team, page, request }) => {
  test.setTimeout(100_000);
  const second = await team.sandbox('anna', 'Practice');
  const unrelated = await team.sandbox('client', 'Observer workspace');
  await team.join('anna', 'viewer', undefined, unrelated, 'client');
  await team.join('existing', 'viewer');
  await team.post('anna', invitations(second), { email: 'waiting@example.invalid', role: 'member' });
  await page.setViewportSize(phone);
  const calls = await team.browser(page, 'anna', 'en');
  await page.locator('#company-switcher').selectOption(team.company);
  await teamScreen(page);
  await button(page, 'Group invitations').click();
  const panel = page.locator('.teams-batch');
  await expect(panel).not.toContainText('Observer workspace');
  for (const role of ['Admin', 'Owner']) await expect(panel.getByRole('option', { name: role, exact: true })).toHaveCount(0);
  const entries = panel.getByLabel('Work email addresses');
  await entries.fill('agent@example.invalid\nAGENT@example.invalid');
  await preview(page);
  await expect(panel.getByRole('alert')).toContainText('duplicate');
  await entries.fill(' AGENT@example.invalid \n existing@example.invalid;waiting@example.invalid');
  await panel.getByLabel('Permission preset').selectOption('dispatch');
  for (const company of ['Studio Navigli', 'Practice']) await panel.getByRole('checkbox', { name: new RegExp(company) }).check();
  await panel.getByLabel('Access duration').selectOption('fixed');
  await panel.getByLabel('Access ends (Rome time)').fill('2030-07-01T12:00');
  await expect(panel.getByLabel('Also send an email notification')).not.toBeChecked();
  await fits(page);
  await accessible(page, 'scoped batch invitation');
  await inLanguage(page, 'en', 'scoped batch invitation');
  await preview(page);
  await expect(outcomes(page, 'ready')).toHaveCount(4);
  await expect(outcomes(page, 'existing')).toContainText('existing@example.invalid');
  await expect(outcomes(page, 'pending')).toContainText('waiting@example.invalid');
  const submit = button(page, 'Create invitations (4)');
  await expect(submit).toBeDisabled();
  expect(calls.filter(item => item.method === 'POST')).toEqual([]);
  await fits(page);
  await accessible(page, 'batch confirmation');
  // Another administrator acted after review. Do not send that row.
  await team.post('anna', invitations(second), { email: 'existing@example.invalid', role: 'accountant' });
  await confirm(page);
  await submit.click();
  await expect(outcomes(page, 'in_app')).toHaveCount(3);
  await expect(outcomes(page, 'pending')).toHaveCount(2);
  expect(calls.filter(item => item.method === 'POST')).toHaveLength(3);
  expect(calls.some(item => item.path.includes(unrelated))).toBe(false);
  for (const company of [team.company, second]) {
    const response = await request.get(team.api + '/v1' + invitations(company), { headers: { authorization: 'Bearer user:anna' } });
    expect((await response.json()).data).toContainEqual(expect.objectContaining({
      email: 'agent@example.invalid', company, role: 'member', scopes: ['invoices:send'], access_expires_at: '2030-07-01T10:00:00.000Z',
    }));
  }
  await fits(page);
  await button(page, 'Start a new group').click();
  await expect(entries).toHaveValue('');
  await expect(panel.getByLabel('Permission preset')).toHaveValue('read');
});

test('keeps a lost invitation reply uncertain, stops later rows and finds the original on a fresh review', async ({ team, page, request }) => {
  await team.browser(page, 'anna', 'en');
  await teamScreen(page);
  await button(page, 'Group invitations').click();
  const recipients = 'book@example.invalid\nnext@example.invalid';
  await page.getByLabel('Work email addresses').fill(recipients);
  await page.getByLabel('Role', { exact: true }).selectOption('accountant');
  await preview(page);
  await confirm(page);
  const path = invitations(team.company);
  let attempts = 0;
  await page.route('**/v1' + path, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    attempts++;
    await team.post('anna', path, route.request().postDataJSON());
    await route.abort('failed');
  });
  await button(page, 'Create invitations (2)').click();
  await expect(outcomes(page, 'uncertain')).toContainText('book@example.invalid');
  await expect(outcomes(page, 'stopped')).toContainText('next@example.invalid');
  expect(attempts).toBe(1);
  const found = await request.get(team.api + '/v1' + path, { headers: { authorization: 'Bearer user:anna' } });
  expect((await found.json()).data).toEqual([expect.objectContaining({ email: 'book@example.invalid', role: 'accountant' })]);
  await button(page, 'Start a new group').click();
  await page.getByLabel('Work email addresses').fill(recipients);
  await preview(page);
  await expect(outcomes(page, 'pending')).toContainText('book@example.invalid');
  await expect(outcomes(page, 'ready')).toContainText('next@example.invalid');
  expect(attempts).toBe(1);
});

test('a session change after review stops every write to the original company', async ({ team, page }) => {
  await team.join('ops', 'admin');
  const calls = await team.browser(page, 'ops', 'en');
  await teamScreen(page);
  await button(page, 'Group invitations').click();
  await page.getByLabel('Work email addresses').fill('client@example.invalid');
  await preview(page);
  await confirm(page);
  await page.route('**/v1/me', async route => {
    const response = await route.fetch({ url: team.api + '/v1/me', headers: { authorization: 'Bearer user:anna' } });
    await route.fulfill({ response });
  });
  await button(page, 'Create invitations (1)').click();
  await expect(outcomes(page, 'changed')).toHaveCount(1);
  expect(calls.some(item => item.method === 'POST')).toBe(false);
});

test('Italian group invitations stop after an in-flight request and report failed mail separately', async ({ team, page }) => {
  await page.setViewportSize(phone);
  await team.browser(page, 'anna', 'it');
  await teamScreen(page);
  await button(page, 'Inviti di gruppo').click();
  await page.getByLabel('Email di lavoro').fill('uno@example.invalid,due@example.invalid');
  await page.getByLabel('Ruolo', { exact: true }).selectOption('viewer');
  await page.getByLabel('Invia anche una notifica via email').check();
  await button(page, 'Anteprima degli inviti').click();
  await page.getByLabel(/Ho controllato gli indirizzi/).check();
  await inLanguage(page, 'it', 'group invitations');
  const path = invitations(team.company);
  let start!: () => void;
  let resume!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const held = new Promise<void>(resolve => { resume = resolve; });
  let attempts = 0;
  await page.route('**/v1' + path, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    attempts++;
    const created = await team.post('anna', path, route.request().postDataJSON());
    start();
    await held;
    await route.fulfill({ status: 201, json: created });
  });
  await button(page, 'Crea inviti (2)').click();
  await started;
  try { await button(page, 'Interrompi dopo questa richiesta').click(); } finally { resume(); }
  await expect(outcomes(page, 'unavailable')).toContainText('uno@example.invalid');
  await expect(outcomes(page, 'stopped')).toContainText('due@example.invalid');
  expect(attempts).toBe(1);
  await fits(page);
  await accessible(page, 'group partial result');
});

test('honours the per-company daily ceiling and does not retry the remaining addresses', async ({ team, page }) => {
  for (let i = 0; i < 19; i++) await team.post('anna', invitations(team.company), { email: 'taken' + i + '@example.invalid', role: 'viewer' });
  const calls = await team.browser(page, 'anna', 'en');
  await teamScreen(page);
  await button(page, 'Group invitations').click();
  await page.getByLabel('Work email addresses').fill('first@example.invalid\nsecond@example.invalid\nthird@example.invalid');
  await preview(page);
  await confirm(page);
  await button(page, 'Create invitations (3)').click();
  await expect(outcomes(page, 'in_app')).toHaveCount(1);
  await expect(outcomes(page, 'rate_limited')).toHaveCount(2);
  expect(calls.filter(item => item.method === 'POST').map(item => item.status)).toEqual([201, 429]);
});

test('refuses partial directory information and notices a changed selection after a fresh review', async ({ team, page }) => {
  const calls = await team.browser(page, 'anna', 'en');
  await teamScreen(page);
  await button(page, 'Group invitations').click();
  await page.getByLabel('Work email addresses').fill('a@example.invalid');
  const members = '**/v1/companies/' + team.company + '/members?*';
  await page.route(members, route => route.fulfill({ json: { object: 'list', data: [], account_access: [], has_more: true, next_cursor: 'loop' } }));
  await preview(page);
  await expect(page.locator('.teams-batch [role=alert]')).toContainText('Refresh');
  expect(calls.some(item => item.method === 'POST')).toBe(false);
  await page.unroute(members);
  await preview(page);
  await expect(outcomes(page, 'ready')).toHaveCount(1);
  await button(page, 'Edit selection').click();
  await page.getByLabel('Work email addresses').fill('b@example.invalid');
  await preview(page);
  await expect(outcomes(page, 'ready')).toContainText('b@example.invalid');
  await expect(button(page, 'Create invitations (1)')).toBeDisabled();
  expect(calls.some(item => item.method === 'POST')).toBe(false);
});

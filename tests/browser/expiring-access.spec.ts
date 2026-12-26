import { expect, type Locator, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { fits, test } from './support/teams';

const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true });
const nav = (page: Page, path: string) => page.locator(`.workspace-nav a[href="${path}"]`);
const dialog = (page: Page) => page.getByRole('dialog');
const end = '2030-07-01T10:00:00.000Z';
const phone = { width: 360, height: 780 };

test('an Italian owner sets a temporary role, the invited accountant sees both deadlines, and removing one is explicit', async ({ team, page, context }) => {
  test.setTimeout(100_000);
  await page.setViewportSize(phone);
  const api = await team.browser(page, 'anna');
  await nav(page, '/team').click();
  await button(page, 'Invita una persona').click();
  const modal = dialog(page);
  await modal.getByLabel('Email di lavoro').fill('advisor@example.invalid');
  await modal.getByLabel('Ruolo', { exact: true }).selectOption('accountant');
  await modal.getByLabel('Durata dell’accesso').selectOption('fixed');
  const input = modal.getByLabel('Fine accesso (ora di Roma)');
  const invite = button(modal, 'Invita una persona');
  await expect(invite).toBeDisabled();
  await input.fill('2030-03-31T02:25');
  await expect(modal.getByRole('alert')).toContainText('cambio dell’ora');
  await expect(invite).toBeDisabled();
  await input.fill('2030-07-01T12:00');
  await expect(modal.locator('[data-term=ends] time')).toHaveAttribute('datetime', end);
  await modal.getByLabel('Invia anche una notifica via email').uncheck();
  await fits(page);
  await accessible(page, 'temporary invitation');
  await inLanguage(page, 'it', 'temporary invitation');
  await invite.click();
  const pending = page.locator('.access-list');
  await expect(pending.locator('[data-term=ends] time')).toHaveAttribute('datetime', end);
  await expect(pending.locator('[data-term=join] time')).not.toHaveAttribute('datetime', end);

  const advisor = await context.newPage();
  await advisor.setViewportSize(phone);
  await team.browser(advisor, 'advisor', 'en');
  const inbox = advisor.locator('.invite-inbox');
  await expect(inbox.locator('[data-term=join] time')).toBeVisible();
  await expect(inbox.locator('[data-term=ends] time')).toHaveAttribute('datetime', end);
  await button(advisor, 'Accept and open').click();
  await expect(advisor.locator('.company-heading [data-term=ends]')).toBeVisible();
  await nav(advisor, '/studio').click();
  await expect(advisor.locator('.studio-name [data-term=ends] time')).toHaveAttribute('datetime', end);
  await fits(advisor);

  await button(page, 'Persone').click();
  await button(page, 'Modifica accesso advisor@example.invalid').click();
  const save = button(modal, 'Salva permessi');
  await expect(modal.getByLabel('Durata dell’accesso')).toHaveValue('keep');
  await modal.getByLabel('Ruolo', { exact: true }).selectOption('admin');
  await expect(modal.getByRole('alert')).toContainText('senza scadenza');
  await expect(save).toBeDisabled();
  await modal.getByLabel('Ruolo', { exact: true }).selectOption('viewer');
  await modal.getByLabel('Durata dell’accesso').selectOption('ongoing');
  await expect(save).toBeDisabled();
  await modal.getByRole('checkbox', { name: /senza scadenza/ }).check();
  await save.click();
  await expect(page.getByText('Permessi aggiornati.')).toBeVisible();
  await expect(pending.locator('[data-term]')).toHaveCount(0);
  expect(api.filter(call => call.method === 'PATCH' && call.status === 200)).toHaveLength(1);
  await page.locator('.access-tabs button').last().click();
  await expect(page.locator('.access-page ol [data-term=previous] time')).toHaveAttribute('datetime', end);
  await fits(page);
});

test('an expired team grant can be reviewed and renewed without silently changing the role or its company', async ({ team, page, request }) => {
  const expiry = new Date(Date.now() + 180_000).toISOString();
  const { invitation } = await team.post('anna', '/companies/' + team.company + '/invitations',
    { email: 'temp@example.invalid', role: 'member', scopes: ['customers:read'], access_expires_at: expiry });
  await team.post('temp', '/me/invitations/' + invitation.id + '/accept');
  await page.clock.install({ time: new Date() });
  await page.setViewportSize(phone);
  await team.browser(page, 'anna', 'en');
  await nav(page, '/team').click();
  await expect(page.locator('.access-list [data-term=ends]')).toBeVisible();
  // Advance the operator's clock without waiting for the server to sweep anything.
  await page.clock.fastForward(240_000);
  await expect(page.locator('.access-list [data-term=ended]')).toHaveText(/Access expired/);
  await button(page, 'Edit access temp@example.invalid').click();
  const modal = dialog(page);
  await expect(button(modal, 'Save permissions')).toBeDisabled();
  await expect(modal.getByRole('alert')).toContainText('Access has ended');
  await modal.getByLabel('Access duration').selectOption('fixed');
  await modal.getByLabel('Access ends (Rome time)').fill('2030-07-01T12:00');
  await fits(page);
  await accessible(page, 'renew a scoped grant');
  await inLanguage(page, 'en', 'renew a scoped grant');
  await button(modal, 'Save permissions').click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator('.access-list [data-term=ends] time')).toHaveAttribute('datetime', end);
  const me = await request.get(team.api + '/v1/me', { headers: { authorization: 'Bearer user:temp' } });
  expect((await me.json()).memberships.companies).toEqual([
    expect.objectContaining({ id: team.company, access_expires_at: end, role: 'member', scopes: ['customers:read'] }),
  ]);
});

test('drops an open client workspace at the boundary with the membership refresh stalled and keeps another client available', async ({ team, page }) => {
  const expiry = new Date(Date.now() + 240_000).toISOString();
  const { invitation } = await team.post('anna', '/companies/' + team.company + '/invitations',
    { email: 'bookkeeper@example.invalid', role: 'accountant', access_expires_at: expiry });
  await team.post('bookkeeper', '/me/invitations/' + invitation.id + '/accept');
  await team.sandbox('bookkeeper', 'Independent book');
  await page.clock.install({ time: new Date() });
  const calls = await team.browser(page, 'bookkeeper', 'en');
  await nav(page, '/studio').click();
  const row = page.locator('.studio-list .studio-row').filter({ hasText: 'Studio Navigli' });
  await row.getByRole('link', { name: /Open/ }).click();
  await expect(page.locator('.company-heading')).toContainText('Studio Navigli');
  await nav(page, '/fatture').click();
  await expect(page.locator('.invoice-page')).toBeVisible();
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => { resume = resolve; });
  await page.route('**/v1/me', async route => { await waiting; await route.fallback(); });
  const before = calls.length;
  try {
    await page.clock.fastForward(300_000);
    await expect(page.locator('.invoice-page')).toHaveCount(0);
    await expect(page.getByText(/The selected business is no longer available/)).toBeVisible();
    await page.locator('main a[href="/studio"]').click();
    await expect(page.locator('.studio-list .studio-row')).toHaveCount(1);
    await expect(page.locator('.studio-list .studio-row')).toContainText('Independent book');
    expect(calls.slice(before).some(call => call.method !== 'GET')).toBe(false);
  } finally { resume(); }
  await expect(page.locator('.studio-list .studio-row')).toHaveCount(1);
  await page.unrouteAll({ behavior: 'wait' });
});

test('a short invitation leaves both pending lists without a notification or an acceptance request', async ({ team, context, page }) => {
  const expiry = new Date(Date.now() + 180_000).toISOString();
  const { invitation } = await team.post('anna', '/companies/' + team.company + '/invitations',
    { email: 'temp@example.invalid', role: 'viewer', access_expires_at: expiry });
  await page.clock.install({ time: new Date() });
  await team.browser(page, 'anna', 'en');
  await nav(page, '/team').click();
  await button(page, 'Pending invitations').click();
  const row = page.locator('.access-list [data-term=join] time');
  await expect(row).toHaveAttribute('datetime', invitation.expires_at);
  const viewer = await context.newPage();
  await viewer.clock.install({ time: new Date() });
  const calls = await team.browser(viewer, 'temp', 'en');
  const join = button(viewer, 'Accept and open');
  await expect(join).toBeVisible();
  await page.clock.fastForward(240_000);
  await viewer.clock.fastForward(240_000);
  await expect(row).toHaveCount(0);
  await expect(join).toHaveCount(0);
  expect(calls.some(call => call.method === 'POST')).toBe(false);
});

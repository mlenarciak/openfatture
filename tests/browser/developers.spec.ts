import { spawnSync } from 'node:child_process';
import { sample } from '../../apps/web/src/features/developers/samples';
import { expect, type Page } from '@playwright/test';
import { accessible, inLanguage } from './support/language';
import { fits, origin, test } from './support/teams';

// All keys are issued by an isolated loopback API using memory storage, valid only for this test.
// Keep secret responses out of traces, automatic screenshots and the host's clipboard.
test.use({ trace: 'off', screenshot: 'off' });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let clipboard = '';
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (value: string) => { clipboard = value; }, readText: async () => clipboard,
    } });
  });
});
const modal = (page: Page) => page.getByRole('dialog');
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const nav = (page: Page) => page.locator('.workspace-nav a[href="/sviluppatori"]');
const submit = (page: Page, name: string) => modal(page).getByRole('button', { name, exact: true }).click();
const card = (page: Page, name: string) => page.locator('article.dev-key').filter({ has: page.getByRole('heading', { name, exact: true }) });
const read = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const api = (origin: string, key: string, path: string, body?: unknown, tenant?: string) =>
  fetch(origin + '/v1' + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: 'Bearer ' + key, ...(body ? { 'content-type': 'application/json' } : {}),
      ...(tenant ? { 'openfatture-company': tenant } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

async function save(page: Page, prefix: string) {
  await expect(modal(page).getByRole('heading', { name: 'Save the secret now' })).toBeVisible();
  expect(await page.locator('.dev-reveal').count()).toBe(0);
  await submit(page, 'Copy secret');
  const secret = await read(page);
  expect(secret.startsWith('of_' + prefix + '_')).toBe(true);
  await submit(page, 'Reveal secret');
  expect(await page.locator('.dev-reveal').evaluate((node, value) => node.textContent === value, secret)).toBe(true);
  await submit(page, 'Hide secret');
  await submit(page, 'I saved the secret');
  await expect(modal(page)).toHaveCount(0);
  expect(await page.evaluate(value => [document.body.innerText, document.URL, document.cookie, JSON.stringify(history.state),
    JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some(item => item.includes(value)), secret)).toBe(false);
  return secret;
}

async function start(page: Page, name: string) {
  await click(page, 'Generate key');
  await modal(page).getByLabel('Key name').fill(name);
}

async function issue(page: Page, prefix = 'test', confirm = false) {
  await submit(page, 'Review access');
  if (confirm) {
    await expect(modal(page).getByRole('button', { name: 'Generate key' })).toBeDisabled();
    await modal(page).getByRole('checkbox', { name: /^I checked/ }).check();
  }
  await submit(page, 'Generate key');
  return save(page, prefix);
}

test('one-time read key, executable examples, rotation with and without overlap, permanent revocation', async ({ team, page }) => {
  test.setTimeout(110_000);
  const log = await team.browser(page, 'anna', 'en');
  await nav(page).click();
  await expect(page.getByText('No keys for this selection')).toBeVisible();
  await inLanguage(page, 'en', 'developer console');
  await accessible(page, 'developer console');
  await page.screenshot({ path: 'test-results/developers-empty.png', fullPage: true });
  await click(page, 'Copy · Code');
  expect((await read(page)).includes('OPENFATTURE_API_KEY')).toBe(true);
  await click(page, 'Node.js');
  await page.getByLabel('Sample request').selectOption('list');
  await expect(page.locator('.dev-code pre')).toContainText('OpenFatture-Mode');
  await expect(page.locator('.dev-code pre')).toContainText(team.company);
  await start(page, 'Archive');
  await expect(modal(page).getByLabel('Environment')).toHaveValue('test');
  await expect(modal(page).getByLabel('Expires')).toHaveValue('90');
  await accessible(page, 'key editor');
  await inLanguage(page, 'en', 'key editor');
  await page.screenshot({ path: 'test-results/developers-create.png' });
  const first = await issue(page);
  const me = await (await api(team.api, first, '/me')).json();
  expect(me.credential.scopes).toEqual(['invoices:read']);
  expect(me.credential.company).toBe(team.company);
  expect(me.credential.livemode).toBe(false);
  expect(Math.round((Date.parse(me.credential.expires_at) - Date.now()) / 86400000)).toBe(90);
  expect((await api(team.api, first, '/invoices')).status).toBe(200);
  expect((await api(team.api, first, '/customers')).status).toBe(403);

  // The actual examples ship with the page. Execute the local source against the disposable loopback API,
  // never any browser-provided code. The key goes into the child environment only.
  for (const language of ['curl', 'Node.js'] as const) {
    await click(page, language);
    for (const example of ['who', 'list'] as const) {
      await page.getByLabel('Sample request').selectOption(example);
      await expect(page.locator('.dev-code pre code')).toHaveText(sample(origin, team.company, example, language)!);
      const script = sample(team.api, team.company, example, language)!;
      const shell = language === 'curl';
      const result = spawnSync(shell ? 'sh' : process.execPath, shell ? ['-c', script] : ['--input-type=module', '-e', script], {
        env: { PATH: process.env.PATH, OPENFATTURE_API_KEY: first }, encoding: 'utf8', timeout: 8000,
      });
      expect(result.status, language + '/' + example).toBe(0);
      if (example === 'who') expect(result.stdout.includes(me.credential.id)).toBe(true);
      else expect(shell ? JSON.parse(result.stdout).data : JSON.parse(result.stdout)).toEqual([]);
    }
  }
  const entry = card(page, 'Archive');
  await entry.locator('summary').click();
  await expect(entry).toContainText(me.credential.id);
  await expect(entry).toContainText('invoices:read');
  await click(page, 'Refresh');
  await expect(entry.getByText('Unused')).toHaveCount(0);
  await expect(entry.locator('time').first()).toBeVisible();
  await accessible(page, 'credential review');
  await page.screenshot({ path: 'test-results/developers-key.png', fullPage: true });
  await page.setViewportSize({ width: 360, height: 760 });
  await fits(page);
  await page.screenshot({ path: 'test-results/developers-mobile.png', fullPage: true });
  await click(page, 'Rotate secret · Archive');
  await modal(page).getByLabel('Hours to keep').fill('24');
  await submit(page, 'Rotate secret');
  const second = await save(page, 'test');
  expect(first !== second).toBe(true);
  for (const key of [first, second]) expect((await api(team.api, key, '/me')).status).toBe(200);
  await expect(entry).toContainText('Previous secret valid until');
  await click(page, 'Rotate secret · Archive');
  await submit(page, 'Rotate secret');
  const third = await save(page, 'test');
  for (const key of [first, second]) expect((await api(team.api, key, '/me')).status).toBe(401);
  expect((await api(team.api, third, '/me')).status).toBe(200);
  await expect(entry.getByText(/Previous secret/)).toHaveCount(0);
  await click(page, 'Revoke key · Archive');
  await submit(page, 'Revoke key');
  await expect(entry).toContainText('Revoked');
  expect((await api(team.api, third, '/me')).status).toBe(401);
  expect(log.filter(item => item.path.startsWith('/v1/api_keys')).every(item => item.company === team.company && !item.mode)).toBe(true);
});

test('owner delegates provisioning, admin sees metadata, revocation disables children and a viewer has no console', async ({ team, page, context }) => {
  test.setTimeout(110_000);
  await team.join('manager', 'admin');
  await team.join('reader', 'viewer');
  await team.browser(page, 'anna', 'en');
  await nav(page).click();
  await start(page, 'Provisioner');
  await modal(page).getByLabel('Expires').selectOption('never');
  await modal(page).getByLabel('Key type').selectOption('management');
  await expect(modal(page).getByLabel('Environment', { exact: true })).toHaveCount(0);
  await submit(page, 'Review access');
  await expect(modal(page).getByRole('alert')).toHaveText('Select at least one valid permission.');
  await modal(page).getByRole('checkbox', { name: /Invite people/ }).check();
  await modal(page).getByRole('checkbox', { name: /Create operational keys/ }).check();
  await modal(page).getByRole('checkbox', { name: /List operational keys/ }).check();
  await submit(page, 'Review access');
  await expect(modal(page).getByRole('alert')).toHaveText('Choose the permissions this key can delegate.');
  await modal(page).getByLabel('Permission preset').selectOption('draft');
  await accessible(page, 'delegation ceiling');
  await inLanguage(page, 'en', 'delegation ceiling');
  await page.screenshot({ path: 'test-results/developers-provision.png' });
  await page.setViewportSize({ width: 375, height: 812 });
  await fits(page);
  const management = await issue(page, 'manage', true);
  expect((await api(team.api, management, '/invoices')).status).toBe(403);
  const child = { name: 'ERP', scopes: ['invoices:write'], mode: 'test', expires_at: null };
  expect((await api(team.api, management, '/api_keys', { ...child, mode: 'live' })).status).toBe(403);
  expect((await api(team.api, management, '/api_keys', { ...child, scopes: ['invoices:issue'] })).status).toBe(403);
  const response = await api(team.api, management, '/api_keys', child);
  expect(response.status).toBe(201);
  const credential = await response.json();
  expect((await api(team.api, credential.secret, '/me')).status).toBe(200);
  expect((await api(team.api, management, '/companies/' + team.company + '/invitations', {
    role: 'member', scopes: ['invoices:write'], email: 'employee@example.invalid', send_email: false,
  })).status).toBe(201);
  const admin = await context.newPage();
  await team.browser(admin, 'manager', 'en');
  await nav(admin).click();
  await expect(card(admin, 'Provisioner')).toContainText('Only an owner');
  await expect(card(admin, 'Provisioner').getByRole('button', { name: /Revoke/ })).toHaveCount(0);
  await expect(card(admin, 'ERP').getByRole('button', { name: /Revoke/ })).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Entire account' })).toHaveCount(0);
  await start(admin, 'Company app');
  await expect(modal(admin).getByLabel('Key type')).toHaveCount(0);
  await admin.close();
  const viewer = await context.newPage();
  const log = await team.browser(viewer, 'reader', 'en');
  await expect(nav(viewer)).toHaveCount(0);
  await viewer.goto(origin + '/sviluppatori');
  await expect(viewer.getByText('You don’t have access to this section')).toBeVisible();
  expect(log.some(item => item.path.startsWith('/v1/api_keys'))).toBe(false);
  await click(page, 'Revoke key · Provisioner');
  await expect(modal(page)).toContainText('pending invitations');
  await submit(page, 'Revoke key');
  await expect(card(page, 'ERP')).toContainText('Disabled');
  expect((await api(team.api, credential.secret, '/me')).status).toBe(401);
});

test('Italian account keys require explicit consent, isolate modes, expire on a custom date and support restricted agents', async ({ team, page }) => {
  test.setTimeout(100_000);
  const second = await team.sandbox('anna', 'Sandbox due');
  await team.browser(page, 'anna');
  await nav(page).click();
  await click(page, 'Intero account');
  await expect(page.getByText(/anche future/)).toBeVisible();
  await click(page, 'Genera chiave');
  const dialog = modal(page);
  await dialog.getByLabel('Nome della chiave').fill('Assistente');
  await dialog.getByLabel('Scadenza').selectOption('custom');
  await dialog.getByLabel(/Data e ora locali/).fill('2000-02-02T12:00');
  await submit(page, 'Verifica accesso');
  await expect(dialog.getByRole('alert')).toHaveText('Scegli una scadenza futura.');
  await dialog.getByLabel(/Data e ora locali/).fill('2092-02-02T12:00');
  await dialog.getByLabel('Modello di permessi').selectOption('issue');
  await dialog.getByRole('checkbox', { name: /Invia fatture/ }).check();
  await dialog.getByRole('checkbox', { name: /Creare attività/ }).check();
  await dialog.getByRole('checkbox', { name: /Elencare attività/ }).check();
  await dialog.getByRole('checkbox', { name: /Limita per agente/ }).check();
  await expect(dialog.getByRole('checkbox', { name: /Invia fatture|Creare attività/ })).toHaveCount(0);
  await inLanguage(page, 'it', 'Italian account key');
  await accessible(page, 'Italian account key');
  await submit(page, 'Verifica accesso');
  await expect(dialog).toContainText('companies:read');
  await expect(dialog).not.toContainText('companies:write');
  await expect(dialog).not.toContainText('invoices:issue');
  await expect(dialog.getByRole('button', { name: 'Genera chiave' })).toBeDisabled();
  await dialog.getByRole('checkbox', { name: /Ho verificato/ }).check();
  await submit(page, 'Genera chiave');
  await submit(page, 'Copia segreto');
  const key = await read(page);
  await submit(page, 'Ho salvato il segreto');
  const me = await (await api(team.api, key, '/me')).json();
  expect(me.credential.company).toBeNull();
  expect(me.credential.agent).toBe(true);
  expect(me.credential.expires_at).toMatch(/^2092-/);
  expect((await api(team.api, key, '/companies')).status).toBe(200);
  for (const id of [second, team.company]) expect((await api(team.api, key, '/invoices', undefined, id)).status).toBe(200);
  await expect(card(page, 'Assistente')).toBeVisible();
  await click(page, 'Questa attività');
  await expect(page.getByText('Nessuna chiave per questa selezione')).toBeVisible();
  await click(page, 'Genera chiave');
  await dialog.getByLabel('Nome della chiave').fill('ERP produzione');
  await dialog.getByLabel('Ambiente').selectOption('live');
  await submit(page, 'Verifica accesso');
  await expect(dialog).toContainText('dati reali');
  await dialog.getByRole('checkbox').check();
  await submit(page, 'Genera chiave');
  await submit(page, 'Copia segreto');
  const live = await read(page);
  expect(live.startsWith('of_live_')).toBe(true);
  expect((await (await api(team.api, live, '/me')).json()).credential.livemode).toBe(true);
  await submit(page, 'Ho salvato il segreto');
  await expect(card(page, 'ERP produzione')).toBeVisible();
  await inLanguage(page, 'it', 'Italian developer console');
  await accessible(page, 'live credential');
  await page.screenshot({ path: 'test-results/developers-it.png', fullPage: true });
  await page.setViewportSize({ width: 320, height: 740 });
  // Inspect the same frame as the click. An audit after the transition can miss unreadable intermediate colours.
  for (const name of ['Attiva tema scuro', 'Attiva tema chiaro', 'Attiva tema scuro']) {
    const transitions = await page.getByRole('button', { name, exact: true }).evaluate(button => {
      (button as HTMLButtonElement).click();
      return document.querySelector('.dev-registry')!.getAnimations({ subtree: true }).flatMap(animation =>
        animation instanceof CSSTransition && ['color', 'background-color'].includes(animation.transitionProperty)
          ? [animation.transitionProperty] : []);
    });
    expect(transitions).toEqual([]);
  }
  await expect(page.locator('html')).toHaveClass('dark');
  await fits(page);
  await accessible(page, 'dark live credential on mobile');
  await page.screenshot({ path: 'test-results/developers-dark.png', fullPage: true });
});

test('developer onboarding opens the chosen sandbox and offers only test mode', async ({ team, page }) => {
  test.setTimeout(90_000);
  await team.browser(page, 'dev', 'en');
  await page.getByRole('radio', { name: /^I'm integrating/ }).check();
  await click(page, 'Continue');
  await page.getByLabel('Account name').fill('QA');
  await page.getByRole('checkbox', { name: /Flat-rate professional/ }).check();
  await page.getByRole('checkbox', { name: /Limited company/ }).check();
  await click(page, 'Create the sandboxes');
  await expect(page.getByRole('heading', { name: 'Your sandboxes are ready' })).toBeVisible();
  await accessible(page, 'sandbox handoff');
  const row = page.locator('.sandbox-list li').filter({ hasText: 'Limited company' });
  const name = await row.locator('strong').innerText();
  await row.getByRole('link').click();
  await expect(page.locator('.current-company')).toHaveText(name);
  await expect(page.locator('.dev-first-sale')).toBeVisible();
  await expect(page.locator('.dev-starter')).toHaveAttribute('open', '');
  await expect(modal(page)).toHaveCount(0);
  await expect(page.getByText('No keys for this selection')).toBeVisible();
  await start(page, 'Sandbox reader');
  await expect(modal(page).getByLabel('Environment')).toBeDisabled();
  await expect(modal(page).getByLabel('Environment').getByRole('option')).toHaveText(['Test']);
  const key = await issue(page);
  expect((await api(team.api, key, '/invoices')).status).toBe(200);
  await expect(card(page, 'Sandbox reader')).toBeVisible();
});

test('a lost creation reply can be retried without issuing twice, then recovered by rotation', async ({ team, page }) => {
  test.setTimeout(75_000);
  await team.browser(page, 'anna', 'en');
  await nav(page).click();
  await start(page, 'Retry demo');
  await submit(page, 'Review access');
  let lost = false;
  const ids: string[] = [];
  await page.route(origin + '/v1/api_keys?*', async route => {
    const current = route.request();
    if (current.method() !== 'POST') return route.fallback();
    const headers = current.headers();
    ids.push(headers['idempotency-key']!);
    if (lost) return route.fallback();
    const response = await route.fetch({ url: team.api + '/v1/api_keys?owner=company',
      headers: { ...headers, authorization: 'Bearer user:anna' } });
    expect(response.status()).toBe(201);
    lost = true;
    return route.abort('failed');
  });
  await submit(page, 'Generate key');
  await expect(modal(page).getByRole('alert')).toBeVisible();
  await submit(page, 'Generate key');
  await expect(modal(page).getByRole('alert')).toContainText('already issued');
  expect(ids.length).toBe(2);
  expect(ids[0]).toBeTruthy();
  expect(ids[0]).toBe(ids[1]);
  await page.keyboard.press('Escape');
  await click(page, 'Refresh');
  await expect(card(page, 'Retry demo')).toHaveCount(1);
  await click(page, 'Rotate secret · Retry demo');
  await submit(page, 'Rotate secret');
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('clipboard denied'); }; });
  await submit(page, 'Copy secret');
  await expect(modal(page).getByText(/copy it manually/)).toBeVisible();
  expect(await modal(page).locator('.dev-reveal').evaluate(node => node.textContent?.startsWith('of_test_'))).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect(modal(page)).toHaveCount(0);
  await page.reload();
  await expect(card(page, 'Retry demo')).toHaveCount(1);
  await expect(page.locator('.dev-reveal')).toHaveCount(0);
});

test('signed webhook registration, test, replay, rotation, pause and removal stay in the selected workspace', async ({ team, page }) => {
  test.setTimeout(100_000);
  await team.browser(page, 'anna', 'en');
  await nav(page).click();
  await click(page, 'Webhooks');
  await expect(page.getByText('Get updates in your own app')).toBeVisible();
  await inLanguage(page, 'en', 'webhooks');
  await accessible(page, 'webhooks');
  await click(page, 'Add endpoint');
  await modal(page).getByLabel('Public HTTPS URL').fill('https://hooks.example.com/inbound');
  await modal(page).getByLabel('Description (optional)').fill('ERP');
  await modal(page).getByLabel('invoice.created', { exact: true }).check();
  await accessible(page, 'webhook editor');
  const saveSecret = async () => {
    await expect(modal(page).getByRole('heading', { name: 'Save the signing secret' })).toBeVisible();
    await submit(page, 'Copy secret');
    const value = await read(page);
    expect(value.startsWith('whsec_')).toBe(true);
    await submit(page, 'I saved the secret');
    expect(await page.evaluate(secret => [
      document.body.innerText, document.URL, document.cookie, JSON.stringify(history.state),
      JSON.stringify(localStorage), JSON.stringify(sessionStorage),
    ].some(item => item.includes(secret)), value)).toBe(false);
    return value;
  };
  await submit(page, 'Add endpoint');
  const first = await saveSecret();
  await expect(card(page, 'ERP')).toContainText('Subscribed events (4)');
  await click(page, 'Send test event');
  await submit(page, 'Send test event');
  await expect(page.getByText('Delivered', { exact: true })).toBeVisible();
  await page.getByText('Attempts (1)').click();
  await expect(page.getByText(/Received 204/)).toBeVisible();
  await click(page, 'Replay delivery');
  await submit(page, 'Replay delivery');
  await expect(page.getByText('Delivered', { exact: true })).toHaveCount(2);
  await expect(page.getByText(/Replay of/)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await fits(page);
  await accessible(page, 'webhook logs');
  await click(page, 'Endpoints');
  await click(page, 'Rotate secret');
  await submit(page, 'Rotate secret');
  expect((await saveSecret()) === first).toBe(false);
  await click(page, 'Pause');
  await submit(page, 'Pause');
  await expect(card(page, 'ERP')).toContainText('Paused');
  await expect(page.getByRole('button', { name: 'Send test event' })).toHaveCount(0);
  await click(page, 'Edit subscription');
  await modal(page).getByLabel('invoice.created', { exact: true }).uncheck();
  await fits(page);
  await submit(page, 'Edit subscription');
  await expect(card(page, 'ERP')).toContainText('Subscribed events (3)');
  await click(page, 'Enable');
  await submit(page, 'Enable');
  await expect(card(page, 'ERP')).toContainText('Enabled');
  await click(page, 'Delete endpoint');
  await submit(page, 'Delete endpoint');
  await expect(page.getByText('Get updates in your own app')).toBeVisible();
});

test('owner connects one app, checks monthly activity, issues a narrower key and disconnects it', async ({ team, page }) => {
  await team.browser(page, 'anna', 'en');
  await nav(page).click();
  await click(page, 'Apps and usage');
  await expect(page.getByText('No apps connected here yet.')).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  await click(page, 'Connect an app');
  const dialog = modal(page);
  await dialog.getByLabel('App name').fill('Studio');
  await dialog.getByLabel('Software provider').fill('Example Software');
  await dialog.getByLabel('Integration reference').fill('erp-1');
  const accept = dialog.getByRole('checkbox', { name: /^I trust the provider/ });
  await accept.check();
  await dialog.getByRole('checkbox', { name: /Read monthly usage/ }).check();
  await expect(accept).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Authorize app' })).toBeDisabled();
  await accept.check();
  await accessible(page, 'app setup');
  await fits(page);
  await submit(page, 'Authorize app');
  const app = card(page, 'Studio');
  await expect(app).toContainText('Example Software');
  await app.getByRole('button', { name: /Show usage/ }).click();
  await expect(page.getByText('Units on this page · 0')).toBeVisible();
  await app.getByRole('button', { name: /Create app key/ }).click();
  await dialog.getByRole('checkbox', { name: 'usage:read' }).uncheck();
  const secret = await issue(page);
  const me = await (await api(team.api, secret, '/me')).json();
  expect(me.credential.scopes).toEqual(['invoices:read']);
  await expect(app).toContainText(me.credential.installation);
  await app.getByRole('button', { name: /API keys/ }).click();
  await expect(app).toContainText('••••');
  await fits(page);
  await inLanguage(page, 'en', 'company integrations');
  await accessible(page, 'company integrations');
  await app.getByRole('button', { name: /Disconnect/ }).click();
  await expect(dialog).toContainText('••••');
  await submit(page, 'Disconnect');
  await expect(app).toContainText('Revoked');
  expect((await api(team.api, secret, '/me')).status).toBe(401);
  await click(page, 'Back to keys');
  await expect(card(page, 'Studio')).toContainText('Disabled');
});

test('Italian grant and usage pages stay read-only for a company administrator', async ({ team, page }) => {
  await team.join('ops', 'admin');
  await team.browser(page, 'ops', 'it');
  await nav(page).click();
  await click(page, 'App e consumi');
  await expect(page.getByText('Nessuna app collegata in questo ambiente.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Collega un’app' })).toHaveCount(0);
  await inLanguage(page, 'it', 'consumi');
  await accessible(page, 'consumi');
});

test('a first sale opens only for an SRL sandbox and keeps the key out of downloadable commands', async ({ team, page }) => {
  test.setTimeout(90_000);
  const { id } = await team.post('developer', '/companies', { display_name: 'Lab', sandbox_only: true, preset: 'srl' });
  const log = await team.browser(page, 'developer', 'en');
  await nav(page).click();
  const panel = page.locator('.dev-starter');
  await panel.locator('summary').click();
  await expect(panel.getByText('Try an S.r.l. sale')).toBeVisible();
  expect(log.some(row => row.path === '/v1/company/profile' && row.mode === 'test' && row.company === id)).toBe(true);
  await click(page, 'Prepare a test key');
  await expect(modal(page).getByLabel('Expires')).toHaveValue('30');
  await expect(modal(page).getByLabel('Environment')).toBeDisabled();
  const secret = await issue(page);
  const { credential } = await (await api(team.api, secret, '/me', undefined, id)).json();
  expect(credential).toMatchObject({ company: id, livemode: false, kind: 'operational', agent: false });
  expect(credential.scopes.sort()).toEqual(['company:read', 'invoices:issue', 'invoices:send', 'invoices:write']);
  await click(page, 'Copy · test command');
  const first = await read(page);
  expect(first.includes(secret)).toBe(false);
  expect(first).toContain('export OF_COMPANY=' + id);
  expect(first).toMatch(/export OF_REFERENCE=demo-[a-zA-Z0-9-]+-RC/);
  expect(spawnSync('bash', ['-n'], { input: first }).status).toBe(0);
  await panel.locator('summary').click();
  await panel.locator('summary').click();
  await expect(panel.locator('pre')).toHaveText(first);
  await panel.getByLabel('Simulate').selectOption('NS');
  for (const [client, name, suffix] of [['PHP', 'php', '.txt'], ['TypeScript', 'mts', ''], ['curl', 'sh', '']] as const) {
    await panel.getByRole('combobox', { name: 'Example', exact: true }).selectOption(client);
    const link = panel.locator('a[download]');
    await expect(link).toHaveAttribute('download', 'first-sale.' + name);
    await expect(link).toHaveAttribute('href', '/docs/examples/first-sale.' + name + suffix);
    await expect(panel.locator('pre')).toContainText('first-sale.' + name);
    await expect(panel.locator('pre')).toContainText('export OF_OUTCOME=NS');
    expect((await panel.innerText()).includes(secret)).toBe(false);
  }
  await panel.getByLabel('Simulate').selectOption('RC');
  await expect(panel.locator('pre')).toHaveText(first);
  await click(page, 'Use a new reference');
  await expect(panel.locator('pre')).not.toHaveText(first);
  await page.setViewportSize({ width: 360, height: 850 });
  await fits(page);
  await inLanguage(page, 'en', 'sandbox first sale');
  await accessible(page, 'sandbox first sale');
  expect(log.some(row => row.method === 'POST' && row.path.includes('invoices'))).toBe(false);
});

test('the first sale does not offer a write key for the wrong developer preset', async ({ team, page }) => {
  await team.sandbox('solo', 'Studio');
  await team.browser(page, 'solo', 'it');
  await nav(page).click();
  const panel = page.locator('.dev-starter');
  await panel.locator('summary').click();
  await expect(panel).toContainText('RF01');
  await expect(panel.getByRole('button')).toHaveCount(0);
  await expect(panel.getByRole('link')).toHaveAttribute('href', '/docs/it/api/first-sale/');
  await inLanguage(page, 'it', 'esempio non applicabile');
});

test('a company integration can import statements separately from authority to record payments', async ({ team, page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await team.browser(page, 'anna', 'en');
  await nav(page).click();
  await start(page, 'Statement reader');
  const dialog = modal(page);
  await dialog.getByRole('checkbox', { name: /Read incoming invoices/ }).check();
  await dialog.getByLabel('Read balances and payments').selectOption('collections:read');
  await dialog.getByLabel('Bank entries require access').selectOption('statements:write');
  await fits(page);
  const secret = await issue(page);
  const me = await (await api(team.api, secret, '/me')).json();
  expect(me.credential.scopes).toEqual(expect.arrayContaining(['statements:write', 'collections:read', 'invoices:read', 'received_invoices:read']));
  expect(me.credential.scopes).not.toContain('collections:write');
  const path = '/statement_movements';
  const booking = { account: 'main', reference_sha256: 'a'.repeat(64), evidence_sha256: 'b'.repeat(64),
    date: '2026-12-01', direction: 'credit', amount: '40.00', currency: 'EUR' };
  expect((await api(team.api, secret, path, booking)).status).toBe(201);
  expect((await api(team.api, secret, path, booking)).status).toBe(200);
  expect((await (await api(team.api, secret, path)).json()).data).toHaveLength(1);
  await expect(card(page, 'Statement reader')).toContainText('statements:write');
  await fits(page);
});

test('a quote reviewer has no invoice write or dispatch permission and needs no quote preparation grant', async ({ team, page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await team.browser(page, 'anna', 'en');
  await nav(page).click();
  await start(page, 'Offer reviewer');
  const dialog = modal(page);
  const scope = dialog.getByLabel('Quotes', { exact: true });
  await scope.selectOption('quotes:write');
  await dialog.getByRole('checkbox', { name: /Read quotes and record/ }).check();
  await scope.selectOption('');
  await expect(scope.locator('option:checked')).toHaveText('Read through decisions');
  await fits(page);
  const secret = await issue(page);
  const me = await (await api(team.api, secret, '/me')).json();
  expect(me.credential.scopes).toContain('quotes:decide');
  for (const grant of ['quotes:write', 'invoices:write', 'invoices:send', 'invoices:issue']) expect(me.credential.scopes).not.toContain(grant);
  const response = await api(team.api, secret, '/quotes');
  expect(response.status).toBe(200);
  expect((await response.json()).data).toEqual([]);
  await expect(card(page, 'Offer reviewer')).toContainText('quotes:decide');
  await fits(page);
});

test('warehouse access grants delivery issue independently of customer and invoice management', async ({ team, page }) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await team.browser(page, 'anna', 'en');
  await nav(page).click();
  await start(page, 'Warehouse');
  const dialog = modal(page);
  const scope = dialog.getByLabel('Delivery notes (DDT)', { exact: true });
  await scope.selectOption('delivery_notes:write');
  await dialog.getByRole('checkbox', { name: /Issue delivery notes and record/ }).check();
  await scope.selectOption('');
  await expect(scope.locator('option:checked')).toHaveText('Read through DDT issue');
  await fits(page);
  const secret = await issue(page);
  const me = await (await api(team.api, secret, '/me')).json();
  expect(me.credential.scopes).toContain('delivery_notes:issue');
  for (const grant of ['delivery_notes:write', 'customers:write', 'invoices:issue', 'invoices:send', 'invoices:write']) expect(me.credential.scopes).not.toContain(grant);
  expect((await api(team.api, secret, '/delivery_notes')).status).toBe(200);
  await expect(card(page, 'Warehouse')).toContainText('delivery_notes:issue');
  await fits(page);
});

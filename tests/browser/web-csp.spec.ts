import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { measure, measureFirstLoad, type Budget } from '../../scripts/web-bundle-budget';
import { test, expect } from '@playwright/test';
import { watchCsp } from './support/csp';
import { mockSession } from './support/session';

test('the production demo, RF19 and S.r.l. setup run with the deployed script policy', async ({ page }, info) => {
  // The Vite dev server injects its own scripts. Exercise a fresh production build, outside the shared dist/.
  const { appContentSecurityPolicy } = await import('../../infra/src/application-stack');
  const site = info.outputPath('site');
  execFileSync('npm', ['exec', '--workspace=@openfatture/web', '--no', '--', 'vite', 'build', '--outDir', site, '--emptyOutDir']);
  const origin = 'https://app.openfatture.invalid';
  const headers = { 'Content-Security-Policy': appContentSecurityPolicy([]) };
  const violations = await watchCsp(page);
  const unexpected: string[] = [];
  const assets = new Set<string>();
  const budget = JSON.parse(readFileSync('apps/web/bundle-budget.json', 'utf8')) as Budget;
  const sizes = measure(path.join(site, 'assets'), budget.localeChunks);
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin && request.method() === 'GET') {
      if (request.isNavigationRequest()) return route.fulfill({ path: path.join(site, 'index.html'), headers });
      if (url.pathname === '/config.json') return route.fulfill({ json: {
        features: { publicDemo: true, multiTenant: true }, apiBaseUrl: '', apiV1BaseUrl: '/v1',
        auth: { mode: 'cognito', domain: 'https://identity.openfatture.invalid', clientId: 'demo-test', redirectUri: origin + '/auth/callback', logoutUri: origin + '/' },
      } });
      if (/^\/assets\/[\w.-]+\.(?:js|css)$/.test(url.pathname)) assets.add(path.basename(url.pathname));
      if (/^\/(?:assets|fonts)\/[\w.-]+$/.test(url.pathname) || url.pathname === '/favicon.svg') {
        return route.fulfill({ path: path.join(site, url.pathname), headers });
      }
    }
    unexpected.push(request.method() + ' ' + url.pathname);
    return route.abort();
  });
  await page.goto(origin);
  const demo = page.getByRole('button', { name: 'Prova la demo' }).first();
  await expect(demo).toBeVisible();
  expect([...assets].some(file => file.startsWith('it-entry-'))).toBe(true);
  expect([...assets].some(file => file.startsWith('it-workspace-') || file.startsWith('en-'))).toBe(false);
  const loaded = sizes.assets.filter(asset => assets.has(asset.file));
  expect(loaded).toHaveLength(assets.size);
  expect(loaded.reduce((sum, asset) => sum + asset.gzipBytes, 0)).toEqual(measureFirstLoad(site, sizes, budget.defaultLocaleChunk));
  await demo.click();
  await page.getByRole('link', { name: 'Clienti', exact: true }).click();
  const create = page.getByRole('button', { name: 'Nuovo cliente' });
  await expect(create).toBeVisible();
  await page.reload();
  await expect(create).toBeVisible();
  await create.click();
  await expect(page.getByRole('dialog')).toBeVisible();

  // A new document loads the other lazy entry with a fresh validator and a synthetic first-time session.
  await mockSession(page, 'synthetic-access-token', origin);
  await page.route('**/api/companies', route => route.fulfill({ json: [] }));
  await page.goto(origin);
  await page.getByRole('radio', { name: /^Partita IVA forfettaria/ }).check();
  await page.getByRole('button', { name: 'Continua' }).click();
  await expect(page.getByRole('heading', { name: 'Identità fiscale' })).toBeVisible();
  await page.getByRole('button', { name: 'Indietro' }).click();
  await page.getByRole('radio', { name: /^Società a responsabilità limitata/ }).check();
  await page.getByRole('button', { name: 'Continua' }).click();
  await expect(page.getByRole('heading', { name: 'Dati della società' })).toBeVisible();
  expect([...assets].some(file => file.startsWith('it-workspace-'))).toBe(true);
  expect([...assets].some(file => file.startsWith('en-'))).toBe(false);
  expect(unexpected).toEqual([]);
  expect(violations).toEqual([]);
});

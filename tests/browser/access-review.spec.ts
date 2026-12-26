import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import { canonical } from '../../apps/web/src/lib/checksum';
import { accessible, inLanguage } from './support/language';
import { fits, origin, test } from './support/teams';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const phone = { width: 360, height: 780 };
const key = { name: 'Private label', scopes: ['customers:read'], mode: 'test', expires_at: null };
const open = async (page: Page, italian = false) => {
  await page.locator('.workspace-nav a[href="/team"]').click();
  await button(page, italian ? 'Verifica accessi' : 'Access review').click();
  await button(page, italian ? 'Controlla accessi' : 'Review access').click();
};

test('a removed admin leaves company keys. The filtered view exports a verified full report without directory data', async ({ team, page, request }) => {
  await team.join('former', 'admin');
  await team.join('viewer', 'viewer');
  const first = await team.post('former', '/api_keys', key, team.company);
  const own = await team.post('anna', '/api_keys', key, team.company);
  const removed = await request.delete(team.api + '/v1/companies/' + team.company + '/members/former', {
    headers: { authorization: 'Bearer user:anna', 'if-match': '"1"' },
  });
  expect(removed.status()).toBe(204);
  await page.setViewportSize(phone);
  const calls = await team.browser(page, 'anna');
  await open(page, true);
  const panel = page.locator('.access-review');
  await expect(panel).toContainText('Chiavi dell’account incluse');
  await expect(panel.getByRole('option', { name: /viewer@example\.invalid/ })).toHaveCount(1);
  await expect(panel.getByRole('option', { name: /former · Fuori dal team/ })).toHaveCount(1);
  await panel.getByLabel('Filtra per persona').selectOption('former');
  await expect(panel).toContainText(first.key.id);
  await expect(panel).not.toContainText(own.key.id);
  await fits(page);
  await accessible(page, 'offboarding after removal');
  await inLanguage(page, 'it', 'offboarding after removal');
  const download = page.waitForEvent('download');
  await button(page, 'Scarica JSON completo').click();
  const file = await download;
  expect(file.suggestedFilename()).toContain(team.company + '-access-');
  const contents = await readFile(await file.path(), 'utf8');
  expect(contents).not.toMatch(/@|private|of_test_|last4|ciphertext/i);
  const { sha256, ...data } = JSON.parse(contents);
  expect(sha256).toBe(createHash('sha256').update(canonical(data)).digest('hex'));
  expect(data.keys.map((row: { id: string }) => row.id).sort()).toEqual([own.key.id, first.key.id].sort());
  expect(calls.filter(call => call.path.endsWith('/access_report'))).toHaveLength(2);
  expect(calls.some(call => call.method === 'DELETE' || call.method === 'PATCH')).toBe(false);
});

test('direct administration shows limited coverage and suppresses a download when another grant changed or access ended', async ({ team, page, request }) => {
  await team.join('reviewer', 'admin');
  await page.setViewportSize(phone);
  await team.browser(page, 'reviewer', 'en');
  await open(page);
  const panel = page.locator('.access-review');
  await expect(panel).toContainText('Account keys are outside your permissions');
  await fits(page);
  await inLanguage(page, 'en', 'company-only offboarding');
  const saved: string[] = [];
  page.on('download', file => saved.push(file.suggestedFilename()));
  await team.join('recent', 'viewer');
  await button(page, 'Download full JSON').click();
  await expect(panel).toContainText('Review the updated report');
  await expect(panel).toContainText('recent@example.invalid');
  const removed = await request.delete(team.api + '/v1/companies/' + team.company + '/members/reviewer', {
    headers: { authorization: 'Bearer user:anna', 'if-match': '"1"' },
  });
  expect(removed.status()).toBe(204);
  await button(page, 'Download full JSON').click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(panel).not.toContainText('recent@example.invalid');
  await expect(button(page, 'Download full JSON')).toHaveCount(0);
  expect(saved).toEqual([]);
});

test('a damaged snapshot never reaches the roster or a download', async ({ team, page }) => {
  await team.browser(page, 'anna', 'en');
  const path = '/v1/companies/' + team.company + '/access_report';
  await page.route(origin + path, async route => {
    const response = await route.fetch({ url: team.api + path, headers: { authorization: 'Bearer user:anna' } });
    expect(response.ok()).toBe(true);
    await route.fulfill({ json: { ...await response.json(), sha256: '0'.repeat(64) } });
  });
  await open(page);
  await expect(page.locator('.access-review').getByRole('alert')).toContainText('checksum');
  await expect(button(page, 'Download full JSON')).toHaveCount(0);
});

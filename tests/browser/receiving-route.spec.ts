import { createHash } from 'node:crypto';
import { expect } from '@playwright/test';
import { accessible, chooseLanguage, inLanguage } from './support/language';
import { hostedOwner } from './support/personal';
import { fits, test, withLocalApi } from './support/teams';

test('the simulated inbox never pulls production routing evidence', async ({ team, page }) => {
  const calls = await team.browser(page, 'anna', 'en');
  await page.locator('.workspace-nav a[href="/ricevute"]').click();
  await page.getByText('Where supplier invoices arrive').click();
  await expect(page.getByText('Test inbox', { exact: true })).toBeVisible();
  expect(calls.filter(item => item.path.includes('/receiving_route'))).toMatchObject([
    { company: team.company, mode: 'test', method: 'GET', path: '/v1/receiving_route' },
  ]);
  await expect(page.getByText('Record a portal check')).toHaveCount(0);
  await page.setViewportSize({ width: 360, height: 800 });
  await fits(page);
});

for (const locale of ['it', 'en'] as const) test(locale + ' live owner records a private digest, sees a mismatch and checks prior evidence', async ({ page }) => {
  test.setTimeout(60_000);
  await withLocalApi('personal', page.context(), async (api, company) => {
    const en = locale === 'en';
    const writes: unknown[] = [];
    const modes: (string | undefined)[] = [];
    const proof = Buffer.from('local-portal-file-not-for-transfer');
    const digest = createHash('sha256').update(proof).digest('hex');
    await chooseLanguage(page, locale);
    await hostedOwner(page);
    await page.route(/\/v1\/(?:company|me|invoices|customers|products|received_invoices|receiving_route|open_items|transmission_exceptions)(?:[/?]|$)/, async route => {
      const current = route.request();
      const { pathname, search } = new URL(current.url());
      if (pathname === '/v1/me/consents') return route.fallback();
      const headers = current.headers();
      if (pathname.startsWith('/v1/receiving_route')) modes.push(headers['openfatture-mode']);
      if (current.method() !== 'GET') writes.push({ path: pathname, company: headers['openfatture-company'], data: current.postDataJSON() });
      const response = await route.fetch({ url: api + pathname + search, headers: { ...headers, authorization: 'Bearer user:owner' }, maxRedirects: 0 });
      await route.fulfill({ response });
    });
    await page.goto('/');
    await page.locator('.workspace-nav a[href="/reale/ricevute"]').click();
    const panel = page.locator('details.summary-section').filter({ hasText: en ? 'Where supplier invoices arrive' : 'Dove arrivano le fatture' });
    await panel.locator(':scope > summary').click();
    await expect(panel).toContainText('XY123AB');
    await expect(panel).toContainText(en ? 'No check recorded' : 'Nessun controllo registrato');
    await panel.locator('summary').filter({ hasText: en ? 'Record a portal check' : 'Annota un controllo sul portale' }).click();
    const save = panel.getByRole('button', { name: en ? 'Save check' : 'Salva controllo' });
    await expect(save).toBeDisabled();
    await panel.locator('[name="observation"]').selectOption('elsewhere');
    const file = panel.locator('[name="proof"]');
    await file.setInputFiles({ buffer: Buffer.from(''), mimeType: 'application/pdf', name: 'empty.pdf' });
    await expect(panel).toContainText(en ? 'non-empty file' : 'non vuoto');
    await file.setInputFiles({ buffer: proof, mimeType: 'application/pdf', name: 'private.pdf' });
    await expect(panel.getByText(digest)).toBeVisible();
    await expect(save).toBeDisabled();
    await panel.getByRole('checkbox').check();
    await page.setViewportSize({ width: 360, height: 800 });
    await fits(page);
    await accessible(page, 'address observation');
    await inLanguage(page, locale, 'address observation');
    expect(writes).toEqual([]);
    await save.click();
    await expect(panel.getByRole('status')).toContainText(en ? 'Different address' : 'Indirizzo diverso');
    await panel.getByText(en ? 'Previous portal checks' : 'Controlli precedenti sul portale').click();
    await expect(panel.getByText(digest)).toBeVisible();
    await fits(page);
    expect(modes).toHaveLength(4);
    expect(modes.every(mode => mode === 'live')).toBe(true);
    expect(writes).toMatchObject([{ path: '/v1/receiving_route/registrations', company, data: {
      evidence_sha256: digest, vat_number: '12345678903', recipient_code: 'XY123AB', observation: 'elsewhere', portal_reviewed: true,
    } }]);
    for (const secret of [proof.toString(), proof.toString('base64'), 'private.pdf']) {
      expect(JSON.stringify(writes)).not.toContain(secret);
    }
    await expect(panel).toContainText(en ? 'Enabled for this buyer' : 'Abilitato per questo acquirente');
  }, '--active');
});

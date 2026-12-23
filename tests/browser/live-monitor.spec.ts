import { expect, test, type Page } from '@playwright/test';
import { accessible, chooseLanguage, inLanguage, type Locale } from './support/language';
import { mockSession, NO_COMPANIES } from './support/session';

const company = { id: 'cmp_mock_A', account: 'acct_mock_A', display_name: 'Sintetica S.r.l.',
  sandbox_only: false, role: 'member', live_status: 'active', scopes: ['invoices:read', 'received_invoices:read'] };
const second = { ...company, id: 'cmp_mock_B', account: 'acct_mock_B', scopes: ['received_invoices:read'] };
const open = /Consulta SdI in produzione|Check live SdI records/;
const check = /Verifica stato in produzione|Check live status/;
const files = /File dei fornitori|Supplier files/;
const load = /Carica file ricevuti|Load received files/;
const reference = 'ext:A+20/DEMO&1';
const first = '00092340012345';
const last = '00092340012346';
const cursor = 'mock-cursor-after-page-1';
const list = (data: unknown[], next: string | null = null) => ({ object: 'list', data, next_cursor: next, has_more: !!next });

/** The dev server supplies static assets only. Fail closed on every unhandled API or external request,
 * including document downloads. The browser never has a real session or talks to an actual live API. */
async function setup(page: Page, baseURL: string, locale: Locale = 'en') {
  await chooseLanguage(page, locale);
  const state = { companies: [{ ...company }, { ...second }], reads: [] as string[], unexpected: [] as string[],
    release: undefined as (() => void) | undefined, fetches: 0 };
  page.on('download', () => state.unexpected.push('download'));
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const { pathname, searchParams } = url;
    if (url.origin === baseURL && req.method() === 'GET') {
      if (pathname === '/config.json') return route.fulfill({ json: {
        features: { multiTenant: true }, apiBaseUrl: '', apiV1BaseUrl: '/v1',
        auth: { mode: 'cognito', domain: 'https://identity.openfatture.invalid', clientId: 'demo-test',
          redirectUri: baseURL + '/auth/callback', logoutUri: baseURL + '/' },
      } });
      if (pathname === '/api/companies') return route.fulfill({ json: [] });
      if (!/^\/(?:api|v1)\//.test(pathname)) return route.continue();
      const headers = req.headers();
      const id = headers['openfatture-company'];
      if (headers['openfatture-mode'] === 'test' && !searchParams.has('client_reference_id')) {
        if (pathname === '/v1/invoices') return route.fulfill({ json: list([]) });
        if (pathname === '/v1/invoices/summary') return route.fulfill({ json: {
          year: 2026, document_total: '0.00', complete: true, by_status: [], count: 0,
        } });
      }
      if (headers['openfatture-mode'] === 'live' && id && headers.authorization === 'Bearer synthetic-access-token') {
        state.reads.push(id + pathname + url.search);
        expect(headers.referer).toBeUndefined();
        if (pathname === '/v1/invoices' && searchParams.size === 1 && searchParams.get('client_reference_id')) {
          const ref = searchParams.get('client_reference_id');
          if (ref === 'denied') return route.fulfill({ status: 403, json: { detail: 'Hidden error' } });
          if (ref === 'missing') return route.fulfill({ json: list([]) });
          if (ref === 'slow') await new Promise<void>(resolve => { state.release = resolve; });
          return route.fulfill({ json: list([{
            object: 'invoice', livemode: ref !== 'test', document_type: 'TD01', number: '0042/MOCK',
            client_reference_id: ref === 'mismatch' ? 'wrong' : ref, date: '2026-07-14',
            customer_name: 'Hidden customer', status: 'not_delivered', fiscal_issuance: 'issued',
            totals: { document_total: '150.00' }, sdi: { sdi_id: '0033335555' },
          }]) });
        }
        if (pathname === '/v1/received_invoices' && searchParams.get('limit') === '10') {
          const after = searchParams.get('cursor') === cursor;
          const records = Array.from({ length: after ? 1 : 10 }, (_, index) => ({
            object: 'received_invoice', livemode: true, received_at: '2026-07-14T22:32:00Z',
            sdi_id: after ? last : index ? '9000000000000' + index : first, file_name: 'Hidden.xml', id: 'rin_private' + index,
          }));
          return route.fulfill({ json: list(records, after ? null : cursor) });
        }
      }
    }
    state.unexpected.push(req.method() + ' ' + pathname);
    return route.abort();
  });
  await mockSession(page, 'synthetic-access-token', baseURL);
  await page.route('**/v1/me', route => {
    state.fetches++;
    return route.fulfill({ json: { ...NO_COMPANIES, memberships: { companies: state.companies, accounts: [] } } });
  });
  return state;
}

for (const locale of ['it', 'en'] as const) test(`${locale}: explicit live reads, cursor navigation and no workspace mode change`, async ({ page, baseURL }) => {
  const state = await setup(page, baseURL!, locale);
  if (locale === 'it') await page.setViewportSize({ width: 360, height: 760 });
  await page.goto('/');
  const button = page.getByRole('button', { name: open });
  await button.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(company.id);
  const input = dialog.getByLabel(/client_reference_id/);
  const submit = dialog.getByRole('button', { name: check });
  await input.fill('    ');
  await expect(submit).toBeDisabled();
  await input.fill(reference);
  expect(state.reads).toEqual([]);
  await submit.click();
  await expect(dialog).toContainText('0042/MOCK');
  await expect(dialog).toContainText(locale === 'it' ? 'Emessa' : 'Issued');
  await expect(dialog).toContainText('0033335555');
  await expect(dialog).not.toContainText('Hidden');
  expect(state.reads).toEqual([company.id + '/v1/invoices?client_reference_id=' + encodeURIComponent(reference)]);
  await inLanguage(page, locale, 'live status');
  await accessible(page, 'live status');
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: files }).click();
  await expect(dialog).not.toContainText('0042/MOCK');
  expect(state.reads).toHaveLength(1);
  await dialog.getByRole('button', { name: load }).click();
  await expect(dialog).toContainText(first);
  await expect(dialog).toContainText('00:32');
  await expect(dialog).not.toContainText('Hidden');
  await expect(dialog.getByRole('link')).toHaveCount(0);
  await inLanguage(page, locale, 'live inbox');
  await accessible(page, 'live inbox');
  await expect(dialog.locator('tbody tr')).toHaveCount(10);
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: /Successiva|Avanti|Next/ }).click();
  await expect(dialog).toContainText(last);
  await expect(dialog).not.toContainText(first);
  await dialog.getByRole('button', { name: /Precedente|Indietro|Previous/ }).click();
  await expect(dialog).toContainText(first);
  const fetches = state.fetches;
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => state.fetches).toBeGreaterThan(fetches);
  expect(state.reads.slice(1)).toEqual(['', '&cursor=' + cursor, ''].map(suffix => company.id + '/v1/received_invoices?limit=10' + suffix));
  const saved = await page.evaluate(() => JSON.stringify([location.href, history.state, localStorage, sessionStorage]));
  for (const value of [reference, first, last, cursor, '0042/MOCK']) expect(saved).not.toContain(value);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await button.click();
  await expect(input).toHaveValue('');
  await expect(dialog).not.toContainText(first);
  expect(state.reads).toHaveLength(4);
  await page.keyboard.press('Escape');
  // A new test workspace page must still bind to test, including after closing the live monitor.
  await page.getByRole('navigation').getByRole('link', { name: locale === 'it' ? 'Fatture' : 'Invoices', exact: true }).click();
  await expect(page).toHaveURL(/\/fatture$/);
  await expect(page.getByRole('heading', { name: /Fatture|Invoices/, exact: true })).toBeVisible();
  expect(state.reads).toHaveLength(4);
  expect(state.unexpected).toEqual([]);
});

test('wrong reference or mode, no match and access errors clear the previous result', async ({ page, baseURL }) => {
  const state = await setup(page, baseURL!);
  state.companies = [{ ...company, scopes: ['invoices:issue'] }];
  await page.goto('/');
  await page.getByRole('button', { name: open }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: files })).toHaveCount(0);
  const submit = dialog.getByRole('button', { name: check });
  for (const [ref, message] of [[reference, '0042/MOCK'], ['missing', 'No live invoice'], ['mismatch', 'Could not verify'],
    ['test', 'Could not verify'], ['denied', 'Access unavailable']] as const) {
    await dialog.getByLabel(/client_reference_id/).fill(ref);
    await expect(dialog).not.toContainText('0042/MOCK');
    await submit.click();
    await expect(dialog).toContainText(message);
    await expect(dialog).not.toContainText('Hidden');
  }
  await expect(submit).toBeDisabled();
  expect(state.reads).toHaveLength(5);
  expect(state.unexpected).toEqual([]);
});

test('a permission change cancels a late result and a second company gets only its own inbox', async ({ page, baseURL }) => {
  const state = await setup(page, baseURL!);
  await page.goto('/');
  const button = page.getByRole('button', { name: open });
  await button.click();
  await page.getByLabel(/client_reference_id/).fill('slow');
  await page.getByRole('button', { name: check }).click();
  await expect.poll(() => !!state.release).toBe(true);
  const cancelled = page.waitForEvent('requestfailed', req => req.url().endsWith('client_reference_id=slow'));
  state.companies[0] = { ...company, scopes: ['invoices:send'] };
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(button).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.locator('#company-switcher').selectOption(second.id);
  await button.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(second.id);
  await expect(dialog.getByLabel(/client_reference_id/)).toHaveCount(0);
  state.release!();
  await cancelled;
  await dialog.getByRole('button', { name: load }).click();
  await expect(dialog).toContainText(first);
  await expect(dialog).not.toContainText('0042/MOCK');
  await inLanguage(page, 'en', 'incoming only');
  expect(state.reads).toEqual([company.id + '/v1/invoices?client_reference_id=slow', second.id + '/v1/received_invoices?limit=10']);
  expect(state.unexpected).toEqual([]);
});

test('sandbox-only memberships cannot open the monitor', async ({ page, baseURL }) => {
  const state = await setup(page, baseURL!);
  state.companies = [{ ...company, sandbox_only: true, live_status: 'inactive' }];
  await page.goto('/');
  await expect(page.getByRole('heading', { name: company.display_name })).toBeVisible();
  await expect(page.getByRole('button', { name: open })).toHaveCount(0);
  expect(state.reads).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

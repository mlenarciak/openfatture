import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { addDays, todayInRome } from '@openfatture/domain/civil-date';
import type { Invoice } from '../../../apps/web/src/features/invoices/model';
import type { Schedule } from '../../../apps/web/src/features/invoices/recurrence-model';
import { hostedOwner } from './personal';
import { chooseLanguage, type Locale } from './language';

export function scheduleFixture(api: string, company: string, request: APIRequestContext, live = false) {
  const mode = live ? 'live' : 'test';
  const base = (live ? '/reale' : '') + '/fatture';
  const root = '/v1/recurring_invoices';
  const headers = { authorization: 'Bearer user:owner', 'openfatture-company': company, 'openfatture-mode': mode };
  async function call(path: string, data?: object) {
    const response = await request.fetch(api + path, { method: data ? 'POST' : 'GET', headers, data });
    expect(response.ok(), path + ' → ' + response.status() + ' ' + (response.ok() ? '' : (await response.text()).slice(0, 340))).toBe(true);
    return response.json();
  }
  async function original(): Promise<Invoice> {
    const all = await call('/v1/invoices');
    const first = all.data.find((item: Invoice) => item.number !== null);
    expect(first?.id).toBeTruthy();
    return call('/v1/invoices/' + first.id);
  }
  async function create(reference = 'RIN-01', offset = 0, release_policy: Schedule['release_policy'] = 'review_each', cycles = 4) {
    const { id, version, review_hash } = await original();
    const cadence = { interval: 'monthly', cycles, short_month: 'last_day', weekend: 'keep', start_date: addDays(todayInRome(), offset) };
    const plan = { reference, source: { id, version, review_hash }, release_policy, cadence };
    const proposal = await call(root + '/preview', plan);
    return await call(root, { ...plan, terms_checked: true, review_sha256: proposal.review_sha256 }) as Schedule;
  }
  const guard = (row: Schedule) => ({ version: row.version, state_sha256: row.state_sha256 });
  const draft = (row: Schedule): Promise<Schedule> => call(root + '/' + row.id + '/drafts', {
    ...guard(row), draft_checked: true, execution: 'reviewed', occurrence_key: row.next!.occurrence_key, expected_total: row.document_total,
  });
  const action = (row: Schedule, action: string): Promise<Schedule> => call(root + '/' + row.id + '/actions', {
    ...guard(row), action, confirmed: true, ...(action === 'skip' && { occurrence_key: row.next!.occurrence_key }),
  });
  const read = (id: string): Promise<Schedule> => call(root + '/' + id);
  async function open(page: Page, locale: Locale = 'it', actor = 'owner') {
    const calls: { method: string; path: string; status: number; body?: any }[] = [];
    const control = { wrongMode: false, wrongDigest: false, dropCreate: false, badPreview: false, dropDraft: false, swapPlan: false };
    await chooseLanguage(page, locale);
    await hostedOwner(page);
    await page.route(/\/v1\/.*/, async route => {
      const current = route.request();
      const { pathname, search } = new URL(current.url());
      if (pathname === '/v1/me/consents' || pathname.startsWith('/v1/session/')) return route.fallback();
      const h = current.headers();
      const response = await route.fetch({ url: api + pathname + search, headers: { ...h, authorization: 'Bearer user:' + actor }, maxRedirects: 0 });
      calls.push({ path: pathname, method: current.method(), status: response.status(), body: current.postData() ? current.postDataJSON() : undefined });
      if (pathname.startsWith(root)) {
        expect(h['openfatture-mode']).toBe(mode);
        expect(h['openfatture-company']).toBe(company);
        if (response.ok() && control.dropDraft && pathname.endsWith('/drafts')) {
          control.dropDraft = false;
          return route.abort('failed');
        }
        if (response.ok() && control.swapPlan && pathname.endsWith('/automation') && current.method() === 'GET') {
          return route.fulfill({ json: { ...await response.json(), id: 'rcr_01JF9B6Z3V8Q4W2N7R5T0YXKCB' } });
        }
        if (response.ok() && control.dropCreate && pathname === root && current.method() === 'POST') {
          control.dropCreate = false;
          return route.abort('failed');
        }
        if (response.ok() && control.badPreview && pathname === root + '/preview') {
          return route.fulfill({ json: { ...await response.json(), release_policy: 'draft_only' } });
        }
        if (response.ok() && current.method() === 'GET' && pathname.startsWith(root + '/')) {
          if (control.wrongMode) return route.fulfill({ json: { ...await response.json(), livemode: !live } });
          if (control.wrongDigest) return route.fulfill({ json: { ...await response.json(), state_sha256: '0'.repeat(64) } });
        }
      }
      await route.fulfill({ response });
    });
    await page.goto('/');
    await page.locator('.workspace-nav a[href="' + base + '"]').click({ timeout: 15_000 });
    await expect(page.locator('.invoice-row').first()).toBeVisible();
    const register = page.locator('a[href="' + base + '/ricorrenti"]');
    return { register, calls, control };
  }
  return { mode, base, root, company, call, original, create, open, draft, action, read };
}

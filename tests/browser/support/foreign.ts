import { expect, type APIRequestContext, type Page } from '@playwright/test';
import type { Category, Purchase } from '../../../apps/web/src/features/invoices/foreign-model';
import { hostedOwner } from './personal';
import { chooseLanguage, type Locale } from './language';

export function foreignFixture(api: string, company: string, request: APIRequestContext, live = false) {
  const mode = live ? 'live' : 'test';
  const base = (live ? '/reale' : '') + '/estero';
  const root = '/v1/foreign_purchases';
  const drafts = '/v1/self_invoices';
  const headers = { authorization: 'Bearer user:owner', 'openfatture-company': company, 'openfatture-mode': mode };
  async function call(path: string, data?: object) {
    const response = await request.fetch(api + path, { method: data ? 'POST' : 'GET', headers, data });
    expect(response.ok(), path + ' → ' + response.status() + ' ' + (response.ok() ? '' : (await response.text()).slice(0, 340))).toBe(true);
    return response.json();
  }
  async function create(index: number, kind: Category = 'services'): Promise<Purchase> {
    const outside = kind.endsWith('_outside_italy');
    const country = kind === 'intra_eu_goods' ? 'DE' : kind === 'goods_in_italy' ? 'CH' : 'IE';
    const purchase = {
      origin: 'foreign_supplier_invoice', kind, currency: 'EUR',
      supplier: { name: 'Fornitore Esempio ' + index, tax_id: '123456789', tax_regime: 'RF18',
        address: { country, street: 'Example Road', street_number: '3', city: country === 'DE' ? 'Bonn' : country === 'IE' ? 'Dublin' : 'Lugano' } },
      original: { number: 'S-' + index, date: '2026-11-30', received_on: '2026-12-03', sha256: index.toString(16).padStart(64, '0') },
      operation_on: '2026-11-29', lines: [{ amount: outside ? '300.00' : '49.00', vat_rate: outside ? '0.00' : '22.00', description: 'Software' }],
    };
    const proposal = await call(root + '/preview', { purchase });
    return call(root, { purchase, review_sha256: proposal.review_sha256, classification_checked: true, prior_filing_checked: true });
  }
  async function open(page: Page, locale: Locale = 'it', actor = 'owner') {
    const calls: { method: string; path: string; status: number; body?: any }[] = [];
    const control = { wrongMode: false, wrongDigest: false, wrongDraft: false, dropRecord: false, badPreview: false, changedActor: false,
      dropTrial: false, wrongHistory: false, wrongFile: false };
    await chooseLanguage(page, locale);
    await hostedOwner(page);
    await page.route(/\/v1\/.*/, async route => {
      const current = route.request();
      const { pathname, search } = new URL(current.url());
      if (pathname === '/v1/me/consents' || pathname.startsWith('/v1/session/')) return route.fallback();
      const h = current.headers();
      const response = await route.fetch({ url: api + pathname + search, headers: { ...h, authorization: 'Bearer user:' + actor }, maxRedirects: 0 });
      calls.push({ path: pathname, method: current.method(), status: response.status(), body: current.postData() ? current.postDataJSON() : undefined });
      if (control.changedActor && pathname === '/v1/me') {
        const me = await response.json();
        return route.fulfill({ json: { ...me, user: { ...me.user, subject: 'replaced' } } });
      }
      if (pathname.startsWith('/v1/test_helpers/self_invoices/')) {
        expect(live).toBe(false);
        expect(h['openfatture-mode']).toBe('test');
        expect(h['openfatture-company']).toBe(company);
        if (response.ok() && control.dropTrial && current.method() === 'POST') {
          control.dropTrial = false;
          return route.abort('failed');
        }
        if (response.ok() && control.wrongHistory && current.method() === 'GET' && pathname.endsWith('/simulations')) {
          return route.fulfill({ json: { ...await response.json(), review_sha256: '0'.repeat(64) } });
        }
        if (response.ok() && control.wrongFile && pathname.endsWith('/xml')) {
          return route.fulfill({ contentType: 'application/xml', body: (await response.text()).replace('Software', 'Changed!') });
        }
      }
      if (pathname.startsWith(root) || pathname.startsWith(drafts)) {
        expect(h['openfatture-mode']).toBe(mode);
        expect(h['openfatture-company']).toBe(company);
        if (response.ok() && control.dropRecord && current.method() === 'POST' && pathname === root) {
          control.dropRecord = false;
          return route.abort('failed');
        }
        if (response.ok() && control.badPreview && pathname === root + '/preview') {
          return route.fulfill({ json: { ...await response.json(), review_sha256: '0'.repeat(64) } });
        }
        if (response.ok() && current.method() === 'GET' && pathname.startsWith(root + '/')) {
          if (control.wrongMode) return route.fulfill({ json: { ...await response.json(), livemode: !live } });
          if (control.wrongDigest) return route.fulfill({ json: { ...await response.json(), review_sha256: '0'.repeat(64) } });
        }
        if (response.ok() && control.wrongDraft && pathname.startsWith(drafts + '/')) {
          return route.fulfill({ json: { ...await response.json(), tax: '999.99' } });
        }
      }
      await route.fulfill({ response });
    });
    await page.goto('/');
    const register = page.locator('.workspace-nav a[href="' + base + '"]');
    await expect(page.locator('.workspace-nav')).toBeVisible({ timeout: 15_000 });
    return { register, calls, control };
  }
  return { base, root, drafts, mode, headers, company, call, create, open };
}

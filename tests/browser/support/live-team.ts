import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { chooseLanguage, type Locale } from './language';
import { hostedOwner } from './personal';

export const sale = {
  customer: { type: 'it_business', name: 'Cliente Esempio', vat_number: '01234567897',
    address: { street: 'Via Esempio', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' },
    delivery: { recipient_code: 'ABC1234' } },
  lines: [{ description: 'Consulenza', unit_price: '100.00', vat: { rate: '22.00' } }],
};

/** An isolated loopback API with an in-memory queue, fictional activated business and synthetic user sessions.
 * The application must send the right company and mode itself. Never supply or correct them in the browser fixture. */
export function liveTeam(api: string, company: string, request: APIRequestContext) {
  const as = (name: string) => ({ authorization: 'Bearer user:' + name });
  const headers = (name: string) => ({ ...as(name), 'openfatture-company': company, 'openfatture-mode': 'live' });
  const root = api + '/v1';
  async function join(name: string, role: string, scopes?: string[]) {
    const invitation = await request.post(root + '/companies/' + company + '/invitations', {
      headers: as('owner'), data: { email: name + '@example.invalid', role, scopes },
    });
    expect(invitation.status()).toBe(201);
    const id = (await invitation.json()).invitation.id;
    const accepted = await request.post(root + '/me/invitations/' + id + '/accept', { headers: as(name) });
    expect(accepted.status()).toBe(204);
  }
  async function connect(page: Page, name: string, locale: Locale = 'it') {
    const calls: { path: string; method: string; status: number; mode?: string; company?: string; body?: Record<string, unknown> }[] = [];
    const control = { corrupt: false, change: false };
    await chooseLanguage(page, locale);
    await hostedOwner(page);
    await page.route(/\/v1\/.*/, async route => {
      const current = route.request();
      const { pathname, search } = new URL(current.url());
      if (pathname === '/v1/me/consents' || pathname.startsWith('/v1/session/')) return route.fallback();
      const h = current.headers();
      const response = await route.fetch({ url: api + pathname + search, headers: { ...h, ...as(name) }, maxRedirects: 0 });
      calls.push({ path: pathname, method: current.method(), status: response.status(), mode: h['openfatture-mode'],
        company: h['openfatture-company'], body: current.postData() ? current.postDataJSON() : undefined });
      if (pathname === '/v1/live_workspace' && response.ok() && (control.corrupt || control.change)) {
        const grant = await response.json();
        await route.fulfill({ json: { ...grant, ...(control.corrupt ? { subject: 'wrong' } : { revision: '7'.repeat(64) }) } });
      } else await route.fulfill({ response });
    });
    await page.goto('/');
    await expect(page.locator('.company-heading')).toBeVisible({ timeout: 15_000 });
    if (name === 'owner') {
      // The activated owner's returning session opens production directly. A teammate must explicitly enter.
      await expect(page.locator('.direct-bar')).toBeVisible();
      await expect(page.locator('.test-banner')).toHaveCount(0);
      expect(calls.filter(item => item.mode === 'test')).toEqual([]);
    } else expect(calls.filter(item => item.mode === 'live')).toEqual([]);
    const enter = async () => {
      await page.getByRole('button', { name: locale === 'it' ? 'Apri in produzione' : 'Open production workspace', exact: true }).click();
    };
    return { calls, control, enter };
  }
  return { headers, root, join, connect };
}

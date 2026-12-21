import { type Page } from '@playwright/test';
import { createPresetProfile } from '@openfatture/domain';
import { COMPANY, mockInvoicesApi } from './invoices-api';
import { mockSession, NO_COMPANIES } from './session';

const origin = `http://localhost:${process.env.E2E_WEB_PORT || 5173}`;
const cognito = `http://127.0.0.1:${process.env.E2E_COGNITO_PORT || Number(process.env.E2E_API_PORT || 3001) + 5}`;
export const config = {
  apiBaseUrl: '', apiV1BaseUrl: '/v1', features: { multiTenant: true },
  auth: { mode: 'cognito', domain: cognito, clientId: 'e2e-web-client', redirectUri: origin + '/auth/callback', logoutUri: origin + '/', signUpEndpoint: cognito + '/' },
};

export async function hostedOwner(page: Page) {
  await page.route('**/config.json', route => route.fulfill({ json: config }));
  await mockSession(page, 'synthetic-browser-token', origin);
  await page.route('**/api/companies', route => route.fulfill({ json: [] }));
}

/** Fully intercepted, including the purported live tenant. Never uses AWS credentials or an external endpoint. */
export async function personalPage(page: Page) {
  await hostedOwner(page);
  const api = await mockInvoicesApi(page);
  const live = await mockInvoicesApi(page, { direct: true });
  const owner = { ...COMPANY };
  const company = { ...COMPANY, object: 'company', vat_verification: { state: 'unverified' }, live_adapter: null as string | null };
  // Match the structurally valid but fictitious live issuer fixture used by the direct adapter tests.
  const fixture = createPresetProfile('forfettario_professional');
  const profile = { ...fixture, identity: { ...fixture.identity, name: { first_name: 'Mario', last_name: 'Rossi' },
    vat_number: '12345678903', tax_code: 'RSSMRA85T10A562S' } };
  const fiscal = { object: 'fiscal_profile', company: owner.id, livemode: true, profile, version: 3 };
  const reads: { method: string; path: string; mode: string; company: string }[] = [];
  const control = { denied: false, subject: NO_COMPANIES.user.subject };
  await page.route('**/v1/me', route => route.fulfill({ json: { ...NO_COMPANIES, user: { subject: control.subject }, memberships: { companies: [owner], accounts: [] } } }));
  await page.route(/\/v1\/company(?:[/?]|$)/, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = request.headers();
    reads.push({ method: request.method(), path: url.pathname + url.search, mode: headers['openfatture-mode'], company: headers['openfatture-company'] });
    if (control.denied) return route.fulfill({ status: 401, json: {} });
    return route.fulfill({ json: url.pathname.endsWith('/profile') ? fiscal : company });
  });
  return { owner, company, fiscal, api, live, reads, control };
}

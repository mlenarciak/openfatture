import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { mockSignedInGate } from './support/session';

// The session token handler end to end (plan §4.7, PR-19, ADR-0020): PKCE against a mocked managed login
// (support/cognito-mock.ts), the real API's /v1/session* behind the Vite proxy, and the browser's own cookie jar.
const origin = `http://localhost:${process.env.E2E_WEB_PORT || 5173}`;
const cognito = `http://127.0.0.1:${process.env.E2E_COGNITO_PORT || Number(process.env.E2E_API_PORT || 3001) + 5}`;
const config = {
  apiBaseUrl: '', apiV1BaseUrl: '/v1', features: { publicDemo: true, multiTenant: true },
  auth: { mode: 'cognito', domain: cognito, clientId: 'e2e-web-client', redirectUri: `${origin}/auth/callback`, logoutUri: `${origin}/` },
};
const browserHeaders = { origin, 'openfatture-csrf': '1' };
type Stats = { authorize: Record<string, string>[]; codes: number; refreshes: number; refused: number; revocations: number };

async function cognitoConfig(context: BrowserContext) {
  await context.route('**/config.json', route => route.fulfill({ json: config }));
  // The local API's /v1 accepts only the demo token, so the gate's two calls are mocked: texts accepted, no /v1 company.
  await mockSignedInGate(context, origin);
}
const workspace = (page: Page) => expect(page.getByRole('button', { name: 'Esci', exact: true })).toBeVisible();
const landing = (page: Page) => expect(page.getByRole('button', { name: 'Prova la demo' }).first()).toBeVisible();

async function signOutThroughCognito(page: Page) {
  // Local sign-out can render the landing page before managed login finishes its redirect.
  // Wait for that round trip before replaying cookies, reloading or starting another sign-in.
  const returned = page.waitForResponse(response => response.url() === origin + '/' && response.request().isNavigationRequest()
    && response.request().redirectedFrom()?.url().startsWith(cognito + '/logout?') === true);
  await page.getByRole('button', { name: 'Esci', exact: true }).click();
  expect((await returned).ok()).toBe(true);
  await expect(page).toHaveURL(origin + '/');
  await landing(page);
}

test('PKCE sign-in through the token handler; a reload, a new tab and a two-hour idle keep the session; sign-out revokes it', async ({ page, context, request }) => {
  const stats = async () => (await (await request.get(`${cognito}/__stats`)).json()) as Stats;
  const start = await stats();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await cognitoConfig(context);
  await page.clock.install();
  await page.goto('/login');
  await expect(page.getByText('resti connesso fino a 30 giorni')).toBeVisible();
  const created = page.waitForResponse(response => new URL(response.url()).pathname === '/v1/session' && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Continua con il tuo account' }).click();
  // The mock signs in at once and sends the browser back to /auth/callback; the app redeems the code at /v1/session.
  expect(await (await created).headerValue('set-cookie')).toMatch(/^__Host-of_rt=v1\.[\w.-]+; Max-Age=2592000; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
  await workspace(page);
  await expect(page).toHaveURL(`${origin}/`);
  const signedIn = await stats();
  expect(signedIn.codes).toBe(start.codes + 1);
  expect(signedIn.authorize.at(-1)).toMatchObject({ client_id: 'e2e-web-client', response_type: 'code', code_challenge_method: 'S256', redirect_uri: `${origin}/auth/callback`, scope: 'openid email profile', lang: 'it' });

  // The refresh token is in an HttpOnly, Secure, SameSite=Strict __Host- cookie, encrypted; no token is in web storage.
  const cookie = (await context.cookies()).find(item => item.name === '__Host-of_rt');
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict', path: '/', domain: 'localhost' });
  expect(cookie!.value).toMatch(/^v1\./);
  expect(cookie!.value).not.toContain('e2e-rt-');
  expect(await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.cookie]))).not.toMatch(/e2e-(?:access|id|rt)-|of_rt/);

  // A reload and a new tab sign in silently from the cookie.
  await page.reload();
  await workspace(page);
  const tab = await context.newPage();
  await tab.goto('/clients');
  await workspace(tab);
  await expect(tab.getByRole('heading', { name: 'Il lavoro parte dalle persone.' })).toBeVisible();
  await tab.close();
  const beforeIdle = (await stats()).refreshes;
  expect(beforeIdle).toBeGreaterThanOrEqual(signedIn.refreshes + 2);

  // Two hours idle: the access token (15 minutes) is long gone; the session is not.
  await page.clock.fastForward('02:00:00');
  await page.getByRole('link', { name: 'Clienti', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Il lavoro parte dalle persone.' })).toBeVisible();
  await workspace(page);
  await expect.poll(async () => (await stats()).refreshes).toBeGreaterThan(beforeIdle);

  // Sign-out revokes the refresh token at Cognito and deletes the cookie; the old cookie no longer refreshes.
  const lastCookie = (await context.cookies()).find(item => item.name === '__Host-of_rt')!;
  await signOutThroughCognito(page);
  expect((await stats()).revocations).toBe(start.revocations + 1);
  expect((await context.cookies()).some(item => item.name === '__Host-of_rt')).toBe(false);
  const replay = await request.post('/v1/session/refresh', { headers: { ...browserHeaders, cookie: `__Host-of_rt=${lastCookie.value}` } });
  expect(replay.status()).toBe(401);
  expect((await replay.json()).code).toBe('session_expired');
  await page.reload();
  await landing(page);
  expect(errors).toEqual([]);
});

test('an account without a company gets onboarding (PR-30) and signs out from there; a session the server ends sends the workspace to the sign-in page', async ({ page, context }) => {
  await cognitoConfig(context);
  await context.route('**/api/companies', route => route.fulfill({ json: [] }));
  await page.goto('/login');
  await page.getByRole('button', { name: 'Continua con il tuo account' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Chi emette le fatture?' })).toBeVisible();
  await expect(page).toHaveURL(`${origin}/onboarding/start`);
  await signOutThroughCognito(page);
  expect((await context.cookies()).some(item => item.name === '__Host-of_rt')).toBe(false);

  // Signed in to the workspace, then the session ends on the server (the cookie is gone): the next refresh is a 401.
  await context.unroute('**/api/companies');
  await page.clock.install();
  await page.goto('/login');
  await page.getByRole('button', { name: 'Continua con il tuo account' }).click();
  await workspace(page);
  await context.clearCookies({ name: '__Host-of_rt' });
  await page.clock.fastForward('00:15:00');
  await expect(page).toHaveURL(`${origin}/login`);
  await expect(page.getByRole('status').filter({ hasText: 'La sessione è terminata' })).toBeVisible();
  await page.reload();
  await expect(page.getByText('La sessione è terminata')).toHaveCount(0);
});

test('the refresh route answers only the app: 403 without the CSRF header or from another origin', async ({ request }) => {
  for (const headers of [{ origin }, { origin: 'https://evil.example', 'openfatture-csrf': '1' }, { 'openfatture-csrf': '1' }]) {
    const response = await request.post('/v1/session/refresh', { headers });
    expect(response.status()).toBe(403);
    expect((await response.json()).code).toBe('csrf_check_failed');
  }
  const none = await request.post('/v1/session/refresh', { headers: browserHeaders });
  expect(none.status()).toBe(401);
  expect(none.headers()['set-cookie']).toBe('__Host-of_rt=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict');
});

test('bad callbacks recover to the sign-in page', async ({ page, context }) => {
  await cognitoConfig(context);
  await page.goto('/auth/callback?code=bad-code&state=bad-state');
  await expect(page.getByRole('alert')).toContainText('Sessione di accesso non trovata');
  await page.getByRole('link', { name: 'Torna all’accesso' }).click();
  await expect(page.getByRole('button', { name: 'Continua con il tuo account' })).toBeVisible();
});

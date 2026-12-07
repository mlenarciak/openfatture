import type { Page } from '@playwright/test';

/**
 * A signed-in browser for the screens that mock the API (no Cognito involved): the session cookie's silent refresh at
 * start-up (apps/web/src/auth.ts) answers this synthetic access token. session.spec.ts tests the real token handler.
 */
export async function mockSession(page: Page, accessToken: string, appOrigin: string) {
  await page.addInitScript(() => {
    sessionStorage.removeItem('openfatture.public-demo');
    localStorage.setItem('openfatture.signed-in', '1');
  });
  await page.route('**/v1/session/refresh', route => route.fulfill({
    json: { object: 'session', access_token: accessToken, id_token: 'synthetic-id-token', token_type: 'Bearer', expires_in: 900 },
    headers: { 'Access-Control-Allow-Origin': appOrigin, 'Access-Control-Allow-Credentials': 'true' },
  }));
}

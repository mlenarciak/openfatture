import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';

/**
 * A signed-in browser for the screens that mock the API (no Cognito involved): the session cookie's silent refresh at
 * start-up (apps/web/src/auth.ts) answers this synthetic access token. session.spec.ts tests the real token handler.
 * The gate before the workspace (PR-30) is mocked too: the legal texts are accepted and the user has no `/v1` company,
 * so the mocked legacy `/api` decides what the workspace shows.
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
  await mockSignedInGate(page, appOrigin);
}

const legal = JSON.parse(readFileSync(path.join(process.cwd(), 'legal/legal.json'), 'utf8')) as { documents: Record<'terms' | 'privacy', { version: string }> };
/**
 * `GET /v1/me/consents` for a user who accepted the current texts (`true`), none yet (`false`, an operator-created
 * user), or earlier versions (`'outdated'`: a text was published since the sign-up).
 */
export function consentStatus(accepted: boolean | 'outdated') {
  const current = { terms: legal.documents.terms.version, privacy: legal.documents.privacy.version, onerous_clauses: legal.documents.terms.version };
  const earlier = accepted === 'outdated' ? '2026-11-01' : accepted ? undefined : null;
  return {
    object: 'consent_status', action_required: accepted !== true,
    documents: Object.entries(current).map(([document, version]) => ({ document, current_version: version, accepted_version: earlier === undefined ? version : earlier, accepted_at: earlier === null ? null : '2026-11-01T10:00:00.000Z', up_to_date: accepted === true })),
  };
}
export const NO_COMPANIES = { object: 'me', credential: { type: 'session' }, user: { subject: 'synthetic-subject' }, locale: 'it', memberships: { accounts: [], companies: [] } };

/** The `/v1` calls of the signed-in gate (apps/web/src/app/signed-in.tsx): texts accepted, no `/v1` company. */
export async function mockSignedInGate(target: Page | BrowserContext, appOrigin: string) {
  const headers = { 'Access-Control-Allow-Origin': appOrigin };
  await target.route('**/v1/me/consents', route => route.fulfill({ json: consentStatus(true), headers }));
  await target.route('**/v1/me/invitations', route => route.fulfill({ json: { object: 'invitation_inbox', data: [] }, headers }));
  await target.route('**/v1/me', route => route.fulfill({ json: NO_COMPANIES, headers }));
}

import { useSyncExternalStore } from 'react';
import { API_VERSION, getConfig, setConfig, type RuntimeConfig } from './config';
import { readFlag } from './flags';
import { getLocale, LocalizedError } from './i18n';

export { getConfig, type RuntimeConfig } from './config';

/**
 * Sign-in and the browser session (plan §4.7, PR-19, ADR-0020). The app runs PKCE against managed login and hands the
 * code to the API's token handler (`POST /v1/session`). The access and ID tokens live in this module's memory only;
 * the refresh token stays in the API's HttpOnly cookie, so a reload, a new tab or a long idle get new tokens from
 * `POST /v1/session/refresh` without script ever seeing it. Every session call carries `OpenFatture-CSRF: 1`.
 */
interface Tokens { access: string; id: string; expiresAt: number }
let tokens: Tokens | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let pending: Promise<boolean> | undefined;
/** Bumped by every sign-out, here or in another tab: a refresh that was already in flight then changes nothing. */
let epoch = 0;
/** Refreshes that failed in a row for an outage: the first retry comes inside Cognito's 10-second rotation grace. */
let failures = 0;
const listeners = new Set<() => void>();
const demoKey = 'openfatture.public-demo';
const pkceKey = 'openfatture.pkce';
/** "This browser may hold a session cookie": skips the refresh for visitors who never signed in. Not a credential. */
const hintKey = 'openfatture.signed-in';
/** Set when the server ended the session while the workspace was open: the sign-in page says so. */
const endedKey = 'openfatture.session-ended';
/** Tokens are refreshed this long before they expire. */
const MARGIN_MS = 60_000;
const FIRST_RETRY_MS = 2_000;
const RETRY_MS = 30_000;

const publicDemoEnabled = () => readFlag(getConfig()?.features, 'publicDemo');
export const isPublicDemo = () => publicDemoEnabled() && sessionStorage.getItem(demoKey) === 'true';
export const authenticated = () => isPublicDemo() || getConfig().auth.mode === 'demo' || tokens !== undefined;
export const getToken = () => !isPublicDemo() && tokens && tokens.expiresAt > Date.now() ? tokens.access : undefined;
/** Re-renders on sign-in and sign-out, including a session that ended in another tab or on the server. */
export function subscribeAuth(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export const useAuthenticated = () => useSyncExternalStore(subscribeAuth, authenticated);

/** The access token, refreshed first when it is about to expire (a tab that slept, a laptop that woke up). */
export async function freshToken(): Promise<string | undefined> {
  if (isPublicDemo() || !tokens) return undefined;
  if (tokens.expiresAt - Date.now() < MARGIN_MS) await refresh();
  return getToken();
}

function setTokens(next: Tokens | undefined, retryIn?: number) {
  const changed = (tokens === undefined) !== (next === undefined);
  tokens = next;
  clearTimeout(timer);
  const wait = retryIn ?? (next ? Math.max(0, next.expiresAt - MARGIN_MS - Date.now()) : undefined);
  timer = wait === undefined ? undefined : setTimeout(() => void refresh(), wait);
  if (changed) listeners.forEach(listener => listener());
}
function endLocally() {
  try { localStorage.removeItem(hintKey); } catch { /* storage may be blocked */ }
  setTokens(undefined);
}
function accept(body: unknown): Tokens {
  const session = (body ?? {}) as { access_token?: unknown; id_token?: unknown; expires_in?: unknown };
  if (typeof session.access_token !== 'string' || !session.access_token || typeof session.id_token !== 'string' || typeof session.expires_in !== 'number' || !Number.isFinite(session.expires_in) || session.expires_in <= 60) throw new LocalizedError('auth.tokenInvalid');
  try { localStorage.setItem(hintKey, '1'); } catch { /* without storage, a reload asks to sign in again */ }
  return { access: session.access_token, id: session.id_token, expiresAt: Date.now() + session.expires_in * 1000 };
}

/** A call to the token handler: credentials included, the CSRF header, the pinned version and the page's language. */
function sessionCall(path: '' | '/refresh' | '/logout', body?: object, signal?: AbortSignal): Promise<Response> {
  const base = (getConfig().apiV1BaseUrl ?? '/v1').replace(/\/+$/, '');
  return fetch(`${base}/session${path}`, {
    method: 'POST', credentials: 'include', signal,
    headers: { 'OpenFatture-CSRF': '1', 'OpenFatture-Version': API_VERSION, 'Accept-Language': getLocale(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

/** Serialises the session calls across this origin's tabs: each one rotates (or deletes) the cookie the next one sends. */
const acrossTabs = async <T,>(task: () => Promise<T>): Promise<T> => typeof navigator !== 'undefined' && navigator.locks ? await navigator.locks.request('openfatture.session', task) : task();

/**
 * New tokens from the session cookie. True when signed in afterwards. A 401 means there is no session: if it ended
 * while the workspace was open, the sign-in page says so. An outage keeps the current tokens and tries again, first
 * within Cognito's rotation grace (a lost answer may have rotated the cookie's token), then every 30 seconds.
 */
export function refresh(): Promise<boolean> {
  const started = epoch;
  pending ??= acrossTabs(async () => {
    if (started !== epoch) return false;
    try {
      const response = await sessionCall('/refresh');
      if (started !== epoch) return false;
      if (response.ok) { failures = 0; setTokens(accept(await response.json())); return true; }
      if (response.status === 401 || response.status === 403) {
        const ended = tokens !== undefined && hasHint();
        endLocally();
        if (ended) { sessionStorage.setItem(endedKey, '1'); location.assign('/login'); }
        return false;
      }
    } catch { if (started !== epoch) return false; /* offline: as an outage */ }
    failures += 1;
    if (tokens || hasHint()) setTokens(tokens, failures === 1 ? FIRST_RETRY_MS : RETRY_MS);
    return false;
  }).finally(() => { pending = undefined; });
  return pending;
}

/** True once after the server ended the session while the workspace was open. */
export function consumeSessionEnded(): boolean {
  const ended = sessionStorage.getItem(endedKey) === '1';
  sessionStorage.removeItem(endedKey);
  return ended;
}

// Another tab signed in or out: follow it.
if (typeof window !== 'undefined') window.addEventListener('storage', event => {
  if (event.key !== hintKey || getConfig()?.auth.mode !== 'cognito') return;
  if (event.newValue === null) { epoch += 1; setTokens(undefined); }
  else if (!tokens && !isPublicDemo()) void refresh();
});

export function startDemo() {
  if (!publicDemoEnabled()) throw new LocalizedError('auth.demoDisabled');
  setTokens(undefined);
  sessionStorage.setItem(demoKey, 'true');
  location.assign('/demo');
}

export function exitDemo() {
  sessionStorage.removeItem(demoKey);
  setTokens(undefined);
  location.assign('/');
}

export async function loadConfig() {
  const response = await fetch('/config.json', { cache: 'no-store' });
  if (!response.ok) throw new LocalizedError('auth.configUnavailable');
  const config = await response.json() as RuntimeConfig;
  setConfig(config);
  if (!['demo', 'cognito'].includes(config.auth?.mode) || typeof config.apiBaseUrl !== 'string') throw new LocalizedError('auth.configInvalid');
  if (config.auth.mode === 'demo' && !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
    throw new LocalizedError('auth.demoLocalhostOnly');
  }
  // Access tokens of earlier builds were kept in sessionStorage; tokens now live in memory only.
  sessionStorage.removeItem('openfatture.session');
  // The public browser sandbox never changes the API's Cognito authentication mode.
  // Entering it explicitly sets the real session aside, and its requests never leave the browser.
  if (location.pathname === '/demo') {
    if (!publicDemoEnabled()) throw new LocalizedError('auth.demoDisabled');
    setTokens(undefined);
    sessionStorage.setItem(demoKey, 'true');
    history.replaceState(null, '', '/');
  }
  if (location.pathname === '/login' || location.pathname === '/auth/callback') sessionStorage.removeItem(demoKey);
  if (config.auth.mode === 'cognito' && !isPublicDemo()) {
    if (location.pathname === '/auth/callback') await finishSignIn();
    // A session cookie signs the visitor in silently, on the sign-in page too (a bookmark), which then opens the workspace.
    else if (hasHint() && await refresh() && location.pathname === '/login') history.replaceState(null, '', '/');
  }
  return config;
}
function hasHint() { try { return localStorage.getItem(hintKey) === '1'; } catch { return false; } }

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

export async function signIn() {
  const config = getConfig();
  if (config.auth.mode !== 'cognito') throw new LocalizedError('auth.cognitoRequired');
  sessionStorage.removeItem(demoKey);
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(24)));
  sessionStorage.setItem(pkceKey, JSON.stringify({ verifier, state, createdAt: Date.now() }));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const url = new URL('/oauth2/authorize', config.auth.domain);
  // `lang` shows managed login in the page's language (Italian or English).
  url.search = new URLSearchParams({ response_type: 'code', client_id: config.auth.clientId, redirect_uri: config.auth.redirectUri, scope: 'openid email profile', code_challenge_method: 'S256', code_challenge: challenge, state, lang: getLocale() }).toString();
  location.assign(url.toString());
}

async function finishSignIn() {
  const params = new URLSearchParams(location.search);
  const raw = sessionStorage.getItem(pkceKey);
  sessionStorage.removeItem(pkceKey);
  if (params.has('error')) throw new LocalizedError('auth.signInIncomplete');
  if (!raw) throw new LocalizedError('auth.sessionNotFound');
  let stored: { verifier: string; state: string; createdAt: number };
  try { stored = JSON.parse(raw) as typeof stored; }
  catch { throw new LocalizedError('auth.sessionInvalid'); }
  const code = params.get('code');
  if (!code || typeof stored.verifier !== 'string' || !stored.verifier || !stored.state || params.get('state') !== stored.state || !Number.isFinite(stored.createdAt) || stored.createdAt > Date.now() || Date.now() - stored.createdAt > 600_000) throw new LocalizedError('auth.sessionExpired');
  // Under the lock: a refresh another tab has in flight cannot answer with a cookie deletion after this sign-in.
  const response = await acrossTabs(() => sessionCall('', { code, code_verifier: stored.verifier })).catch(() => undefined);
  if (!response || response.status === 429 || response.status >= 500) throw new LocalizedError('auth.serviceUnavailable');
  if (!response.ok) throw new LocalizedError('auth.tokenFailed');
  failures = 0;
  setTokens(accept(await response.json()));
  history.replaceState(null, '', '/');
}

/** Ends the session at the API (revoking the refresh token), then at managed login. */
export async function signOut() {
  const config = getConfig();
  if (isPublicDemo() || config.auth.mode === 'demo') { exitDemo(); return; }
  epoch += 1;
  endLocally();
  // After any refresh in flight (in any tab), so the cookie it may have rotated is the one revoked and deleted.
  await acrossTabs(() => sessionCall('/logout', undefined, AbortSignal.timeout(3_000))).catch(() => undefined);
  const url = new URL('/logout', config.auth.domain);
  url.search = new URLSearchParams({ client_id: config.auth.clientId, logout_uri: config.auth.logoutUri }).toString();
  location.assign(url.toString());
}

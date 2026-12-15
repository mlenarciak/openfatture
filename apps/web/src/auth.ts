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
/**
 * Set when the server ended the session while the workspace was open, so the sign-in page says so: in this tab's
 * sessionStorage, and as a timestamp in localStorage for the other tabs, which see the signed-in hint disappear.
 */
const endedKey = 'openfatture.session-ended';
/** The onboarding answers typed in this tab (features/onboarding/draft.ts): personal data, so sign-out removes them. */
export const ONBOARDING_DRAFT_KEY = 'openfatture.onboarding';
/** The address a sign-up in this tab is confirming (features/signup/signup-page.tsx): gone once a session starts or ends. */
export const SIGN_UP_PENDING_KEY = 'openfatture.sign-up';
/** Read once at start-up: whether this page load follows a session the server ended. */
let sessionEnded = false;
/** Tokens are refreshed this long before they expire. */
const MARGIN_MS = 60_000;
const FIRST_RETRY_MS = 2_000;
const RETRY_MS = 30_000;
/** A session call never holds the cross-tab lock longer than this (two Cognito calls of 8 s, within API Gateway's 29 s). */
const CALL_TIMEOUT_MS = 20_000;
/** Sign-out waits this long for the lock and for the API, then leaves anyway (the API revokes within 2 s). */
const SIGN_OUT_WAIT_MS = 5_000;

const publicDemoEnabled = () => readFlag(getConfig()?.features, 'publicDemo');
export const isPublicDemo = () => publicDemoEnabled() && sessionStorage.getItem(demoKey) === 'true';
/** Explicit local Vite mode for the real /v1 server. Demo auth is already restricted to loopback in loadConfig. */
export const isLocalPilot = () => import.meta.env.DEV && import.meta.env.MODE === 'pilot' && getConfig().auth.mode === 'demo' && !isPublicDemo();
export const authenticated = () => isPublicDemo() || getConfig().auth.mode === 'demo' || tokens !== undefined;
export const getToken = () => !isPublicDemo() && tokens && tokens.expiresAt > Date.now() ? tokens.access : undefined;
/** Re-renders on sign-in and sign-out, including a session that ended in another tab or on the server. */
export function subscribeAuth(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export const useAuthenticated = () => useSyncExternalStore(subscribeAuth, authenticated);

/** The signed-in user's email, the ID token's `email` claim: onboarding pre-fills the company's contact email with it. */
export function sessionEmail(): string | undefined {
  try {
    const payload = tokens?.id.split('.')[1]?.replaceAll('-', '+').replaceAll('_', '/');
    const claims = payload ? JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(payload), char => char.charCodeAt(0)))) as { email?: unknown } : undefined;
    return typeof claims?.email === 'string' ? claims.email : undefined;
  } catch { return undefined; }
}

/** The access token, refreshed first when it is about to expire (a tab that slept, a laptop that woke up). */
export async function freshToken(): Promise<string | undefined> {
  if (isLocalPilot()) return 'demo';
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
/** The onboarding answers are personal data: they go with the session, in this tab and when another tab ends it. */
function forgetPersonalData() {
  try { sessionStorage.removeItem(ONBOARDING_DRAFT_KEY); } catch { /* storage may be blocked */ }
  try { sessionStorage.removeItem(SIGN_UP_PENDING_KEY); } catch { /* storage may be blocked */ }
}
function endLocally() {
  try { localStorage.removeItem(hintKey); } catch { /* storage may be blocked */ }
  forgetPersonalData();
  setTokens(undefined);
}
const recentlyEnded = () => { try { return Date.now() - Number(localStorage.getItem(endedKey)) < 10_000; } catch { return false; } };
/** The session is over. If the server ended it while the workspace was open, every tab goes to the sign-in page, which says so. */
function sessionOver(serverEnded: boolean) {
  const notice = serverEnded && tokens !== undefined && hasHint();
  if (notice) { try { localStorage.setItem(endedKey, String(Date.now())); } catch { /* storage may be blocked */ } }
  endLocally();
  if (notice) toSignIn();
}
function toSignIn() { sessionStorage.setItem(endedKey, '1'); location.assign('/login'); }
/**
 * What a failed session call means. `session_expired` ends the session with a notice; any other 4xx ends it without
 * one (a configuration error, such as a CSRF refusal); a WAF block, a throttle, a 5xx or no answer is an outage.
 */
async function failure(response: Response): Promise<{ outage: true; retryAfterMs?: number } | { outage: false; expired: boolean }> {
  const code = await response.clone().json().then(body => (body as { code?: unknown } | null)?.code, () => undefined);
  if (response.status >= 500 || response.status === 429 || code === 'request_blocked') {
    const seconds = Number(response.headers.get('Retry-After'));
    return { outage: true, ...(Number.isFinite(seconds) && seconds > 0 ? { retryAfterMs: Math.min(seconds, 300) * 1000 } : {}) };
  }
  return { outage: false, expired: code === 'session_expired' };
}
function accept(body: unknown): Tokens {
  const session = (body ?? {}) as { access_token?: unknown; id_token?: unknown; expires_in?: unknown };
  if (typeof session.access_token !== 'string' || !session.access_token || typeof session.id_token !== 'string' || typeof session.expires_in !== 'number' || !Number.isFinite(session.expires_in) || session.expires_in <= 60) throw new LocalizedError('auth.tokenInvalid');
  try { localStorage.setItem(hintKey, '1'); } catch { /* without storage, a reload asks to sign in again */ }
  try { sessionStorage.removeItem(SIGN_UP_PENDING_KEY); } catch { /* storage may be blocked */ }
  return { access: session.access_token, id: session.id_token, expiresAt: Date.now() + session.expires_in * 1000 };
}

/** A call to the token handler: credentials included, the CSRF header, the pinned version and the page's language. */
function sessionCall(path: '' | '/refresh' | '/logout', body?: object): Promise<Response> {
  const base = (getConfig().apiV1BaseUrl ?? '/v1').replace(/\/+$/, '');
  // Sign-out is sent even if the tab closes right after (keepalive), and waits less.
  const logout = path === '/logout';
  return fetch(`${base}/session${path}`, {
    method: 'POST', credentials: 'include', keepalive: logout, signal: AbortSignal.timeout(logout ? SIGN_OUT_WAIT_MS : CALL_TIMEOUT_MS),
    headers: { 'OpenFatture-CSRF': '1', 'OpenFatture-Version': API_VERSION, 'Accept-Language': getLocale(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

/** Serialises the session calls across this origin's tabs: each one rotates (or deletes) the cookie the next one sends. */
async function acrossTabs<T>(task: () => Promise<T>, waitMs?: number): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) return task();
  if (waitMs === undefined) return navigator.locks.request('openfatture.session', task);
  // A bounded wait: past it the task runs anyway (sign-out must not hang behind a stalled call in another tab).
  let started = false;
  try { return await navigator.locks.request('openfatture.session', { signal: AbortSignal.timeout(waitMs) }, () => { started = true; return task(); }); }
  catch (error) { if (started) throw error; return task(); }
}

/**
 * New tokens from the session cookie. True when signed in afterwards. A 401 means there is no session: if it ended
 * while the workspace was open, the sign-in page says so. An outage keeps the current tokens and tries again, first
 * within Cognito's rotation grace (a lost answer may have rotated the cookie's token), then every 30 seconds.
 */
export function refresh(): Promise<boolean> {
  const started = epoch;
  pending ??= acrossTabs(async () => {
    if (started !== epoch) return false;
    let retryAfterMs = 0;
    try {
      const response = await sessionCall('/refresh');
      if (started !== epoch) return false;
      if (response.ok) { failures = 0; setTokens(accept(await response.json())); return true; }
      const result = await failure(response);
      if (started !== epoch) return false;
      if (!result.outage) { sessionOver(result.expired); return false; }
      retryAfterMs = result.retryAfterMs ?? 0;
    } catch { if (started !== epoch) return false; /* offline or timed out: as an outage */ }
    failures += 1;
    if (tokens || hasHint()) setTokens(tokens, Math.max(failures === 1 ? FIRST_RETRY_MS : RETRY_MS, retryAfterMs));
    return false;
  }).finally(() => { pending = undefined; });
  return pending;
}

/** Whether this page load follows a session the server ended while the workspace was open (the sign-in page says so). */
export const sessionEndedNotice = () => sessionEnded;

// Another tab signed in or out, or saw the server end the session: follow it.
if (typeof window !== 'undefined') window.addEventListener('storage', event => {
  if (event.key !== hintKey || getConfig()?.auth.mode !== 'cognito') return;
  if (event.newValue === null) {
    const open = tokens !== undefined;
    epoch += 1;
    forgetPersonalData();
    setTokens(undefined);
    if (open && recentlyEnded()) toSignIn();
  } else if (!tokens && !isPublicDemo()) void refresh();
});

export function startDemo() {
  if (!publicDemoEnabled()) throw new LocalizedError('auth.demoDisabled');
  setTokens(undefined);
  sessionStorage.setItem(demoKey, 'true');
  location.assign('/demo');
}

export function exitDemo() {
  if (isLocalPilot()) forgetPersonalData();
  sessionStorage.removeItem(demoKey);
  setTokens(undefined);
  location.assign('/');
}

export async function loadConfig() {
  const response = await fetch('/config.json', { cache: 'no-store' }).catch(() => undefined);
  if (!response?.ok) throw new LocalizedError('auth.configUnavailable');
  const config = await response.json().catch(() => undefined) as RuntimeConfig | undefined;
  if (!config || !['demo', 'cognito'].includes(config.auth?.mode) || typeof config.apiBaseUrl !== 'string') throw new LocalizedError('auth.configInvalid');
  setConfig(config);
  if (config.auth.mode === 'demo' && !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
    throw new LocalizedError('auth.demoLocalhostOnly');
  }
  // Access tokens of earlier builds were kept in sessionStorage; tokens now live in memory only.
  sessionStorage.removeItem('openfatture.session');
  sessionEnded = sessionStorage.getItem(endedKey) === '1';
  sessionStorage.removeItem(endedKey);
  // The public browser sandbox never changes the API's Cognito authentication mode.
  // Entering it explicitly sets the real session aside, and its requests never leave the browser.
  if (location.pathname === '/demo') {
    if (!publicDemoEnabled()) throw new LocalizedError('auth.demoDisabled');
    setTokens(undefined);
    sessionStorage.setItem(demoKey, 'true');
    history.replaceState(null, '', '/');
  }
  if (['/login', '/signup', '/auth/callback'].includes(location.pathname)) sessionStorage.removeItem(demoKey);
  if (import.meta.env.DEV && import.meta.env.MODE === 'pilot' && !isPublicDemo()) {
    const health = await fetch('/health', { cache: 'no-store', redirect: 'error' })
      .then(reply => reply.ok && reply.json()).catch(() => undefined);
    if (health?.localPilot !== true || health.service !== 'openfatture-api' || config.auth.mode !== 'demo'
      || config.apiBaseUrl !== '' || (config.apiV1BaseUrl ?? '/v1') !== '/v1') throw new LocalizedError('auth.pilotUnavailable');
  }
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
  if (!response || (!response.ok && (await failure(response)).outage)) throw new LocalizedError('auth.serviceUnavailable');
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
  try { localStorage.removeItem(endedKey); } catch { /* storage may be blocked */ }
  endLocally();
  // After any refresh in flight (in any tab), so the cookie it may have rotated is the one revoked and deleted; but
  // never more than a few seconds behind a stalled one.
  await acrossTabs(() => sessionCall('/logout'), SIGN_OUT_WAIT_MS).catch(() => undefined);
  const url = new URL('/logout', config.auth.domain);
  url.search = new URLSearchParams({ client_id: config.auth.clientId, logout_uri: config.auth.logoutUri }).toString();
  location.assign(url.toString());
}

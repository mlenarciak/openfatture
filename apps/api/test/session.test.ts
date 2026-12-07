import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { MemoryStore } from '../src/store.js';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';
import { sessionOptions, type SessionOptions } from '../src/v1/session.js';
import { cookieKey, open, readSessionCookie, seal, SESSION_COOKIE, SESSION_LIFETIME_SECONDS } from '../src/v1/session-cookie.js';

const ORIGIN = 'https://openfatture.example.com';
const CLIENT = 'webclientv2example0000001';
const KEY = cookieKey('a-synthetic-session-cookie-secret-for-tests-only-0123456789');
const VERIFIER = 'v'.repeat(43);
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

/**
 * A fake managed-login domain: one code, and refresh tokens that rotate as WebClientV2's do: the previous one stays
 * valid for a 10-second grace period, then dies. Revocation ends one token.
 */
function fakeCognito(now: () => Date) {
  const calls: { path: string; form: Record<string, string> }[] = [];
  const live = new Map<string, { rotatedAt?: number }>();
  let serial = 0, mode: 'ok' | 'down' | 'hang' | 'error' | 'waf' | 'throttled' | 'misconfigured' = 'ok';
  const issue = () => { const token = `rt-${++serial}`; live.set(token, {}); return token; };
  const tokens = (refresh: string) => ({ access_token: `access-${serial}`, id_token: `id-${serial}`, refresh_token: refresh, token_type: 'Bearer', expires_in: 900 });
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const fetch = (async (input: URL, init: RequestInit) => {
    const path = new URL(input).pathname, form = Object.fromEntries(new URLSearchParams(String(init.body)));
    calls.push({ path, form });
    if (mode === 'down') throw new TypeError('fetch failed');
    if (mode === 'hang') return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)));
    if (mode === 'error') return answer(500, { error: 'internal' });
    if (mode === 'waf') return answer(403, { message: 'Forbidden' });
    if (mode === 'throttled') return answer(429, { error: 'too_many_requests' });
    if (mode === 'misconfigured') return answer(400, { error: 'invalid_client' });
    if (form.client_id !== CLIENT) return answer(400, { error: 'invalid_client' });
    if (path === '/oauth2/revoke') { live.delete(form.token!); return new Response(null, { status: 200 }); }
    if (form.grant_type === 'authorization_code') {
      return form.code === 'good-code' && form.code_verifier === VERIFIER && form.redirect_uri === `${ORIGIN}/auth/callback` ? answer(200, tokens(issue())) : answer(400, { error: 'invalid_grant' });
    }
    const presented = live.get(form.refresh_token!);
    if (!presented || (presented.rotatedAt !== undefined && now().getTime() - presented.rotatedAt > 10_000)) return answer(400, { error: 'invalid_grant' });
    presented.rotatedAt ??= now().getTime();
    return answer(200, tokens(issue()));
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls, setMode: (next: typeof mode) => { mode = next; } };
}

function setup(now = () => new Date()) {
  const cognito = fakeCognito(now);
  const session: SessionOptions = { domain: 'https://login.example.invalid', clientId: CLIENT, redirectUri: `${ORIGIN}/auth/callback`, origin: ORIGIN, key: async () => KEY, fetch: cognito.fetch, now };
  const app = buildApp({ store: new MemoryStore(), env: { AUTH_MODE: 'demo', CORS_ORIGINS: `${ORIGIN},https://d111111abcdef8.cloudfront.net` }, verifySession: async () => ({ subject: 's' }), session });
  apps.push(app);
  return { app, cognito };
}
const browser = { origin: ORIGIN, 'openfatture-csrf': '1' };
const cookieOf = (response: { headers: Record<string, unknown> }) => {
  const header = String(response.headers['set-cookie'] ?? '');
  return { header, value: /^__Host-of_rt=([^;]*)/.exec(header)?.[1] };
};
async function signIn(app: FastifyInstance) {
  const response = await app.inject({ method: 'POST', url: '/v1/session', headers: browser, payload: { code: 'good-code', code_verifier: VERIFIER } });
  expect(response.statusCode).toBe(200);
  return cookieOf(response).value!;
}
const refresh = (app: FastifyInstance, cookie?: string, headers: Record<string, string> = browser) => app.inject({ method: 'POST', url: '/v1/session/refresh', headers: { ...headers, ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}) } });
const expectCode = (response: { statusCode: number; json: () => { code: string } }, code: keyof typeof PROBLEM_CATALOG) => {
  expect(response.json().code).toBe(code);
  expect(response.statusCode).toBe(PROBLEM_CATALOG[code].status);
};

describe('POST /v1/session: the code exchange', () => {
  it('redeems the code with PKCE, answers the tokens and sets the encrypted __Host- cookie (HttpOnly, Secure, SameSite=Strict)', async () => {
    const { app, cognito } = setup();
    const response = await app.inject({ method: 'POST', url: '/v1/session', headers: browser, payload: { code: 'good-code', code_verifier: VERIFIER } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ object: 'session', access_token: 'access-1', id_token: 'id-1', token_type: 'Bearer', expires_in: 900 });
    expect(cognito.calls).toEqual([{ path: '/oauth2/token', form: { client_id: CLIENT, grant_type: 'authorization_code', code: 'good-code', code_verifier: VERIFIER, redirect_uri: `${ORIGIN}/auth/callback` } }]);
    const { header, value } = cookieOf(response);
    const attributes = header.split(';').slice(1).map(part => part.trim());
    expect(attributes.sort()).toEqual(['HttpOnly', `Max-Age=${SESSION_LIFETIME_SECONDS}`, 'Path=/', 'SameSite=Strict', 'Secure']);
    expect(header).not.toMatch(/domain=/i);
    expect(value).not.toContain('rt-1');
    expect(open(value!, KEY, CLIENT)).toMatchObject({ rt: 'rt-1' });
    expect(response.json()).not.toHaveProperty('refresh_token');
    expect(response.headers).toMatchObject({ 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true', 'cache-control': 'no-store' });
  });
  it('reads the cookie key before redeeming the code: an unreadable key spends no code', async () => {
    const { cognito } = setup();
    const app = buildApp({ store: new MemoryStore(), env: { AUTH_MODE: 'demo', CORS_ORIGINS: ORIGIN }, verifySession: async () => ({ subject: 's' }), session: { domain: 'https://login.example.invalid', clientId: CLIENT, redirectUri: `${ORIGIN}/auth/callback`, origin: ORIGIN, key: async () => { throw new Error('AccessDenied'); }, fetch: cognito.fetch } });
    apps.push(app);
    expectCode(await app.inject({ method: 'POST', url: '/v1/session', headers: browser, payload: { code: 'good-code', code_verifier: VERIFIER } }), 'internal_error');
    expect(cognito.calls).toEqual([]);
  });
  it('refuses a bad code or verifier (400 sign_in_code_invalid) and malformed bodies (422) without setting a cookie', async () => {
    const { app, cognito } = setup();
    const bad = await app.inject({ method: 'POST', url: '/v1/session', headers: browser, payload: { code: 'used-code', code_verifier: VERIFIER } });
    expectCode(bad, 'sign_in_code_invalid');
    expect(bad.headers['set-cookie']).toBeUndefined();
    for (const payload of [{ code: 'good-code' }, { code: 'good-code', code_verifier: 'short' }, { code: 'good-code', code_verifier: VERIFIER, redirect_uri: 'https://evil.example' }]) {
      expectCode(await app.inject({ method: 'POST', url: '/v1/session', headers: browser, payload }), 'validation_failed');
    }
    expect(cognito.calls).toHaveLength(1);
  });
});

describe('POST /v1/session/refresh', () => {
  it('rotates the refresh token: new tokens, a new cookie, the same 30-day window', async () => {
    let clock = new Date('2026-12-07T10:00:00Z');
    const { app, cognito } = setup(() => clock);
    const first = await signIn(app);
    clock = new Date('2026-12-07T12:00:00Z'); // a two-hour idle
    const response = await refresh(app, first);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ object: 'session', access_token: 'access-2', expires_in: 900 });
    expect(cognito.calls.at(-1)).toEqual({ path: '/oauth2/token', form: { client_id: CLIENT, grant_type: 'refresh_token', refresh_token: 'rt-1' } });
    const { header, value } = cookieOf(response);
    expect(open(value!, KEY, CLIENT)).toEqual({ rt: 'rt-2', iat: Date.parse('2026-12-07T10:00:00Z') / 1000 });
    expect(header).toContain(`Max-Age=${SESSION_LIFETIME_SECONDS - 7200};`);
    clock = new Date(Date.parse('2026-12-07T10:00:00Z') + SESSION_LIFETIME_SECONDS * 1000);
    const late = await refresh(app, value);
    expectCode(late, 'session_expired');
    expect(cognito.calls).toHaveLength(2);
  });
  it('without the CSRF header, from another origin or without Origin: 403 before any Cognito call', async () => {
    const { app, cognito } = setup();
    const cookie = await signIn(app);
    for (const headers of [{ origin: ORIGIN }, { origin: ORIGIN, 'openfatture-csrf': '0' }, { origin: 'https://evil.example', 'openfatture-csrf': '1' }, { 'openfatture-csrf': '1' }, { origin: 'https://d111111abcdef8.cloudfront.net', 'openfatture-csrf': '1' }] as Record<string, string>[]) {
      const response = await refresh(app, cookie, headers);
      expectCode(response, 'csrf_check_failed');
      expect(response.headers['set-cookie']).toBeUndefined();
    }
    for (const url of ['/v1/session', '/v1/session/logout']) expectCode(await app.inject({ method: 'POST', url, headers: { origin: 'https://evil.example', 'openfatture-csrf': '1', cookie: `${SESSION_COOKIE}=${cookie}` }, payload: { code: 'good-code', code_verifier: VERIFIER } }), 'csrf_check_failed');
    expect(cognito.calls).toHaveLength(1);
  });
  it('a rotated-out token replayed after the 10-second grace (a copied cookie) gets 401, is revoked at Cognito, and the cookie is deleted', async () => {
    let clock = new Date('2026-12-07T10:00:00Z');
    const { app, cognito } = setup(() => clock);
    const first = await signIn(app);
    expect((await refresh(app, first)).statusCode).toBe(200);
    // Within the grace period (a second tab, a lost response) the old token still works, as at Cognito.
    expect((await refresh(app, first)).statusCode).toBe(200);
    clock = new Date('2026-12-07T10:00:11Z');
    const replay = await refresh(app, first);
    expectCode(replay, 'session_expired');
    expect(cookieOf(replay).header).toMatch(/^__Host-of_rt=; Max-Age=0; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
    expect(cognito.calls.at(-1)).toEqual({ path: '/oauth2/revoke', form: { client_id: CLIENT, token: 'rt-1' } });
  });
  it('no cookie, a tampered one, or one sealed for another client: 401 without calling Cognito', async () => {
    const { app, cognito } = setup();
    const cookie = await signIn(app);
    const tampered = `${cookie.slice(0, -2)}${cookie.endsWith('A') ? 'B' : 'A'}`;
    for (const value of [undefined, tampered, seal({ rt: 'rt-1', iat: Math.floor(Date.now() / 1000) }, KEY, 'otherclient'), 'garbage']) expectCode(await refresh(app, value), 'session_expired');
    expect(cognito.calls).toHaveLength(1);
  });
  it('keeps the cookie when Cognito is down (503, retryable) and reports a misconfiguration as 500', async () => {
    const { app, cognito } = setup();
    const cookie = await signIn(app);
    cognito.setMode('down');
    const down = await refresh(app, cookie);
    expectCode(down, 'service_unavailable');
    expect([down.headers['retry-after'], down.headers['set-cookie']]).toEqual(['5', undefined]);
    for (const mode of ['error', 'waf', 'throttled'] as const) {
      cognito.setMode(mode);
      const response = await refresh(app, cookie);
      expectCode(response, 'service_unavailable');
      expect(response.headers['set-cookie']).toBeUndefined();
    }
    cognito.setMode('misconfigured');
    expect((await refresh(app, cookie)).headers['set-cookie']).toBeUndefined();
    expectCode(await refresh(app, cookie), 'internal_error');
    cognito.setMode('ok');
    expect((await refresh(app, cookie)).statusCode).toBe(200);
  });
});

describe('POST /v1/session/logout', () => {
  it('revokes the refresh token and deletes the cookie; a later refresh is 401', async () => {
    const { app, cognito } = setup();
    const cookie = await signIn(app);
    const response = await app.inject({ method: 'POST', url: '/v1/session/logout', headers: { ...browser, cookie: `${SESSION_COOKIE}=${cookie}` } });
    expect(response.statusCode).toBe(204);
    expect(cookieOf(response).header).toMatch(/^__Host-of_rt=; Max-Age=0;/);
    expect(cognito.calls.at(-1)).toEqual({ path: '/oauth2/revoke', form: { client_id: CLIENT, token: 'rt-1' } });
    expectCode(await refresh(app, cookie), 'session_expired');
    const again = await app.inject({ method: 'POST', url: '/v1/session/logout', headers: browser });
    expect([again.statusCode, cookieOf(again).value]).toEqual([204, '']);
  });
  it('signs out (204, cookie deleted) also when Cognito cannot revoke, waiting 2 s at most', async () => {
    const { app, cognito } = setup();
    const cookie = await signIn(app);
    for (const mode of ['down', 'hang'] as const) {
      cognito.setMode(mode);
      const started = Date.now();
      const response = await app.inject({ method: 'POST', url: '/v1/session/logout', headers: { ...browser, cookie: `${SESSION_COOKIE}=${cookie}` } });
      expect(Date.now() - started).toBeLessThan(4_000);
      expect(response.statusCode).toBe(204);
      expect(cookieOf(response).header).toMatch(/^__Host-of_rt=; Max-Age=0;/);
    }
  });
});

describe('CORS: credentials on /v1/session* only, for the web origin only', () => {
  const preflight = (app: FastifyInstance, url: string, origin: string) => app.inject({ method: 'OPTIONS', url, headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'openfatture-csrf,openfatture-version' } });
  it('answers the web origin with credentials and the CSRF header, and nobody else', async () => {
    const { app } = setup();
    const own = await preflight(app, '/v1/session/refresh', ORIGIN);
    expect(own.headers).toMatchObject({ 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true', 'access-control-allow-methods': 'POST' });
    expect(String(own.headers['access-control-allow-headers'])).toContain('OpenFatture-CSRF');
    for (const origin of ['https://evil.example', 'https://d111111abcdef8.cloudfront.net']) expect((await preflight(app, '/v1/session/refresh', origin)).headers['access-control-allow-origin']).toBeUndefined();
    const me = await preflight(app, '/v1/me', ORIGIN);
    expect(me.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(me.headers['access-control-allow-credentials']).toBeUndefined();
    expect((await preflight(app, '/v1/%73ession/refresh', ORIGIN)).headers['access-control-allow-credentials']).toBe('true');
  });
  it('without a token handler the routes do not exist', async () => {
    const app = buildApp({ store: new MemoryStore(), env: { AUTH_MODE: 'demo', CORS_ORIGINS: ORIGIN }, verifySession: async () => ({ subject: 's' }) });
    apps.push(app);
    expectCode(await refresh(app, 'x'), 'route_not_found');
    expect((await preflight(app, '/v1/session/refresh', ORIGIN)).headers['access-control-allow-credentials']).toBeUndefined();
  });
});

describe('the token handler configuration and cookie', () => {
  const env = { COGNITO_OAUTH_DOMAIN: 'https://openfatture.auth.eu-south-1.amazoncognito.com', COGNITO_OAUTH_CLIENT_ID: CLIENT, SESSION_REDIRECT_URI: `${ORIGIN}/auth/callback`, SESSION_ORIGIN: ORIGIN, SESSION_COOKIE_KEY_ARN: 'arn:aws:secretsmanager:eu-south-1:111111111111:secret:openfatture/prod/session-cookie-key-AbCdEf' };
  it('reads a complete environment, and none at all as no token handler', () => {
    expect(sessionOptions({})).toBeUndefined();
    expect(sessionOptions({ AUTH_MODE: 'cognito', COGNITO_V2_CLIENT_ID: CLIENT, ...env })).toMatchObject({ domain: env.COGNITO_OAUTH_DOMAIN, clientId: CLIENT, redirectUri: env.SESSION_REDIRECT_URI, origin: ORIGIN });
    expect(sessionOptions({ AUTH_MODE: 'demo', ...env, SESSION_COOKIE_KEY_ARN: undefined, SESSION_COOKIE_KEY: 'x'.repeat(32), COGNITO_OAUTH_DOMAIN: 'http://127.0.0.1:3195' })).toMatchObject({ domain: 'http://127.0.0.1:3195' });
  });
  it('refuses partial, insecure or mismatched settings', () => {
    const hosted = { NODE_ENV: 'production', AUTH_MODE: 'cognito', COGNITO_V2_CLIENT_ID: CLIENT };
    expect(() => sessionOptions({ ...hosted, ...env, SESSION_ORIGIN: undefined })).toThrow(/SESSION_ORIGIN missing/);
    expect(() => sessionOptions({ ...hosted, ...env, COGNITO_OAUTH_DOMAIN: 'http://127.0.0.1:3195' })).toThrow(/https/);
    expect(() => sessionOptions({ ...hosted, ...env, COGNITO_OAUTH_DOMAIN: 'https://login.example.invalid/oauth2' })).toThrow(/bare/);
    expect(() => sessionOptions({ ...hosted, ...env, SESSION_ORIGIN: `${ORIGIN}/` })).toThrow(/origin/);
    expect(() => sessionOptions({ ...hosted, ...env, COGNITO_V2_CLIENT_ID: 'another' })).toThrow(/app client the API verifies/);
    expect(() => sessionOptions({ ...hosted, ...env, SESSION_COOKIE_KEY_ARN: undefined, SESSION_COOKIE_KEY: 'x'.repeat(32) })).toThrow(/local development only/);
    expect(() => sessionOptions({ AUTH_MODE: 'demo', ...env, SESSION_COOKIE_KEY_ARN: undefined, SESSION_COOKIE_KEY: 'short' })).toThrow(/32 characters/);
  });
  it('seals with a fresh IV, opens only with the same key and client, and parses the Cookie header', () => {
    const payload = { rt: 'refresh', iat: 1_765_000_000 };
    const one = seal(payload, KEY, CLIENT), two = seal(payload, KEY, CLIENT);
    expect(one).not.toBe(two);
    expect(open(one, KEY, CLIENT)).toEqual(payload);
    expect(open(one, cookieKey('another-synthetic-secret-of-at-least-32-chars'), CLIENT)).toBeUndefined();
    expect(open(one, KEY, 'other')).toBeUndefined();
    expect(open(`${one}.x`, KEY, CLIENT)).toBeUndefined();
    expect(readSessionCookie(`a=1; ${SESSION_COOKIE}=${one}; b=2`)).toBe(one);
    expect(readSessionCookie('of_rt=1; __Host-of_rt_x=2')).toBeUndefined();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { IT_RULE_PACKS } from '@openfatture/domain';
import { sandboxReference, sandboxMeaning, parseTestScenario } from '@openfatture/providers/sandbox';
import { buildApp, loggedUrl, type AppOptions } from '../src/app.js';
import { DynamoStore, MemoryStore } from '../src/store.js';
import { apiKeyChecksum, generateApiKey, parseApiKey } from '../src/v1/api-key-format.js';
import { negotiateLocale, ulid } from '../src/v1/context.js';
import { PROBLEM_CATALOG, PROBLEM_TYPE_BASE } from '../src/v1/errors/catalog.js';
import { problemSchema } from '../src/v1/errors/problem.js';

const apps: FastifyInstance[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(apps.splice(0).map(app => app.close())); });
const ORIGIN = 'https://openfatture.example.com';
const SUBJECT = '3f6c2a9e-0b1d-4c55-9a7e-2d8f1e4b6c0a';
/** A fake current-pool verifier: one synthetic token is valid. */
const verifySession = vi.fn(async (token: string) => { if (token !== 'valid.session.token') throw new Error('invalid'); return { subject: SUBJECT }; });
function v1(options: Partial<AppOptions> = {}) {
  const app = buildApp({ store: new MemoryStore(), env: { AUTH_MODE: 'demo', CORS_ORIGINS: ORIGIN }, verifySession, ...options });
  apps.push(app);
  return app;
}
const REQUEST_ID = /^req_[0-9A-HJKMNP-TV-Z]{26}$/;
function expectProblem(response: { statusCode: number; headers: Record<string, unknown>; json: () => any }, code: keyof typeof PROBLEM_CATALOG) {
  const body = response.json();
  expect(response.statusCode).toBe(PROBLEM_CATALOG[code].status);
  expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
  expect(problemSchema.safeParse(body).success).toBe(true);
  expect(body).toMatchObject({ type: `${PROBLEM_TYPE_BASE}${code}`, code, status: PROBLEM_CATALOG[code].status, retryable: PROBLEM_CATALOG[code].retryable });
  expect(body.request_id).toMatch(REQUEST_ID);
  expect(response.headers['request-id']).toBe(body.request_id);
  return body;
}

describe('/v1 problems, request IDs, languages and versions', () => {
  it('answers GET /v1/me without a token with a 401 problem in English by default, and in Italian on request', async () => {
    const api = v1();
    const en = expectProblem(await api.inject('/v1/me'), 'authentication_required');
    expect(en).toMatchObject({ title: 'Authentication required', instance: '/v1/me' });
    const response = await api.inject({ url: '/v1/me', headers: { 'accept-language': 'it-IT,it;q=0.9,en;q=0.8' } });
    const it = expectProblem(response, 'authentication_required');
    expect(it.title).toBe('Autenticazione richiesta');
    expect(it.detail).toBe(PROBLEM_CATALOG.authentication_required.detail.it);
    expect(response.headers['content-language']).toBe('it');
    expect(response.headers['www-authenticate']).toBe('Bearer realm="openfatture"');
    expect(it.request_id).not.toBe(en.request_id);
  });
  it('returns 200 for a current-pool session and echoes OpenFatture-Version', async () => {
    const response = await v1().inject({ url: '/v1/me', headers: { authorization: 'Bearer valid.session.token', 'accept-language': 'it' } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ object: 'me', credential: { type: 'session' }, user: { subject: SUBJECT }, locale: 'it', memberships: { accounts: [], companies: [] } });
    expect(response.headers['request-id']).toMatch(REQUEST_ID);
    expect(response.headers['openfatture-version']).toBe('2026-12-01');
    expect(response.headers['cache-control']).toBe('no-store');
  });
  it('refuses an expired or foreign token and an unknown version', async () => {
    const api = v1();
    expectProblem(await api.inject({ url: '/v1/me', headers: { authorization: 'Bearer forged.jwt.value' } }), 'invalid_token');
    expectProblem(await api.inject({ url: '/v1/me', headers: { authorization: 'Token abc' } }), 'authentication_required');
    const version = await api.inject({ url: '/v1/me', headers: { authorization: 'Bearer valid.session.token', 'openfatture-version': '2027-01-01' } });
    expect(expectProblem(version, 'unsupported_version').detail).toContain('2026-12-01');
    expect(version.headers['openfatture-version']).toBe('2026-12-01');
    expect((await api.inject({ url: '/v1/me', headers: { authorization: 'Bearer valid.session.token', 'openfatture-version': '2026-12-01' } })).statusCode).toBe(200);
  });
  it('answers unknown /v1 routes with a problem+json 404, with or without credentials', async () => {
    const api = v1();
    expect(expectProblem(await api.inject('/v1/nothing-here'), 'route_not_found').instance).toBe('/v1/nothing-here');
    expectProblem(await api.inject({ method: 'DELETE', url: '/v1/me', headers: { authorization: 'Bearer valid.session.token' } }), 'route_not_found');
    expect(expectProblem(await api.inject({ url: '/v1', headers: { 'accept-language': 'it' } }), 'route_not_found').title).toBe('Percorso non trovato');
  });
  it('answers the in-process rate limiter (a root hook) with a 429 problem that still carries the /v1 headers', async () => {
    const api = v1();
    for (let i = 0; i < 120; i++) expect((await api.inject('/v1/meta/rules')).statusCode).toBe(200);
    const limited = await api.inject({ url: '/v1/meta/rules', headers: { 'accept-language': 'it' } });
    expect(expectProblem(limited, 'rate_limited').title).toBe('Troppe richieste');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited.headers['openfatture-version']).toBe('2026-12-01');
    expect(Object.keys(limited.headers).filter(name => name.startsWith('x-ratelimit-')), 'no per-container counts on /v1').toEqual([]);
  });
  it('keeps the per-container x-ratelimit-* headers off /v1 responses', async () => {
    const response = await v1().inject('/v1/meta/codes/natura');
    expect(response.statusCode).toBe(200);
    expect(Object.keys(response.headers).filter(name => name.startsWith('x-ratelimit-'))).toEqual([]);
  });
  it('gives /v1 req_ request IDs and keeps the legacy UUID X-Request-Id', async () => {
    const api = v1();
    expect((await api.inject('/v1/meta/rules')).headers['request-id']).toMatch(REQUEST_ID);
    const legacy = await api.inject('/api/companies');
    expect(legacy.headers['x-request-id']).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(legacy.headers['request-id']).toBeUndefined();
  });
  it('treats a percent-encoded /v1 prefix as /v1, as the router does: no legacy hook, no membership read', async () => {
    const store = new MemoryStore();
    const memberships = vi.spyOn(store, 'memberships');
    const api = v1({ store });
    expect((await api.inject('/%76%31/meta/rules')).statusCode).toBe(200);
    expectProblem(await api.inject('/%76%31/me'), 'authentication_required');
    const me = await api.inject({ url: '/%76%31/me', headers: { authorization: 'Bearer valid.session.token' } });
    expect(me.statusCode).toBe(200);
    expect(me.headers['request-id']).toMatch(REQUEST_ID);
    expectProblem(await api.inject('/v%31/nothing'), 'route_not_found');
    expect(memberships).not.toHaveBeenCalled();
  });
  it('never leaks the message of an unexpected error', async () => {
    const api = v1({ resolveApiKey: async () => { throw new Error('secret internals'); } });
    const response = await api.inject({ url: '/v1/me', headers: { authorization: `Bearer ${generateApiKey('test')}` } });
    expect(expectProblem(response, 'internal_error').detail).not.toContain('secret');
    expect(response.body).not.toContain('secret internals');
  });
});

describe('/v1 API key shape pre-check', () => {
  it('rejects a malformed of_live_ key with 401 and zero DynamoDB calls', async () => {
    const send = vi.spyOn(DynamoDBDocumentClient.prototype, 'send').mockRejectedValue(new Error('no DynamoDB in unit tests'));
    const resolveApiKey = vi.fn(async () => undefined);
    const store = new DynamoStore('openfatture-unit-test');
    const memberships = vi.spyOn(store, 'memberships');
    const api = v1({ store, resolveApiKey });
    const good = generateApiKey('live');
    const typo = `${good.slice(0, 20)}${good[20] === 'a' ? 'b' : 'a'}${good.slice(21)}`;
    for (const key of [typo, 'of_live_short', `${good}x`, good.replace('of_live_', 'of_prod_'), good.replace('of_live_', 'of_test_')]) {
      expectProblem(await api.inject({ url: '/v1/me', headers: { authorization: `Bearer ${key}` } }), 'api_key_malformed');
    }
    const basic = Buffer.from(`${typo}:`).toString('base64');
    expectProblem(await api.inject({ url: '/v1/me', headers: { authorization: `Basic ${basic}` } }), 'api_key_malformed');
    expect(send).not.toHaveBeenCalled();
    expect(memberships).not.toHaveBeenCalled();
    expect(resolveApiKey).not.toHaveBeenCalled();
    expect(verifySession).not.toHaveBeenCalledWith(expect.stringMatching(/^of_/));
  });
  it('looks up only a well-formed key (Bearer or Basic) and refuses it while no key is issued', async () => {
    const resolveApiKey = vi.fn(async () => undefined);
    const api = v1({ resolveApiKey });
    const key = generateApiKey('test');
    expectProblem(await api.inject({ url: '/v1/me', headers: { authorization: `Bearer ${key}` } }), 'api_key_invalid');
    expectProblem(await api.inject({ url: '/v1/me', headers: { authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}` } }), 'api_key_invalid');
    expect(resolveApiKey).toHaveBeenCalledTimes(2);
    expect(resolveApiKey).toHaveBeenCalledWith({ mode: 'test', secret: key });
    expectProblem(await v1().inject({ url: '/v1/me', headers: { authorization: `Bearer ${key}` } }), 'api_key_invalid');
  });
  it('accepts a key the resolver knows', async () => {
    const api = v1({ resolveApiKey: async key => ({ type: 'api_key', mode: key.mode, keyId: 'key_01JF9B6Z3V8Q4W2N7R5T0YXKCB', account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA', scopes: null, agent: false }) });
    const response = await api.inject({ url: '/v1/me', headers: { authorization: `Bearer ${generateApiKey('live')}` } });
    expect(response.json()).toEqual({ object: 'me', credential: { type: 'api_key', livemode: true, account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA', company: null, id: 'key_01JF9B6Z3V8Q4W2N7R5T0YXKCB', scopes: null, kind: 'operational', agent: false, expires_at: null }, user: null, locale: 'en', memberships: null });
  });
  it('refuses a key in the URL before reading any credential, on every /v1 path', async () => {
    const resolveApiKey = vi.fn(async () => undefined);
    const key = generateApiKey('live');
    const api = v1({ resolveApiKey });
    const queries = [`?api_key=${key}`, `?x=1&token=${encodeURIComponent(key)}`, `?${key}`, '?q=x,of_live_abc', '?q=of%255Flive%255Fabc', '?key=OF_TEST_abc'];
    for (const path of ['/v1/me', '/v1/meta/rules', '/v1/meta/codes/natura', '/v1/nothing-here']) {
      for (const query of queries) expectProblem(await api.inject({ url: `${path}${query}`, headers: { authorization: 'Bearer valid.session.token' } }), 'api_key_in_query');
    }
    expectProblem(await api.inject(`/v1/keys/${key}`), 'api_key_in_query');
    expect(resolveApiKey).not.toHaveBeenCalled();
    expect(verifySession).not.toHaveBeenCalled();
    // Not keys: an ID that merely contains the letters, and a query without a key.
    expect((await api.inject('/v1/meta/rules?q=proof_test_')).statusCode).toBe(200);
    expectProblem(await api.inject('/v1/prof_test_x'), 'route_not_found');
  });
  it('refuses a malformed key on public and unknown /v1 paths too, still without a lookup', async () => {
    const resolveApiKey = vi.fn(async () => undefined);
    const api = v1({ resolveApiKey });
    for (const url of ['/v1/meta/rules', '/v1/meta/codes/natura', '/v1/nothing-here']) {
      expectProblem(await api.inject({ url, headers: { authorization: 'Bearer of_live_bad' } }), 'api_key_malformed');
    }
    expect(resolveApiKey).not.toHaveBeenCalled();
    // A public route ignores a well-formed credential: it is not looked up.
    expect((await api.inject({ url: '/v1/meta/rules', headers: { authorization: `Bearer ${generateApiKey('test')}` } })).statusCode).toBe(200);
    expect(resolveApiKey).not.toHaveBeenCalled();
  });
  it('masks keys and drops the query string in the logged request URL', () => {
    expect(loggedUrl('/v1/me?api_key=of_live_abc&search=Rossi')).toBe('/v1/me');
    expect(loggedUrl('/v1/keys/of_test_0123456789abcdefghijABCDEFGHIJ2vRT99')).toBe('/v1/keys/of_***');
    expect(loggedUrl('/v1/keys/of%5Flive%5Fabc')).toBe('/v1/keys/of_***');
  });
  it('formats keys with a CRC-32 checksum that catches typos offline', () => {
    const picks = Array.from({ length: 32 }, (_, i) => (i * 7) % 62);
    const key = generateApiKey('test', () => picks.shift()!);
    expect(key).toMatch(/^of_test_[0-9A-Za-z]{38}$/);
    expect(key.slice(-6)).toBe(apiKeyChecksum(key.slice(0, -6)));
    // Fixed vectors: base62 of the IEEE CRC-32 (zlib), so the SDK and CLI can reimplement the check.
    expect(apiKeyChecksum('of_test_')).toBe('2vRT99');
    expect(apiKeyChecksum(`of_test_${'0'.repeat(32)}`)).toBe('3od7oa');
    expect(parseApiKey(key)).toEqual({ mode: 'test', secret: key });
    for (let i = 8; i < key.length; i++) {
      const changed = `${key.slice(0, i)}${key[i] === '0' ? '1' : '0'}${key.slice(i + 1)}`;
      expect(parseApiKey(changed), `position ${i}`).toBeUndefined();
    }
    expect(new Set(Array.from({ length: 50 }, () => generateApiKey('live'))).size).toBe(50);
  });
});

describe('/v1 CORS', () => {
  it('allows a PATCH preflight from an allowed origin with the OpenFatture-* and Idempotency-Key headers', async () => {
    const response = await v1().inject({ method: 'OPTIONS', url: '/v1/me', headers: { origin: ORIGIN, 'access-control-request-method': 'PATCH', 'access-control-request-headers': 'authorization, idempotency-key, openfatture-company, openfatture-mode, openfatture-version' } });
    expect(response.statusCode).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(String(response.headers['access-control-allow-methods']).split(/, */)).toEqual(expect.arrayContaining(['PATCH', 'DELETE']));
    expect(String(response.headers['access-control-allow-headers'])).toMatch(/Idempotency-Key.*OpenFatture-Version.*OpenFatture-Company.*OpenFatture-Mode/);
    expect(response.headers['access-control-allow-credentials']).toBeUndefined();
    expect(response.headers['request-id']).toMatch(REQUEST_ID);
    expect(response.headers['openfatture-version']).toBe('2026-12-01');
  });
  it('answers an incomplete /v1 preflight with a 204, never a text/plain 400', async () => {
    const api = v1();
    for (const headers of [{ origin: ORIGIN }, {}]) {
      const response = await api.inject({ method: 'OPTIONS', url: '/v1/me', headers });
      expect(response.statusCode).toBe(204);
      expect(response.headers['request-id']).toMatch(REQUEST_ID);
    }
  });
  it('exposes the rate-limit, idempotency and request headers, and ignores other origins', async () => {
    const api = v1();
    const response = await api.inject({ url: '/v1/me', headers: { origin: ORIGIN, authorization: 'Bearer valid.session.token' } });
    expect(String(response.headers['access-control-expose-headers'])).toMatch(/Request-Id.*Idempotent-Replayed.*RateLimit.*RateLimit-Policy.*Retry-After/);
    expect(String(response.headers.vary).split(/, */)).toEqual(expect.arrayContaining(['Origin', 'Accept-Language']));
    const foreign = await api.inject({ method: 'OPTIONS', url: '/v1/me', headers: { origin: 'https://attacker.example', 'access-control-request-method': 'PATCH' } });
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
  });
  it('keeps the legacy /api CORS policy unchanged', async () => {
    const response = await v1().inject({ method: 'OPTIONS', url: '/api/documents', headers: { origin: ORIGIN, 'access-control-request-method': 'POST' } });
    expect(response.headers['access-control-allow-methods']).toBe('GET, POST, OPTIONS');
    expect(response.headers['access-control-allow-headers']).toBe('Content-Type, Authorization, X-Company-Id, Idempotency-Key');
  });
});

describe('/v1/meta', () => {
  it('serves code lists and the installed fiscal and SdI rule sets without a credential', async () => {
    const api = v1();
    const list = await api.inject('/v1/meta/codes/natura');
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ object: 'code_list', id: 'natura', fatturapa_element: expect.any(String) });
    expect(list.json().entries.some((entry: { code: string }) => entry.code === 'N2.2')).toBe(true);
    const regimes = (await api.inject('/v1/meta/codes/regime_fiscale')).json();
    expect(regimes.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'RF13', xsd_documentation: expect.stringContaining('600/1973'),
        xsd_updates: [{ version: '1.2.4', effective_from: '2027-01-11', documentation: expect.stringContaining('33/2025') }] }),
      expect.objectContaining({ code: 'RF19', status: 'active', xsd_documentation: 'Regime forfettario',
        xsd_updates: [{ version: '1.2.4', effective_from: '2027-01-11', documentation: expect.stringContaining('117/2026') }] }),
      expect.objectContaining({ code: 'RF21', available_from: '2027-01-11', restricted_to: 'third_sector_entity' }),
    ]));
    expect((await api.inject('/v1/meta/rules')).json()).toEqual({
      object: 'list', has_more: false, next_cursor: null,
      data: IT_RULE_PACKS.map(pack => ({
        object: 'rule_pack', id: pack.version, country: pack.country, year: pack.year,
        covers: pack.covers, last_reviewed: pack.last_reviewed, sdi_rule_sets: pack.sdi.value,
      })),
    });
    expect(verifySession).not.toHaveBeenCalled();
  });
  it('publishes the same sandbox a send uses, including a working scenario and recipient code for every rejection', async () => {
    const api = v1();
    const future = await api.inject({ url: '/v1/meta/sandbox', headers: { 'openfatture-version': '2099-01-01' } });
    expectProblem(future, 'unsupported_version');
    expect(future.headers['openfatture-version']).toBe('2026-12-01');
    const response = await api.inject('/v1/meta/sandbox');
    expect(response.statusCode).toBe(200);
    const { $comment: _generator, ...reference } = sandboxReference();
    expect(response.json()).toEqual({ object: 'sandbox', ...reference });
    expect(verifySession).not.toHaveBeenCalled();
    for (const { code, sandbox } of reference.sdi_error_codes) {
      const request = { outcome: 'NS', errors: [code] };
      expect(sandboxMeaning('test', sandbox.recipient_code)).toEqual({ kind: 'recipient_code', scenario: request });
      expect(sandboxMeaning('live', sandbox.recipient_code)).toEqual({ kind: 'none' });
      expect(parseTestScenario('test', request)).toEqual(request);
    }
  });
  it('answers an unknown list with 404 and an invalid list ID with 400, both with errors[] in the caller’s language', async () => {
    const api = v1();
    const unknown = expectProblem(await api.inject({ url: '/v1/meta/codes/tipo_fattura', headers: { 'accept-language': 'it' } }), 'resource_not_found');
    expect(unknown.errors).toEqual([{ parameter: 'list', code: 'unknown_code_list', detail: expect.stringMatching(/^Elenchi disponibili: tipo_documento, natura/) }]);
    expectProblem(await api.inject('/v1/meta/codes/__proto__'), 'invalid_request');
    const invalid = expectProblem(await api.inject('/v1/meta/codes/Not-A-List'), 'invalid_request');
    expect(invalid.errors).toEqual([{ parameter: 'list', code: 'invalid_format', detail: 'This value does not have the expected format.' }]);
  });
});

describe('/v1 helpers', () => {
  it('negotiates en or it from Accept-Language, English by default', () => {
    expect(negotiateLocale(undefined)).toBe('en');
    expect(negotiateLocale('it')).toBe('it');
    expect(negotiateLocale('de-DE,it;q=0.5,en;q=0.4')).toBe('it');
    expect(negotiateLocale('en;q=0.2, it;q=0.8')).toBe('it');
    expect(negotiateLocale('it;q=0, fr')).toBe('en');
    expect(negotiateLocale('*')).toBe('en');
  });
  it('builds time-sortable ULIDs', () => {
    expect(ulid(0, new Uint8Array(10))).toBe('0'.repeat(26));
    expect(ulid(1_765_000_000_000, new Uint8Array(10).fill(255))).toMatch(/^[0-9A-HJKMNP-TV-Z]{10}Z{16}$/);
    expect(ulid(1) < ulid(2)).toBe(true);
  });
  it('has a bilingual entry for every problem code, with the API-08 statuses', () => {
    for (const [code, entry] of Object.entries(PROBLEM_CATALOG)) {
      expect(code).toMatch(/^[a-z][a-z_]+$/);
      for (const text of [entry.title, entry.detail]) { expect(text.en.length).toBeGreaterThan(0); expect(text.it.length).toBeGreaterThan(0); expect(text.it).not.toBe(text.en); }
      // Retry a concurrent PATCH against the new state. Retry a busy action using the very same key and payload.
      expect(entry.retryable).toBe(entry.status >= 500 || entry.status === 429 || code === 'request_blocked' || code === 'concurrent_modification' || code === 'idempotency_request_in_progress');
    }
    expect(PROBLEM_CATALOG.live_mode_not_activated.status).toBe(403);
    expect(PROBLEM_CATALOG.provider_unavailable.status).toBe(503);
    expect(PROBLEM_CATALOG.company_required.status).toBe(400);
  });
});

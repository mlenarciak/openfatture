import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import awsLambdaFastify from '@fastify/aws-lambda';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { crossesGatewayRoute } from '../src/gateway.js';
import { MemoryStore } from '../src/store.js';

const apps: FastifyInstance[] = [];
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(apps.splice(0).map(app => app.close())); });

describe('under Lambda, Fastify serves only the route API Gateway matched', () => {
  /** A REST API (payload 1.0) event of the public /v1 API. */
  const rest = (path: string, resource = '/v1/{proxy+}', method = 'GET') => ({
    resource, path, httpMethod: method, headers: { authorization: 'Bearer valid.session.token' }, multiValueHeaders: {},
    queryStringParameters: null, multiValueQueryStringParameters: null, pathParameters: null, body: null, isBase64Encoded: false,
    requestContext: { stage: 'prod', resourcePath: resource, requestId: 'gw-rest', identity: { sourceIp: '203.0.113.7' } },
  });
  /** An HTTP API (payload 2.0) event of the legacy /api. */
  const http = (rawPath: string, routeKey = 'ANY /api/{proxy+}', method = 'GET') => ({
    version: '2.0', routeKey, rawPath, rawQueryString: '', headers: { authorization: 'Bearer valid.session.token' }, isBase64Encoded: false,
    requestContext: { stage: '$default', requestId: 'gw-http', http: { method, path: rawPath, sourceIp: '203.0.113.7' } },
  });
  function lambda() {
    // Demo mode: the legacy hook accepts any request, so a crossing would visibly reach the tenant's data.
    const store = new MemoryStore();
    const reads = [vi.spyOn(store, 'memberships'), vi.spyOn(store, 'get')];
    const app = buildApp({ store, env: { AUTH_MODE: 'demo' }, verifySession: async () => ({ subject: 'user-1' }) });
    apps.push(app);
    return { handler: awsLambdaFastify(app) as (event: unknown, context: unknown) => Promise<{ statusCode: number; headers: Record<string, string>; body: string }>, reads };
  }

  it('refuses dot segments that would cross from /v1 to the legacy /api, with no store read', async () => {
    const { handler, reads } = lambda();
    for (const event of [
      rest('/v1/%2e%2e/api/companies'), rest('/v1/%2E%2E/api/clients', '/v1/{proxy+}', 'POST'), rest('/v1/../api/companies'), rest('/v1/.%2e/api/companies'),
      rest('/v1\\..\\api\\companies'), rest('/api/companies'), http('/api/%2e%2e/v1/me'), http('/api/../v1/meta/rules'), http('/v1/me'),
    ]) {
      const response = await handler(event, {});
      expect(response.statusCode, JSON.stringify(event)).toBe(404);
      expect(response.headers['content-type']).toBe('application/problem+json; charset=utf-8');
      expect(JSON.parse(response.body)).toMatchObject({ code: 'route_not_found', status: 404 });
      expect(response.headers['openfatture-version']).toBe('2026-12-01');
    }
    for (const read of reads) expect(read).not.toHaveBeenCalled();
  });
  it('refuses /v1 dot segments too, so the WAF and Fastify always see the same path', async () => {
    const { handler } = lambda();
    for (const path of ['/v1/./meta/codes/natura', '/v1/%2e/meta/codes/natura', '/v1/x/../meta/codes/natura', '/v1/x/%2e%2e/session']) {
      expect((await handler(rest(path), {})).statusCode, path).toBe(404);
    }
  });
  it('serves the routes the gateways match', async () => {
    const { handler } = lambda();
    expect((await handler(rest('/v1/meta/codes/natura'), {})).statusCode).toBe(200);
    expect(JSON.parse((await handler(rest('/v1/me'), {})).body)).toMatchObject({ object: 'me', user: { subject: 'user-1' } });
    expect((await handler(rest('/prod/v1/meta/rules'), {})).statusCode, 'a stage prefix the adapter strips').toBe(200);
    expect((await handler(rest('/health', '/health'), {})).statusCode).toBe(200);
    expect((await handler(http('/health', 'GET /health'), {})).statusCode).toBe(200);
    const companies = await handler(http('/api/companies'), {});
    expect(companies.statusCode).toBe(200);
    expect(JSON.parse(companies.body)[0]).toMatchObject({ id: 'company_demo' });
  });
  it('binds a path to the route template, not just to its normal form', () => {
    expect(crossesGatewayRoute({ resource: '/v1/{proxy+}', path: '/v1/me' }, '/v1/me?x=1')).toBe(false);
    expect(crossesGatewayRoute({ resource: '/v1/{proxy+}', path: '/v1/' }, '/v1/')).toBe(true);
    expect(crossesGatewayRoute({ resource: '/health', path: '/health' }, '/health')).toBe(false);
    expect(crossesGatewayRoute({ routeKey: 'ANY /api/{proxy+}', rawPath: '/api/x' }, '/api/x')).toBe(false);
    expect(crossesGatewayRoute({ routeKey: '$default', rawPath: '/anything' }, '/anything')).toBe(false);
    expect(crossesGatewayRoute({ routeKey: 'ANY /api/{proxy+}' }, '/api/x'), 'no path: fail closed').toBe(true);
  });
});

describe('the current-pool session verifier (AUTH_MODE=cognito)', () => {
  const POOL = 'eu-south-1_TestPool1';
  const CLIENT = 'testclient0000000000000001';
  const ISSUER = `https://cognito-idp.eu-south-1.amazonaws.com/${POOL}`;
  const SUBJECT = '3f6c2a9e-0b1d-4c55-9a7e-2d8f1e4b6c0a';
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const foreign = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  function token(claims: Record<string, unknown> = {}, key: KeyObject = keys.privateKey) {
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64({ alg: 'RS256', kid: 'test-key', typ: 'JWT' })}.${b64({
      sub: SUBJECT, iss: ISSUER, client_id: CLIENT, token_use: 'access', scope: 'openid email profile', auth_time: now, iat: now, exp: now + 600, jti: 'jti-1', username: SUBJECT, ...claims,
    })}`;
    return `${body}.${sign('sha256', Buffer.from(body), key).toString('base64url')}`;
  }
  function cognitoApp(extra: Record<string, string> = {}) {
    // The real verifiers from sessionVerifier(env) for /v1 and /api, with their JWKS preloaded instead of fetched.
    const create = CognitoJwtVerifier.create.bind(CognitoJwtVerifier);
    const spy = vi.spyOn(CognitoJwtVerifier, 'create').mockImplementation(((...args: Parameters<typeof create>) => {
      const verifier = create(...args);
      (verifier as unknown as { cacheJwks: (jwks: unknown, userPoolId: string) => void }).cacheJwks({ keys: [jwk] }, (args[0] as unknown as { userPoolId: string }).userPoolId);
      return verifier;
    }) as typeof create);
    const app = buildApp({ store: new MemoryStore(), env: { AUTH_MODE: 'cognito', COGNITO_USER_POOL_ID: POOL, COGNITO_CLIENT_ID: CLIENT, ...extra } });
    apps.push(app);
    if (!extra.COGNITO_V2_USER_POOL_ID) expect(spy).toHaveBeenCalledWith({ userPoolId: POOL, clientId: CLIENT, tokenUse: 'access', scope: 'openid' });
    return { app, spy };
  }
  const me = (app: FastifyInstance, value: string) => app.inject({ url: '/v1/me', headers: { authorization: `Bearer ${value}` } });

  it('returns 200 for an access token of the current pool and app client', async () => {
    const response = await me(cognitoApp().app, token());
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ object: 'me', credential: { type: 'session' }, user: { subject: SUBJECT } });
  });
  it('refuses ID tokens, other app clients, other pools, expired tokens, tokens without openid and foreign signatures', async () => {
    const { app } = cognitoApp();
    const now = Math.floor(Date.now() / 1000);
    for (const [label, value] of [
      ['id token', token({ token_use: 'id', aud: CLIENT, client_id: undefined })],
      ['other client', token({ client_id: 'otherclient000000000000001' })],
      ['other pool', token({ iss: 'https://cognito-idp.eu-south-1.amazonaws.com/eu-south-1_OtherPool' })],
      ['expired', token({ iat: now - 7200, exp: now - 3600 })],
      ['direct SRP sign-in, no openid scope', token({ scope: 'aws.cognito.signin.user.admin' })],
      ['foreign signature', token({}, foreign.privateKey)],
    ] as const) {
      const response = await me(app, value);
      expect(response.statusCode, label).toBe(401);
      expect(response.json().code, label).toBe('invalid_token');
    }
  });
  it('with UsersV2 configured, /v1 and /api accept its tokens only (the pool the web app signs in with)', async () => {
    const POOL_V2 = 'eu-south-1_TestPool2', CLIENT_V2 = 'testclient0000000000000002';
    const v2 = (claims: Record<string, unknown> = {}) => token({ iss: `https://cognito-idp.eu-south-1.amazonaws.com/${POOL_V2}`, client_id: CLIENT_V2, ...claims });
    const { app, spy } = cognitoApp({ COGNITO_V2_USER_POOL_ID: POOL_V2, COGNITO_V2_CLIENT_ID: CLIENT_V2 });
    expect(spy).toHaveBeenCalledWith({ userPoolId: POOL_V2, clientId: CLIENT_V2, tokenUse: 'access', scope: 'openid' });
    const accepted = await me(app, v2());
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ user: { subject: SUBJECT } });
    for (const [label, value] of [['legacy pool', token()], ['v2 pool, legacy client', v2({ client_id: CLIENT })], ['v2 id token', v2({ token_use: 'id', aud: CLIENT_V2, client_id: undefined })]] as const) {
      expect((await me(app, value)).statusCode, label).toBe(401);
    }
    const legacy = (value: string) => app.inject({ url: '/api/companies', headers: { authorization: ['Bearer', value].join(' ') } });
    expect((await legacy(v2())).statusCode, 'the /api authenticator accepts UsersV2 tokens').not.toBe(401);
    expect((await legacy(token())).statusCode, 'and refuses the legacy pool').toBe(401);
    expect(spy.mock.calls.map(([config]) => (config as unknown as { userPoolId: string }).userPoolId)).toEqual([POOL_V2, POOL_V2]);
  });
  it('refuses half a UsersV2 configuration', () => {
    for (const extra of [{ COGNITO_V2_USER_POOL_ID: 'eu-south-1_TestPool2' }, { COGNITO_V2_CLIENT_ID: 'testclient0000000000000002' }]) {
      expect(() => buildApp({ store: new MemoryStore(), env: { AUTH_MODE: 'cognito', COGNITO_USER_POOL_ID: POOL, COGNITO_CLIENT_ID: CLIENT, ...extra } })).toThrow(/COGNITO_V2_USER_POOL_ID and COGNITO_V2_CLIENT_ID/);
    }
  });
});

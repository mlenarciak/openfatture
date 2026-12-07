import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { z } from 'zod';
import { authMode } from '../auth.js';
import { ProblemError } from './errors/problem.js';
import { json, problemResponses, sessionSchema } from './schemas.js';
import { clearedSessionCookie, cookieKey, open, readSessionCookie, seal, SESSION_LIFETIME_SECONDS, sessionCookie } from './session-cookie.js';

/**
 * The session token handler (plan §4.7, PR-19, ADR-0020): the web app runs PKCE against managed login and hands the
 * code to `POST /v1/session`; the API redeems it at the pool's `/oauth2/token`, answers with the access and ID tokens
 * (the app keeps them in memory) and keeps the refresh token in an encrypted `__Host-` cookie that only these routes
 * read. They answer only the web app's own origin, with a header no cross-site form can send.
 */
export interface SessionOptions {
  /** The managed-login domain of the pool the stage signs in with: `https://<prefix>.auth.<region>.amazoncognito.com`. */
  domain: string;
  /** Its public app client: the client whose tokens `/v1` and `/api` verify. */
  clientId: string;
  /** The redirect URI of the authorization request (`https://<web origin>/auth/callback`). */
  redirectUri: string;
  /** The one web origin the session routes answer (`https://openfatture.com`). */
  origin: string;
  /** The AES key of the cookie (the `session-cookie-key` secret, read once per container). */
  key: () => Promise<Buffer>;
  fetch?: typeof fetch;
  now?: () => Date;
}

/** Cognito is called synchronously inside the 29-second API Gateway budget. */
const COGNITO_TIMEOUT_MS = 8_000;
/** Sign-out waits less for the revocation than the web app waits for sign-out (5 s), so the cookie deletion arrives. */
const LOGOUT_REVOKE_TIMEOUT_MS = 2_000;
export const CSRF_HEADER = 'openfatture-csrf';

const hosted = (env: NodeJS.ProcessEnv) => env.NODE_ENV === 'production' || Boolean(env.AWS_LAMBDA_FUNCTION_NAME);
const SESSION_ENV = ['COGNITO_OAUTH_DOMAIN', 'COGNITO_OAUTH_CLIENT_ID', 'SESSION_REDIRECT_URI', 'SESSION_ORIGIN', 'SESSION_COOKIE_KEY_ARN', 'SESSION_COOKIE_KEY'] as const;

/** An absolute URL: https, or http on a loopback host in local development and tests (the e2e Cognito mock). */
function url(env: NodeJS.ProcessEnv, name: string): URL {
  let value: URL;
  try { value = new URL(env[name] ?? ''); } catch { throw new Error(`${name} must be an absolute URL`); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(value.hostname);
  if (value.protocol !== 'https:' && !(value.protocol === 'http:' && loopback && !hosted(env))) throw new Error(`${name} must be an https URL`);
  return value;
}

/**
 * The token handler's settings from the environment, or undefined when the deployment has none (the routes are then
 * absent). The App stack sets every one (infra/src/application-stack.ts); a partial set is a misconfiguration.
 */
export function sessionOptions(env: NodeJS.ProcessEnv): SessionOptions | undefined {
  if (!SESSION_ENV.some(name => env[name])) return undefined;
  const missing = SESSION_ENV.filter(name => !env[name] && !name.startsWith('SESSION_COOKIE_KEY'));
  if (missing.length) throw new Error(`Configure the session token handler completely: ${missing.join(', ')} missing`);
  const domain = url(env, 'COGNITO_OAUTH_DOMAIN');
  if (domain.pathname !== '/' || domain.search) throw new Error('COGNITO_OAUTH_DOMAIN is the bare managed-login domain');
  const origin = url(env, 'SESSION_ORIGIN');
  if (origin.origin !== env.SESSION_ORIGIN) throw new Error('SESSION_ORIGIN is an origin: scheme, host and port only');
  const clientId = env.COGNITO_OAUTH_CLIENT_ID!;
  // The tokens it hands out must be the ones /v1 and /api accept (apps/api/src/auth.ts picks the same client).
  if (authMode(env) === 'cognito' && clientId !== (env.COGNITO_V2_CLIENT_ID ?? env.COGNITO_CLIENT_ID)) throw new Error('COGNITO_OAUTH_CLIENT_ID must be the app client the API verifies');
  let key: SessionOptions['key'];
  if (env.SESSION_COOKIE_KEY_ARN) key = secretKey(env.SESSION_COOKIE_KEY_ARN);
  else if (env.SESSION_COOKIE_KEY && !hosted(env)) { const local = cookieKey(env.SESSION_COOKIE_KEY); key = async () => local; }
  else throw new Error('Configure SESSION_COOKIE_KEY_ARN (SESSION_COOKIE_KEY is for local development only)');
  return { domain: domain.origin, clientId, redirectUri: url(env, 'SESSION_REDIRECT_URI').href, origin: origin.origin, key };
}

/** Reads the secret once per container; a failed read is retried by the next request. */
function secretKey(secretId: string): SessionOptions['key'] {
  let pending: Promise<Buffer> | undefined;
  return () => pending ??= new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: secretId }))
    .then(secret => cookieKey(secret.SecretString ?? ''))
    .catch((error: unknown) => { pending = undefined; throw error; });
}

const tokensSchema = z.object({ access_token: z.string().min(1), id_token: z.string().min(1), refresh_token: z.string().min(1).optional(), expires_in: z.number().int().positive() });
type Tokens = z.infer<typeof tokensSchema>;
/** The Cognito answer: the tokens, a refused grant (invalid, expired, used, rotated out or revoked), or a thrown problem. */
type Grant = { tokens: Tokens } | { refused: true };

/** A form POST to the pool's OAuth endpoint. No answer, a throttle or a 5xx is a retryable 503. */
async function oauth(options: SessionOptions, request: FastifyRequest, path: '/oauth2/token' | '/oauth2/revoke', form: Record<string, string>, timeoutMs = COGNITO_TIMEOUT_MS): Promise<Response> {
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(new URL(path, options.domain), {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(form).toString(), redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    request.log.warn({ err: error, path }, 'Cognito did not answer');
    throw new ProblemError('service_unavailable', { headers: { 'Retry-After': '5' } });
  }
  // A 403 is the WAF ACL that protects the pool (cognito-per-ip), a 429 Cognito's own quota.
  if (response.status >= 500 || response.status === 429 || response.status === 403) {
    request.log.warn({ path, status: response.status }, 'Cognito is unavailable');
    throw new ProblemError('service_unavailable', { headers: { 'Retry-After': '5' } });
  }
  return response;
}

async function grant(options: SessionOptions, request: FastifyRequest, form: Record<string, string>): Promise<Grant> {
  const response = await oauth(options, request, '/oauth2/token', { client_id: options.clientId, ...form });
  const body: unknown = await response.json().catch(() => undefined);
  if (response.ok) {
    const tokens = tokensSchema.safeParse(body);
    if (tokens.success) return { tokens: tokens.data };
  } else {
    const error = (body as { error?: unknown } | undefined)?.error;
    if (error === 'invalid_grant') return { refused: true };
    // Anything else (invalid_client, unauthorized_client, invalid_request…) is this deployment's misconfiguration.
    request.log.error({ status: response.status, cognitoError: typeof error === 'string' ? error.slice(0, 40) : undefined }, 'Cognito refused the token request');
  }
  throw new ProblemError('internal_error');
}

/** Revokes a refresh token and the access tokens issued from it. Cognito answers 200 for one already invalid. */
async function revoke(options: SessionOptions, request: FastifyRequest, token: string, timeoutMs?: number): Promise<void> {
  const response = await oauth(options, request, '/oauth2/revoke', { client_id: options.clientId, token }, timeoutMs);
  if (!response.ok) { request.log.error({ status: response.status }, 'Cognito refused the revocation'); throw new ProblemError('internal_error'); }
}

const sessionBody = (tokens: Tokens) => ({ object: 'session' as const, access_token: tokens.access_token, id_token: tokens.id_token, token_type: 'Bearer' as const, expires_in: tokens.expires_in });

const describeCsrf = 'Browser-only: the request must come from the web app\'s origin and carry `OpenFatture-CSRF: 1`, or it gets `403 csrf_check_failed` before its body is read or Cognito is called. CORS with credentials is allowed for that origin on `/v1/session*` only.';
const csrfHeaders = z.object({ [CSRF_HEADER]: z.literal('1').describe('Required. A header a cross-site form cannot send.') });

/** `POST /v1/session`, `/v1/session/refresh` and `/v1/session/logout`, registered inside the `/v1` plugin. */
export function sessionRoutes(app: FastifyInstance, options: SessionOptions) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const seconds = () => Math.floor((options.now?.() ?? new Date()).getTime() / 1000);
  // Before the body is read: a cross-site request is refused whatever it carries.
  const sameApp = async (request: FastifyRequest) => {
    if (request.headers[CSRF_HEADER] !== '1' || request.headers.origin !== options.origin) throw new ProblemError('csrf_check_failed');
  };
  const expired = () => new ProblemError('session_expired', { headers: { 'Set-Cookie': clearedSessionCookie } });
  const common = { config: { public: true }, onRequest: sameApp };

  api.post('/session', {
    ...common,
    schema: {
      operationId: 'createSession', summary: 'Start a session from a sign-in code', tags: ['Session'],
      description: `Redeems the authorization code of a PKCE sign-in on managed login. Answers with the access and ID tokens (keep them in memory) and sets the refresh token in the \`__Host-of_rt\` cookie: encrypted, HttpOnly, Secure, SameSite=Strict, host-only on the API host, for the 30 days of the sign-in. ${describeCsrf}`,
      security: [], 'x-openfatture-scopes': [], headers: csrfHeaders,
      body: z.object({
        code: z.string().regex(/^[A-Za-z0-9._~-]{1,2048}$/).describe('The `code` of the redirect to `/auth/callback`.'),
        code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/).describe('The PKCE code verifier (RFC 7636) of the authorization request.'),
      }).strict(),
      response: { 200: json('The session started.', sessionSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    // The key first: a code is redeemed once, so nothing may fail between the redemption and the cookie.
    const key = await options.key();
    const result = await grant(options, request, { grant_type: 'authorization_code', code: request.body.code, code_verifier: request.body.code_verifier, redirect_uri: options.redirectUri });
    if ('refused' in result) throw new ProblemError('sign_in_code_invalid');
    if (!result.tokens.refresh_token) { request.log.error('Cognito issued no refresh token'); throw new ProblemError('internal_error'); }
    reply.header('Set-Cookie', sessionCookie(seal({ rt: result.tokens.refresh_token, iat: seconds() }, key, options.clientId), SESSION_LIFETIME_SECONDS));
    return sessionBody(result.tokens);
  });

  api.post('/session/refresh', {
    ...common,
    schema: {
      operationId: 'refreshSession', summary: 'Get new tokens for the session', tags: ['Session'],
      description: `Exchanges the session cookie for new access and ID tokens, and rotates the refresh token in the cookie. Without a session, or once it expired, was revoked or its token was rotated out (a cookie replayed after the 10-second rotation grace period), the answer is \`401 session_expired\`, the cookie is deleted and the refused token is revoked too. Cognito does not say whether that also ends the newer token of the same session. ${describeCsrf}`,
      security: [{ session_cookie: [] }], 'x-openfatture-scopes': [], headers: csrfHeaders,
      response: { 200: json('New tokens for the session.', sessionSchema), 401: { ...problemResponses.default, description: 'No session, or it ended (`session_expired`): the cookie is deleted.' }, ...problemResponses },
    },
  }, async (request, reply) => {
    const cookie = readSessionCookie(request.headers.cookie);
    const session = cookie ? open(cookie, await options.key(), options.clientId) : undefined;
    const remaining = session ? session.iat + SESSION_LIFETIME_SECONDS - seconds() : 0;
    if (!session || remaining <= 0) throw expired();
    const result = await grant(options, request, { grant_type: 'refresh_token', refresh_token: session.rt });
    if ('refused' in result) {
      // Rotated out (a replay, or a cookie restored from a copy), expired or revoked: end what can be ended of it.
      await revoke(options, request, session.rt).catch(() => undefined);
      throw expired();
    }
    reply.header('Set-Cookie', sessionCookie(seal({ rt: result.tokens.refresh_token ?? session.rt, iat: session.iat }, await options.key(), options.clientId), remaining));
    return sessionBody(result.tokens);
  });

  api.post('/session/logout', {
    ...common,
    schema: {
      operationId: 'deleteSession', summary: 'End the session', tags: ['Session'],
      description: `Deletes the cookie and revokes the session's refresh token at Cognito. Answers 204 also without a session, and when Cognito does not answer within 2 seconds: the browser no longer holds the token, but a copy of the cookie made earlier stays usable until the session's 30 days end, and the failed revocation is logged as an error. Access tokens are JWTs verified offline: one issued before the sign-out stays accepted until it expires (15 minutes at most). ${describeCsrf}`,
      security: [{ session_cookie: [] }, {}], 'x-openfatture-scopes': [], headers: csrfHeaders,
      response: { 204: z.null().describe('The session ended.'), ...problemResponses },
    },
  }, async (request, reply) => {
    reply.header('Set-Cookie', clearedSessionCookie);
    const cookie = readSessionCookie(request.headers.cookie);
    const session = cookie ? open(cookie, await options.key(), options.clientId) : undefined;
    // Signing out always succeeds in the browser. A failed revocation leaves the token valid for whoever copied the
    // cookie before (until the session's 30 days end): an error, for the logs and their alarms.
    if (session) await revoke(options, request, session.rt, LOGOUT_REVOKE_TIMEOUT_MS).catch((error: unknown) => request.log.error({ err: error }, 'The refresh token could not be revoked at sign-out'));
    return reply.code(204).send(null);
  });
}

/**
 * A stand-in for the UsersV2 managed-login domain in the browser tests (PR-19). It speaks the OAuth endpoints the app
 * and the API's token handler use: `/oauth2/authorize` signs the visitor in at once and redirects back with a code,
 * `/oauth2/token` redeems it with PKCE (S256) and rotates refresh tokens as WebClientV2 does (the old one stays valid
 * for a 10-second grace period), `/oauth2/revoke` and `/logout`. Tokens are synthetic. `GET /__stats` reports what it
 * saw, for the tests. Run: `tsx tests/browser/support/cognito-mock.ts --port <port>`.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';

const E2E_CLIENT_ID = 'e2e-web-client';
const GRACE_MS = 10_000;
const codes = new Map<string, { challenge: string; redirectUri: string }>();
/** Refresh tokens: valid until revoked, or until the grace period after their rotation ends. */
const refreshTokens = new Map<string, { rotatedAt?: number; revoked?: boolean }>();
const stats = { authorize: [] as Record<string, string>[], codes: 0, refreshes: 0, refused: 0, revocations: 0 };
let serial = 0;

const json = (response: ServerResponse, status: number, body: unknown) => response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
const issue = () => {
  const refresh = `e2e-rt-${randomBytes(12).toString('hex')}`;
  refreshTokens.set(refresh, {});
  serial += 1;
  return { access_token: `e2e-access-${serial}`, id_token: `e2e-id-${serial}`, refresh_token: refresh, token_type: 'Bearer', expires_in: 900 };
};

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (request.method === 'GET' && url.pathname === '/health') return json(response, 200, { status: 'ok' });
  if (request.method === 'GET' && url.pathname === '/__stats') return json(response, 200, stats);
  if (request.method === 'GET' && url.pathname === '/oauth2/authorize') {
    const query = Object.fromEntries(url.searchParams);
    stats.authorize.push(query);
    if (query.client_id !== E2E_CLIENT_ID || query.response_type !== 'code' || query.code_challenge_method !== 'S256' || !query.code_challenge || !query.redirect_uri) return json(response, 400, { error: 'invalid_request' });
    const code = randomBytes(16).toString('hex');
    codes.set(code, { challenge: query.code_challenge, redirectUri: query.redirect_uri });
    const back = new URL(query.redirect_uri);
    back.search = new URLSearchParams({ code, ...(query.state ? { state: query.state } : {}) }).toString();
    return response.writeHead(302, { Location: back.toString() }).end();
  }
  if (request.method === 'GET' && url.pathname === '/logout') {
    const target = url.searchParams.get('logout_uri');
    return target && url.searchParams.get('client_id') === E2E_CLIENT_ID ? response.writeHead(302, { Location: target }).end() : json(response, 400, { error: 'invalid_request' });
  }
  if (request.method !== 'POST' || !['/oauth2/token', '/oauth2/revoke'].includes(url.pathname)) return json(response, 404, { error: 'not_found' });
  let body = '';
  request.on('data', chunk => { body += chunk; });
  request.on('end', () => {
    const form = Object.fromEntries(new URLSearchParams(body));
    if (form.client_id !== E2E_CLIENT_ID) return json(response, 400, { error: 'invalid_client' });
    if (url.pathname === '/oauth2/revoke') {
      stats.revocations += 1;
      const token = refreshTokens.get(form.token ?? '');
      if (token) token.revoked = true;
      return response.writeHead(200).end();
    }
    if (form.grant_type === 'authorization_code') {
      const code = codes.get(form.code ?? '');
      codes.delete(form.code ?? '');
      const challenge = createHash('sha256').update(form.code_verifier ?? '').digest('base64url');
      if (!code || code.challenge !== challenge || code.redirectUri !== form.redirect_uri) { stats.refused += 1; return json(response, 400, { error: 'invalid_grant' }); }
      stats.codes += 1;
      return json(response, 200, issue());
    }
    if (form.grant_type === 'refresh_token') {
      const token = refreshTokens.get(form.refresh_token ?? '');
      if (!token || token.revoked || (token.rotatedAt !== undefined && Date.now() - token.rotatedAt > GRACE_MS)) { stats.refused += 1; return json(response, 400, { error: 'invalid_grant' }); }
      token.rotatedAt ??= Date.now();
      stats.refreshes += 1;
      return json(response, 200, issue());
    }
    return json(response, 400, { error: 'unsupported_grant_type' });
  });
});

const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
if (!Number.isInteger(port) || port <= 0) throw new Error('Usage: cognito-mock.ts --port <port>');
server.listen(port, '127.0.0.1');

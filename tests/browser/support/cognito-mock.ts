/**
 * A stand-in for the UsersV2 managed-login domain in the browser tests (PR-19). It speaks the OAuth endpoints the app
 * and the API's token handler use: `/oauth2/authorize` signs the visitor in at once and redirects back with a code,
 * `/oauth2/token` redeems it with PKCE (S256) and rotates refresh tokens as WebClientV2 does (the old one stays valid
 * for a 10-second grace period), `/oauth2/revoke` and `/logout`. Tokens are synthetic. `GET /__stats` reports what it
 * saw, for the tests. Run: `tsx tests/browser/support/cognito-mock.ts --port <port>`.
 *
 * `POST /` is the user pool's JSON API for the sign-up page (PR-30), with CORS as Cognito answers it: `SignUp` (the
 * invite code `E2E-INVITE` passes; any other is refused as the pre-sign-up trigger refuses it), `ConfirmSignUp` (the
 * code is always `123456`) and `ResendConfirmationCode`. The ID token carries the email of the last confirmed sign-up.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';

const E2E_CLIENT_ID = 'e2e-web-client';
const GRACE_MS = 10_000;
const codes = new Map<string, { challenge: string; redirectUri: string }>();
/** Refresh tokens: valid until revoked, or until the grace period after their rotation ends. */
const refreshTokens = new Map<string, { rotatedAt?: number; revoked?: boolean }>();
const stats = { authorize: [] as Record<string, string>[], codes: 0, refreshes: 0, refused: 0, revocations: 0, signUps: [] as Record<string, unknown>[], confirmations: 0 };
/** Sign-ups by email: confirmed or waiting for the code. */
const users = new Map<string, { confirmed: boolean }>();
let signedInEmail = 'e2e@example.invalid';
const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
let serial = 0;

const json = (response: ServerResponse, status: number, body: unknown) => response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
const issue = () => {
  const refresh = `e2e-rt-${randomBytes(12).toString('hex')}`;
  refreshTokens.set(refresh, {});
  serial += 1;
  // JWT-shaped, with the email claim the app reads; the signature part keeps the e2e-id- marker the storage checks look for.
  const id = `${base64url({ alg: 'none' })}.${base64url({ sub: `e2e-sub-${serial}`, email: signedInEmail })}.e2e-id-${serial}`;
  return { access_token: `e2e-access-${serial}`, id_token: id, refresh_token: refresh, token_type: 'Bearer', expires_in: 900 };
};

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (request.method === 'GET' && url.pathname === '/health') return json(response, 200, { status: 'ok' });
  if (request.method === 'GET' && url.pathname === '/__stats') return json(response, 200, stats);
  // The HTTP pilot substitutes this access token at the API boundary. Its authenticated subject is demo.
  if (request.method === 'GET' && url.pathname === '/oauth2/userInfo') {
    if (request.headers.authorization !== 'Bearer demo') return json(response, 401, { error: 'invalid_token' });
    return json(response, 200, { sub: 'demo', email: 'demo@example.invalid', email_verified: 'true' });
  }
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
  if (url.pathname === '/' && (request.method === 'POST' || request.method === 'OPTIONS')) return userPoolApi(request, response);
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

/** The pool's JSON API (`X-Amz-Target: AWSCognitoIdentityProviderService.<Operation>`), as the browser calls it. */
function userPoolApi(request: import('node:http').IncomingMessage, response: ServerResponse) {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type,x-amz-target,x-amz-user-agent', 'Access-Control-Allow-Methods': 'POST' };
  if (request.method === 'OPTIONS') return response.writeHead(204, cors).end();
  const answer = (status: number, body: unknown) => response.writeHead(status, { ...cors, 'Content-Type': 'application/x-amz-json-1.1' }).end(JSON.stringify(body));
  const fail = (type: string, message: string) => answer(400, { __type: type, message });
  let raw = '';
  request.on('data', chunk => { raw += chunk; });
  request.on('end', () => {
    const body = JSON.parse(raw || '{}') as { ClientId?: string; Username?: string; Password?: string; ConfirmationCode?: string; ClientMetadata?: Record<string, string> };
    const email = String(body.Username ?? '').toLowerCase();
    if (body.ClientId !== E2E_CLIENT_ID) return fail('ResourceNotFoundException', 'User pool client does not exist.');
    switch (request.headers['x-amz-target']) {
      case 'AWSCognitoIdentityProviderService.SignUp':
        stats.signUps.push({ email, metadata: body.ClientMetadata });
        if (users.has(email)) return fail('UsernameExistsException', 'User already exists');
        if ((body.Password ?? '').length < 12) return fail('InvalidPasswordException', 'Password did not conform with policy');
        if (body.ClientMetadata?.invite_code !== 'E2E-INVITE') return fail('UserLambdaValidationException', 'PreSignUp failed with error [invite_invalid] Il codice d\'invito non è valido.');
        users.set(email, { confirmed: false });
        return answer(200, { UserConfirmed: false, UserSub: `e2e-sub-${email}`, CodeDeliveryDetails: { DeliveryMedium: 'EMAIL', AttributeName: 'email', Destination: 'e***' } });
      case 'AWSCognitoIdentityProviderService.ConfirmSignUp': {
        const user = users.get(email);
        // The pool hides unknown users (PreventUserExistenceErrors): a wrong code, as for a known one.
        if (!user) return fail('CodeMismatchException', 'Invalid verification code provided, please try again.');
        if (user.confirmed) return fail('NotAuthorizedException', 'User cannot be confirmed. Current status is CONFIRMED');
        if (body.ConfirmationCode !== '123456') return fail('CodeMismatchException', 'Invalid verification code provided, please try again.');
        user.confirmed = true; stats.confirmations += 1; signedInEmail = email;
        return answer(200, {});
      }
      case 'AWSCognitoIdentityProviderService.ResendConfirmationCode':
        return answer(200, { CodeDeliveryDetails: { DeliveryMedium: 'EMAIL', AttributeName: 'email', Destination: 'e***' } });
      default:
        return fail('InvalidAction', 'Unknown operation');
    }
  });
}

const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
if (!Number.isInteger(port) || port <= 0) throw new Error('Usage: cognito-mock.ts --port <port>');
server.listen(port, '127.0.0.1');

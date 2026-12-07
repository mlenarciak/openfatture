import { CognitoJwtVerifier } from 'aws-jwt-verify';
import type { FastifyRequest } from 'fastify';
import { HttpError } from './errors.js';
import type { VerifySession } from './v1/auth.js';
export type Identity = { subject: string };
export type Authenticate = (request: FastifyRequest) => Promise<Identity>;
const authMode = (env: NodeJS.ProcessEnv) => env.AUTH_MODE ?? (env.NODE_ENV === 'production' ? 'cognito' : 'demo');
function assertDemoAllowed(env: NodeJS.ProcessEnv) {
  if (env.NODE_ENV === 'production' || env.AWS_LAMBDA_FUNCTION_NAME) throw new Error('Demo authentication is forbidden in production/Lambda');
}
/** True in Cognito mode (with the legacy pool configured); false in local demo mode, which production refuses. */
function cognitoMode(env: NodeJS.ProcessEnv): boolean {
  if (authMode(env) === 'demo') { assertDemoAllowed(env); return false; }
  if (authMode(env) !== 'cognito' || !env.COGNITO_USER_POOL_ID || !env.COGNITO_CLIENT_ID) throw new Error('Configure AUTH_MODE=cognito, COGNITO_USER_POOL_ID and COGNITO_CLIENT_ID');
  return true;
}
/**
 * Verifies an access token of one user pool and app client: an access token (not an ID token), unexpired, with the
 * `openid` scope. The scope is the rule the HTTP API authorizer enforces for `/api`, so `/v1` accepts no wider class of
 * tokens; a direct sign-in token (`InitiateAuth`) carries only `aws.cognito.signin.user.admin`.
 */
function poolVerifier(userPoolId: string, clientId: string): VerifySession {
  const verifier = CognitoJwtVerifier.create({ userPoolId, clientId, tokenUse: 'access', scope: 'openid' });
  return async token => ({ subject: (await verifier.verify(token)).sub });
}
const demoSession: VerifySession = async token => { if (token !== 'demo') throw new Error('Demo mode accepts only the token "demo"'); return { subject: 'demo' }; };

/**
 * The `/v1` session verifier. With `COGNITO_V2_USER_POOL_ID` and `COGNITO_V2_CLIENT_ID` (a stage with the Identity
 * stack's `UsersV2`, PR-15) it accepts tokens of that pool and `WebClientV2` only; without them, those of the legacy
 * pool. In local demo mode, which is refused in production and Lambda, it accepts the literal token `demo` instead.
 */
export function sessionVerifier(env: NodeJS.ProcessEnv): VerifySession {
  if (!cognitoMode(env)) return demoSession;
  if (Boolean(env.COGNITO_V2_USER_POOL_ID) !== Boolean(env.COGNITO_V2_CLIENT_ID)) throw new Error('Configure both COGNITO_V2_USER_POOL_ID and COGNITO_V2_CLIENT_ID');
  return env.COGNITO_V2_USER_POOL_ID ? poolVerifier(env.COGNITO_V2_USER_POOL_ID, env.COGNITO_V2_CLIENT_ID!) : legacySessionVerifier(env);
}
/** The `/api` verifier: the legacy pool and client, the same as the HTTP API's JWT authorizer, until PR-57 removes `/api`. */
export function legacySessionVerifier(env: NodeJS.ProcessEnv): VerifySession {
  return cognitoMode(env) ? poolVerifier(env.COGNITO_USER_POOL_ID!, env.COGNITO_CLIENT_ID!) : demoSession;
}
export function authenticator(env: NodeJS.ProcessEnv, verify: VerifySession = legacySessionVerifier(env)): Authenticate {
  if (authMode(env) === 'demo') {
    assertDemoAllowed(env);
    return async () => ({ subject: 'demo' });
  }
  return async request => {
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) throw new HttpError(401, 'UNAUTHORIZED', 'Sign in to continue');
    try { return await verify(authorization.slice(7)); }
    catch { throw new HttpError(401, 'UNAUTHORIZED', 'Invalid or expired access token'); }
  };
}

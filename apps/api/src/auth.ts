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
/**
 * Verifies an access token of the current user pool (shared by `/api` and `/v1`): this pool, this app client, an
 * access token (not an ID token), unexpired, with the `openid` scope. The scope is the rule the HTTP API authorizer
 * enforces for `/api`, so `/v1` accepts no wider class of tokens; a direct SRP sign-in token carries only
 * `aws.cognito.signin.user.admin`. In local demo mode, which is refused in production and Lambda, `/v1` accepts the
 * literal token `demo` instead.
 */
export function sessionVerifier(env: NodeJS.ProcessEnv): VerifySession {
  if (authMode(env) === 'demo') {
    assertDemoAllowed(env);
    return async token => { if (token !== 'demo') throw new Error('Demo mode accepts only the token "demo"'); return { subject: 'demo' }; };
  }
  if (authMode(env) !== 'cognito' || !env.COGNITO_USER_POOL_ID || !env.COGNITO_CLIENT_ID) throw new Error('Configure AUTH_MODE=cognito, COGNITO_USER_POOL_ID and COGNITO_CLIENT_ID');
  const verifier = CognitoJwtVerifier.create({ userPoolId: env.COGNITO_USER_POOL_ID, clientId: env.COGNITO_CLIENT_ID, tokenUse: 'access', scope: 'openid' });
  return async token => ({ subject: (await verifier.verify(token)).sub });
}
export function authenticator(env: NodeJS.ProcessEnv, verify: VerifySession = sessionVerifier(env)): Authenticate {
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

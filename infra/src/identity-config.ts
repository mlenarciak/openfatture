/**
 * Context of the Identity stack's user pool (plan §4.7, PR-15; ADR-0004, ADR-0019): the managed-login prefix domain
 * and the sign-up gate. The deploy-profile loader runs the same parser, so a profile that would not synthesize fails
 * before any AWS call.
 */
export type SignUpGate = 'invite' | 'open';
export interface IdentityConfig {
  /** `<prefix>.auth.<region>.amazoncognito.com`: without the account ID. Default `openfatture` in prod (fallback `openfatture-login`). */
  domainPrefix: string;
  /** Recorded in the template (OpenFatture::GatedContext) so that changing it needs the owner. */
  signupGate: SignUpGate;
  /**
   * Build UsersV2 (default). `identityPool=false` leaves it out for the first Identity deploy of a fresh environment:
   * the pool can only be created once SES has verified the identity (the preflight's ses-first rule, ARCH-01).
   */
  pool: boolean;
}
type ContextReader = (name: string) => unknown;
export const IDENTITY_CONTEXT_KEYS = ['authDomainPrefix', 'identityPool'] as const;

/** Cognito's rule for prefix domains, plus no reserved words. */
const PREFIX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The pool's context, or undefined without a mail domain: `UsersV2` sends through the Identity stack's SES identity. */
export function deploymentIdentity(context: ContextReader, stage: string, hasMail: boolean): IdentityConfig | undefined {
  if (!hasMail) {
    if (IDENTITY_CONTEXT_KEYS.some(key => context(key) !== undefined) || context('signupGate') !== undefined) throw new Error('authDomainPrefix, identityPool and signupGate require mailDomain (the user pool lives in the Identity stack)');
    return undefined;
  }
  const prefix = context('authDomainPrefix') ?? (stage === 'prod' ? 'openfatture' : `openfatture-${stage}`);
  if (typeof prefix !== 'string' || !PREFIX.test(prefix) || /aws|amazon|cognito/.test(prefix)) {
    throw new Error('authDomainPrefix must be 1-63 lowercase letters, digits or inner hyphens, without aws, amazon or cognito');
  }
  const gate = context('signupGate') ?? 'invite';
  // Opening the gate needs the legal pages, the named controller and the account decision (ADR-0019): PR-24 adds the
  // build check that makes `open` possible, and the preflight keeps any change of this key owner-only.
  if (gate === 'open') throw new Error('signupGate=open is not available yet: opening sign-up needs the legal pages and their build check (PR-24, ADR-0019)');
  if (gate !== 'invite') throw new Error('signupGate must be invite (or open, from PR-24)');
  const pool = context('identityPool') ?? true;
  if (pool !== true && pool !== false && pool !== 'true' && pool !== 'false') throw new Error('identityPool must be true or false');
  return { domainPrefix: prefix, signupGate: gate, pool: pool === true || pool === 'true' };
}

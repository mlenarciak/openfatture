/**
 * The keys PR-25 adds: an account's company list (AP15), a user's memberships (AP16) and the idempotency record of a
 * company creation. Kept out of keys.ts on purpose: the pre-sign-up trigger bundles keys.ts, and any change there
 * moves the owner-gated Identity asset. The same rules hold: every component is checked and canonical.
 */
import { createHash } from 'node:crypto';
import type { Key } from '@openfatture/storage';
import { ACCOUNT_ID } from './ids.js';
import { InvalidKeyError, keys } from './keys.js';
import type { AccountScope, TenantScope } from './scope.js';

const SUBJECT = /^[0-9A-Za-z_-]{1,128}$/;
const checked = (value: string, pattern: RegExp, what: string) => {
  if (typeof value !== 'string' || !pattern.test(value)) throw new InvalidKeyError(`Invalid ${what}`);
  return value;
};

/** The sort-key prefixes of a user's memberships (AP16) and of an account's companies (AP15). */
export const MEMBERSHIP_PREFIX = 'MEMBERSHIP#';
export const ACCOUNT_COMPANY_PREFIX = 'CMP#';
/** The `USER#<sub>` partition of a user's memberships (AP16), for the membership reader. */
export const userPartition = (sub: string) => `USER#${checked(sub, SUBJECT, 'subject')}`;
/** The account partition, for the AP15 list. */
export const accountPartition = (scope: AccountScope | TenantScope) => keys.account(scope).pk;

/** Who holds a creation's idempotency record: the signed-in user, or an account key of one mode. */
export type CreationOwner = { readonly subject: string } | { readonly account: string; readonly mode: 'test' | 'live' };
const creationPartition = (owner: CreationOwner) => 'subject' in owner ? `IDEMP#USER#${checked(owner.subject, SUBJECT, 'subject')}`
  : `IDEMP#ACC#${checked(owner.account, ACCOUNT_ID, 'account ID')}#${checked(owner.mode, /^(test|live)$/, 'mode')}`;
/**
 * The idempotency record of a request that creates the company it would be scoped to (`POST /v1/companies`): per user
 * for a session, per account and mode for an account key.
 */
export const creationIdempotencyKey = (owner: CreationOwner, method: string, path: string, idempotencyKey: string): Key =>
  ({ pk: `${creationPartition(owner)}#${createHash('sha256').update(`${method} ${path} ${idempotencyKey}`, 'utf8').digest('hex')}`, sk: 'IDEMP' });

/** The guard a user's first own account is created under: two concurrent first creations make one account. */
export const accountCreationGuardKey = (sub: string): Key => ({ pk: userPartition(sub), sk: 'OWNED_ACCOUNT' });

/**
 * An account's operator flags (§2.1.1 `platform_pilot`, the activation-link cap): their own item beside `PROFILE`,
 * written only by a system actor (the operator path, PR-50), so no account write can change or erase them.
 */
export const OPERATOR_SK = 'OPERATOR';
export const operatorFlagsKey = (scope: AccountScope | TenantScope): Key => ({ pk: accountPartition(scope), sk: OPERATOR_SK });

/**
 * The zones of a company creation, beside keys.ts's `writeZone`: `creation_idempotency`, a creation's idempotency
 * record (any user's, or the scope account's); `account_creation`, a user's account-creation guard. The unit of work
 * then allows only the acting user's (or account's) item.
 */
export function creationZone(scope: TenantScope, key: Key): 'creation_idempotency' | 'account_creation' | undefined {
  if (key.sk === 'IDEMP' && (key.pk.startsWith('IDEMP#USER#') || key.pk.startsWith(`IDEMP#ACC#${checked(scope.account, ACCOUNT_ID, 'account ID')}#`))) return 'creation_idempotency';
  if (key.sk === 'OWNED_ACCOUNT' && key.pk.startsWith('USER#')) return 'account_creation';
  return undefined;
}

/**
 * Tenant scope (plan §5.1). Every repository call takes the scope it acts for, built only from the authenticated
 * context: an API key record, or a membership verified for the Cognito `sub` and the explicit `OpenFatture-Company`
 * header (PR-25). Keys are composed in this folder from the scope; handlers never build `pk` strings.
 */
import { z } from 'zod';
import { ACCOUNT_ID, COMPANY_ID } from './ids.js';

export type Mode = 'test' | 'live';
export const MODES: readonly Mode[] = ['test', 'live'];
export { ACCOUNT_ID, COMPANY_ID, OBJECT_ID } from './ids.js';

declare const scoped: unique symbol;
/** An account-level scope: account profile, members, companies and account keys. */
export interface AccountScope { readonly account: string; readonly [scoped]: 'account' }
/** A company in one mode: test and live are separate partitions, so a scope never sees the other mode (SEC-02). */
export interface TenantScope { readonly account: string; readonly company: string; readonly mode: Mode; readonly [scoped]: 'tenant' }

const tenantInput = z.strictObject({ account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID), mode: z.enum(MODES) });

/** Scopes built here: a copy (`{ ...scope, company }`) keeps the type but not the brand, so the repository refuses it. */
const issued = new WeakSet<object>();
const issue = <T extends object>(scope: T) => { issued.add(Object.freeze(scope)); return scope; };
/** For the authentication layer only, once it has verified that the credential may act for this company and mode. */
export function tenantScope(input: { account: string; company: string; mode: Mode }): TenantScope {
  return issue(tenantInput.parse(input)) as TenantScope;
}
export function accountScope(account: string): AccountScope {
  return issue({ account: z.string().regex(ACCOUNT_ID).parse(account) }) as AccountScope;
}
/** Throws unless `tenantScope()` or `accountScope()` built the scope. */
export function assertIssued(scope: AccountScope | TenantScope): void {
  if (!issued.has(scope)) throw new TypeError('A scope comes from tenantScope() or accountScope() only');
}

/**
 * The owner stamp every tenant item carries (attribute `tenant`); reads drop items whose stamp does not match.
 * `{account}` marks an account-level item; a company item names its company and either one mode or `shared` (company
 * metadata, members, invitations: visible in both modes). A company item without a mode belongs to no scope, so a
 * writer that forgets the mode fails closed (SEC-02).
 */
export type TenantStamp = { readonly account: string; readonly company?: string; readonly mode?: Mode | 'shared' };
export const stampOf = (scope: AccountScope | TenantScope): TenantStamp =>
  'company' in scope ? { account: scope.account, company: scope.company, mode: scope.mode } : { account: scope.account };
/** The stamp of a company item both modes see. */
export const sharedStamp = (scope: TenantScope): TenantStamp => ({ account: scope.account, company: scope.company, mode: 'shared' });

/**
 * True when an item belongs to the scope; an item without a stamp (a global pointer or guard) belongs to none. PR-25
 * takes a company's account from its `META` item, never from a membership item, when it builds a scope.
 */
export function owns(scope: AccountScope | TenantScope, item: Readonly<Record<string, unknown>>): boolean {
  const stamp = item.tenant as Partial<TenantStamp> | undefined;
  if (!stamp || typeof stamp !== 'object' || stamp.account !== scope.account) return false;
  if (stamp.company === undefined) return stamp.mode === undefined;
  return 'company' in scope && stamp.company === scope.company && (stamp.mode === scope.mode || stamp.mode === 'shared');
}

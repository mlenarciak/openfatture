/**
 * Entity schemas of the account layer (plan §3.3, §4.5): the account, the company metadata and the two fiscal
 * profiles (live is authoritative, test is a copy, SEC-02). Items carry the entity's fields at the top level beside
 * the reserved attributes, which no schema may use.
 */
import { z } from 'zod';
import { EMPLOYEE_SCOPES } from '@openfatture/domain/access';
import { companyFiscalProfileSchema } from '@openfatture/domain/profile';
import type { Item } from '@openfatture/storage';
import { keys } from './keys.js';
import { ACCOUNT_ID, COMPANY_ID, OBJECT_ID, sharedStamp, stampOf, type AccountScope, type TenantScope } from './scope.js';

/** Attributes the storage layer owns: keys, index keys, `ttl` and the tenant stamp. */
export const RESERVED_ATTRIBUTES = ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk', 'ttl', 'tenant'] as const;

const timestamp = z.iso.datetime();
const version = z.number().int().min(1);

export const accountSchema = z.strictObject({
  object: z.literal('account'), id: z.string().regex(ACCOUNT_ID),
  name: z.string().trim().min(1).max(200), kind: z.enum(['standard', 'developer']),
  created: timestamp, updated: timestamp, version,
});
export type Account = z.output<typeof accountSchema>;

export const companySchema = z.strictObject({
  object: z.literal('company'), id: z.string().regex(COMPANY_ID), account: z.string().regex(ACCOUNT_ID),
  display_name: z.string().trim().min(1).max(200),
  /** Developer sandboxes never go live (UX-02). */
  sandbox_only: z.boolean(),
  live_status: z.enum(['inactive', 'pending_provider', 'active', 'suspended']),
  vat_verification: z.strictObject({
    state: z.enum(['unverified', 'pending', 'verified', 'rejected']),
    method: z.enum(['aruba_delegation', 'pec_challenge', 'operator_kyc']).optional(), verified_at: timestamp.optional(),
  }),
  live_adapter: z.enum(['manual', 'aruba', 'pec', 'sdi-direct']).optional(),
  created: timestamp, updated: timestamp, version,
});
export type Company = z.output<typeof companySchema>;

/** `PROFILE#live` or `PROFILE#test`: the profile itself (packages/domain, PR-08) with its mode and version. */
export const fiscalProfileRecordSchema = z.strictObject({
  object: z.literal('fiscal_profile'), company: z.string().regex(COMPANY_ID), livemode: z.boolean(),
  profile: companyFiscalProfileSchema, updated: timestamp, version,
});
export type FiscalProfileRecord = z.output<typeof fiscalProfileRecordSchema>;

/** The entity without the reserved attributes, validated: a stored item that fails its schema is a server error. */
export function entityOf<T>(schema: z.ZodType<T>, item: Item): T {
  const fields = Object.fromEntries(Object.entries(item).filter(([name]) => !(RESERVED_ATTRIBUTES as readonly string[]).includes(name)));
  return schema.parse(fields);
}

const mismatch = (what: string): never => { throw new Error(`The ${what} does not belong to the scope`); };

// Roles (§5.2) and memberships (§4.5 AP15, AP16), PR-25.
export const ACCOUNT_ROLES = ['account_owner', 'account_admin'] as const;
export type AccountRole = typeof ACCOUNT_ROLES[number];
export const COMPANY_ROLES = ['owner', 'admin', 'member', 'approver', 'accountant', 'viewer'] as const;
export type CompanyRole = typeof COMPANY_ROLES[number];
/** A Cognito `sub` (UUID) or an operator-assigned subject, as keys.ts accepts it. */
export const subject = z.string().regex(/^[0-9A-Za-z_-]{1,128}$/);

/** `ACC#<acct>` / `MEMBER#<sub>` and `CMP#<cmp>` / `MEMBER#<sub>`: a member and their role, the item authorization reads. */
export const accountMemberSchema = z.strictObject({ object: z.literal('account_member'), subject, role: z.enum(ACCOUNT_ROLES), created: timestamp });
// The public /v1 contract caps employee grants at nine. Omit redundant reads already granted by writes.
export const employeeScopes = z.array(z.enum(EMPLOYEE_SCOPES)).min(1).max(9)
  .refine(items => new Set(items).size === items.length, 'Duplicate grants');
export const companyMemberSchema = z.strictObject({
  object: z.literal('company_member'), subject, role: z.enum(COMPANY_ROLES), created: timestamp,
  email: z.email().max(254).optional(), scopes: employeeScopes.optional(), version: version.optional(),
  access_expires_at: timestamp.optional(),
}).refine(record => !record.scopes || record.role === 'member')
  .refine(record => !record.access_expires_at || (record.role !== 'owner' && record.role !== 'admin'));
export type CompanyMember = z.output<typeof companyMemberSchema>;
/** `USER#<sub>` / `MEMBERSHIP#…`: the user's side of a membership, written in the same transaction (AP16), for `GET /v1/me`. */
export const membershipSchema = z.strictObject({
  object: z.literal('membership'), account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID).optional(),
  role: z.enum([...ACCOUNT_ROLES, ...COMPANY_ROLES]), created: timestamp,
}).refine(membership => (membership.company === undefined) === (ACCOUNT_ROLES as readonly string[]).includes(membership.role));
export type Membership = z.output<typeof membershipSchema>;

/** The items that make `sub` a member of the scope's account (`role` an account role) or company, both directions. */
export function membershipItems(scope: AccountScope | TenantScope, sub: string, role: AccountRole | CompanyRole, created: string): [Item, Item] {
  const company = 'company' in scope;
  if (company !== (COMPANY_ROLES as readonly string[]).includes(role)) throw new Error('An account takes an account role, a company a company role');
  const member = company
    ? { ...keys.companyMember(scope, sub), tenant: sharedStamp(scope), ...companyMemberSchema.parse({ object: 'company_member', subject: sub, role, created }) }
    : { ...keys.accountMember(scope, sub), tenant: { account: scope.account }, ...accountMemberSchema.parse({ object: 'account_member', subject: sub, role, created }) };
  const mirror = membershipSchema.parse({ object: 'membership', account: scope.account, ...(company ? { company: scope.company } : {}), role, created });
  return [member, { ...keys.membership(sub, scope), ...mirror }];
}

/** `ACC#<acct>` / `CMP#<cmp>`: the account owns the company (AP15). */
export const accountCompanyItem = (scope: TenantScope, created: string): Item =>
  ({ ...keys.accountCompany(scope, scope.company), tenant: { account: scope.account }, object: 'account_company', company: scope.company, created });

/**
 * The seed of a mode partition at company creation (§4.7): the default numbering series `FV` and its counter for the
 * year, which starts at `next` (a mid-year switcher's next number, §2.1.2 Screen 2), and in test the sandbox clock.
 * PR-37 owns the series resource; these items carry only what it reads.
 */
export function partitionSeed(scope: TenantScope, input: { series: string; year: number; next: number; created: string }): Item[] {
  const { series, year, next, created } = input;
  if (!Number.isSafeInteger(next) || next < 1) throw new RangeError('The next number is a positive integer');
  const stamp = stampOf(scope);
  return [
    { ...keys.entity(scope, 'SER', series), tenant: stamp, object: 'numbering_series', id: series, code: 'FV', default: true, livemode: scope.mode === 'live', created, updated: created, version: 1 },
    { ...keys.seriesCounter(scope, series, year), tenant: stamp, object: 'series_counter', series, year, next },
    ...(scope.mode === 'test' ? [{ ...keys.sandboxClock(scope), tenant: stamp, object: 'sandbox_clock', offset_ms: 0, created }] : []),
  ];
}

/**
 * The `APIKEY#<sha256>` / `KEY` lookup item of an API key (§4.5 AP14), read before any scope exists. Access always
 * loads the current policy from the owner as well. A digest alone is never authority.
 */
export const apiKeyLookupSchema = z.strictObject({
  object: z.literal('api_key_lookup'), key: z.string().regex(OBJECT_ID), account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID).optional(),
  prefix: z.enum(['test', 'live', 'manage']),
});
export type ApiKeyLookup = z.output<typeof apiKeyLookupSchema>;

export function accountItem(scope: AccountScope | TenantScope, account: z.input<typeof accountSchema>): Item {
  const parsed = accountSchema.parse(account);
  if (parsed.id !== scope.account) mismatch('account');
  return { ...keys.account(scope), tenant: { account: scope.account }, ...parsed };
}

export function companyItem(scope: TenantScope, company: z.input<typeof companySchema>): Item {
  const parsed = companySchema.parse(company);
  if (parsed.id !== scope.company || parsed.account !== scope.account) mismatch('company');
  return { ...keys.company(scope), tenant: sharedStamp(scope), ...parsed };
}

/** The profile of the scope's mode. A test scope never reads the live profile, and writes it only to create it with the company (SEC-02, §4.7). */
export function profileItem(scope: TenantScope, record: z.input<typeof fiscalProfileRecordSchema>): Item {
  const parsed = fiscalProfileRecordSchema.parse(record);
  if (parsed.company !== scope.company || parsed.livemode !== (scope.mode === 'live')) mismatch('fiscal profile');
  return { ...keys.profile(scope), tenant: stampOf(scope), ...parsed } as Item;
}

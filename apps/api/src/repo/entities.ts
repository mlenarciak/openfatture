/**
 * Entity schemas of the account layer (plan §3.3, §4.5): the account, the company metadata and the two fiscal
 * profiles (live is authoritative, test is a copy, SEC-02). Items carry the entity's fields at the top level beside
 * the reserved attributes, which no schema may use.
 */
import { z } from 'zod';
import { companyFiscalProfileSchema } from '@openfatture/domain/profile';
import type { Item } from '@openfatture/storage';
import { keys } from './keys.js';
import { ACCOUNT_ID, COMPANY_ID, sharedStamp, stampOf, type AccountScope, type TenantScope } from './scope.js';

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
  live_adapter: z.enum(['manual', 'aruba', 'pec']).optional(),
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

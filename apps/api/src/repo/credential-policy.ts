import { createHash } from 'node:crypto';
import { z } from 'zod';
import { when, type Condition } from '@openfatture/storage';
import {
  ACCOUNT_SCOPES, ALL_SCOPES, MANAGEMENT_SCOPES, mayDelegate, needsCeiling, OPERATION_SCOPES, READ_SCOPES,
  type ManagementScope,
} from '@openfatture/domain/access';
import { installationId } from './installations.js';
import { subject, type CompanyMember } from './entities.js';
import { InvalidKeyError, keys } from './keys.js';
import { ACCOUNT_ID, COMPANY_ID, type TenantScope } from './scope.js';

export const API_KEY_ID = /^key_[0-9A-HJKMNP-TV-Z]{26}$/;
const keyId = z.string().regex(API_KEY_ID);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const keyName = z.string().trim().min(1).max(80)
  .refine(text => !/[\p{Cc}\p{Cf}]|of_(test|live|manage)_[A-Za-z0-9]{16}/iu.test(text), 'Use a name without control characters or secrets');
const mode = z.enum(['test', 'live']);
const unique = (values: string[]) => new Set(values).size === values.length;
// Published /v1 list limits survive additions to the scope vocabulary. Write grants already include read.
export const keyScopes = z.array(z.enum(ALL_SCOPES)).min(1).max(19).refine(unique);
export const grantableScopes = z.array(z.enum(OPERATION_SCOPES)).max(10).refine(unique);
export const grantableModes = z.array(mode).max(2).refine(unique);
const instant = z.iso.datetime();
const grantFields = { grantable_scopes: grantableScopes, grantable_modes: grantableModes };
const keyPolicy = z.strictObject({
  kind: z.enum(['operational', 'management']), mode: mode.nullable(), scopes: keyScopes, agent: z.boolean(), ...grantFields,
});
export type KeyPolicy = z.output<typeof keyPolicy>;
export const humanGrantor = z.strictObject({
  subject, role: z.enum(['owner', 'admin', 'account_owner', 'account_admin']),
});
export const managementGrantor = z.strictObject({
  role: z.literal('management_key'), key: keyId, scopes: z.array(z.enum(MANAGEMENT_SCOPES)).min(1).max(MANAGEMENT_SCOPES.length).refine(unique),
  ...grantFields, expires_at: instant.optional(),
});
export const grantorSchema = z.union([humanGrantor, managementGrantor]);
export type Grantor = z.output<typeof grantorSchema>;
export type ManagementGrant = z.output<typeof managementGrantor>;
export type HumanGrant = z.output<typeof humanGrantor>;

/** Only an owner can issue a management credential. Management is a disjoint capability set.
 * A credential that may grant access has an explicit, nonempty delegation ceiling.
 */
export function validPolicy(policy: KeyPolicy, account: boolean): boolean {
  const { kind, mode, scopes, agent, grantable_scopes: ceiling, grantable_modes: modes } = policy;
  if (kind === 'management') {
    const delegatesKeys = scopes.includes('keys:create') || scopes.includes('keys:rotate');
    return !account && mode === null && !agent && scopes.every(scope => MANAGEMENT_SCOPES.some(value => scope === value))
      && needsCeiling(scopes) === (ceiling.length > 0) && delegatesKeys === (modes.length > 0);
  }
  return mode !== null && !ceiling.length && !modes.length
    && scopes.every(scope => OPERATION_SCOPES.some(value => scope === value) || (account && ACCOUNT_SCOPES.some(value => scope === value)))
    && (!(account || agent) || !scopes.some(scope => scope.startsWith('webhooks:') || scope.startsWith('collections:') || scope === 'exports:read' || scope === 'usage:read' || scope === 'invoice_imports:write'))
    && (!scopes.includes('received_invoices:review') || scopes.includes('received_invoices:read'))
    && (!scopes.includes('invoice_imports:write') || scopes.includes('exports:read'))
    && (!agent || !scopes.some(scope => ['company:write', 'companies:write', 'invoices:issue', 'invoices:send', 'transmissions:write', 'received_invoices:review'].includes(scope)));
}

export const credentialRecord = keyPolicy.extend({
  object: z.literal('api_key'), id: keyId, account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID).optional(),
  name: keyName, last4: z.string().regex(/^[0-9A-Za-z]{4}$/),
  created: instant, created_by: z.strictObject({ id: subject, role: z.enum(['owner', 'admin', 'account_owner', 'account_admin', 'management_key']) }),
  expires_at: instant.optional(), revoked_at: instant.optional(), last_used_at: instant.optional(), rolled_at: instant.optional(),
  installation: installationId.optional(), parent_key: keyId.optional(), previous_expires_at: instant.optional(), version: z.number().int().positive(),
  digest, previous_digest: digest.optional(), policy_hash: digest.optional(),
}).refine(record => validPolicy(record, !record.company)
  && (record.kind === 'management') === !!record.policy_hash
  && (!!record.previous_digest === !!record.previous_expires_at)
  && (!record.installation || (!!record.company && record.kind === 'operational' && !record.parent_key && !record.agent && record.created_by.role === 'owner'))
  && (!record.parent_key || (!!record.company && record.kind === 'operational' && record.created_by.id === record.parent_key)));
export type CredentialRecord = z.output<typeof credentialRecord>;
export const keyPrefix = (record: KeyPolicy) => record.mode ?? 'manage';
export const activeKey = (record: CredentialRecord, now: number) => !record.revoked_at && (!record.expires_at || Date.parse(record.expires_at) > now);

export function managementOf(record: Omit<CredentialRecord, 'policy_hash'>): ManagementGrant {
  if (record.kind !== 'management' || !record.company) throw new InvalidKeyError('Expected a company management credential');
  return managementGrantor.parse({ key: record.id, role: 'management_key', scopes: record.scopes, grantable_scopes: record.grantable_scopes,
    grantable_modes: record.grantable_modes, ...(record.expires_at ? { expires_at: record.expires_at } : {}) });
}

/** Stable across rotation. The policy is immutable and the company partition supplies the tenant binding. */
export const policyHash = (grant: ManagementGrant) => createHash('sha256').update(JSON.stringify(managementGrantor.parse(grant))).digest('hex');
export const managementAllows = (grant: ManagementGrant, scope: ManagementScope) => grant.scopes.includes(scope);
export function manageableMember(grant: ManagementGrant, member: Pick<CompanyMember, 'role' | 'scopes'>) {
  if (member.role === 'viewer' || member.role === 'accountant') return mayDelegate(grant.grantable_scopes, READ_SCOPES);
  return member.role === 'member' && !!member.scopes && mayDelegate(grant.grantable_scopes, member.scopes);
}
export function manageableChild(grant: ManagementGrant, child: Pick<CredentialRecord, 'mode' | 'kind' | 'scopes' | 'parent_key' | 'expires_at'>) {
  return child.kind === 'operational' && child.parent_key === grant.key && child.mode && grant.grantable_modes.includes(child.mode)
    && mayDelegate(grant.grantable_scopes, child.scopes)
    && (!grant.expires_at || (!!child.expires_at && Date.parse(child.expires_at) <= Date.parse(grant.expires_at)));
}

/** With the presented digest, recheck the caller at commit. Without it (pending invitations), recheck
 * the stable delegating key, even after rotation. Never authorize by an ID alone.
 */
export function managementCheck(scope: TenantScope, grant: ManagementGrant, now: number, presentedDigest?: string) {
  const at = new Date(now).toISOString();
  const conditions: Condition[] = [when.eq('kind', 'management'), when.eq('id', grant.key), when.eq('company', scope.company),
    when.eq('account', scope.account), when.eq('policy_hash', policyHash(grant)), when.notExists('revoked_at'),
    when.or(when.notExists('expires_at'), when.gt('expires_at', at))];
  if (presentedDigest) conditions.push(when.or(when.eq('digest', presentedDigest),
    when.and(when.eq('previous_digest', presentedDigest), when.gt('previous_expires_at', at))));
  return { check: keys.companyKey(scope, grant.key), when: when.and(...conditions) };
}

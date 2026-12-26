import { createHash } from 'node:crypto';
import { z } from 'zod';
import { when, type Item } from '@openfatture/storage';
import { mayDelegate, OPERATION_SCOPES } from '@openfatture/domain/access';
import type { CredentialRecord } from './credential-policy.js';
import { keys } from './keys.js';
import { ACCOUNT_ID, COMPANY_ID, owns, tenantScope, type TenantScope } from './scope.js';

export const INSTALLATION_ID = /^ins_[0-9A-HJKMNP-TV-Z]{26}$/;
export const installationId = z.string().regex(INSTALLATION_ID);
const scopeName = z.enum(OPERATION_SCOPES).exclude(['company:write']);
export const installationScopes = z.array(scopeName).min(1).max(19)
  .refine(items => new Set(items).size === items.length &&
    (!items.includes('received_invoices:review') || items.includes('received_invoices:read')) &&
    (!items.includes('invoice_imports:write') || items.includes('exports:read')));
export const installationReference = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/)
  .refine(value => !/^of_(test|live|manage)_/i.test(value));
export const installation = z.object({
  object: z.literal('app_installation'), id: installationId,
  account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID), livemode: z.boolean(),
  name: z.string().min(1).max(80), publisher: z.string().min(1).max(80), reference: installationReference,
  scopes: installationScopes, created_by: z.string(), created: z.iso.datetime(), expires_at: z.iso.datetime().nullable(),
  revoked_by: z.string().nullable(), revoked_at: z.iso.datetime().nullable(), version: z.union([z.literal(1), z.literal(2)]),
});
export type Installation = z.output<typeof installation>;

export const stateOf = (row: Installation, now: number) => row.revoked_at ? 'revoked' as const :
  row.expires_at && Date.parse(row.expires_at) <= now ? 'expired' as const : 'active' as const;

export const installationScope = (scope: TenantScope, mode: 'test' | 'live') => tenantScope({
  account: scope.account, company: scope.company, mode,
});

export function grantHash(row: Installation) {
  // Always serialize in the schema's stable order. No dependency on the storage adapter's attribute order.
  return createHash('sha256').update(JSON.stringify(installation.parse(row))).digest('hex');
}

export const grantEnd = (row: Installation) => row.expires_at ?? '9999-12-31T23:59:59.999Z';

export function installationOf(scope: TenantScope, item: Item | undefined): Installation | undefined {
  if (!item || !owns(scope, item)) return;
  const parsed = installation.safeParse(item);
  if (!parsed.success) return;
  const row = parsed.data;
  const key = keys.entity(scope, 'INS', row.id);
  if (key.pk !== item.pk || key.sk !== item.sk || row.company !== scope.company || row.account !== scope.account ||
    row.livemode !== (scope.mode === 'live') || row.version !== (row.revoked_at ? 2 : 1) ||
    !!row.revoked_by !== !!row.revoked_at || item.valid_until !== grantEnd(row) || item.policy_hash !== grantHash(row)) return;
  return row;
}

/** A child is an ordinary company key with a second, immutable and customer-controlled boundary. */
export function permitsKey(row: Installation, record: CredentialRecord, now: number) {
  return row.id === record.installation && row.company === record.company && row.account === record.account &&
    record.kind === 'operational' && !!record.mode && row.livemode === (record.mode === 'live') &&
    !record.parent_key && !record.agent && stateOf(row, now) === 'active' && mayDelegate(row.scopes, record.scopes) &&
    (!row.expires_at || (!!record.expires_at && Date.parse(record.expires_at) <= Date.parse(row.expires_at)));
}

/** Creating and rolling a secret must race neither removal nor expiry. An installation is never reactivated. */
export function grantCondition(scope: TenantScope, id: string, at: string) {
  return when.and(when.eq('id', id), when.eq('company', scope.company), when.eq('account', scope.account),
    when.eq('livemode', scope.mode === 'live'), when.eq('version', 1), when.gt('valid_until', at));
}

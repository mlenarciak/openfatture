import type { Item, Key } from '@openfatture/storage';
import { z } from 'zod';
import { entityOf, type CompanyMember } from './entities.js';
import { COMPANY_ID, owns, type TenantScope } from './scope.js';
import { gsi2, keys, shardOf } from './keys.js';

export const options = { enabled: z.boolean(), locale: z.enum(['it', 'en']), version: z.int().nonnegative() };
export const history = {
  last_checked_at: z.iso.datetime().nullable(),
  verification_pending: z.boolean(),
  last_attempted_at: z.iso.datetime().nullable(),
  last_result: z.enum(['accepted', 'unconfirmed']).nullable(),
};
export const initial = { last_checked_at: null, verification_pending: false, last_attempted_at: null, last_result: null };
export const notification = z.strictObject({
  object: z.literal('webhook_notification'), company: z.string().regex(COMPANY_ID), livemode: z.boolean(),
  ...options, ...history, version: z.int().positive(),
  subject: z.string().regex(/^[0-9A-Za-z_-]{1,128}$/), joined: z.iso.datetime(), grant: z.int().positive().nullable(),
  updated: z.iso.datetime(), alert_revision: z.uuid(), next_check_at: z.iso.datetime().nullable(),
  seen: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(16),
});
export type Preference = z.output<typeof notification>;

export function currentOwner(row: Preference, member?: CompanyMember): member is CompanyMember {
  return !!member && member.subject === row.subject && member.role === 'owner' && !member.scopes && !member.access_expires_at &&
    member.created === row.joined && row.grant === (member.version ?? null);
}

export function preference(scope: TenantScope, key: Key, item?: Item) {
  if (!item) return;
  const row = entityOf(notification, item);
  const own = keys.webhookAlerts(scope, row.subject);
  const index = row.next_check_at ? alertIndex(own, row.next_check_at) : undefined;
  if (!owns(scope, item) || item.pk !== own.pk || item.sk !== own.sk || own.pk !== key.pk || own.sk !== key.sk ||
      row.company !== scope.company || row.livemode !== (scope.mode === 'live') ||
      item.gsi2pk !== index?.gsi2pk || item.gsi2sk !== index?.gsi2sk || (!row.enabled && !!row.next_check_at)) {
    throw new Error('Invalid webhook notification preference');
  }
  return row;
}

export function alertIndex(key: Key, at: string) {
  return gsi2('WHALERT', shardOf(key), at, key);
}

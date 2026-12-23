import { z } from 'zod';
import {
  ACCOUNT_ID, ACCOUNT_ROLES, API_KEY_ID, COMPANY_ID, COMPANY_ROLES, employeeScopes, grantableModes,
  grantableScopes, JOIN_ID, keyScopes, subject,
} from '../repo/index.js';
import { installationId, installationScopes } from '../repo/installations.js';
import { endpointId, subscriptions } from '../repo/webhooks.js';

const mode = z.enum(['test', 'live']);
const date = z.iso.datetime();
const version = z.int().positive();
const id = z.string().regex(API_KEY_ID);
const actor = z.union([
  z.object({ type: z.literal('api_key'), id }),
  z.object({ type: z.literal('user'), id: subject }),
]);
const life = { created: date, version, expires_at: date.nullable(), revoked_at: date.nullable() };
const term = { scopes: employeeScopes.nullable(), access_expires_at: date.nullable() };
const people = z.array(z.object({
  subject, company_role: z.enum(COMPANY_ROLES).nullable(), account_role: z.enum(ACCOUNT_ROLES).nullable(),
  company_status: z.enum(['none', 'active', 'expired']), version: version.nullable(), ...term,
}));
const invitations = z.array(z.object({
  id: z.string().regex(JOIN_ID), role: z.enum(COMPANY_ROLES).exclude(['owner']), ...term,
  created: date, expires_at: date, grantor: actor, grant_active: z.boolean()
    .describe('The original authority remains valid. The recipient still needs to satisfy every acceptance check.'),
}));
const installations = z.array(z.object({
  id: installationId, mode, scopes: installationScopes, created_by: subject, status: z.enum(['active', 'expired', 'revoked']), ...life,
}));
const keys = z.array(z.object({
  id, owner: z.enum(['account', 'company']), kind: z.enum(['operational', 'management']), mode: mode.nullable(),
  agent: z.boolean(), scopes: keyScopes, grantable_modes: grantableModes, grantable_scopes: grantableScopes,
  installation: installationId.nullable(), parent_key: id.nullable(), created_by: actor, ...life,
  previous_expires_at: date.nullable(),
  status: z.enum(['active', 'revoked', 'expired', 'disabled'])
    .describe('Recorded grant state. A disabled key has lost its parent or installation authority. Possession of credentials is unknown.'),
}));
const webhooks = z.array(z.object({
  id: endpointId, mode, owner: actor, enabled_events: subscriptions, installation: installationId.nullable(),
  status: z.enum(['enabled', 'paused', 'disabled']), disabled_reason: z.enum(['gone', 'failed', 'grant_revoked']).nullable(),
  grant_active: z.boolean().describe('Current owner authority for all topics, independent of the configured endpoint status.'),
  previous_until: date.nullable(), secret_version: version, created: date, version,
}));
const example = {
  object: 'access_report', account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD',
  as_of: '2026-12-07T10:00:00.000Z', reviewed_by: 'giulia',
  coverage: { modes: ['test'], account_keys: 'not_authorized' },
  people: [{ subject: 'giulia', company_role: 'owner', account_role: null, company_status: 'active', version: 1, scopes: null, access_expires_at: null }],
  invitations: [], installations: [], keys: [], webhooks: [],
};
export const accessSnapshot = z.object({
  object: z.literal('access_report'), account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID),
  as_of: date, reviewed_by: subject, coverage: z.object({
    modes: z.array(mode).min(1).max(2), account_keys: z.enum(['included', 'not_authorized']),
  }),
  people, invitations, installations, keys, webhooks,
});
export const accessReport = accessSnapshot.extend({
  sha256: z.string().regex(/^[a-f0-9]{64}$/).describe('SHA-256 of the UTF-8 compact report excluding sha256, with object keys sorted recursively.'),
}).meta({ id: 'AccessReport', examples: [{ ...example, sha256: 'fd6d4891120250faa1533d561da30a49d3767bf8f90904079a79826a22df9a73' }],
  description: 'Point-in-time access review. Compare both role columns. Credentials and installed applications outlive their creators’ membership.' });
export type AccessSnapshot = z.output<typeof accessSnapshot>;

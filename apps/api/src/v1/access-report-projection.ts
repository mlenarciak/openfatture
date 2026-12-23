import {
  activeKey, delegatedBy, manageableMember, managementAllows, policyHash, type CredentialRecord,
  type Invitation, type TenantScope,
} from '../repo/index.js';
import { permitsKey, stateOf } from '../repo/installations.js';
import { subscriberKey, subscriberMember } from '../repo/webhook-grants.js';
import type { Endpoint } from '../repo/webhooks.js';
import type { AccessSnapshot } from './access-report-schema.js';
import { changed, type AccessReview, type Sources } from './access-report-sources.js';

const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const person = (id: string) => ({ type: 'user' as const, id });
const keyActor = (id: string) => ({ type: 'api_key' as const, id });

/** No email, free-text labels, mail hashes, credential fragments, lookup digests, ciphertext or URLs.
 * This proof reports authorization. It cannot say which people have copies of a credential. */
export function project(review: AccessReview, data: Sources, now: number): Omit<AccessSnapshot, 'as_of'> {
  const members = new Map(data.members.map(row => [row.subject, row]));
  const roles = new Map(data.accounts.map(row => [row.subject, row.role]));
  const credentials = new Map(data.credentials.map(row => [row.id, row]));
  const apps = new Map(data.partitions.flatMap(({ apps }) => apps.map(app => [app.id, app] as const)));
  const modes = review.modes.map(scope => scope.mode);
  // Never collapse or misattribute IDs across account, company and mode boundaries.
  const keyIds = new Set([...data.credentials, ...data.accountCredentials].map(row => row.id));
  const hookIds = data.partitions.flatMap(group => group.hooks.map(row => row.id));
  if (apps.size !== data.partitions.reduce((total, group) => total + group.apps.length, 0) ||
    keyIds.size !== data.credentials.length + data.accountCredentials.length || new Set(hookIds).size !== hookIds.length) throw changed();
  const effective = (subject: string) => {
    const row = members.get(subject);
    return row?.access_expires_at && Date.parse(row.access_expires_at) <= now ? undefined : row;
  };
  if (!!roles.get(review.reviewer) !== review.accountKeys ||
      (!review.accountKeys && !['owner', 'admin'].includes(effective(review.reviewer)?.role ?? ''))) throw changed();

  function authority(row: Invitation) {
    const { grantor } = row;
    if (grantor.role !== 'management_key') {
      return (grantor.role.startsWith('account_') ? roles.get(grantor.subject) : effective(grantor.subject)?.role) === grantor.role &&
        (row.role !== 'admin' || grantor.role === 'owner');
    }
    const key = credentials.get(grantor.key);
    return !!key && key.kind === 'management' && activeKey(key, now) && key.policy_hash === policyHash(grantor)
      && managementAllows(grantor, 'members:invite') && manageableMember(grantor, row);
  }
  function delegated(key: CredentialRecord) {
    if (key.installation) {
      const row = apps.get(key.installation);
      return !!row && permitsKey(row, key, now);
    }
    return !key.parent_key || delegatedBy(key, credentials.get(key.parent_key), now);
  }
  function subscriber(scope: TenantScope, row: Endpoint) {
    if (row.owner.type === 'user') {
      const id = row.owner.subject;
      return subscriberMember(scope, row, effective(id), roles.get(id));
    }
    const key = credentials.get(row.owner.key);
    return !!key && subscriberKey(scope, row, key, now) && delegated(key);
  }

  return {
    object: 'access_report', account: review.account.account, company: review.company.company, reviewed_by: review.reviewer,
    coverage: { modes, account_keys: review.accountKeys ? 'included' : 'not_authorized' },
    people: [...new Set([...members.keys(), ...roles.keys()])].sort().map(subject => {
      const row = members.get(subject);
      return { subject, company_role: row?.role ?? null, scopes: row?.scopes ?? null, account_role: roles.get(subject) ?? null,
        version: row ? row.version ?? 1 : null, company_status: !row ? 'none' : effective(subject) ? 'active' : 'expired',
        access_expires_at: row?.access_expires_at ?? null };
    }),
    invitations: data.invitations.filter(row => Date.parse(row.expires_at) > now).sort(byId).map(row => ({
      id: row.id, role: row.role, scopes: row.scopes ?? null, created: row.created, expires_at: row.expires_at,
      access_expires_at: row.access_expires_at ?? null, grant_active: authority(row),
      grantor: row.grantor.role === 'management_key' ? keyActor(row.grantor.key) : person(row.grantor.subject),
    })),
    installations: [...apps.values()].sort(byId).map(row => ({
      id: row.id, mode: row.livemode ? 'live' : 'test', scopes: row.scopes, status: stateOf(row, now), created: row.created,
      created_by: row.created_by, version: row.version, expires_at: row.expires_at, revoked_at: row.revoked_at,
    })),
    keys: [...data.credentials, ...data.accountCredentials].filter(key => !key.mode || modes.includes(key.mode)).sort(byId).map(key => ({
      id: key.id, owner: key.company ? 'company' : 'account', kind: key.kind, mode: key.mode, agent: key.agent,
      scopes: key.scopes, grantable_modes: key.grantable_modes, grantable_scopes: key.grantable_scopes,
      installation: key.installation ?? null, parent_key: key.parent_key ?? null, created: key.created, version: key.version,
      created_by: key.created_by.role === 'management_key' ? keyActor(key.created_by.id) : person(key.created_by.id),
      expires_at: key.expires_at ?? null, revoked_at: key.revoked_at ?? null, previous_expires_at: key.previous_expires_at ?? null,
      status: key.revoked_at ? 'revoked' : !activeKey(key, now) ? 'expired' : delegated(key) ? 'active' : 'disabled',
    })),
    webhooks: data.partitions.flatMap(({ scope, hooks }) => hooks.map(row => ({
      id: row.id, mode: scope.mode, owner: row.owner.type === 'api_key' ? keyActor(row.owner.key) : person(row.owner.subject),
      enabled_events: row.enabled_events, installation: row.installation ?? null, status: row.status, disabled_reason: row.disabled_reason,
      grant_active: subscriber(scope, row), previous_until: row.previous?.until ?? null, secret_version: row.secret_version,
      created: row.created, version: row.version,
    }))).sort(byId),
  };
}

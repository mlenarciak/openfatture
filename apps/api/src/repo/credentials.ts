/** API key records are owned by one company or one account. A global digest points to an owner but
 * cannot authenticate on its own. Never store a secret or put it in an event or audit record.
 */
import { createHash } from 'node:crypto';
import { absentOrExpired, ttlFor } from './ttl.js';
import {
  ConditionFailedError, TransactionConflictError, when, type Condition, type Item, type KeyValueStore, type WriteOp,
} from '@openfatture/storage';
import {
  activeKey, credentialRecord, grantorSchema, keyPrefix, manageableChild, managementAllows, managementCheck, managementOf, policyHash,
  type CredentialRecord, type Grantor,
} from './credential-policy.js';
import { grantCondition, grantHash, installationOf, installationScope, permitsKey, type Installation } from './installations.js';
import { apiKeyLookupSchema, entityOf } from './entities.js';
import { InvalidKeyError, keys } from './keys.js';
import { assertIssued, owns, sharedStamp, type AccountScope, type TenantScope } from './scope.js';
import type { Actor } from './unit-of-work.js';
import type { AccessMutation, AccessOp } from './team.js';
import type { ListRequest } from './cursor.js';

export const keyList = (scope: TenantScope | AccountScope, page: Pick<ListRequest, 'limit' | 'cursor'>): ListRequest => ({
  binding: { list: 'api_keys', scope, filters: {} }, limit: page.limit, ...(page.cursor !== undefined ? { cursor: page.cursor } : {}),
  query: { pk: 'company' in scope ? keys.company(scope).pk : keys.account(scope).pk, sk: { prefix: 'KEY#' }, order: 'desc' },
});

export const credentialKey = (scope: TenantScope | AccountScope, id: string) =>
  'company' in scope ? keys.companyKey(scope, id) : keys.accountKey(scope, id);

export function keyOf(scope: TenantScope | AccountScope, item: Item): CredentialRecord | undefined {
  assertIssued(scope);
  if (!owns(scope, item)) return;
  const parsed = entityOf(credentialRecord, item);
  const expected = credentialKey(scope, parsed.id);
  if (item.pk !== expected.pk || item.sk !== expected.sk || parsed.account !== scope.account
    || parsed.company !== ('company' in scope ? scope.company : undefined)) return;
  if (parsed.kind === 'management' && policyHash(managementOf(parsed)) !== parsed.policy_hash) return;
  return parsed;
}

/** One delegation rule for authorization and offline projections of a company’s access graph. */
export function delegatedBy(record: CredentialRecord, parent: CredentialRecord | undefined, now: number) {
  return !!(parent?.kind === 'management' && activeKey(parent, now) && manageableChild(managementOf(parent), record));
}

export class CredentialReader {
  constructor(private readonly kv: KeyValueStore) {}

  async get(scope: AccountScope | TenantScope, id: string) {
    assertIssued(scope);
    const item = await this.kv.get(credentialKey(scope, id));
    return item && keyOf(scope, item);
  }

  async installation(scope: AccountScope | TenantScope, record: CredentialRecord) {
    if (!record.installation || !record.mode || !('company' in scope) || record.company !== scope.company) return;
    const target = installationScope(scope, record.mode);
    return installationOf(target, await this.kv.get(keys.entity(target, 'INS', record.installation)));
  }

  /** No positive cache. Expiry, revocation or a missing delegating key disable children on the next request. */
  async parentActive(scope: AccountScope | TenantScope, record: CredentialRecord, now: number) {
    if (record.installation) {
      const row = await this.installation(scope, record);
      return !!row && permitsKey(row, record, now);
    }
    if (!record.parent_key) return true;
    if (!('company' in scope)) return false;
    return delegatedBy(record, await this.get(scope, record.parent_key), now);
  }

  /** Best effort under concurrent use. The condition makes a warm burst cost at most one successful write a minute.
   * Guard against a concurrent rotation. Never put a record here or overwrite a lifecycle change.
   */
  async recordUse(scope: AccountScope | TenantScope, record: CredentialRecord, now: number) {
    assertIssued(scope);
    if (record.last_used_at && Date.parse(record.last_used_at) > now - 60_000) return;
    try {
      await this.kv.update(credentialKey(scope, record.id), { set: { last_used_at: new Date(now).toISOString() } },
        when.and(when.eq('id', record.id), when.eq('version', record.version), when.notExists('revoked_at'),
          when.or(when.notExists('last_used_at'), when.le('last_used_at', new Date(now - 60_000).toISOString()))));
    } catch (error) {
      if (!(error instanceof ConditionFailedError || error instanceof TransactionConflictError)) throw error;
    }
  }
}

export type CredentialCommand = { installation?: Installation; grantor: Grantor; presentedDigest?: string; once?: string; record: CredentialRecord } & (
  | { kind: 'create' }
  | { kind: 'rotate'; digest: string; last4: string; overlap_hours: number }
  | { kind: 'revoke' }
);
const refuse = (message: string): never => { throw new InvalidKeyError(message); };
const actorId = (grantor: Grantor) => grantor.role === 'management_key' ? grantor.key : grantor.subject;
const scopeNeeded = { create: 'keys:create', rotate: 'keys:rotate', revoke: 'keys:revoke' } as const;

export function verifyCredentialChange(command: CredentialCommand, sandbox: boolean, now: number) {
  const { grantor, record, kind } = command;
  if (kind !== 'revoke' && !activeKey(record, now)) return false;
  if (record.revoked_at) return false;
  if (record.company && sandbox && (record.mode === 'live' || record.grantable_modes.includes('live'))) return false;
  if (kind === 'create' && (record.created_by.id !== actorId(grantor) || record.created_by.role !== grantor.role
    || record.version !== 1 || record.previous_digest || record.rolled_at || record.last_used_at)) return false;
  if (record.installation && kind !== 'revoke' &&
    (grantor.role !== 'owner' || !command.installation || !permitsKey(command.installation, record, now))) return false;
  if (grantor.role === 'management_key') {
    if (!record.company || record.kind !== 'operational' || !managementAllows(grantor, scopeNeeded[kind])) return false;
    // A revoke-only service may shut down any operational key here. A roll returns a secret, so only
    // the same issuing management key may rotate its own children, still within its ceiling.
    return kind === 'revoke' || !!manageableChild(grantor, record);
  }
  if (kind === 'create' && record.parent_key) return false;
  if (!record.company) return grantor.role === 'account_owner' || grantor.role === 'account_admin';
  return record.kind !== 'management' || grantor.role === 'owner';
}

export function credentialMutation(scope: TenantScope, actor: Actor, command: CredentialCommand, now: number): AccessMutation {
  assertIssued(scope);
  const record = credentialRecord.parse(command.record);
  const grantor = grantorSchema.parse(command.grantor);
  const { id, account, company, version } = record;
  if (account !== scope.account || (company && company !== scope.company)) refuse('Credential belongs to a different tenant');
  if (record.kind === 'management' && policyHash(managementOf(record)) !== record.policy_hash) refuse('Invalid management policy');
  if (!verifyCredentialChange({ ...command, record, grantor }, scope.mode === 'test', now)) refuse('Credential change denied');
  const entries: AccessOp[] = [];
  const add = (label: string, op: WriteOp) => entries.push({ label, op });
  if (grantor.role === 'management_key') {
    if (actor.type !== 'api_key' || actor.agent || actor.key !== grantor.key || !command.presentedDigest) refuse('Invalid management actor');
    add('authority', managementCheck(scope, grantor, now, command.presentedDigest));
  } else {
    if (actor.type !== 'user' || actor.subject !== grantor.subject) refuse('Invalid credential manager');
    const check = grantor.role.startsWith('account_') ? keys.accountMember(scope, grantor.subject) : keys.companyMember(scope, grantor.subject);
    add('authority', { check, when: when.and(when.eq('subject', grantor.subject), when.eq('role', grantor.role)) });
    // A person rotating a disabled child must never receive a fresh, unusable secret.
    if (command.kind === 'rotate' && record.parent_key) {
      add('parent', { check: keys.companyKey(scope, record.parent_key), when: when.and(when.eq('kind', 'management'),
        when.eq('account', account), when.eq('company', scope.company), when.notExists('revoked_at'),
        when.or(when.notExists('expires_at'), when.gt('expires_at', new Date(now).toISOString()))) });
    }
  }

  if (record.installation && command.kind !== 'revoke') {
    const target = installationScope(scope, record.mode!);
    add('parent', { check: keys.entity(target, 'INS', record.installation),
      when: when.and(grantCondition(target, record.installation, new Date(now).toISOString()), when.eq('policy_hash', grantHash(command.installation!))) });
  }

  const key = company ? keys.companyKey(scope, id) : keys.accountKey(scope, id);
  if (command.kind !== 'revoke' && command.once) {
    // A one-time secret cannot be replayed. A retry gets a conflict and cannot mint a second key.
    const fingerprint = createHash('sha256').update(JSON.stringify([command.kind, actor.type, actorId(grantor),
      command.kind === 'rotate' ? id : null, command.once])).digest('hex');
    add('once', { put: { pk: key.pk, sk: 'KEYONCE#' + fingerprint, tenant: company ? sharedStamp(scope) : { account },
      key: id, ...ttlFor('idempotency', now) }, when: absentOrExpired(now) });
  }
  const putLookup = (digest: string) => add('lookup', {
    put: { ...keys.apiKeyLookup(digest), ...apiKeyLookupSchema.parse({
      object: 'api_key_lookup', key: id, account, ...(company ? { company } : {}), prefix: keyPrefix(record),
    }) },
    when: when.itemAbsent,
  });
  const owner = company ? when.eq('company', company) : when.notExists('company');
  const owned = when.and(when.eq('account', account), owner);
  const dropLookup = (digest: string) => add('lookup', { delete: keys.apiKeyLookup(digest), when: when.and(owned, when.eq('key', id)) });
  const at = new Date(now).toISOString();
  const match: Condition = when.and(owned, when.eq('id', id), when.eq('digest', record.digest),
    when.eq('version', version), when.notExists('revoked_at'));
  const details = { kind: record.kind, mode: record.mode, scopes: record.scopes, grantor: grantor.role,
    ...(record.installation ? { installation: record.installation } : {}),
    ...(record.parent_key ? { parent_key: record.parent_key } : {}),
    ...(record.kind === 'management' ? { grantable_scopes: record.grantable_scopes, grantable_modes: record.grantable_modes } : {}) };
  if (command.kind === 'create') {
    if (Math.abs(Date.parse(record.created) - now) > 60_000) refuse('Invalid creation date');
    add('version', { put: { ...key, tenant: company ? sharedStamp(scope) : { account }, ...record }, when: when.itemAbsent });
    putLookup(record.digest);
  } else {
    if (record.previous_digest) dropLookup(record.previous_digest);
    if (command.kind === 'revoke') {
      dropLookup(record.digest);
      add('version', { update: key, changes: { set: { revoked_at: at, version: version + 1 }, remove: ['previous_digest', 'previous_expires_at'] }, when: match });
    } else {
      const { digest, last4, overlap_hours } = command;
      if (!Number.isInteger(overlap_hours) || overlap_hours < 0 || overlap_hours > 168 || !/^[0-9A-Za-z]{4}$/.test(last4)) refuse('Invalid rotation');
      const until = Math.min(now + overlap_hours * 3600000, record.expires_at ? Date.parse(record.expires_at) : Infinity);
      if (!overlap_hours) dropLookup(record.digest);
      putLookup(digest);
      add('version', { update: key, when: match, changes: {
        set: { rolled_at: at, version: version + 1, digest, last4,
          ...(overlap_hours ? { previous_digest: record.digest, previous_expires_at: new Date(until).toISOString() } : {}) },
        ...(!overlap_hours ? { remove: ['previous_digest', 'previous_expires_at'] } : {}),
      } });
    }
  }
  const action = ({ create: 'api_key.created', rotate: 'api_key.rolled', revoke: 'api_key.revoked' } as const)[command.kind];
  return { entries, event: { type: action, object: { object: 'api_key', id, account, company: company ?? null, kind: record.kind, mode: record.mode } },
    audit: { action, target: id, details: { ...details, ...(command.kind === 'rotate' ? { overlap_hours: command.overlap_hours } : {}) } } };
}

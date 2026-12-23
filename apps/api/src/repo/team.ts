/** Team administration has three carefully delimited cross-partition writes. An invitation owns one
 * company/email slot, an ID pointer and the matching mailbox pointer. Membership always has both edges.
 * Nothing supplied by an HTTP client is ever used as a table key or a condition without validation.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { when, type Condition, type Key, type KeyValueStore, type Value, type WriteOp } from '@openfatture/storage';
import { DRAFT_SCOPES } from '@openfatture/domain/access';
import {
  accountMemberSchema, COMPANY_ROLES, companyMemberSchema, employeeScopes, entityOf, membershipItems, subject,
  type AccountRole, type CompanyMember, type CompanyRole,
} from './entities.js';
import { grantorSchema, managementAllows, managementCheck, manageableMember, type Grantor } from './credential-policy.js';
import { keys, InvalidKeyError, partition } from './keys.js';
import { assertIssued, COMPANY_ID, owns, sharedStamp, type AccountScope, type TenantScope } from './scope.js';
import { absentOrExpired, epochSeconds, ttlFor } from './ttl.js';
import type { Actor, AuditInput, EventInput } from './unit-of-work.js';
import type { ListRequest } from './cursor.js';

export const JOIN_ID = /^join_[0-9A-HJKMNP-TV-Z]{26}$/;
const joinId = z.string().regex(JOIN_ID);
export const invitationAddress = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const invitationSchema = z.strictObject({
  object: z.literal('invitation'), id: joinId, company: z.string().regex(COMPANY_ID),
  email: z.email().max(254), role: z.enum(COMPANY_ROLES).exclude(['owner']), scopes: employeeScopes.optional(),
  created: z.iso.datetime(), expires_at: z.iso.datetime(), access_expires_at: z.iso.datetime().optional(), grantor: grantorSchema,
}).refine(record => (record.role === 'member') === !!record.scopes)
  .refine(record => !record.access_expires_at || (record.role !== 'admin' && Date.parse(record.expires_at) <= Date.parse(record.access_expires_at)));
export type Invitation = z.output<typeof invitationSchema>;
export const grantFields = { role: z.enum(COMPANY_ROLES), scopes: employeeScopes.optional() };
type Grant = Pick<CompanyMember, 'role' | 'scopes' | 'access_expires_at'>;
/** Invitations have a storage TTL in seconds. Accepted memberships are retained even after expiry. */
export function invitationLifetime(created: number, accessExpiresAt?: string) {
  const full = ttlFor('invitation', created);
  return accessExpiresAt ? { ttl: Math.min(full.ttl, epochSeconds(Date.parse(accessExpiresAt))) } : full;
}
export function normalizeGrant<T extends Grant>(grant: T) {
  if (grant.role !== 'member' && grant.scopes) throw new InvalidKeyError('Only a member has custom permissions');
  if (grant.access_expires_at && (grant.role === 'admin' || grant.role === 'owner')) throw new InvalidKeyError('Manager roles cannot be temporary');
  return { role: grant.role, ...(grant.access_expires_at ? { access_expires_at: grant.access_expires_at } : {}), ...(grant.role === 'member' ? { scopes: employeeScopes.parse(grant.scopes ?? DRAFT_SCOPES) } : {}) };
}

const mailboxKey = (email: string) => 'INBOX#' + createHash('sha256').update(invitationAddress.parse(email)).digest('hex');
const inboxPointer = (email: string, id: string): Key => ({ pk: mailboxKey(email), sk: 'JOIN#' + joinId.parse(id) });
const companyPointer = (scope: TenantScope, id: string): Key => ({ pk: keys.company(scope).pk, sk: 'JOIN#' + joinId.parse(id) });

export const teamList = (scope: TenantScope, list: 'members' | 'invitations', page: Pick<ListRequest, 'limit' | 'cursor'>): ListRequest => ({
  binding: { list, scope, filters: {} }, query: { pk: keys.company(scope).pk, sk: { prefix: list === 'members' ? 'MEMBER#' : 'INVITE#' } },
  limit: page.limit, ...(page.cursor !== undefined ? { cursor: page.cursor } : {}),
});

/** Project only access changes from the company's existing 30-day event stream. Account keys have
 * company=null, even though their audit event is written in the administrator's current company.
 */
export const accessEvent = z.object({
  id: z.string().regex(/^evt_[0-9A-HJKMNP-TV-Z]{26}$/), created: z.iso.datetime(),
  type: z.enum(['invitation.created', 'invitation.revoked', 'invitation.declined', 'member.joined', 'member.updated', 'member.removed',
    'api_key.created', 'api_key.rolled', 'api_key.revoked']),
  actor: z.union([z.object({ type: z.literal('user'), subject }), z.object({ type: z.literal('api_key'), key: subject })]),
  data: z.object({ object: z.object({ company: z.string().regex(COMPANY_ID), id: subject, role: z.enum(COMPANY_ROLES).optional(),
    previous_role: z.enum(COMPANY_ROLES).optional(), access_expires_at: z.iso.datetime().optional(), previous_access_expires_at: z.iso.datetime().optional(), kind: z.enum(['operational', 'management']).optional(), scopes: employeeScopes.optional() }) }),
});
export const accessEventList = (scope: TenantScope, page: Pick<ListRequest, 'limit' | 'cursor'>): ListRequest => ({
  binding: { list: 'access_events', scope, filters: {} }, query: { pk: partition(scope), sk: { prefix: 'EVT#' }, order: 'desc' },
  limit: page.limit, ...(page.cursor !== undefined ? { cursor: page.cursor } : {}),
  keep: row => {
    if (typeof row.type !== 'string' || !/^(?:api_key|invitation|member)\./.test(row.type)) return false;
    const parsed = accessEvent.safeParse(row);
    return parsed.success && parsed.data.data.object.company === scope.company;
  },
});

/** Unscoped inbox pointers contain only an ID and a company. Re-check the actual invitation under that company's
 * scope before showing anything, even a display name. An ID is never a bearer credential.
 */
export class TeamReader {
  constructor(private readonly kv: KeyValueStore) {}

  async inbox(email: string, id?: string): Promise<Array<{ company: string; id: string }>> {
    const pk = mailboxKey(email);
    const items = id ? [await this.kv.get(inboxPointer(email, id))]
      : (await this.kv.query({ pk, sk: { prefix: 'JOIN#' }, limit: 100, consistent: true, order: 'desc' })).items;
    return items.flatMap(item => item && item.pk === pk && typeof item.company === 'string' && COMPANY_ID.test(item.company)
      && typeof item.id === 'string' && JOIN_ID.test(item.id) && item.sk === 'JOIN#' + item.id
      ? [{ company: item.company, id: item.id }] : []);
  }

  async invitation(scope: TenantScope, id: string, email?: string): Promise<Invitation | undefined> {
    assertIssued(scope);
    if (!email) {
      const pointer = await this.kv.get(companyPointer(scope, id));
      if (!pointer || !owns(scope, pointer) || typeof pointer.email !== 'string') return undefined;
      email = pointer.email;
    }
    const row = await this.kv.get(keys.invitation(scope, email));
    if (!row || !owns(scope, row)) return undefined;
    const invitation = entityOf(invitationSchema, row);
    return invitation.id === id && invitation.company === scope.company && invitation.email === email ? invitation : undefined;
  }

  /** Account access is independent of company membership. The team screen must make both visible. */
  async administrators(scope: AccountScope): Promise<Record<string, AccountRole>> {
    assertIssued(scope);
    const roles: Array<[string, AccountRole]> = [];
    for (let after: Record<string, string> | undefined; roles.length < 1000;) {
      const page = await this.kv.query({ pk: keys.account(scope).pk, sk: { prefix: 'MEMBER#' }, limit: 100, consistent: true, ...(after ? { after } : {}) });
      for (const row of page.items) {
        if (!owns(scope, row)) continue;
        const member = entityOf(accountMemberSchema, row);
        if (row.sk === keys.accountMember(scope, member.subject).sk) roles.push([member.subject, member.role]);
      }
      if (!page.next) break;
      after = page.next;
    }
    return Object.fromEntries(roles);
  }
}

export type TeamCommand = { presentedDigest?: string } & (
  | { kind: 'invite'; invitation: Invitation }
  | { kind: 'accept' | 'decline'; invitation: Invitation; email: string }
  | { kind: 'cancel'; invitation: Invitation; grantor: Grantor }
  | { kind: 'change'; member: CompanyMember; grant: Grant | null; grantor: Grantor });
export type AccessOp = { op: WriteOp; label: string };
export type AccessMutation = { entries: AccessOp[]; event: EventInput; audit: AuditInput };
const invalid = (message: string): never => { throw new InvalidKeyError(message); };
const roleCondition = (role: CompanyRole | AccountRole, sub: string) => when.and(when.eq('role', role), when.eq('subject', sub));

/** Recheck the grantor's authority in the same transaction. In particular two owners demoting one another
 * cannot leave the company with no owner. An account admin cannot change who owns an individual company.
 */
function authority(scope: TenantScope, input: Grantor, grants: readonly Grant[], operation: 'members:invite' | 'members:write', now: number, presentedDigest?: string): AccessOp {
  const grantor = grantorSchema.parse(input);
  if (grantor.role === 'management_key') {
    if (!managementAllows(grantor, operation) || !grants.every(grant => manageableMember(grantor, grant))) invalid('Outside the delegation ceiling');
    return { op: managementCheck(scope, grantor, now, presentedDigest), label: 'authority' };
  }
  if (grantor.role !== 'owner' && grants.some(({ role }) => role === 'owner' || role === 'admin')) invalid('Only owners manage privileged roles');
  const check = grantor.role.startsWith('account_') ? keys.accountMember(scope, grantor.subject) : keys.companyMember(scope, grantor.subject);
  return { op: { check, when: roleCondition(grantor.role, grantor.subject) }, label: 'authority' };
}

export function teamMutation(scope: TenantScope, actor: Actor, command: TeamCommand, now: number): AccessMutation {
  assertIssued(scope);
  if (actor.type === 'system') throw new InvalidKeyError('A team change needs an authorized manager or the recipient');
  const entries: AccessOp[] = [];
  const add = (label: string, op: WriteOp) => entries.push({ label, op });
  const result = (type: EventInput['type'], target: string, details: Record<string, Value>): AccessMutation => ({
    entries, audit: { action: type, target, details },
    event: { type, object: { object: type.startsWith('member.') ? 'company_member' : 'invitation', id: target, company: scope.company, ...details } },
  });
  const authorize = (grantor: Grantor, grants: Grant[], operation: 'members:invite' | 'members:write') => {
    if (grantor.role === 'management_key') {
      if (actor.type !== 'api_key' || actor.agent || grantor.key !== actor.key || !command.presentedDigest) invalid('Invalid management actor');
    } else if (actor.type !== 'user' || grantor.subject !== actor.subject) invalid('A grantor must be the actor');
    entries.push(authority(scope, grantor, grants, operation, now, command.presentedDigest));
  };
  if (command.kind === 'change') {
    const before = companyMemberSchema.parse(command.member);
    if (actor.type === 'user' && actor.subject === before.subject) invalid('Self-modification is forbidden');
    const grant = command.grant ? normalizeGrant(command.grant) : null;
    const previous = { previous_role: before.role, ...(before.access_expires_at ? { previous_access_expires_at: before.access_expires_at } : {}) };
    authorize(command.grantor, grant ? [before, grant] : [before], 'members:write');
    add('inherited', { check: keys.accountMember(scope, before.subject), when: when.itemAbsent });
    const onMember = when.and(roleCondition(before.role, before.subject), when.eq('created', before.created),
      before.access_expires_at ? when.eq('access_expires_at', before.access_expires_at) : when.notExists('access_expires_at'),
      before.version === undefined ? when.notExists('version') : when.eq('version', before.version));
    const onMirror = when.and(when.eq('account', scope.account), when.eq('company', scope.company), when.eq('role', before.role));
    if (!grant) {
      add('member', { delete: keys.companyMember(scope, before.subject), when: onMember });
      add('mirror', { delete: keys.membership(before.subject, scope), when: onMirror });
      return result('member.removed', before.subject, previous);
    }
    const [member, mirror] = membershipItems(scope, before.subject, grant.role, before.created);
    const next = companyMemberSchema.parse({ object: 'company_member', subject: before.subject, created: before.created,
      ...(before.email ? { email: before.email } : {}), ...grant, version: (before.version ?? 1) + 1 });
    add('member', { put: { ...member, ...next }, when: onMember });
    add('mirror', { put: mirror, when: onMirror });
    return result('member.updated', before.subject, { ...previous, ...grant });
  }

  const invite = invitationSchema.parse(command.invitation);
  if (invite.company !== scope.company || invite.email !== invitationAddress.parse(invite.email)) invalid('Invitation outside its company or mailbox');
  const { id, email, role, grantor } = invite;
  // Bind the immutable grant to the ID pointer. Even a stale or altered command cannot accept a
  // different set of permissions under an otherwise valid invitation.
  const grantHash = createHash('sha256').update(JSON.stringify([id, role, invite.scopes, grantor, invite.expires_at,
    ...(invite.access_expires_at ? [invite.access_expires_at] : [])])).digest('hex');
  const primary = keys.invitation(scope, email);
  const pointer = companyPointer(scope, id);
  const inbox = inboxPointer(email, id);
  const tenant = sharedStamp(scope);
  if (command.kind === 'invite') {
    authorize(grantor, [invite], 'members:invite');
    const created = Date.parse(invite.created);
    const ttl = invitationLifetime(created, invite.access_expires_at);
    if (Math.abs(now - created) > 60_000 || ttl.ttl * 1000 !== Date.parse(invite.expires_at)) invalid('Invalid invitation lifetime');
    const day = invite.created.slice(0, 10);
    add('quota', {
      update: { pk: primary.pk, sk: 'INVITES_DAY#' + day },
      changes: { add: { total: 1 }, set: { tenant, ...ttlFor('invitation', created) } },
      when: when.or(when.itemAbsent, when.lt('total', 20)),
    });
    add('pending', { put: { ...primary, ...invite, tenant, ...ttl }, when: absentOrExpired(now) });
    add('pointer', { put: { ...pointer, tenant, id, email, grant_hash: grantHash, ...ttl }, when: when.itemAbsent });
    add('mailbox', { put: { ...inbox, id, company: scope.company, ...ttl }, when: when.itemAbsent });
    return result('invitation.created', id, normalizeGrant(invite));
  }
  const available: Condition = when.and(when.eq('id', id), when.eq('company', scope.company), when.eq('email', email),
    when.eq('role', role), when.gt('ttl', epochSeconds(now)));
  add('pending', { delete: primary, when: available });
  add('pointer', { delete: pointer, when: when.and(when.eq('id', id), when.eq('email', email), when.eq('grant_hash', grantHash)) });
  add('mailbox', { delete: inbox, when: when.and(when.eq('id', id), when.eq('company', scope.company)) });
  if (command.kind === 'cancel') {
    authorize(command.grantor, [invite], 'members:invite');
    return result('invitation.revoked', id, { role });
  }
  if (actor.type !== 'user') throw new InvalidKeyError('Only a signed-in person may respond');
  const sub = actor.subject;
  if (email !== command.email) invalid('Invitation belongs to a different mailbox');
  if (command.kind === 'decline') return result('invitation.declined', id, { role });
  if (grantor.role !== 'management_key' && sub === grantor.subject) invalid('Cannot accept your own invitation');
  entries.push(authority(scope, grantor, [invite], 'members:invite', now));
  const [member, mirror] = membershipItems(scope, sub, role, new Date(now).toISOString());
  add('inherited', { check: keys.accountMember(scope, sub), when: when.itemAbsent });
  add('member', { put: { ...member, email, ...normalizeGrant(invite), version: 1 }, when: when.itemAbsent });
  add('mirror', { put: mirror, when: when.itemAbsent });
  return result('member.joined', sub, { invitation: id, ...normalizeGrant(invite) });
}

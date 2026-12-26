import { opKey, when, type WriteOp } from '@openfatture/storage';
import type { CompanyMember } from './entities.js';
import { keys } from './keys.js';
import type { TenantScope } from './scope.js';
import type { Actor } from './unit-of-work.js';

/** Request-local authority stays out of stored actors, audit logs, jobs and event payloads. */
export class SessionGrantChanged extends Error {}
type Grant = Pick<CompanyMember, 'subject' | 'role' | 'version' | 'created' | 'access_expires_at'> & { account: string; company: string };
const grants = new WeakMap<Actor, Grant>();
export function bindSessionGrant(actor: Actor, scope: TenantScope, member: CompanyMember) {
  if (actor.type !== 'user' || actor.subject !== member.subject || grants.has(actor)) throw new SessionGrantChanged();
  if (member.role === 'owner' || member.role === 'admin') return; // Cannot hold a temporary grant.
  const { subject, role, created, version, access_expires_at } = member;
  grants.set(actor, { account: scope.account, company: scope.company, subject, role, created,
    ...(version ? { version } : {}), ...(access_expires_at ? { access_expires_at } : {}) });
}

export function sessionGrant(actor: Actor, scope: TenantScope): Readonly<Grant> | undefined {
  const grant = grants.get(actor);
  if (grant && (grant.account !== scope.account || grant.company !== scope.company)) throw new SessionGrantChanged();
  return grant;
}

/** One condition per member. A command may already check that row, e.g. the correspondence author. */
export function guardSessionMutation(grant: Grant, scope: TenantScope, entries: { label: string; op: WriteOp }[]) {
  const key = keys.companyMember(scope, grant.subject);
  const proof = when.and(when.eq('subject', grant.subject), when.eq('role', grant.role), when.eq('created', grant.created),
    grant.version ? when.eq('version', grant.version) : when.notExists('version'),
    grant.access_expires_at ? when.eq('access_expires_at', grant.access_expires_at) : when.notExists('access_expires_at'));
  const current = entries.find(entry => {
    const target = opKey(entry.op);
    return key.pk === target.pk && key.sk === target.sk;
  });
  if (current && !('check' in current.op)) throw new SessionGrantChanged();
  const entry = { label: 'session-grant', op: { check: key, when: current?.op.when ? when.and(proof, current.op.when) : proof } };
  if (current) Object.assign(current, entry);
  else entries.push(entry);
}

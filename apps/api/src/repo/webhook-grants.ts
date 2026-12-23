import type { Repository } from './index.js';
import { accountScope, type TenantScope } from './scope.js';
import type { AccountRole, CompanyMember } from './entities.js';
import { activeKey, type CredentialRecord } from './credential-policy.js';
import { authorize, type AuthzSubject } from '../v1/authz.js';
import { resourceAction, type Topic, type Endpoint } from './webhooks.js';

export const allowedTopic = (subject: AuthzSubject, type: Topic) => authorize(subject, resourceAction(type)).allowed &&
  (type !== 'receivable.updated' && type !== 'payable.updated' || authorize(subject, 'collections.read').allowed);
export const canSee = (subject: AuthzSubject, row: Endpoint) =>
  row.enabled_events.every(type => allowedTopic(subject, type));

/** Callers also check the key’s parent and obtain the effective (unexpired) membership. */
export function subscriberKey(scope: TenantScope, endpoint: Endpoint, key: CredentialRecord | undefined, now: number) {
  if (!key || endpoint.owner.type !== 'api_key' || key.id !== endpoint.owner.key ||
    key.account !== scope.account || key.company !== scope.company || key.installation !== endpoint.installation ||
    key.mode !== scope.mode || key.kind !== 'operational' || !activeKey(key, now)) return false;
  const subject: AuthzSubject = { kind: 'key', mode: scope.mode, owner: 'company', scopes: key.scopes, agent: key.agent };
  return authorize(subject, 'webhooks.manage').allowed && canSee(subject, endpoint);
}
export function subscriberMember(scope: TenantScope, endpoint: Endpoint, member?: CompanyMember, role?: AccountRole) {
  if (endpoint.owner.type !== 'user' || endpoint.installation || (!member && !role) ||
    (member && member.subject !== endpoint.owner.subject)) return false;
  const subject: AuthzSubject = { kind: 'person', mode: scope.mode, ...(role ? { account_role: role } : {}),
    ...(member ? { role: member.role, ...(member.scopes ? { scopes: member.scopes } : {}) } : {}) };
  return authorize(subject, 'webhooks.manage').allowed && canSee(subject, endpoint);
}

/** Recheck the stable grant on every attempt. Rotating a secret is harmless. Expiration, a revoked parent
 * or losing the role stops the next claim without touching the event or the invoice. */
export async function activeSubscriber(repo: Repository, scope: TenantScope, endpoint: Endpoint, now: number): Promise<boolean> {
  const company = await repo.company(scope);
  if (!company || company.account !== scope.account || (company.sandbox_only && scope.mode !== 'test')) return false;
  const owner = endpoint.owner;
  if (owner.type === 'api_key') {
    const key = await repo.credentials.get(scope, owner.key);
    return !!key && subscriberKey(scope, endpoint, key, now) && repo.credentials.parentActive(scope, key, now);
  }
  if (endpoint.installation) return false;
  const [member, role] = await Promise.all([
    repo.companyMember(scope, owner.subject), repo.accountRole(accountScope(scope.account), owner.subject),
  ]);
  return subscriberMember(scope, endpoint, member, role);
}

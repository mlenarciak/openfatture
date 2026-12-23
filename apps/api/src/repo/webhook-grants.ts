import type { Repository } from './index.js';
import { accountScope, type TenantScope } from './scope.js';
import { activeKey } from './credential-policy.js';
import { authorize, type AuthzSubject } from '../v1/authz.js';
import { resourceAction, type Topic, type Endpoint } from './webhooks.js';

export const allowedTopic = (subject: AuthzSubject, type: Topic) => authorize(subject, resourceAction(type)).allowed &&
  (type !== 'receivable.updated' && type !== 'payable.updated' || authorize(subject, 'collections.read').allowed);
export const canSee = (subject: AuthzSubject, row: Endpoint) =>
  row.enabled_events.every(type => allowedTopic(subject, type));

/** Recheck the stable grant on every attempt. Rotating a secret is harmless. Expiration, a revoked parent
 * or losing the role stops the next claim without touching the event or the invoice. */
export async function activeSubscriber(repo: Repository, scope: TenantScope, endpoint: Endpoint, now: number): Promise<boolean> {
  const company = await repo.company(scope);
  if (!company || company.account !== scope.account || (company.sandbox_only && scope.mode !== 'test')) return false;
  const owner = endpoint.owner;
  let subject: AuthzSubject;
  if (owner.type === 'api_key') {
    const key = await repo.credentials.get(scope, owner.key);
    if (!key || key.installation !== endpoint.installation || key.mode !== scope.mode || key.kind !== 'operational' || !activeKey(key, now)
      || !await repo.credentials.parentActive(scope, key, now)) return false;
    subject = { kind: 'key', mode: scope.mode, owner: 'company', scopes: key.scopes, agent: key.agent };
  } else {
    if (endpoint.installation) return false;
    const [member, role] = await Promise.all([
      repo.companyMember(scope, owner.subject), repo.accountRole(accountScope(scope.account), owner.subject),
    ]);
    if (!member && !role) return false;
    subject = { kind: 'person', mode: scope.mode, ...(role ? { account_role: role } : {}),
      ...(member ? { role: member.role, ...(member.scopes ? { scopes: member.scopes } : {}) } : {}) };
  }
  return authorize(subject, 'webhooks.manage').allowed && canSee(subject, endpoint);
}

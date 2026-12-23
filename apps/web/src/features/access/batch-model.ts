import { regexes } from 'zod/v4/core';
import { EMPLOYEE_SCOPES, type EmployeeScope } from '@openfatture/domain/access';
import type { Me, Membership } from './rights';

export const batchRoles = ['member', 'accountant', 'viewer', 'approver'] as const;
export type BatchRole = (typeof batchRoles)[number];
export type Assignment = { role: BatchRole; scopes?: EmployeeScope[]; access_expires_at?: string };
export type Plan = {
  subject: string; selected: Membership[]; addresses: string[]; grant: Assignment; mail: boolean; locale: 'it' | 'en';
};
type Proposal = Omit<Plan, 'addresses' | 'subject'> & { raw: string };
export type Item = { company: string; email: string; status: Status; id?: string };
export type Status = 'ready' | 'existing' | 'pending' | 'in_app' | 'submitted' | 'unavailable' | 'uncertain' | 'rate_limited'
  | 'denied' | 'stopped' | 'failed' | 'changed';
export type Directory = { members: Set<string>; invitations: Set<string> };
export function manages(company: Membership) {
  return company.role === 'owner' || company.role === 'admin';
}

/** Keep the exact set of companies and the human actor fixed between review and execution. */
export function authorized(me: Me, plan: Pick<Plan, 'subject' | 'selected'>) {
  if (me.credential.type !== 'session' || !plan.subject || me.user?.subject !== plan.subject || !plan.selected.length) return false;
  return plan.selected.every(row => {
    const current = me.memberships?.companies.filter(item => item.id === row.id) ?? [];
    const company = current[0];
    return current.length === 1 && company && manages(company) && company.role === row.role && company.account === row.account
      && company.display_name === row.display_name && company.sandbox_only === row.sandbox_only && company.live_status === row.live_status;
  });
}

export function propose(me: Me, input: Proposal, self?: string) {
  const { raw, selected, grant, mail, locale } = input;
  const subject = me.user?.subject ?? '';
  if (!authorized(me, { subject, selected }) || selected.length !== new Set(selected.map(item => item.id)).size) return 'business';
  const addresses = raw.split(/[\n,;]+/).map(entry => entry.toLowerCase().trim()).filter(Boolean);
  if (!addresses.length || addresses.some(address => address.length > 254 || !regexes.email.test(address))) return 'email';
  if (addresses.length !== new Set(addresses).size) return 'duplicate';
  if (self && addresses.includes(self.toLowerCase().trim())) return 'self';
  if (addresses.length * selected.length > 20) return 'many';
  if (!batchRoles.includes(grant.role)) return 'permissions';
  if (grant.role === 'member' ? !grant.scopes?.length || grant.scopes.length > 9 || !grant.scopes.every(scope => EMPLOYEE_SCOPES.includes(scope)) ||
    grant.scopes.length !== new Set(grant.scopes).size : grant.scopes !== undefined) return 'permissions';
  return structuredClone({ subject, selected, grant, addresses, mail, locale }) satisfies Plan;
}

export function rowsFor(plan: Plan, directories: Map<string, Directory>): Item[] {
  return plan.selected.flatMap(({ id: company }) => {
    const directory = directories.get(company);
    return plan.addresses.map((email): Item => ({
      company, email, status: !directory ? 'denied' : directory.members.has(email) ? 'existing'
        : directory.invitations.has(email) ? 'pending' : 'ready',
    }));
  });
}

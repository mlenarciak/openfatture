import { createContext, useContext } from 'react';
import { EMPLOYEE_SCOPES, grants, OPERATION_SCOPES, READ_SCOPES, type OperationScope } from '@openfatture/domain/access';
import type { components } from '@/api/v1-schema';

export type Me = components['schemas']['Me'];
export type Membership = NonNullable<Me['memberships']>['companies'][number];
export type Role = Membership['role'];
export type Grant = Pick<Membership, 'role' | 'scopes'>;
export const privileged = (role: Role) => role === 'admin' || role === 'owner';

/** This mirrors the test workspace's UI actions. The API checks every request, including conditional actions. */
export function rightsFor({ role, scopes }: Grant) {
  const manages = privileged(role);
  const permissions: readonly OperationScope[] = manages ? OPERATION_SCOPES
    : role === 'member' ? scopes ?? OPERATION_SCOPES : role === 'approver' ? EMPLOYEE_SCOPES
      : role === 'accountant' || role === 'viewer' ? READ_SCOPES : [];
  const can = (scope: OperationScope) => grants(permissions, scope);
  return {
    manages, owner: role === 'owner',
    profile: can('company:read'), editProfile: can('company:write'),
    customers: can('customers:read'), editCustomers: can('customers:write'),
    products: can('products:read'), editProducts: can('products:write'),
    invoices: can('invoices:read'), draft: can('invoices:write'), issue: can('invoices:issue'), send: can('invoices:send'),
  };
}

export const Rights = createContext<ReturnType<typeof rightsFor> | undefined>(undefined);
export function useRights() {
  const rights = useContext(Rights);
  if (!rights) throw new Error('missing_company_permissions');
  return rights;
}

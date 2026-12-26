import { createContext, useContext } from 'react';
import { EMPLOYEE_SCOPES, grants, OPERATION_SCOPES, READ_SCOPES, type OperationScope } from '@openfatture/domain/access';
import type { components } from '@/api/v1-schema';

export type Me = components['schemas']['Me'];
export type Membership = NonNullable<Me['memberships']>['companies'][number];
export type Role = Membership['role'];
export type Grant = Pick<Membership, 'role' | 'scopes' | 'access_expires_at'>;
export const privileged = (role: Role) => role === 'admin' || role === 'owner';

/** Both read operations accept any company role. A scoped membership grants each separately.
 * The "read" employee preset deliberately omits received invoices. Never infer that scope from invoice access. */
export function monitorRights(me: Me, company: Membership) {
  const { id, role, scopes } = company;
  if (me.credential?.type !== 'session' || !me.user?.subject || !id || company.sandbox_only !== false) return;
  if (!privileged(role) && !['member', 'approver', 'viewer', 'accountant'].includes(role)) return;
  if (scopes !== undefined && (role !== 'member' || !Array.isArray(scopes))) return;
  const outgoing = !scopes || grants(scopes, 'invoices:read');
  const incoming = !scopes || grants(scopes, 'received_invoices:read');
  if (outgoing || incoming) return { outgoing, incoming };
}

/** This mirrors the test workspace's UI actions. The API checks every request, including conditional actions. */
export function rightsFor({ role, scopes }: Grant) {
  const manages = privileged(role);
  const permissions: readonly OperationScope[] = manages ? OPERATION_SCOPES
    : role === 'member' ? scopes ?? OPERATION_SCOPES : role === 'approver' ? EMPLOYEE_SCOPES
      : role === 'accountant' || role === 'viewer' ? READ_SCOPES : [];
  const can = (scope: OperationScope) => grants(permissions, scope);
  const warehouse = manages || role === 'approver' || (role === 'member' && !!scopes);
  const foreign = can('company:read') && (role === 'accountant' || (warehouse && can('self_invoices:read')));
  const recurring = can('invoices:read') && (role === 'accountant' || (warehouse && can('recurring_invoices:read')));
  const manageRecurring = recurring && warehouse && can('recurring_invoices:write');
  const statementReader = manages || role === 'accountant' || (role === 'member' && !!scopes && can('statements:read') &&
    can('invoices:read') && can('received_invoices:read') && can('collections:read'));
  const statementWriter = statementReader && can('statements:write');
  return {
    foreign, recordForeign: foreign && warehouse && can('self_invoices:write'),
    deliveries: role === 'accountant' || (warehouse && can('delivery_notes:read')),
    writeDelivery: warehouse && can('delivery_notes:write'),
    prepareDelivery: warehouse && can('delivery_notes:write') && can('customers:read'),
    issueDelivery: warehouse && can('delivery_notes:issue') && can('customers:read'),
    dispatchDelivery: warehouse && can('delivery_notes:issue'),
    readBilling: (role === 'accountant' || (warehouse && can('delivery_notes:read'))) && can('invoices:read'),
    prepareBilling: warehouse && can('delivery_notes:write') && can('invoices:write') && can('customers:read'),
    recurring, manageRecurring, prepareRecurring: manageRecurring && can('invoices:write') && can('customers:read'),
    quotes: can('quotes:read') || role === 'accountant',
    prepareQuote: can('quotes:write') && can('invoices:read'),
    decideQuote: can('quotes:decide') && (role !== 'member' || !!scopes),
    convertQuote: can('quotes:write') && can('invoices:write'),
    statements: statementReader, importStatements: statementWriter, matchStatements: statementWriter && can('collections:write'),
    manages, owner: role === 'owner',
    profile: can('company:read'), editProfile: can('company:write'),
    customers: can('customers:read'), editCustomers: can('customers:write'),
    products: can('products:read'), editProducts: can('products:write'),
    received: can('received_invoices:read') || role === 'accountant' || role === 'viewer',
    reviewPurchases: can('received_invoices:read') && can('received_invoices:review'),
    communications: can('invoices:read') && (can('communications:read') || role === 'accountant'),
    prepareMessage: can('invoices:read') && can('communications:write'),
    collections: can('collections:read') || role === 'accountant', recordCash: can('collections:write'),
    history: manages || role === 'accountant',
    compare: can('invoice_submissions:read') && can('invoices:read'),
    acknowledge: can('transmissions:write') && can('invoices:read'),
    invoices: can('invoices:read'), draft: can('invoices:write'), issue: can('invoices:issue'), send: can('invoices:send'),
  };
}

export const Rights = createContext<ReturnType<typeof rightsFor> | undefined>(undefined);
export function useRights() {
  const rights = useContext(Rights);
  if (!rights) throw new Error('missing_company_permissions');
  return rights;
}

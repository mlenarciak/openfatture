/** The same vocabulary drives grants, validation, the web permission editor and the API's decision table.
 * A write or issue operation returns its resource. Sending is deliberately possible without reading the invoice.
 */
export const EMPLOYEE_SCOPES = [
  'company:read', 'customers:read', 'customers:write', 'products:read', 'products:write',
  'self_invoices:read', 'self_invoices:write',
  'recurring_invoices:read', 'recurring_invoices:write',
  'quotes:read', 'quotes:write', 'quotes:decide',
  'delivery_notes:read', 'delivery_notes:write', 'delivery_notes:issue',
  'invoices:read', 'invoices:write', 'invoices:issue', 'invoices:send', 'received_invoices:read', 'received_invoices:review', 'events:read', 'transmissions:write', 'invoice_submissions:read', 'statements:read', 'statements:write', 'collections:read', 'collections:write', 'communications:read', 'communications:write',
] as const;
export type EmployeeScope = typeof EMPLOYEE_SCOPES[number];
export const OPERATION_SCOPES = [...EMPLOYEE_SCOPES, 'company:write', 'webhooks:write', 'webhooks:replay', 'exports:read', 'invoice_imports:write', 'usage:read'] as const;
export type OperationScope = typeof OPERATION_SCOPES[number];
export const ACCOUNT_SCOPES = ['companies:read', 'companies:write'] as const;
export const MANAGEMENT_SCOPES = ['members:read', 'members:invite', 'members:write', 'keys:read', 'keys:create', 'keys:rotate', 'keys:revoke'] as const;
export type ManagementScope = typeof MANAGEMENT_SCOPES[number];
export const ALL_SCOPES = [...OPERATION_SCOPES, ...ACCOUNT_SCOPES, ...MANAGEMENT_SCOPES] as const;
export type ApiScope = typeof ALL_SCOPES[number];
export const READ_SCOPES = ['company:read', 'customers:read', 'products:read', 'invoices:read'] as const;
export const DRAFT_SCOPES = ['company:read', 'customers:read', 'products:read', 'invoices:write'] as const;
export const ISSUE_SCOPES = ['company:read', 'customers:write', 'products:read', 'invoices:write', 'invoices:issue'] as const;

export const READ_GRANTS = {
  'delivery_notes:read': ['delivery_notes:read', 'delivery_notes:write', 'delivery_notes:issue'],
  'self_invoices:read': ['self_invoices:read', 'self_invoices:write'],
  'recurring_invoices:read': ['recurring_invoices:read', 'recurring_invoices:write'],
  'quotes:read': ['quotes:read', 'quotes:write', 'quotes:decide'],
  'statements:read': ['statements:read', 'statements:write'],
  'communications:read': ['communications:read', 'communications:write'],
  'collections:read': ['collections:read', 'collections:write'],
  'company:read': ['company:read', 'company:write'],
  'customers:read': ['customers:read', 'customers:write'],
  'products:read': ['products:read', 'products:write'],
  'invoices:read': ['invoices:read', 'invoices:write', 'invoices:issue'],
} as const;

export function grants(scopes: readonly string[], capability: OperationScope): boolean {
  return Object.hasOwn(READ_GRANTS, capability)
    ? READ_GRANTS[capability as keyof typeof READ_GRANTS].some(grant => scopes.includes(grant))
    : scopes.includes(capability);
}

/** Invoice and administration capabilities that are never assignable to an agent. */
export const agentRestricted = (scope: string): boolean =>
  ['company:write', 'companies:write', 'invoices:issue', 'invoices:send', 'transmissions:write', 'received_invoices:review', 'communications:read', 'communications:write', 'statements:read', 'statements:write', 'quotes:read', 'quotes:write', 'quotes:decide', 'delivery_notes:read', 'delivery_notes:write', 'delivery_notes:issue', 'recurring_invoices:read', 'recurring_invoices:write', 'self_invoices:read', 'self_invoices:write'].includes(scope);

/** Management keys can only delegate an explicit subset, including implied read permissions. */
export const mayDelegate = (ceiling: readonly OperationScope[], requested: readonly string[]) => requested.length > 0 &&
  requested.every(scope => OPERATION_SCOPES.some(operation => operation === scope && grants(ceiling, operation)));
export const needsCeiling = (scopes: readonly string[]) => ['members:invite', 'members:write', 'keys:create', 'keys:rotate'].some(scope => scopes.includes(scope));

/** Only the implemented, public event names. The internal audit, verification and team trees stay private. */
export const WEBHOOK_TOPICS = [
  'invoice.created', 'invoice.updated', 'invoice.deleted', 'invoice.finalized', 'invoice.reopened', 'invoice.voided',
  'invoice.queued', 'invoice.submitting', 'invoice.submitted', 'invoice.delivered', 'invoice.not_delivered',
  'invoice.rejected', 'invoice.transmission_failed', 'invoice.reconciling', 'sdi_notification.received',
  'transmission_exception.acknowledged',
  'receivable.updated', 'payable.updated',
  'received_invoice.created', 'received_invoice.reviewed', 'purchase.created', 'purchase.classified', 'numbering_series.created',
  'customer.created', 'customer.updated', 'customer.deleted', 'product.created', 'product.updated', 'product.deleted',
] as const;

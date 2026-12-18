/** The same vocabulary drives grants, validation, the web permission editor and the API's decision table.
 * A write or issue operation returns its resource. Sending is deliberately possible without reading the invoice.
 */
export const EMPLOYEE_SCOPES = [
  'company:read', 'customers:read', 'customers:write', 'products:read', 'products:write',
  'invoices:read', 'invoices:write', 'invoices:issue', 'invoices:send', 'received_invoices:read',
] as const;
export type EmployeeScope = typeof EMPLOYEE_SCOPES[number];
export const OPERATION_SCOPES = [...EMPLOYEE_SCOPES, 'company:write'] as const;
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

/** Management keys can only delegate an explicit subset, including implied read permissions. */
export const mayDelegate = (ceiling: readonly OperationScope[], requested: readonly string[]) => requested.length > 0 &&
  requested.every(scope => OPERATION_SCOPES.some(operation => operation === scope && grants(ceiling, operation)));
export const needsCeiling = (scopes: readonly string[]) => ['members:invite', 'members:write', 'keys:create', 'keys:rotate'].some(scope => scopes.includes(scope));

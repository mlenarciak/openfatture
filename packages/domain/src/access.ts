/** The same vocabulary drives grants, validation, the web permission editor and the API's decision table.
 * A write or issue operation returns its resource. Sending is deliberately possible without reading the invoice.
 */
export const EMPLOYEE_SCOPES = [
  'company:read', 'customers:read', 'customers:write', 'products:read', 'products:write',
  'invoices:read', 'invoices:write', 'invoices:issue', 'invoices:send',
] as const;
export type EmployeeScope = typeof EMPLOYEE_SCOPES[number];
export const OPERATION_SCOPES = [...EMPLOYEE_SCOPES, 'company:write'] as const;
export type OperationScope = typeof OPERATION_SCOPES[number];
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
  return capability in READ_GRANTS
    ? READ_GRANTS[capability as keyof typeof READ_GRANTS].some(grant => scopes.includes(grant))
    : scopes.includes(capability);
}

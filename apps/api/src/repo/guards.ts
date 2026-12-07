/**
 * Guard items and materialised indexes (plan §4.5, ADR-0006 points 6 and 7). Uniqueness is a conditional put in the
 * business transaction (`UNQ#`, `NUM#`, `FNAME#`, `VATCLAIM#`), never a GSI; the customer indexes `XCI#` and `XCV#`
 * are rewritten in the same transaction as the entity they index.
 */
import { when, type Item, type Key, type WriteOp } from '@openfatture/storage';
import { keys } from './keys.js';
import { stampOf, type TenantScope } from './scope.js';

/**
 * Claims a guard of the scope's mode partition for `owner` (the object ID that holds it): the transaction fails on
 * this operation when the guard is already held.
 */
export const claimGuard = (key: Key, owner: string, scope: TenantScope): WriteOp =>
  ({ put: { ...key, owner, tenant: stampOf(scope) }, when: when.itemAbsent });
/**
 * Claims a global guard (`FNAME#`, `VATCLAIM#`): no tenant stamp, since no tenant reads it, but the claiming company,
 * so that only that company can release it. Both are live-mode only; `VATCLAIM#` is written by the verification
 * worker (a `system` actor) only (§5.1).
 */
const claimGlobalGuard = (key: Key, owner: string, scope: TenantScope): WriteOp =>
  ({ put: { ...key, owner, company: scope.company }, when: when.itemAbsent });
/** Releases a guard only when `owner` holds it (`void` frees the number guard, §4.5). */
export const releaseGuard = (key: Key, owner: string): WriteOp => ({ delete: key, when: when.eq('owner', owner) });

export const guards = {
  /** AP8: one object per `client_reference_id` (409 on a duplicate create). */
  uniqueReference: (scope: TenantScope, type: 'CUS' | 'INV' | 'SINV', reference: string, owner: string) => claimGuard(keys.uniqueReference(scope, type, reference), owner, scope),
  number: (scope: TenantScope, series: string, year: number, number: number, owner: string) => claimGuard(keys.numberGuard(scope, series, year, number), owner, scope),
  /** FISC-11: one file name per transmitter, for ever. */
  fileName: (scope: TenantScope, prefix: string, chars: string, owner: string) => claimGlobalGuard(keys.fileName(prefix, chars), owner, scope),
  /** One verified company per P.IVA (SEC-01): claimed in live mode, when the verification completes. */
  vatClaim: (scope: TenantScope, vatNumber: string) => claimGlobalGuard(keys.vatClaim(vatNumber), scope.company, scope),
};

export interface CustomerInvoiceEntry { readonly customer: string; readonly date: string; readonly invoice: string }
export interface CustomerVatEntry { readonly country: string; readonly vat: string; readonly customer: string }

const indexItem = (scope: TenantScope, key: Key, values: Record<string, string>): Item => ({ ...key, tenant: stampOf(scope), ...values });
export const customerInvoiceItem = (scope: TenantScope, entry: CustomerInvoiceEntry) =>
  indexItem(scope, keys.customerInvoice(scope, entry.customer, entry.date, entry.invoice), { customer: entry.customer, date: entry.date, invoice: entry.invoice });
export const customerVatItem = (scope: TenantScope, entry: CustomerVatEntry) =>
  indexItem(scope, keys.customerVat(scope, entry.country, entry.vat, entry.customer), { country: entry.country, vat: entry.vat, customer: entry.customer });

/** The operations that move an index item from `before` to `after` (either may be absent); none when the key is unchanged. */
function move<T>(scope: TenantScope, toItem: (scope: TenantScope, entry: T) => Item, before: T | undefined, after: T | undefined): WriteOp[] {
  const old = before === undefined ? undefined : toItem(scope, before);
  const next = after === undefined ? undefined : toItem(scope, after);
  if (old && next && old.pk === next.pk && old.sk === next.sk) return [];
  return [...(old ? [{ delete: { pk: old.pk, sk: old.sk } }] : []), ...(next ? [{ put: next }] : [])];
}
/** AP3: rewritten when a draft's date or customer changes, in the invoice's transaction. */
export const moveCustomerInvoice = (scope: TenantScope, before?: CustomerInvoiceEntry, after?: CustomerInvoiceEntry) => move(scope, customerInvoiceItem, before, after);
/** AP9: rewritten when a customer's VAT number changes. */
export const moveCustomerVat = (scope: TenantScope, before?: CustomerVatEntry, after?: CustomerVatEntry) => move(scope, customerVatItem, before, after);

/**
 * Customers and products (plan §2.1.6, §3.3 `Party`, §4.5 AP7–AP9; PR-28): their items in the mode partition, the
 * customers' GSI1 list by name (AP7), the `client_reference_id` guard (AP8) and the VAT index (AP9). A customer is the
 * domain's party (`partySchema`, PR-08), validated there and nowhere else; a product reuses the invoice line's fields.
 */
import { z } from 'zod';
import { invoiceLineInputSchema, partySchema, type Party } from '@openfatture/domain';
import { when, type Item, type WriteOp } from '@openfatture/storage';
import type { ListRequest } from './cursor.js';
import { guards, moveCustomerVat, type CustomerVatEntry } from './guards.js';
import { gsi1, keys, listPartition, partition } from './keys.js';
import { stampOf, type TenantScope } from './scope.js';

const timestamp = z.iso.datetime();
const ULID = '[0-9A-HJKMNP-TV-Z]{26}';
export const CUSTOMER_ID = new RegExp(`^cus_${ULID}$`);
export const PRODUCT_ID = new RegExp(`^prd_${ULID}$`);
/**
 * AP8: the caller's own ID for a customer, unique per company and mode: any text without control characters or lone
 * surrogates (which UTF-8 cannot carry), compared exactly as sent.
 */
export const clientReferenceSchema = z.string().regex(/^[^\p{Cc}\p{Cs}]{1,200}$/u)
  .describe('Your own ID for the customer (1 to 200 characters, compared exactly), unique per company and mode: a second customer with it is `409 duplicate_client_reference`.');

export const customerRecordSchema = z.strictObject({
  object: z.literal('customer'), id: z.string().regex(CUSTOMER_ID), livemode: z.boolean(), party: partySchema,
  client_reference_id: clientReferenceSchema.optional(), created: timestamp, updated: timestamp, version: z.int().min(1),
});
export type CustomerRecord = z.output<typeof customerRecordSchema>;

/** A product (§2.1.6): the fields an invoice line takes from it, with the line's own checks. */
const line = invoiceLineInputSchema.shape;
export const productFields = {
  name: line.description.describe('The line description it fills (FatturaPA Descrizione: at most 1,000 Latin-1 characters after sanitising).'),
  unit_price: line.unit_price, unit: line.unit, vat: line.vat, item_code: line.item_code,
};
export const productRecordSchema = z.strictObject({
  object: z.literal('product'), id: z.string().regex(PRODUCT_ID), livemode: z.boolean(), ...productFields,
  created: timestamp, updated: timestamp, version: z.int().min(1),
});
export type ProductRecord = z.output<typeof productRecordSchema>;

/** Letters NFKD leaves whole, spelled as their base letters (`Ørsted` is found as `orsted`); `µ` decomposes to `μ`. */
const FOLD: Readonly<Record<string, string>> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', þ: 'th', ð: 'd', đ: 'd', ł: 'l', ı: 'i', ħ: 'h', ŧ: 't', ĸ: 'k', ŋ: 'n', μ: 'm' };
const FOLDED = new RegExp(`[${Object.keys(FOLD).join('')}]`, 'g');
/**
 * AP7's sort key: the name's words of letters and digits, lower case, without accents and joined by `-`, so `q` is a
 * case- and accent-insensitive prefix. Invisible format characters (a soft hyphen, a zero-width space) are dropped,
 * so they never split a word; a modifier letter (`ʼ`) separates words like an apostrophe. `-` sorts after the `#`
 * that ends the name in the index key and before every letter and digit, so `Rossi` comes before `Rossi Mario`, which
 * comes before `Rossini`. A person sorts by last name, then first name. The key ends with the customer ID (ADR-0006);
 * a name of no letter or digit sorts last.
 */
export function nameKey(text: string): string {
  const words = text.replace(/\p{Cf}/gu, '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/\p{Lm}/gu, ' ').toLowerCase().replace(FOLDED, letter => FOLD[letter]!);
  // After folding, every Latin letter a name may hold is a-z (all 2,948 characters the name field accepts were checked):
  // anything else (`㊗` decomposes to an ideograph) separates words, so the key is plain ASCII.
  return words.replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 120).replace(/-+$/, '');
}
const sortName = (party: Party) => nameKey('name' in party ? party.name : `${party.last_name} ${party.first_name}`) || '\ufffd';

/** AP9: the VAT number a customer is indexed under, if it has one (an Italian or a foreign business's). */
export function vatEntryOf(id: string, party: Party): CustomerVatEntry | undefined {
  if (party.type === 'it_business') return { country: 'IT', vat: party.vat_number, customer: id };
  // A foreign ID is matched on its letters and digits (`CHE-123.456.788` as `CHE123456788`); the stored one is unchanged.
  const vat = party.type === 'foreign_business' ? party.tax_id.replace(/[^0-9A-Z]/g, '') : '';
  return vat ? { country: (party as { country: string }).country, vat, customer: id } : undefined;
}

export function customerItem(scope: TenantScope, record: CustomerRecord): Item {
  const parsed = customerRecordSchema.parse(record);
  return { ...keys.entity(scope, 'CUS', parsed.id), tenant: stampOf(scope), ...gsi1(scope, 'CUS', [sortName(parsed.party)], parsed.id), ...parsed } as Item;
}
export function productItem(scope: TenantScope, record: ProductRecord): Item {
  const parsed = productRecordSchema.parse(record);
  return { ...keys.entity(scope, 'PRD', parsed.id), tenant: stampOf(scope), ...parsed } as Item;
}

/**
 * The guard and index operations that move a customer from `before` to `after` (either absent on a create or a
 * delete), in the customer's transaction: the `client_reference_id` guard is claimed (labelled, so a held one is a
 * 409) and released, and the VAT index item moved. `oldGuardOwner` is the owner the old reference's guard was read
 * with: a guard another customer holds (only a data repair can do that) is left alone, and one already gone is
 * released as a no-op, so a repaired guard never blocks the customer.
 */
export function customerIndexOps(scope: TenantScope, before: CustomerRecord | undefined, after: CustomerRecord | undefined, oldGuardOwner?: unknown): { claim?: WriteOp; others: WriteOp[] } {
  const id = (after ?? before)!.id;
  const [oldRef, newRef] = [before?.client_reference_id, after?.client_reference_id];
  const others = moveCustomerVat(scope, before && vatEntryOf(id, before.party), after && vatEntryOf(id, after.party));
  if (oldRef === newRef) return { others };
  const foreign = typeof oldGuardOwner === 'string' && oldGuardOwner !== id;
  if (oldRef !== undefined && !foreign) others.push({ delete: keys.uniqueReference(scope, 'CUS', oldRef), when: when.or(when.itemAbsent, when.eq('owner', id)) });
  return { ...(newRef !== undefined ? { claim: guards.uniqueReference(scope, 'CUS', newRef, id) } : {}), others };
}

/** The guard of a `client_reference_id` (AP8), whose `owner` is the customer holding it. */
export const customerReferenceKey = (scope: TenantScope, reference: string) => keys.uniqueReference(scope, 'CUS', reference);

/** AP7: the customers of the scope by name; `q` (already `nameKey`ed) a prefix of it. */
export const customerListQuery = (scope: TenantScope, q: string): ListRequest['query'] =>
  ({ index: 'gsi1', pk: listPartition(scope, 'CUS'), ...(q ? { sk: { prefix: q } } : {}) });
/** AP9: the customers indexed under a VAT number, strongly consistent (base table). */
export const customerVatQuery = (scope: TenantScope, country: string, vat: string): ListRequest['query'] => {
  const { sk } = keys.customerVat(scope, country, vat, 'cus_00000000000000000000000000');
  return { pk: partition(scope), sk: { prefix: sk.slice(0, sk.lastIndexOf('#') + 1) } };
};
/** Products in creation order (their IDs are ULIDs). */
export const productListQuery = (scope: TenantScope): ListRequest['query'] => {
  const { sk } = keys.entity(scope, 'PRD', 'prd_00000000000000000000000000');
  return { pk: partition(scope), sk: { prefix: sk.slice(0, sk.indexOf('#') + 1) } };
};

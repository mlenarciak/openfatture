/**
 * Object-ID patterns (plan §2.2 "IDs and objects"), kept free of dependencies: `keys.ts` needs only these, so the
 * pre-sign-up trigger, which builds invite-code keys, does not bundle zod with `scope.ts`.
 */
const ULID = '[0-9A-HJKMNP-TV-Z]{26}';
/** A prefixed ULID: `inv_01J…`. */
export const OBJECT_ID = new RegExp(`^[a-z]{2,5}_${ULID}$`);
export const ACCOUNT_ID = new RegExp(`^acct_${ULID}$`);
export const COMPANY_ID = new RegExp(`^cmp_${ULID}$`);

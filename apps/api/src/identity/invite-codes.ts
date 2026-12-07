import { createHash, randomBytes } from 'node:crypto';

/**
 * Invite codes of the sign-up gate (plan §2.1.1, ADR-0019). An operator creates them with `scripts/invite-codes.ts`;
 * the pre-sign-up trigger consumes one use per sign-up. Only the sha256 of the normalised code is stored; the item and
 * its key live in the storage layer (`../repo/invite-codes.ts`).
 *
 * Codes are 12 Crockford base32 characters (60 random bits), printed as `XXXX-XXXX-XXXX`. Normalisation forgives what
 * people retype: case, spaces, hyphens, and O/I/L read as 0/1.
 */
export const INVITE_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE = /^[0-9A-HJKMNP-TV-Z]{12}$/;

export function generateInviteCode(random: (size: number) => Buffer = randomBytes): string {
  // 256 is a multiple of 32, so the low five bits of a random byte are uniform.
  const symbols = [...random(12)].map(byte => INVITE_CODE_ALPHABET[byte & 31]).join('');
  return `${symbols.slice(0, 4)}-${symbols.slice(4, 8)}-${symbols.slice(8)}`;
}

/** The canonical 12-character form, or undefined when the input cannot be a code. */
export function normaliseInviteCode(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length > 64) return undefined;
  const code = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return CODE.test(code) ? code : undefined;
}

export const inviteCodeHash = (code: string): string => createHash('sha256').update(code, 'utf8').digest('hex');

/**
 * The sandbox's magic values (plan §2.2, API-07): how a test-mode invoice picks its SdI outcome without code.
 *
 * - **Magic recipient codes** (`CodiceDestinatario`, 7 characters, so they pass the XSD and 00427): `RC00000`
 *   delivered, `MC00000` not delivered (B2B: issued, in the recipient's AdE area), `NS` + an official SdI error
 *   code rejected with that code, `TF00000` transmission failure at the provider, `SL00000` delivered after 48 hours
 *   of sandbox clock.
 * - **Magic identifiers** behave like production: SdI looks them up in its registries and does not find them.
 *   The reserved customer P.IVA gives 00305; the reserved customer codice fiscale gives 00306 alone, or 00324 next
 *   to an Italian P.IVA (SdI then checks that both belong to one person); the recipient code `UNKNOWN` gives 00311.
 *   Both identifiers are checksum-valid, so the local validator (L2) lets them through, as it would a real
 *   unregistered number. The codice fiscale starts with the surname code `XXX`, which no real surname produces; its
 *   name code `SBX` and the P.IVA's office code 198 keep both apart from the synthetic generator's output
 *   (`createSyntheticIdentifiers`: office 199, consonant name codes).
 * - Without a magic value, the sandbox routes like SdI [Allegato A 1.10 §1.5.5]: `0000000` without a PEC address is
 *   not delivered (MC, the customer finds it in their AdE area); anything else is delivered (RC).
 * - **Live mode gives none of them a meaning** (`sandboxMeaning('live', …)` is always `none`): a look-alike is a
 *   plain value there, never rejected or rewritten by OpenFatture. `looksLikeSandboxValue` lets the API warn.
 */
import { isSdiErrorCode } from '@openfatture/fatturapa/sdi-codes';
import type { Mode, TestScenario } from '../contract.js';

export const MAGIC_RECIPIENT_CODES = Object.freeze({ delivered: 'RC00000', not_delivered: 'MC00000', transmission_failed: 'TF00000', slow: 'SL00000' });
/** Delivered after this long on the sandbox clock (`SL00000`). */
export const SLOW_DELAY = 'PT48H';
/** The recipient code with no channel: with no PEC address either, SdI cannot deliver (MC). */
export const NO_CHANNEL_RECIPIENT_CODE = '0000000';

export const MAGIC_IDENTIFIERS = Object.freeze({
  /** Customer P.IVA (1.4.1.1.2) not in the tax registry: 00305. */
  vat_number: '00305001984',
  /** Customer codice fiscale (1.4.1.2) not in the tax registry: 00306, or 00324 next to an Italian P.IVA. */
  tax_code: 'XXXSBX80A01H501Y',
  /** A recipient code SdI does not know (1.1.4): 00311. */
  recipient_code: 'UNKNOWN',
});

/** The API field each magic identifier goes in. */
export const MAGIC_IDENTIFIER_FIELDS = Object.freeze({
  vat_number: 'customer.vat_number',
  tax_code: 'customer.tax_code',
  recipient_code: 'customer.delivery.recipient_code',
} satisfies Record<keyof typeof MAGIC_IDENTIFIERS, string>);

export type SandboxMeaning =
  | { readonly kind: 'none' }
  /** A magic recipient code: the outcome it asks for. */
  | { readonly kind: 'recipient_code'; readonly scenario: TestScenario }
  /** A magic identifier: the SdI codes its registry lookup fails with (the second, for the codice fiscale, next to a P.IVA). */
  | { readonly kind: 'identifier'; readonly field: keyof typeof MAGIC_IDENTIFIERS; readonly sdi_codes: readonly ('00305' | '00306' | '00311' | '00324')[] }
  /** Shaped like a magic recipient code but not one (`NS99999`, `RC00001`): a plain code, which the sandbox delivers. */
  | { readonly kind: 'look_alike' };

const NONE: SandboxMeaning = Object.freeze({ kind: 'none' });
const LOOK_ALIKE: SandboxMeaning = Object.freeze({ kind: 'look_alike' });
const SHAPE = /^(?:RC|MC|NS|TF|SL)\d{5}$/;

/** True for a value shaped like a magic recipient code, or equal to a magic identifier: in live mode, worth a warning. */
export const looksLikeSandboxValue = (value: string): boolean => SHAPE.test(value) || (Object.values(MAGIC_IDENTIFIERS) as string[]).includes(value);

/** What a recipient code or an identifier means to the sandbox. In live mode, nothing. */
export function sandboxMeaning(mode: Mode, value: string): SandboxMeaning {
  if (mode !== 'test') return NONE;
  switch (value) {
    case MAGIC_RECIPIENT_CODES.delivered: return { kind: 'recipient_code', scenario: { outcome: 'RC' } };
    case MAGIC_RECIPIENT_CODES.not_delivered: return { kind: 'recipient_code', scenario: { outcome: 'MC' } };
    case MAGIC_RECIPIENT_CODES.transmission_failed: return { kind: 'recipient_code', scenario: { outcome: 'TF' } };
    case MAGIC_RECIPIENT_CODES.slow: return { kind: 'recipient_code', scenario: { outcome: 'RC', delay: SLOW_DELAY } };
    case MAGIC_IDENTIFIERS.vat_number: return { kind: 'identifier', field: 'vat_number', sdi_codes: ['00305'] };
    case MAGIC_IDENTIFIERS.tax_code: return { kind: 'identifier', field: 'tax_code', sdi_codes: ['00306', '00324'] };
    case MAGIC_IDENTIFIERS.recipient_code: return { kind: 'identifier', field: 'recipient_code', sdi_codes: ['00311'] };
  }
  const ns = /^NS(\d{5})$/.exec(value);
  // Only official codes: `NS99999` is a plain recipient code, so the sandbox never invents an SdI code.
  if (ns && isSdiErrorCode(ns[1]!)) return { kind: 'recipient_code', scenario: { outcome: 'NS', errors: [ns[1]!] } };
  return SHAPE.test(value) ? LOOK_ALIKE : NONE;
}

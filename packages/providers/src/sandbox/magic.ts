/**
 * The sandbox's magic values (plan §2.2, API-07): how a test-mode invoice picks its SdI outcome without code.
 *
 * - **Magic recipient codes** (`CodiceDestinatario`, 7 characters, so they pass the XSD and 00427): `RC00000`
 *   delivered, `MC00000` not delivered (B2B: issued, in the recipient's AdE area), `NS` + an official SdI error
 *   code rejected with that code, `TF00000` transmission failure at the provider, `SL00000` delivered after 48 hours
 *   of sandbox clock.
 * - **Magic identifiers** behave like production: SdI looks them up in its registries and does not find them.
 *   The reserved customer P.IVA gives 00305; the reserved customer codice fiscale gives 00306 (or 00324 next to a
 *   P.IVA, as SdI then checks coherence); the recipient code `UNKNOWN` gives 00311. Both identifiers are
 *   checksum-valid, so the local validator (L2) lets them through, as it would a real unregistered number. The
 *   P.IVA uses office code 198 and the codice fiscale the name code `SBX`, neither of which AdE assigns nor the
 *   synthetic generator (`createSyntheticIdentifiers`: office 199, consonant names) produces.
 * - **Live mode gives none of them a meaning** (`sandboxMeaning('live', …)` is always `none`): a look-alike is a
 *   plain value there, never rejected or rewritten by OpenFatture.
 */
import { isSdiErrorCode } from '@openfatture/fatturapa';
import type { Mode, TestScenario } from '../contract.js';

export const MAGIC_RECIPIENT_CODES = Object.freeze({ delivered: 'RC00000', not_delivered: 'MC00000', transmission_failed: 'TF00000', slow: 'SL00000' });
/** Delivered after this long on the sandbox clock (`SL00000`). */
export const SLOW_DELAY = 'PT48H';

export const MAGIC_IDENTIFIERS = Object.freeze({
  /** Customer P.IVA (1.4.1.1.2) not in the tax registry: 00305. */
  vat_number: '00305001984',
  /** Customer codice fiscale (1.4.1.2) not in the tax registry: 00306, or 00324 next to a P.IVA. */
  tax_code: 'XXXSBX80A01H501Y',
  /** A recipient code SdI does not know (1.1.4): 00311. */
  recipient_code: 'UNKNOWN',
});

export type SandboxMeaning =
  | { readonly kind: 'none' }
  /** A magic recipient code: the outcome it asks for. */
  | { readonly kind: 'recipient_code'; readonly scenario: TestScenario }
  /** A magic identifier: the SdI code its registry lookup fails with. */
  | { readonly kind: 'identifier'; readonly field: keyof typeof MAGIC_IDENTIFIERS; readonly sdi_code: '00305' | '00306' | '00311' };

const NONE: SandboxMeaning = Object.freeze({ kind: 'none' });

/** What a recipient code or an identifier means to the sandbox. In live mode, nothing. */
export function sandboxMeaning(mode: Mode, value: string): SandboxMeaning {
  if (mode !== 'test') return NONE;
  switch (value) {
    case MAGIC_RECIPIENT_CODES.delivered: return { kind: 'recipient_code', scenario: { outcome: 'RC' } };
    case MAGIC_RECIPIENT_CODES.not_delivered: return { kind: 'recipient_code', scenario: { outcome: 'MC' } };
    case MAGIC_RECIPIENT_CODES.transmission_failed: return { kind: 'recipient_code', scenario: { outcome: 'TF' } };
    case MAGIC_RECIPIENT_CODES.slow: return { kind: 'recipient_code', scenario: { outcome: 'RC', delay: SLOW_DELAY } };
    case MAGIC_IDENTIFIERS.vat_number: return { kind: 'identifier', field: 'vat_number', sdi_code: '00305' };
    case MAGIC_IDENTIFIERS.tax_code: return { kind: 'identifier', field: 'tax_code', sdi_code: '00306' };
    case MAGIC_IDENTIFIERS.recipient_code: return { kind: 'identifier', field: 'recipient_code', sdi_code: '00311' };
  }
  const ns = /^NS(\d{5})$/.exec(value);
  // Only official codes: `NS99999` is a plain recipient code, so the sandbox never invents an SdI code.
  return ns && isSdiErrorCode(ns[1]!) ? { kind: 'recipient_code', scenario: { outcome: 'NS', errors: [ns[1]!] } } : NONE;
}

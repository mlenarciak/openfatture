/**
 * Decimal-string money (API-05, plan §2.2 "Money" and §3.6).
 *
 * Amounts, prices, quantities and percentages travel as **strings only**. JSON numbers are
 * rejected, because a binary float cannot carry `0.1` or an 11-digit amount with cents exactly.
 * Internally values are BigInt "units" at a fixed scale: 1e8 for unit prices and quantities
 * (the 8 decimals of the XSD `Amount8DecimalType` and `QuantitaType`), 1e2 for amounts and
 * percentages (`Amount2DecimalType`, `RateType`).
 *
 * Rounding is half-up for positive values and half away from zero for negative values
 * (`-0.005` → `-0.01`), as in the SdI algorithms [R:fatturapa-sdi-rules §6].
 *
 * Pure TypeScript, no I/O; safe in the browser and in Node.
 */
import { z } from 'zod';

export type DecimalKind = 'amount' | 'unit_price' | 'quantity' | 'percentage';
/** A canonical decimal string such as `"1500.00"`. */
export type Decimal = string;

/** The four API patterns of plan §2.2. They are the only accepted wire formats. */
export const DECIMAL_PATTERNS: Readonly<Record<DecimalKind, RegExp>> = Object.freeze({
  amount: /^-?\d{1,11}\.\d{2}$/,
  unit_price: /^-?\d{1,11}(\.\d{1,8})?$/,
  quantity: /^\d{1,12}(\.\d{1,8})?$/,
  percentage: /^\d{1,3}\.\d{2}$/,
});

/** Internal BigInt scale (number of decimals) per kind. */
export const DECIMAL_SCALE: Readonly<Record<DecimalKind, number>> = Object.freeze({ amount: 2, unit_price: 8, quantity: 8, percentage: 2 });

/** Smallest number of decimals in the canonical form (the XSD minimum for the matching type). */
const MIN_FRACTION: Readonly<Record<DecimalKind, number>> = { amount: 2, unit_price: 2, quantity: 2, percentage: 2 };
const MAX_INTEGER_DIGITS: Readonly<Record<DecimalKind, number>> = { amount: 11, unit_price: 11, quantity: 12, percentage: 3 };
/** XSD `RateType` has `maxInclusive 100.00`. */
const MAX_PERCENTAGE_UNITS = 10000n;
/**
 * Longest input the UI parser reads. Every valid value is far shorter (12 integer digits, 3 group
 * separators, 8 decimals, sign, currency and spaces), and the bound keeps the parser linear on
 * hostile input before any regular expression runs.
 */
export const MAX_LOCALIZED_DECIMAL_LENGTH = 64;

/** Sources: the XSD numeric types and the SdI rounding rule ("per difetto se la terza cifra < 5, per eccesso se ≥ 5"). */
export const MONEY_SOURCES = Object.freeze({
  patterns: { rule: 'XSD Amount2DecimalType, Amount8DecimalType, QuantitaType, RateType (max 100.00)', source_url: 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.4/Schema_VFPR12_v1.2.3.xsd' },
  rounding: { rule: 'Elenco controlli 2.1, errors 00421/00423 (half-up at the cent; mirrored for negative values, API-05)', source_url: 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf' },
});

/**
 * - `ambiguous` (UI parser only): a single `1.500` group with no decimal separator, for a kind with
 *   more than 2 decimals; `candidates` holds both readings so the UI can ask;
 * - `too_long` (UI parser only): longer than `MAX_LOCALIZED_DECIMAL_LENGTH`.
 */
export type DecimalErrorReason = 'not_a_string' | 'pattern' | 'out_of_range' | 'too_many_decimals' | 'ambiguous' | 'too_long';
export interface DecimalIssue {
  code: 'invalid_decimal';
  kind: DecimalKind;
  reason: DecimalErrorReason;
  /** Only for `ambiguous`: the thousands-grouping reading, then the decimal-point reading. */
  candidates?: readonly [grouped: Decimal, decimal: Decimal];
}
export type DecimalResult = { ok: true; value: Decimal } | { ok: false; error: DecimalIssue };

export class DecimalError extends Error {
  readonly code = 'invalid_decimal' as const;
  constructor(readonly kind: DecimalKind, readonly reason: DecimalErrorReason, message?: string) {
    super(message ?? `invalid_decimal: not a valid ${kind} (${reason})`);
    this.name = 'DecimalError';
  }
}

const fail = (kind: DecimalKind, reason: DecimalErrorReason): DecimalResult => ({ ok: false, error: { code: 'invalid_decimal', kind, reason } });

/** Linear (no backtracking) removal of trailing zeros. */
function stripTrailingZeros(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 48) end--;
  return text.slice(0, end);
}

/** Builds the canonical string from a sign, integer digits and fraction digits that are already valid. */
function canonicalFromParts(negative: boolean, integer: string, fraction: string, kind: DecimalKind): Decimal {
  const int = integer.replace(/^0+(?=\d)/, '');
  let frac = stripTrailingZeros(fraction);
  if (frac.length < MIN_FRACTION[kind]) frac = frac.padEnd(MIN_FRACTION[kind], '0');
  const isZero = /^0+$/.test(int) && /^0*$/.test(frac);
  return `${negative && !isZero ? '-' : ''}${int}.${frac}`;
}

const MAX_WIRE_FRACTION: Readonly<Record<DecimalKind, number>> = { amount: 2, unit_price: 8, quantity: 8, percentage: 2 };
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

/** Why a string fails the strict pattern, with the same reasons as the UI parser where they apply. */
function strictFailure(input: string, kind: DecimalKind): DecimalErrorReason {
  if (input.length > MAX_LOCALIZED_DECIMAL_LENGTH || !PLAIN_NUMBER.test(input)) return 'pattern';
  const negative = input.startsWith('-');
  const [integer, fraction = ''] = (negative ? input.slice(1) : input).split('.');
  const trimmed = integer!.replace(/^0+(?=\d)/, '');
  if (trimmed.length > MAX_INTEGER_DIGITS[kind]) return 'out_of_range';
  if (negative && (kind === 'quantity' || kind === 'percentage') && !/^[0.]+$/.test(input.slice(1))) return 'out_of_range';
  if (fraction.length > MAX_WIRE_FRACTION[kind]) return 'too_many_decimals';
  return 'pattern';
}

/**
 * Strict wire parser: accepts only a string matching the §2.2 pattern of `kind` and returns its
 * canonical form. Never throws; JSON numbers, `null`, objects and anything else give
 * `{ ok: false, error: { code: 'invalid_decimal' } }`. A well-formed number that breaks a limit
 * reports `too_many_decimals` or `out_of_range`, like the UI parser; anything else is `pattern`.
 */
export function parseDecimal(input: unknown, kind: DecimalKind): DecimalResult {
  if (typeof input !== 'string') return fail(kind, 'not_a_string');
  if (!DECIMAL_PATTERNS[kind].test(input)) return fail(kind, strictFailure(input, kind));
  const negative = input.startsWith('-');
  const [integer, fraction = ''] = (negative ? input.slice(1) : input).split('.');
  const value = canonicalFromParts(negative, integer!, fraction, kind);
  if (kind === 'percentage' && decimalToUnitsUnchecked(value, kind) > MAX_PERCENTAGE_UNITS) return fail(kind, 'out_of_range');
  return { ok: true, value };
}

/**
 * True when `input` is accepted on the wire for `kind`. It may still need canonicalising
 * (`"01500.0"` is valid), so fingerprint or store `canonicalizeDecimal(input, kind)`, never `input`.
 */
export function isValidDecimal(input: unknown, kind: DecimalKind): input is string {
  return parseDecimal(input, kind).ok;
}

/** True only for a valid value already in canonical form (`"1500.00"`, not `"1500"`), so the `Decimal` narrowing is safe to fingerprint. */
export function isDecimal(input: unknown, kind: DecimalKind): input is Decimal {
  const result = parseDecimal(input, kind);
  return result.ok && result.value === input;
}

/**
 * Canonical form used before fingerprinting and storage: no leading zeros, no negative zero,
 * at least two decimals and no trailing zeros past the second. `"1500"`, `"1500.0"` and
 * `"1500.00"` all give `"1500.00"`. Throws `DecimalError` for invalid input.
 */
export function canonicalizeDecimal(input: unknown, kind: DecimalKind): Decimal {
  const result = parseDecimal(input, kind);
  if (!result.ok) throw new DecimalError(kind, result.error.reason);
  return result.value;
}

function decimalToUnitsUnchecked(value: string, kind: DecimalKind): bigint {
  const negative = value.startsWith('-');
  const [integer, fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const scale = DECIMAL_SCALE[kind];
  const units = BigInt(integer! + fraction.padEnd(scale, '0').slice(0, scale));
  return negative ? -units : units;
}

/** Converts a valid decimal string to BigInt units at the scale of `kind` (1e8 or 1e2). */
export function decimalToUnits(value: unknown, kind: DecimalKind): bigint {
  return decimalToUnitsUnchecked(canonicalizeDecimal(value, kind), kind);
}

/**
 * Converts BigInt units at the scale of `kind` back to the canonical string.
 * Throws `DecimalError` (`out_of_range`) when the value does not fit the kind
 * (for example a negative quantity, or an amount with more than 11 integer digits).
 */
export function unitsToDecimal(units: bigint, kind: DecimalKind): Decimal {
  const scale = DECIMAL_SCALE[kind];
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const integer = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale);
  if (integer.replace(/^0+(?=\d)/, '').length > MAX_INTEGER_DIGITS[kind]) throw new DecimalError(kind, 'out_of_range');
  if (negative && (kind === 'quantity' || kind === 'percentage')) throw new DecimalError(kind, 'out_of_range');
  if (kind === 'percentage' && units > MAX_PERCENTAGE_UNITS) throw new DecimalError(kind, 'out_of_range');
  return canonicalFromParts(negative, integer, fraction, kind);
}

/**
 * Changes the scale of a BigInt value. Reducing the scale rounds half-up for positive values
 * and half away from zero for negative values, so `rescale(-5n, 3, 2)` (−0.005) is `-1n` (−0.01).
 */
export function rescale(units: bigint, fromScale: number, toScale: number): bigint {
  if (!Number.isInteger(fromScale) || !Number.isInteger(toScale) || fromScale < 0 || toScale < 0) throw new RangeError('Scales must be non-negative integers');
  if (toScale >= fromScale) return units * 10n ** BigInt(toScale - fromScale);
  const divisor = 10n ** BigInt(fromScale - toScale);
  const quotient = units / divisor; // BigInt division truncates toward zero
  const remainder = units % divisor; // carries the sign of `units`
  const twice = (remainder < 0n ? -remainder : remainder) * 2n;
  if (twice >= divisor) return quotient + (units < 0n ? -1n : 1n);
  return quotient;
}

/** Multiplies two scaled values and rounds the product (half away from zero) to `outScale`. */
export function multiplyUnits(a: bigint, aScale: number, b: bigint, bScale: number, outScale: number): bigint {
  return rescale(a * b, aScale + bScale, outScale);
}

/** Rounds a unit-price-shaped decimal (up to 8 decimals, may be negative) to a 2-decimal amount. */
export function roundToAmount(value: unknown): Decimal {
  const units = decimalToUnits(value, 'unit_price');
  return unitsToDecimal(rescale(units, DECIMAL_SCALE.unit_price, DECIMAL_SCALE.amount), 'amount');
}

/** `round(amount × percentage / 100, 2)`, half away from zero (for example VAT on a riepilogo group). */
export function applyPercentage(amount: unknown, percentage: unknown): Decimal {
  const a = decimalToUnits(amount, 'amount');
  const p = decimalToUnits(percentage, 'percentage');
  // a has scale 2, p has scale 2, and dividing by 100 adds two more decimals: scale 6 → 2.
  return unitsToDecimal(rescale(a * p, 6, 2), 'amount');
}

/** Sums amounts exactly. Throws `DecimalError` if the total exceeds 11 integer digits. */
export function sumAmounts(values: readonly unknown[]): Decimal {
  let total = 0n;
  for (const value of values) total += decimalToUnits(value, 'amount');
  return unitsToDecimal(total, 'amount');
}

export function compareDecimals(a: unknown, b: unknown, kind: DecimalKind): -1 | 0 | 1 {
  const x = decimalToUnits(a, kind);
  const y = decimalToUnits(b, kind);
  return x === y ? 0 : x < y ? -1 : 1;
}

// ---------------------------------------------------------------------------------------------
// Localised formatting and the UI parser (`1.500,00` ↔ `1500.00`)
// ---------------------------------------------------------------------------------------------

export type DecimalLocale = 'it' | 'en';
const SEPARATORS: Readonly<Record<DecimalLocale, { decimal: string; group: string }>> = { it: { decimal: ',', group: '.' }, en: { decimal: '.', group: ',' } };

function groupThousands(integer: string, separator: string): string {
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}

/**
 * Formats a decimal string for display without going through floating point:
 * `formatDecimal('1500.00', 'it')` → `1.500,00`; `formatDecimal('1500.00', 'en')` → `1,500.00`.
 * `minimumFractionDigits` pads (it never rounds); the input must be a valid unit price, amount
 * or quantity string (any of the §2.2 patterns).
 */
export function formatDecimal(value: string, locale: DecimalLocale = 'it', options: { minimumFractionDigits?: number } = {}): string {
  if (typeof value !== 'string' || !(DECIMAL_PATTERNS.unit_price.test(value) || DECIMAL_PATTERNS.quantity.test(value))) throw new DecimalError('unit_price', typeof value === 'string' ? 'pattern' : 'not_a_string');
  const negative = value.startsWith('-');
  const [rawInteger, rawFraction = ''] = (negative ? value.slice(1) : value).split('.');
  const integer = rawInteger!.replace(/^0+(?=\d)/, '');
  const fraction = rawFraction.padEnd(options.minimumFractionDigits ?? 0, '0');
  const isZero = /^0+$/.test(integer) && /^0*$/.test(fraction);
  const { decimal, group } = SEPARATORS[locale];
  return `${negative && !isZero ? '-' : ''}${groupThousands(integer, group)}${fraction ? decimal + fraction : ''}`;
}

/** `formatEuro('1500', 'it')` → `1.500,00 €` (NBSP before the sign, as `Intl` does); `en` → `€1,500.00`. */
export function formatEuro(value: string, locale: DecimalLocale = 'it'): string {
  const text = formatDecimal(value, locale, { minimumFractionDigits: 2 });
  if (locale === 'it') return `${text} €`;
  return text.startsWith('-') ? `-€${text.slice(1)}` : `€${text}`;
}

const SPACES = /[\s\u00a0\u202f\u2009]/g;
/** Optional currency, sign, optional currency, body, optional currency (at most one currency is allowed). */
const SIGN_AND_CURRENCY = /^(€|EUR)?([-−])?(€|EUR)?(.*?)(€|EUR)?$/i;

/** Validates the digit runs of one reading and returns the canonical value. */
function fromDigits(negative: boolean, integer: string, fraction: string, kind: DecimalKind): DecimalResult {
  if (!/^\d+$/.test(integer) || !/^\d*$/.test(fraction)) return fail(kind, 'pattern');
  const significant = stripTrailingZeros(fraction);
  if (significant.length > DECIMAL_SCALE[kind]) return fail(kind, 'too_many_decimals');
  const trimmedInteger = integer.replace(/^0+(?=\d)/, '');
  if (trimmedInteger.length > MAX_INTEGER_DIGITS[kind]) return fail(kind, 'out_of_range');
  if (negative && (kind === 'quantity' || kind === 'percentage') && !(/^0+$/.test(trimmedInteger) && significant === '')) return fail(kind, 'out_of_range');
  return parseDecimal(canonicalFromParts(negative, trimmedInteger, significant, kind), kind);
}

/**
 * Lenient parser for what people type in the web app. It returns the same canonical string as
 * `parseDecimal`, or `invalid_decimal`; it never rounds (too many decimals is an error).
 *
 * Rules, for `it` (decimal comma, dot grouping); `en` swaps the two characters:
 * - spaces, NBSP and one `€`/`EUR` before or after the sign, or at the end, are ignored;
 *   `-` and `−` mark a negative value, so `-€2.50`, `€-2.50` and `-2,50 €` all parse;
 * - grouping is a first group of 1–3 digits that does not start with `0`, then groups of exactly
 *   three: `1.500`, `12.345.678`. `0.500` is never grouping;
 * - with a decimal comma, dots may only group the integer part (`1.500,25`; `0.500,00` is an error);
 * - without a comma, two or more groups are grouping (`1.234.567`). A single group (`1.500`) is
 *   grouping for amounts and percentages, which have 2 decimals; for unit prices and quantities,
 *   which may have 3 or more, it is `ambiguous` and both readings are returned, so the UI can ask
 *   (`1.500` could be 1500 or a pasted 1.5). Any other single dot is a decimal point (`1.5`, `1500.25`);
 * - amounts and percentages accept 0–2 decimals and are padded (`1500` → `1500.00`);
 * - input longer than `MAX_LOCALIZED_DECIMAL_LENGTH` is `too_long`.
 */
export function parseLocalizedDecimal(input: unknown, kind: DecimalKind, locale: DecimalLocale = 'it'): DecimalResult {
  if (typeof input !== 'string') return fail(kind, 'not_a_string');
  if (input.length > MAX_LOCALIZED_DECIMAL_LENGTH) return fail(kind, 'too_long');
  const [, before, sign, after, body = '', trailing] = SIGN_AND_CURRENCY.exec(input.replace(SPACES, ''))!;
  if ([before, after, trailing].filter(Boolean).length > 1) return fail(kind, 'pattern');
  const negative = sign !== undefined;
  const { decimal, group } = SEPARATORS[locale];
  const grouping = new RegExp(`^[1-9]\\d{0,2}(\\${group}\\d{3})+$`);
  if (body.includes(decimal)) {
    const parts = body.split(decimal);
    if (parts.length !== 2) return fail(kind, 'pattern');
    let [integer, fraction] = parts as [string, string];
    if (integer.includes(group)) {
      if (!grouping.test(integer)) return fail(kind, 'pattern');
      integer = integer.split(group).join('');
    }
    return fromDigits(negative, integer, fraction, kind);
  }
  if (!body.includes(group)) return fromDigits(negative, body, '', kind);
  const parts = body.split(group);
  if (grouping.test(body)) {
    const grouped = fromDigits(negative, parts.join(''), '', kind);
    if (parts.length === 2 && DECIMAL_SCALE[kind] > 2) {
      const pointed = fromDigits(negative, parts[0]!, parts[1]!, kind);
      if (grouped.ok && pointed.ok) return { ok: false, error: { code: 'invalid_decimal', kind, reason: 'ambiguous', candidates: [grouped.value, pointed.value] } };
    }
    return grouped;
  }
  if (parts.length !== 2) return fail(kind, 'pattern');
  return fromDigits(negative, parts[0]!, parts[1]!, kind);
}

// ---------------------------------------------------------------------------------------------
// Zod schemas (source of truth for OpenAPI, plan §3.3)
// ---------------------------------------------------------------------------------------------

const DESCRIPTIONS: Readonly<Record<DecimalKind, string>> = {
  amount: 'Decimal string with exactly 2 decimals, for example "1500.00". JSON numbers are rejected.',
  unit_price: 'Decimal string with up to 8 decimals; may be negative (discount or advance-deduction lines).',
  quantity: 'Non-negative decimal string with up to 8 decimals.',
  percentage: 'Decimal string with exactly 2 decimals between "0.00" and "100.00".',
};
const EXAMPLES: Readonly<Record<DecimalKind, string>> = { amount: '1500.00', unit_price: '1500.00', quantity: '1.00', percentage: '22.00' };

/**
 * A Zod string schema for `kind`: it rejects non-strings and non-matching strings with the
 * message `invalid_decimal`, and rewrites valid input to its canonical form (input and output
 * types are both `string`, so the OpenAPI shape is the same in both directions).
 *
 * Every issue has the message `invalid_decimal`. A string issue is `custom` with
 * `params: { kind, reason }`; a non-string is Zod's `invalid_type` (Zod 4 lets an error customizer
 * set only the message), which the problem+json mapper reads as reason `not_a_string`.
 */
export function decimalSchema(kind: DecimalKind) {
  return z.string({ error: 'invalid_decimal' })
    .check(ctx => {
      const result = parseDecimal(ctx.value, kind);
      if (!result.ok) ctx.issues.push({ code: 'custom', message: 'invalid_decimal', input: ctx.value, params: { kind, reason: result.error.reason } });
    })
    .overwrite(value => { const result = parseDecimal(value, kind); return result.ok ? result.value : value; })
    .meta({ description: DESCRIPTIONS[kind], examples: [EXAMPLES[kind]], pattern: DECIMAL_PATTERNS[kind].source });
}

export const amountSchema = decimalSchema('amount');
export const unitPriceSchema = decimalSchema('unit_price');
export const quantitySchema = decimalSchema('quantity');
export const percentageSchema = decimalSchema('percentage');

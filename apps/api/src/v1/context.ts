import { randomBytes } from 'node:crypto';
import type { Locale } from './errors/catalog.js';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A ULID (48-bit millisecond time, 80 random bits, Crockford base32): time-sortable, 26 characters. */
export function ulid(now = Date.now(), random: Uint8Array = randomBytes(10)): string {
  let time = '';
  for (let value = now, i = 0; i < 10; i++, value = Math.floor(value / 32)) time = CROCKFORD[value % 32] + time;
  let bits = 0n;
  for (const byte of random.subarray(0, 10)) bits = (bits << 8n) | BigInt(byte);
  let tail = '';
  for (let i = 0; i < 16; i++, bits >>= 5n) tail = CROCKFORD[Number(bits & 31n)] + tail;
  return time + tail;
}

/** Request IDs are prefixed ULIDs, like every OpenFatture ID (plan §2.2 "IDs and objects"). */
export const requestId = () => `req_${ulid()}`;

/** The API speaks English by default; the dashboard sends `it` (plan §2.2 "Errors"). */
export const SUPPORTED_LOCALES: readonly Locale[] = ['en', 'it'];

/** Picks the best supported language of an `Accept-Language` header (RFC 9110 §12.5.4); `en` when none matches. */
export function negotiateLocale(header: string | string[] | undefined): Locale {
  const ranges = (Array.isArray(header) ? header.join(',') : header ?? '').split(',').map((part, index) => {
    const [tag = '', ...params] = part.trim().toLowerCase().split(';');
    const q = params.map(param => /^\s*q=([01](?:\.\d{0,3})?)\s*$/.exec(param)?.[1]).find(value => value !== undefined);
    return { language: tag.trim().split('-')[0]!, q: q === undefined ? 1 : Number(q), index };
  }).filter(range => range.language && range.q > 0).sort((a, b) => b.q - a.q || a.index - b.index);
  for (const range of ranges) {
    if (range.language === '*') return 'en';
    if ((SUPPORTED_LOCALES as readonly string[]).includes(range.language)) return range.language as Locale;
  }
  return 'en';
}

/**
 * The date-version header is reserved from day one and echoed (plan §2.2 "Versioning"). Only one version exists;
 * any other value is refused rather than silently served with different semantics later.
 */
export const API_VERSIONS = ['2026-12-01'] as const;
export const CURRENT_API_VERSION = API_VERSIONS[API_VERSIONS.length - 1]!;
export type ApiVersion = typeof API_VERSIONS[number];

export function requestedVersion(header: string | string[] | undefined): ApiVersion | undefined {
  if (header === undefined) return CURRENT_API_VERSION;
  const value = Array.isArray(header) ? header[0] : header;
  return (API_VERSIONS as readonly string[]).includes(value?.trim() ?? '') ? value!.trim() as ApiVersion : undefined;
}

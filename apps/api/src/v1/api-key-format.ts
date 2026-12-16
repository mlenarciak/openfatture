import { randomInt } from 'node:crypto';
import { crc32 } from 'node:zlib';

/**
 * The secret API key format (plan §2.2 "Auth", §5.3; [R:dx-benchmark §7.3]): `of_<mode>_` + 32 base62 random
 * characters + a 6-character base62 CRC-32 checksum of everything before it, as in GitHub's token format. The prefix
 * lets secret scanners match keys; the checksum lets the API, the SDK and the CLI reject a mistyped key offline,
 * before any database read. A separate of_manage_ prefix identifies a company management credential.
 */
export type KeyMode = 'test' | 'live';
export type KeyPrefix = KeyMode | 'manage';
export interface ParsedApiKey { mode: KeyPrefix; secret: string }

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const FORMAT = /^of_(test|live|manage)_[0-9A-Za-z]{38}$/;
export const API_KEY_PREFIX = 'of_';

export function apiKeyChecksum(body: string): string {
  let value = crc32(body), out = '';
  for (let i = 0; i < 6; i++, value = Math.floor(value / 62)) out = BASE62[value % 62] + out;
  return out;
}

/** The key when its shape and checksum are valid; undefined otherwise. Pure: never touches storage. */
export function parseApiKey(value: string): ParsedApiKey | undefined {
  const match = FORMAT.exec(value);
  if (!match || apiKeyChecksum(value.slice(0, -6)) !== value.slice(-6)) return undefined;
  return { mode: match[1] as KeyPrefix, secret: value };
}

/** A new random key of the given mode (about 190 bits of entropy). */
export function generateApiKey(mode: KeyPrefix, pick: (max: number) => number = randomInt): string {
  const body = `of_${mode}_${Array.from({ length: 32 }, () => BASE62[pick(62)]).join('')}`;
  return body + apiKeyChecksum(body);
}

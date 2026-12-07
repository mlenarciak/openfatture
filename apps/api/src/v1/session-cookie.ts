import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * The refresh-token cookie of the session token handler (plan §4.7, ADR-0020). `__Host-` makes it host-only on the API
 * host with `Path=/` and `Secure`; `HttpOnly` keeps it from script; `SameSite=Strict` keeps it off cross-site requests.
 */
export const SESSION_COOKIE = '__Host-of_rt';
/**
 * WebClientV2's refresh-token validity (infra/src/identity-stack.ts, asserted by infra/test/users-v2.test.ts). Rotation
 * never extends it: every rotated token expires when the first one of the sign-in would have.
 */
export const SESSION_LIFETIME_SECONDS = 30 * 24 * 60 * 60;
const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** What the cookie carries: the Cognito refresh token and the sign-in time (Unix seconds) that bounds the session. */
export interface SessionPayload { rt: string; iat: number }

/** The AES-256 key, derived from the `session-cookie-key` secret with HKDF-SHA256. */
export function cookieKey(secret: string): Buffer {
  if (secret.length < 32) throw new Error('The session cookie secret needs at least 32 characters');
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'openfatture session cookie v1', 32));
}

/** The authenticated data: a cookie sealed for another app client (another stage or pool) never opens. */
const aad = (clientId: string) => Buffer.from(`${SESSION_COOKIE}|${VERSION}|${clientId}`);

/** AES-256-GCM with a random 96-bit IV: `v1.<iv>.<ciphertext and tag>`, base64url. */
export function seal(payload: SessionPayload, key: Buffer, clientId: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(aad(clientId));
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return `${VERSION}.${iv.toString('base64url')}.${body.toString('base64url')}`;
}

/** The payload of a cookie this key sealed for this client; undefined for anything else (tampered, foreign, old format). */
export function open(value: string, key: Buffer, clientId: string): SessionPayload | undefined {
  const [version, ivText, bodyText, extra] = value.split('.');
  if (version !== VERSION || !ivText || !bodyText || extra !== undefined) return undefined;
  const iv = Buffer.from(ivText, 'base64url'), body = Buffer.from(bodyText, 'base64url');
  if (iv.length !== IV_BYTES || body.length <= TAG_BYTES) return undefined;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv).setAAD(aad(clientId)).setAuthTag(body.subarray(-TAG_BYTES));
    const payload = JSON.parse(Buffer.concat([decipher.update(body.subarray(0, -TAG_BYTES)), decipher.final()]).toString('utf8')) as Partial<SessionPayload>;
    return typeof payload.rt === 'string' && payload.rt && Number.isSafeInteger(payload.iat) ? { rt: payload.rt, iat: payload.iat! } : undefined;
  } catch { return undefined; }
}

/** The value of the session cookie in a `Cookie` header (the first one, as browsers send the most specific first). */
export function readSessionCookie(header: string | undefined): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === SESSION_COOKIE) return part.slice(at + 1).trim() || undefined;
  }
  return undefined;
}

const ATTRIBUTES = 'Path=/; HttpOnly; Secure; SameSite=Strict';
export const sessionCookie = (value: string, maxAgeSeconds: number) => `${SESSION_COOKIE}=${value}; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}; ${ATTRIBUTES}`;
/** Deletes the cookie: an empty value that expires at once, with the same attributes so the browser matches it. */
export const clearedSessionCookie = `${SESSION_COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;

import type { FastifyRequest } from 'fastify';
import { API_KEY_PREFIX, parseApiKey, type KeyMode, type ParsedApiKey } from './api-key-format.js';
import { ProblemError } from './errors/problem.js';

/** Who a `/v1` request acts as. Company and mode scoping (`OpenFatture-Company`, `OpenFatture-Mode`) come later. */
export type Principal =
  | { type: 'session'; subject: string }
  | { type: 'api_key'; mode: KeyMode; keyId: string };

/** Verifies a session access token of the current user pool; throws when it is invalid or expired. */
export type VerifySession = (token: string) => Promise<{ subject: string }>;
/**
 * Looks a well-formed key up (sha256, then storage, behind a negative cache). Only called after the offline shape and
 * checksum check passed. No key is issued yet, so the default resolver knows none and reads nothing.
 */
export type ResolveApiKey = (key: ParsedApiKey) => Promise<Principal | undefined>;
export const noApiKeys: ResolveApiKey = async () => undefined;

type Credential = { kind: 'none' } | { kind: 'api_key'; value: string } | { kind: 'token'; value: string } | { kind: 'unsupported' };

/** Reads `Authorization`: `Bearer <token or key>`, or Basic with the key as username (`curl -u of_test_…:`). */
export function readCredential(header: string | undefined): Credential {
  if (!header?.trim()) return { kind: 'none' };
  const [scheme = '', value = ''] = header.trim().split(/\s+/, 2);
  if (scheme.toLowerCase() === 'bearer' && value) return value.startsWith(API_KEY_PREFIX) ? { kind: 'api_key', value } : { kind: 'token', value };
  if (scheme.toLowerCase() === 'basic' && value) {
    const username = Buffer.from(value, 'base64').toString('utf8').split(':')[0] ?? '';
    if (username.startsWith(API_KEY_PREFIX)) return { kind: 'api_key', value: username };
  }
  return { kind: 'unsupported' };
}

/** A key anywhere in the query string, or as a whole path segment word (`/v1/x/of_live_…`). */
const KEY_IN_QUERY = /of_(?:test|live)_[0-9a-z]/i;
const KEY_IN_PATH = /(?:^|[^0-9a-z])of_(?:test|live)_[0-9a-z]/i;
/** Percent-decodes up to three times (double encoding included) and never fails on a malformed escape. */
function decoded(text: string): string {
  let current = text;
  for (let pass = 0; pass < 3; pass++) {
    const next = current.replace(/\+/g, ' ').replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    if (next === current) break;
    current = next;
  }
  return current;
}
/** True when the URL carries an `of_test_`/`of_live_` key: URLs end up in logs, proxies and browser history. */
export function keyInUrl(url: string): boolean {
  const queryStart = url.indexOf('?');
  const path = queryStart < 0 ? url : url.slice(0, queryStart);
  return KEY_IN_PATH.test(decoded(path)) || (queryStart >= 0 && KEY_IN_QUERY.test(decoded(url.slice(queryStart + 1))));
}

/**
 * The offline pre-check of every `/v1` request, public routes and unknown paths included (plan §2.2 "Auth", §5.3,
 * SEC-05): a key in the URL is refused, and an `of_` credential with a bad shape or checksum fails before any lookup
 * or storage read, so typos and garbage never cost a read.
 */
export function preCheck(request: FastifyRequest): void {
  if (keyInUrl(request.url)) throw new ProblemError('api_key_in_query');
  const credential = readCredential(request.headers.authorization);
  if (credential.kind === 'api_key' && !parseApiKey(credential.value)) throw new ProblemError('api_key_malformed');
}

/** The `/v1` authentication step of a non-public route; the `/v1` hook runs `preCheck` first. */
export async function authenticate(request: FastifyRequest, verifySession: VerifySession, resolveApiKey: ResolveApiKey): Promise<Principal> {
  const credential = readCredential(request.headers.authorization);
  if (credential.kind === 'none' || credential.kind === 'unsupported') throw new ProblemError('authentication_required');
  if (credential.kind === 'api_key') {
    const key = parseApiKey(credential.value);
    if (!key) throw new ProblemError('api_key_malformed');
    const principal = await resolveApiKey(key);
    if (!principal) throw new ProblemError('api_key_invalid');
    return principal;
  }
  try { return { type: 'session', subject: (await verifySession(credential.value)).subject }; }
  catch { throw new ProblemError('invalid_token'); }
}

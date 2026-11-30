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

const KEY_IN_QUERY = /(?:^|[?&=])of_(?:test|live)_/i;
function decoded(query: string): string {
  try { return decodeURIComponent(query.replace(/\+/g, ' ')); } catch { return query; }
}

/**
 * The `/v1` authentication step (plan §2.2 "Auth", §4.9 "Edge", SEC-05). Order matters: a key in the URL is refused,
 * then a malformed `of_` credential fails on its checksum alone, so typos and garbage never cost a storage read.
 */
export async function authenticate(request: FastifyRequest, verifySession: VerifySession, resolveApiKey: ResolveApiKey): Promise<Principal> {
  const queryStart = request.url.indexOf('?');
  if (queryStart >= 0 && KEY_IN_QUERY.test(decoded(request.url.slice(queryStart)))) throw new ProblemError('api_key_in_query');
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

/**
 * The EU VIES client of `POST /v1/lookups/vat` (plan §2.1.2 "VIES pre-fill", §2.1.4, §3.5 L2; PR-28): advisory only.
 * It calls the Commission's public REST service (`check-vat-number`, the documented contract), with a short timeout, a
 * 24-hour cache of definite answers (valid, or no record) and a rate limit, both per caller and per container (best
 * effort: N warm containers allow N times the limit), so a typing user or a looping script cannot hammer VIES, which
 * throttles by member state. The cache is the caller's own: another tenant never learns that, or when, a number was
 * looked up. Any VIES failure is `unavailable`, never an error of the request: the user then types the data (R-15).
 * Nothing is logged: names and addresses of sole traders are personal data, kept in memory for 24 hours at most.
 */
export const VIES_URL = 'https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number';
/** The public page of the service, for the response's `source_url`. */
export const VIES_SOURCE_URL = 'https://ec.europa.eu/taxation_customs/vies/';

export type ViesResult = 'valid' | 'not_found' | 'unavailable';
export interface ViesAnswer { readonly result: ViesResult; readonly name: string | null; readonly address: string | null; readonly checked_at: string; readonly cached: boolean }
export class ViesRateLimited extends Error { constructor(readonly retryAfter: number) { super('VIES lookups rate-limited'); } }

export interface ViesOptions {
  fetch?: typeof fetch;
  now?: () => number;
  /** Per VIES call (default 5 s): API Gateway answers 504 after 29 s. */
  timeoutMs?: number;
  /** VIES calls per caller per minute (default 10); cached answers do not count. */
  perMinute?: number;
}
const DAY_MS = 86_400_000;
const CACHE_ENTRIES = 1000;
const CALLERS = 10_000;
/** VIES writes `---` for a member state that does not disclose a field. */
const text = (value: unknown) => typeof value === 'string' && value.trim() && value.trim() !== '---' ? value.split('\n').map(line => line.trim()).filter(Boolean).join('\n') : null;

export function viesClient(options: ViesOptions = {}) {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 5000;
  const perMinute = options.perMinute ?? 10;
  const cache = new Map<string, ViesAnswer & { expires: number }>();
  const calls = new Map<string, number[]>();

  /** Admits one VIES call of `caller`, or throws with the seconds until the oldest call of the minute expires. */
  function admit(caller: string, at: number) {
    const recent = (calls.get(caller) ?? []).filter(time => time > at - 60_000);
    if (recent.length >= perMinute) throw new ViesRateLimited(Math.max(1, Math.ceil((recent[0]! + 60_000 - at) / 1000)));
    calls.delete(caller);
    if (calls.size >= CALLERS) calls.delete(calls.keys().next().value!);
    calls.set(caller, [...recent, at]);
  }

  return {
    /** `caller` identifies the user or API key (and scopes the cache); `country` is the VIES code (`EL` for Greece), `vat` the number without it. */
    async check(caller: string, country: string, vat: string): Promise<ViesAnswer> {
      const at = now();
      const key = `${caller}\u0000${country}${vat}`;
      const hit = cache.get(key);
      if (hit && hit.expires > at) return { result: hit.result, name: hit.name, address: hit.address, checked_at: hit.checked_at, cached: true };
      admit(caller, at);
      let answer: ViesAnswer;
      try {
        const response = await fetcher(VIES_URL, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ countryCode: country, vatNumber: vat }), signal: AbortSignal.timeout(timeoutMs) });
        const body = await response.json() as Record<string, unknown>;
        const checked = new Date(at).toISOString();
        // A failure (`actionSucceed: false`, an HTTP error) is `unavailable`, except INVALID_INPUT: VIES has no such number.
        const errors = Array.isArray(body.errorWrappers) ? body.errorWrappers.map(entry => (entry as { error?: unknown })?.error) : [];
        if (response.ok && typeof body.valid === 'boolean') answer = { result: body.valid ? 'valid' : 'not_found', name: body.valid ? text(body.name) : null, address: body.valid ? text(body.address) : null, checked_at: checked, cached: false };
        else answer = { result: errors.length === 1 && errors[0] === 'INVALID_INPUT' ? 'not_found' : 'unavailable', name: null, address: null, checked_at: checked, cached: false };
      } catch {
        answer = { result: 'unavailable', name: null, address: null, checked_at: new Date(at).toISOString(), cached: false };
      }
      if (answer.result !== 'unavailable') {
        cache.delete(key);
        if (cache.size >= CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
        cache.set(key, { ...answer, expires: at + DAY_MS });
      }
      return answer;
    },
  };
}
export type ViesClient = ReturnType<typeof viesClient>;

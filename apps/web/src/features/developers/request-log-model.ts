import type { components } from '@/api/v1-schema';
import { boundV1, unwrap } from '@/api/v1-client';
import { LocalizedError } from '@/i18n';

export type Entry = components['schemas']['RequestLog'];
type Page = components['schemas']['RequestLogList'];
export type Mode = 'test' | 'live';
export const methods: readonly Entry['method'][] = ['GET', 'POST', 'PATCH', 'DELETE', 'HEAD'];
export type Search = { id?: string; api_key_id?: string; operation_id?: string; method?: Entry['method']; status?: number };
const requestId = /^req_[0-9A-HJKMNP-TV-Z]{26}$/;
const publicKey = /^key_[0-9A-HJKMNP-TV-Z]{26}$/;
const operation = /^[a-zA-Z][a-zA-Z0-9]{0,95}$/;
const statusCode = /^[1-5]\d{2}$/;
const invalid = () => new LocalizedError('traces.changed');

// The input never becomes a URL or query key until it matches a public identifier.
export function searchTerms(value: string, method: string, code: string): Search | undefined {
  const name = value.trim();
  if (requestId.test(name)) return { id: name };
  if (name && !publicKey.test(name) && !operation.test(name)) return;
  const verb = methods.find(v => v === method);
  if ((method && !verb) || (code && !statusCode.test(code))) return;
  return { ...(verb && { method: verb }), ...(code && { status: Number(code) }),
    ...(name && (publicKey.test(name) ? { api_key_id: name } : { operation_id: name })) };
}

function instant(value: string) {
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
}

export function checked(page: Page, company: string, mode: Mode, terms: Search, cursor?: string) {
  if (page.object !== 'list' || typeof page.has_more !== 'boolean' || !Array.isArray(page.data) || page.data.length > 10 ||
      (terms.id && (page.has_more || page.data.length !== 1)) ||
      (page.has_more ? typeof page.next_cursor !== 'string' || !page.next_cursor || page.next_cursor.length > 6144 ||
        cursor === page.next_cursor : page.next_cursor !== null)) throw invalid();
  let previous: string | undefined;
  for (const row of page.data) {
    const expires = (Math.floor(instant(row.recorded_at) / 1000) + 7 * 86400) * 1000;
    if (row.object !== 'request_log' || row.company !== company || row.livemode !== (mode === 'live') ||
        typeof row.id !== 'string' || !requestId.test(row.id) || typeof row.api_key_id !== 'string' || !publicKey.test(row.api_key_id) ||
        typeof row.operation_id !== 'string' || !operation.test(row.operation_id) || !methods.includes(row.method) ||
        !Number.isInteger(row.status) || !statusCode.test(String(row.status)) || typeof row.idempotent_replayed !== 'boolean' ||
        !Number.isSafeInteger(row.duration_ms) || row.duration_ms < 0 || typeof row.api_version !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.api_version) ||
        instant(row.expires_at) !== expires || (previous && row.id >= previous) ||
        Object.entries(terms).some(([field, value]) => row[field as keyof Search] !== value)) throw invalid();
    previous = row.id;
  }
  return page;
}

export async function loadLog(company: string, mode: Mode, terms: Search, cursor: string | undefined, signal: AbortSignal) {
  const api = boundV1(company, mode);
  const header = { 'OpenFatture-Company': company, 'OpenFatture-Mode': mode };
  const { id, ...filters } = terms;
  if (id) {
    const row = await unwrap(api.GET('/v1/request_logs/{id}', { signal, params: { header, path: { id } } }));
    return checked({ object: 'list', data: [row], has_more: false, next_cursor: null }, company, mode, terms);
  }
  return checked(await unwrap(api.GET('/v1/request_logs', { signal, params: { header, query: { ...filters, limit: 10, cursor } } })),
    company, mode, terms, cursor);
}

/** Only copy fields the person can see here. Do not copy the whole response or identifiers for the key or company. */
export function supportNote(row: Entry) {
  return JSON.stringify({
    request_id: row.id, mode: row.livemode ? 'live' : 'test', recorded_at: row.recorded_at,
    method: row.method, operation_id: row.operation_id, status: row.status, api_version: row.api_version,
  }, null, 2);
}

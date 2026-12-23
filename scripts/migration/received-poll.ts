/** Read-only hosted API adapter. The caller injects fetch. This module has no environment or filesystem access. */
import { MAX_INVOICE_FILE_BYTES, parseFileName } from '@openfatture/fatturapa';
import { z } from 'zod';
import { parseApiKey } from '../../apps/api/src/v1/api-key-format.js';
import {
  check, inWindow, inspectOriginal, reasonOf, ReviewError, sdiId, sha, utc, type Evidence, type Reason, type ReceiptScope,
} from './received-evidence.js';

const API = 'https://api.openfatture.com';
const VERSION = '2026-12-01';
const limit = 100;
const itemSchema = z.object({
  object: z.literal('received_invoice'), id: z.string().regex(/^rin_[0-9A-HJKMNP-TV-Z]{26}$/), livemode: z.literal(true),
  sdi_id: sdiId, received_at: utc, file_name: z.string().min(1), sha256: sha,
});
type Item = z.infer<typeof itemSchema>;
const pageSchema = z.object({
  object: z.literal('list'), data: z.array(itemSchema).max(limit), has_more: z.boolean(),
  next_cursor: z.string().min(1).max(6144).nullable(),
});
const linkSchema = z.object({
  object: z.literal('artifact_link'), artifact: z.literal('received'), url: z.string().url(),
  file_name: z.string(), expires_at: utc, sha256: sha,
});
const meSchema = z.object({
  object: z.literal('me'), credential: z.object({
    type: z.literal('api_key'), kind: z.literal('operational'), account: z.string(), company: z.string(), livemode: z.literal(true),
    expires_at: utc.nullable(), scopes: z.array(z.string()),
  }),
});
const companySchema = z.object({
  object: z.literal('company'), account: z.string(), id: z.string(), sandbox_only: z.literal(false),
  vat_verification: z.object({ state: z.literal('verified') }), live_status: z.literal('active'), live_adapter: z.literal('sdi-direct'),
});
const profileSchema = z.object({
  object: z.literal('fiscal_profile'), company: z.string(), livemode: z.literal(true), version: z.int().positive(),
  profile: z.object({ identity: z.object({ country: z.literal('IT'), vat_number: z.string(), tax_code: z.string() }) }),
});

export interface PollOptions {
  readonly apiKey: string;
  /** Exact, independently approved HTTPS storage origin. Never derive it from a download link. */
  readonly archiveOrigin: string;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly now?: () => number;
  readonly maxPages?: number;
}
interface Sink {
  accept(index: number, row: Evidence): void;
  reject(index: number, reason: Reason): void;
}

async function download(response: Response): Promise<Uint8Array> {
  const size = response.headers.get('content-length') ?? '';
  const count = Number(size);
  const body = response.body;
  if (!body || !/^[1-9]\d*$/.test(size) || !Number.isSafeInteger(count) || count > MAX_INVOICE_FILE_BYTES
    || response.headers.has('content-range') || response.headers.has('transfer-encoding')
    || (response.headers.get('content-encoding') ?? 'identity') !== 'identity') {
    await body?.cancel().catch(() => undefined);
    throw new ReviewError('length_mismatch');
  }
  const bytes = new Uint8Array(count);
  const reader = body.getReader();
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      check(length + part.value.byteLength <= count, 'length_mismatch');
      bytes.set(part.value, length);
      length += part.value.byteLength;
    }
  } finally { await reader.cancel().catch(() => undefined); }
  check(length === count, 'length_mismatch');
  return bytes;
}

export async function pollReceived(scope: ReceiptScope, options: PollOptions, sink: Sink): Promise<void> {
  const { apiKey, archiveOrigin, now = Date.now, maxPages = 250 } = options;
  check(parseApiKey(apiKey)?.mode === 'live', 'invalid_credential');
  check(Number.isSafeInteger(maxPages) && maxPages > 0 && maxPages <= 1000, 'page_limit');
  check(URL.canParse(archiveOrigin) && new URL(archiveOrigin).protocol === 'https:'
    && new URL(archiveOrigin).origin === archiveOrigin && archiveOrigin !== API, 'untrusted_origin');

  // Never reuse an authenticated Request for an artifact URL. Redirects fail on either hop.
  const get = async (url: string, headers: Record<string, string>, failure: Reason) => {
    const request = {
      method: 'GET', headers, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
      cache: 'no-store', signal: AbortSignal.timeout(30_000),
    } as const;
    const response = await options.fetch(url, request).catch(() => { throw new ReviewError(failure); });
    check(!response.redirected && (response.status < 300 || response.status >= 400), 'redirect');
    return response;
  };
  const api = async (path: string): Promise<unknown> => {
    const response = await get(API + '/v1' + path, {
      Authorization: 'Bearer ' + apiKey, Accept: 'application/json', 'OpenFatture-Version': VERSION,
      'OpenFatture-Company': scope.company, 'OpenFatture-Mode': 'live',
    }, 'api_failure');
    check(response.status === 200 && response.headers.get('OpenFatture-Version') === VERSION, 'api_failure');
    return response.json().catch(() => { throw new ReviewError('api_failure'); });
  };
  const confirmBuyer = async () => {
    const company = companySchema.safeParse(await api('/company'));
    check(company.success && company.data.account === scope.account && company.data.id === scope.company, 'company_mismatch');
    const profile = profileSchema.safeParse(await api('/company/profile?mode=live'));
    check(profile.success && profile.data.company === scope.company, 'company_mismatch');
    const identity = profile.data.profile.identity;
    check(identity.vat_number === scope.buyer_vat && identity.tax_code === scope.buyer_tax_code, 'buyer_mismatch');
    return profile.data.version;
  };
  const me = meSchema.safeParse(await api('/me'));
  check(me.success, 'invalid_credential');
  const key = me.data.credential;
  check(key.account === scope.account && key.company === scope.company, 'company_mismatch');
  check(key.scopes.length === 2 && key.scopes.includes('company:read') && key.scopes.includes('received_invoices:read')
    && (!key.expires_at || Date.parse(key.expires_at) > now()), 'invalid_credential');
  const version = await confirmBuyer();

  const original = async (item: Item): Promise<Evidence> => {
    const parsed = parseFileName(item.file_name);
    check(parsed.valid && parsed.extension === 'xml', 'unsupported_container');
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = linkSchema.safeParse(await api('/received_invoices/' + item.id + '/xml'));
      check(result.success && result.data.file_name === item.file_name, 'invalid_link');
      const link = result.data;
      check(link.sha256 === item.sha256, 'digest_mismatch');
      const target = new URL(link.url);
      check(target.origin === archiveOrigin && target.protocol === 'https:' && !target.username && !target.password && !target.hash, 'untrusted_origin');
      if (Date.parse(link.expires_at) <= now() + 5000) continue;
      const response = await get(target.href, { 'Accept-Encoding': 'identity' }, 'artifact_unavailable');
      if (response.status === 403 || response.status === 410) {
        await response.body?.cancel().catch(() => undefined);
        continue;
      }
      check(response.status === 200, 'artifact_unavailable');
      const bytes = await download(response);
      return inspectOriginal(bytes, { ...item, byte_length: bytes.length }, scope);
    }
    throw new ReviewError('expired_link');
  };

  let cursor: string | null = null;
  const seen = new Set<string>();
  const deliveries = new Set<string>();
  let index = 0;
  for (let pageNumber = 1; ; pageNumber++) {
    check(pageNumber <= maxPages, 'page_limit');
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set('cursor', cursor);
    const parsed = pageSchema.safeParse(await api('/received_invoices?' + query));
    check(parsed.success, 'invalid_page');
    const page = parsed.data;
    check(page.has_more === (page.next_cursor !== null) && (!page.has_more || page.data.length > 0), 'invalid_page');
    if (page.next_cursor) {
      check(!seen.has(page.next_cursor), 'cursor_loop');
      seen.add(page.next_cursor);
    }
    for (const item of page.data) {
      // The public API has no receipt-time filter. Never download out-of-window files.
      check(!deliveries.has(item.id), 'duplicate_delivery');
      deliveries.add(item.id);
      if (!inWindow(scope, item.received_at)) continue;
      ++index;
      try { sink.accept(index, await original(item)); }
      catch (error) { sink.reject(index, reasonOf(error, 'artifact_unavailable')); }
    }
    if (!page.has_more) break;
    cursor = page.next_cursor;
  }
  check(await confirmBuyer() === version, 'buyer_changed');
}

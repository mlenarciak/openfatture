/**
 * Signed list cursors (plan §2.2 "Pagination and sort"). A cursor is opaque: `base64url(iv ‖ AES-256-CTR(start
 * key)).base64url(HMAC-SHA256)`, with both keys derived (HKDF) from the `openfatture/<stage>/cursor-hmac` secret.
 * The MAC binds the token to the list, the scope, the hash of the filters and the shape of the query (index,
 * partition, sort-key condition, order, filter), so a cursor replayed with other filters, another list, another
 * company or mode, another query, or a replaced key is refused (`invalid_cursor`). The start key never carries the
 * partition keys: they are re-derived from the scope, so even a forged cursor cannot leave the caller's partition, and
 * the encryption keeps sort-key values (a customer's name, for example) out of URLs.
 *
 * The secret is generated in-stack and read only by the API (§4.6). Replacing it invalidates outstanding cursors,
 * nothing else: clients start the list again.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Item, KeyValueStore, Query, StartKey } from '@openfatture/storage';
import { assertIssued, owns, type AccountScope, type TenantScope } from './scope.js';
import { partition, readable } from './keys.js';

export class InvalidCursorError extends Error { override name = 'InvalidCursorError'; readonly code = 'invalid_cursor'; }

/**
 * What a cursor is valid for: the list (`invoices`) and the scope, and every request parameter that shapes the query
 * (filters and sort). A parameter left out would let a cursor resume a differently shaped query.
 */
export interface CursorBinding { readonly list: string; readonly scope: AccountScope | TenantScope; readonly filters: Readonly<Record<string, string | number | boolean | null | undefined>> }
/** The query a cursor resumes: everything but the start key and the page size. */
export type CursorQuery = Omit<Query, 'after' | 'limit' | 'consistent'>;

/**
 * Large enough for any start key the port allows: a 1 KB sort key and a 1 KB index sort key, each at worst doubled by
 * JSON escaping, plus the IV, in base64url (≈ 5.5 KB), and the signature.
 */
export const MAX_CURSOR_LENGTH = 6144;
const b64 = (bytes: Buffer) => bytes.toString('base64url');
/** Canonical JSON of the filters (sorted keys, undefined dropped), hashed. */
export function filterHash(filters: CursorBinding['filters']): string {
  const canonical = Object.keys(filters).sort().filter(name => filters[name] !== undefined).map(name => [name, filters[name]]);
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * The partition attributes of a query's start key, re-derived from the scope instead of travelling in the cursor: an
 * index list (GSI1) holds items of the scope's mode partition only.
 */
function partitionOf(query: CursorQuery, scope: AccountScope | TenantScope): Record<string, string> {
  if (!query.index) return { pk: query.pk };
  if (!('company' in scope)) throw new Error('Index lists belong to a company and mode');
  return { [`${query.index}pk`]: query.pk, pk: partition(scope) };
}
/** The start-key attributes a cursor carries. */
const carried = (query: CursorQuery) => ['sk', ...(query.index ? [`${query.index}sk`] : [])].sort();
/** JSON with object keys sorted, so equal queries hash equally however they were built. */
const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object' ? `{${Object.keys(value).sort().map(name => `${JSON.stringify(name)}:${canonical((value as Record<string, unknown>)[name])}`).join(',')}}`
  : JSON.stringify(value ?? null);
const shapeHash = (query: CursorQuery) => createHash('sha256').update(canonical([query.index, query.pk, query.sk, query.order ?? 'asc', query.filter])).digest('hex');

export class CursorCodec {
  private readonly encryption: Buffer;
  private readonly signing: Buffer;
  constructor(secret: Buffer | string) {
    const material = Buffer.from(secret);
    if (material.length < 32) throw new Error('The cursor key needs at least 32 bytes');
    this.encryption = Buffer.from(hkdfSync('sha256', material, Buffer.alloc(0), 'openfatture cursor encryption v1', 32));
    this.signing = Buffer.from(hkdfSync('sha256', material, Buffer.alloc(0), 'openfatture cursor signature v1', 32));
  }

  private mac(payload: string, binding: CursorBinding, query: CursorQuery) {
    const { list, scope } = binding;
    const [company, mode] = 'company' in scope ? [scope.company, scope.mode] : ['', ''];
    return createHmac('sha256', this.signing).update(['ofc1', list, scope.account, company, mode, filterHash(binding.filters), shapeHash(query), payload].join('\n')).digest();
  }

  /** Signs the start of the next page, without its partition attributes. */
  encode(binding: CursorBinding, after: StartKey, query: CursorQuery): string {
    const derived = partitionOf(query, binding.scope);
    const key = Object.fromEntries(Object.entries(after).filter(([name]) => !(name in derived)));
    if (Object.keys(key).sort().join() !== carried(query).join()) throw new Error('The start key does not match the query');
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-ctr', this.encryption, iv);
    const payload = b64(Buffer.concat([iv, cipher.update(JSON.stringify(key), 'utf8'), cipher.final()]));
    const token = `${payload}.${b64(this.mac(payload, binding, query))}`;
    if (token.length > MAX_CURSOR_LENGTH) throw new Error('Cursor too long: a start key exceeds the port limits');
    return token;
  }

  /** Verifies a cursor for this binding and returns the start key with the partition attributes re-derived. */
  decode(token: string, binding: CursorBinding, query: CursorQuery): StartKey {
    const [payload, signature, extra] = typeof token === 'string' && token.length <= MAX_CURSOR_LENGTH ? token.split('.') : [];
    if (!payload || !signature || extra !== undefined || !/^[A-Za-z0-9_-]+$/.test(payload + signature)) throw new InvalidCursorError();
    const expected = this.mac(payload, binding, query), given = Buffer.from(signature, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new InvalidCursorError();
    const bytes = Buffer.from(payload, 'base64url');
    let key: unknown;
    try {
      const decipher = createDecipheriv('aes-256-ctr', this.encryption, bytes.subarray(0, 16));
      key = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(16)), decipher.final()]).toString('utf8'));
    } catch { throw new InvalidCursorError(); }
    if (!key || typeof key !== 'object' || Array.isArray(key) || Object.keys(key).sort().join() !== carried(query).join() || Object.values(key).some(value => typeof value !== 'string' || !value)) throw new InvalidCursorError();
    return { ...(key as Record<string, string>), ...partitionOf(query, binding.scope) };
  }
}

/** §2.2: `limit` is 1–100, default 25. */
export const LIST_LIMIT = { min: 1, max: 100, default: 25 } as const;
/** The pagination query parameters of every `/v1` list route. */
export const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(LIST_LIMIT.min).max(LIST_LIMIT.max).default(LIST_LIMIT.default).describe('Items per page, 1 to 100.'),
  // No length rule here: an empty or over-long cursor is `invalid_cursor` like any other bad one (decode).
  cursor: z.string().optional().describe(`The \`next_cursor\` of the previous page, sent with the same filters; at most ${MAX_CURSOR_LENGTH} characters.`),
});

export interface ListRequest {
  readonly binding: CursorBinding;
  /**
   * The query of the first page, in one of the scope's partitions: its mode partition or a GSI1 list of it
   * (`partition`, `listPartition`), or, on the table, its company or account partition.
   */
  readonly query: CursorQuery;
  /** A newly registered series must be immediately usable. Available on table queries only. */
  readonly consistent?: boolean;
  readonly limit: number;
  readonly cursor?: string;
  /** A filter the query cannot express; applied after the tenant check. */
  readonly keep?: (item: Item) => boolean;
}
/** A page of stored items; `toList` turns it into the §2.2 list object. */
export interface ListPage { readonly items: Item[]; readonly has_more: boolean; readonly next_cursor: string | null }
/** The §2.2 list object. The `Link` header (`rel="next"`, with the request's filters) is the route's: PR-25 adds it. */
export const toList = <T>(page: ListPage, present: (item: Item) => T) => ({ object: 'list' as const, data: page.items.map(present), has_more: page.has_more, next_cursor: page.next_cursor });

/** Items read per round at least, and per page at most: a selective filter returns a short page, never a slow one. */
const ROUND_ITEMS = 100;
const PAGE_BUDGET = 1000;

/**
 * One page of a tenant list. Items whose tenant stamp does not match the scope are dropped like filtered ones.
 * `has_more` is false only when the key range is exhausted, so a filtered page may be short (even empty) and still
 * carry a cursor; the next page may then be empty.
 */
export async function listPage(kv: KeyValueStore, codec: CursorCodec, request: ListRequest): Promise<ListPage> {
  const { binding, query, limit } = request;
  if (!Number.isInteger(limit) || limit < LIST_LIMIT.min || limit > LIST_LIMIT.max) throw new RangeError('limit is 1-100: validate it with listQuerySchema');
  const { scope } = binding;
  assertIssued(scope);
  // An index list of the scope's mode partition, or a table list of a partition it may read whole.
  const own = query.index ? 'company' in scope && query.pk.startsWith(`${partition(scope)}#`)
    : readable(scope, { pk: query.pk, sk: '' });
  if (!own) throw new Error('A list query stays in the scope\'s partitions');
  const home = query.index && 'company' in scope ? partition(scope) : query.pk;
  let after = request.cursor === undefined ? undefined : codec.decode(request.cursor, binding, query);
  const items: Item[] = [];
  const keyNames = ['pk', 'sk', ...(query.index ? [`${query.index}pk`, `${query.index}sk`] : [])];
  for (let evaluated = 0; evaluated < PAGE_BUDGET;) {
    const read = Math.min(PAGE_BUDGET - evaluated, Math.max(ROUND_ITEMS, limit + 1 - items.length));
    const page = await kv.query({ ...query, ...(request.consistent ? { consistent: true } : {}), limit: read, ...(after ? { after } : {}) });
    evaluated += read;
    // An index returns whatever names its partition: keep only the scope's own items, from its own partition.
    items.push(...page.items.filter(item => item.pk === home && owns(binding.scope, item) && (request.keep?.(item) ?? true)));
    if (items.length > limit) {
      // Resume after the last item returned; the items read beyond it are read again by the next page.
      const last = items[limit - 1]!;
      return { items: items.slice(0, limit), has_more: true, next_cursor: codec.encode(binding, Object.fromEntries(keyNames.map(name => [name, last[name] as string])), query) };
    }
    if (!page.next) return { items, has_more: false, next_cursor: null };
    after = page.next;
  }
  return { items, has_more: true, next_cursor: codec.encode(binding, after!, query) };
}

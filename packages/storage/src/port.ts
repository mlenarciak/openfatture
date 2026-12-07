/**
 * The key-value storage port (plan §3.1 `packages/storage`, §4.5, ADR-0006; ARCH-06).
 *
 * Entity logic lives above this port, so DynamoDB, memory and (PR-52) SQLite implement only these seven operations
 * (`scan` only until the sweep moves to GSI2, PR-35) and cannot drift: one contract suite (`test/contract.ts`) runs against every implementation. The semantics are
 * DynamoDB's, made explicit:
 * - items are `pk`/`sk` strings plus top-level attributes; numbers are safe integers (decimals are strings,
 *   ADR-0013); `undefined` map values are dropped; strings are well-formed Unicode; documents nest ≤ 32 levels;
 * - conditions see a missing attribute as absent: `ne` is true, every other comparison false, and a comparison
 *   between different types is false;
 * - `add` applies to a missing or numeric attribute that stays a safe integer; otherwise its condition fails (its
 *   guard terms do not count against the caller's condition limits);
 * - sort keys order by UTF-8 bytes; index items with equal sort keys come back in no particular order, so an index
 *   sort key always ends with a unique ID;
 * - an item whose `ttl` (epoch seconds) has passed is invisible to `get` and to queries that can read `ttl` (the
 *   table, GSI1; GSI2 projects keys only) before the backend deletes it, but still exists for conditions: a writer
 *   that reuses an expiring key puts a new item on `expiredOr` (§4.5);
 * - a query page ends after `limit` evaluated items, or earlier; `next` is set whenever the page stopped at the
 *   limit, even if nothing follows, so callers loop on `next` and never on the item count;
 * - an index query returns only the projected attributes, and may filter only on them; no query filters on the
 *   key attributes it queries, and a start key must satisfy the query's sort-key condition.
 *
 * Every argument is validated here, identically for every backend, before any I/O.
 */

import { Expressions, MAX_EXPRESSION_LENGTH, MAX_EXPRESSION_OPERATORS, operatorCount } from './expressions.js';

export type Scalar = string | number | boolean | null;
export type Value = Scalar | readonly Value[] | { readonly [name: string]: Value | undefined };
export interface Key { readonly pk: string; readonly sk: string }
export type Item = Key & { readonly [attribute: string]: Value | undefined };
/** The exclusive start of a page: the key attributes of the last item evaluated (base keys, plus the index keys). */
export type StartKey = Readonly<Record<string, string>>;

export type IndexName = 'gsi1' | 'gsi2';
/** An index projection: keys only, every attribute (`all`), or the keys plus the listed attributes (`INCLUDE`). */
export interface IndexDefinition { readonly pk: string; readonly sk: string; readonly projection: 'keys' | 'all' | readonly string[] }
/**
 * The Ledger's secondary indexes (§4.5). The attribute names are reserved from PR-14; GSI1 ships in PR-18 and GSI2
 * in PR-26, whose infra tests compare the table with this definition. GSI1 projects every attribute (`ALL`, the
 * orchestrator's decision in PR-18, amending D-06), so a list row is the whole item, `tenant` (the repository's owner
 * check) and `ttl` (expired items stay hidden on lists) included, and no list reads its rows back.
 */
export const LEDGER_INDEXES: Readonly<Record<IndexName, IndexDefinition>> = Object.freeze({
  gsi1: { pk: 'gsi1pk', sk: 'gsi1sk', projection: 'all' },
  gsi2: { pk: 'gsi2pk', sk: 'gsi2sk', projection: 'keys' },
});
export const TTL_ATTRIBUTE = 'ttl';
const INDEX_KEYS = new Set(Object.values(LEDGER_INDEXES).flatMap(index => [index.pk, index.sk]));

export type Condition =
  | { readonly op: 'exists' | 'not_exists'; readonly attr: string }
  | { readonly op: 'eq' | 'ne'; readonly attr: string; readonly value: string | number | boolean }
  | { readonly op: 'lt' | 'le' | 'gt' | 'ge'; readonly attr: string; readonly value: string | number }
  | { readonly op: 'begins_with'; readonly attr: string; readonly value: string }
  | { readonly op: 'and' | 'or'; readonly all: readonly Condition[] }
  | { readonly op: 'not'; readonly condition: Condition };

/** Condition builders. `itemAbsent` is DynamoDB's `attribute_not_exists(pk)`. Frozen: callers compare against them. */
export const when = Object.freeze({
  itemAbsent: Object.freeze({ op: 'not_exists', attr: 'pk' }) as Condition,
  itemPresent: Object.freeze({ op: 'exists', attr: 'pk' }) as Condition,
  exists: (attr: string): Condition => ({ op: 'exists', attr }),
  notExists: (attr: string): Condition => ({ op: 'not_exists', attr }),
  eq: (attr: string, value: string | number | boolean): Condition => ({ op: 'eq', attr, value }),
  ne: (attr: string, value: string | number | boolean): Condition => ({ op: 'ne', attr, value }),
  lt: (attr: string, value: string | number): Condition => ({ op: 'lt', attr, value }),
  le: (attr: string, value: string | number): Condition => ({ op: 'le', attr, value }),
  gt: (attr: string, value: string | number): Condition => ({ op: 'gt', attr, value }),
  ge: (attr: string, value: string | number): Condition => ({ op: 'ge', attr, value }),
  beginsWith: (attr: string, value: string): Condition => ({ op: 'begins_with', attr, value }),
  and: (...all: Condition[]): Condition => ({ op: 'and', all }),
  or: (...all: Condition[]): Condition => ({ op: 'or', all }),
  not: (condition: Condition): Condition => ({ op: 'not', condition }),
  /** The item is absent, or its `ttl` has passed: a key that an expired item may still hold can be taken. */
  expiredOr: (condition: Condition, nowSeconds: number): Condition => ({ op: 'or', all: [condition, { op: 'le', attr: TTL_ATTRIBUTE, value: nowSeconds }] }),
});

/** An update: `set` replaces attributes, `remove` deletes them, `add` adds to a number (a missing one counts as 0). */
export interface Changes { readonly set?: Readonly<Record<string, Value | undefined>>; readonly remove?: readonly string[]; readonly add?: Readonly<Record<string, number>> }

export type WriteOp =
  | { readonly put: Item; readonly when?: Condition }
  | { readonly update: Key; readonly changes: Changes; readonly when?: Condition }
  | { readonly delete: Key; readonly when?: Condition }
  | { readonly check: Key; readonly when: Condition };

export type SortKeyCondition =
  | { readonly prefix: string } | { readonly between: readonly [string, string] }
  | { readonly eq: string } | { readonly lt: string } | { readonly le: string } | { readonly gt: string } | { readonly ge: string };
export interface Query {
  /** Omitted: the base table. */
  readonly index?: IndexName;
  /** The value of the partition attribute (`pk`, or the index's). */
  readonly pk: string;
  readonly sk?: SortKeyCondition;
  readonly order?: 'asc' | 'desc';
  /** Items evaluated per page, 1–1000 (default 100). */
  readonly limit?: number;
  readonly after?: StartKey;
  readonly filter?: Condition;
  /** Strongly consistent; the default on the base table, refused on an index. */
  readonly consistent?: boolean;
}
export interface Page { readonly items: Item[]; readonly next?: StartKey }
/**
 * A filtered, paginated scan of the base table: the reconciliation sweep's fallback until GSI2 is `ACTIVE` (PR-21,
 * ADR-0028), and nothing else. It reads every item of the table, so only the scheduler's role is granted it, and it is
 * removed once the sweep queries GSI2 (PR-35). Pages end like query pages (`limit` evaluated items, or earlier);
 * reads are eventually consistent, in no particular order, and expired items stay hidden.
 */
export interface Scan {
  /** Required: a scan returns only what the filter selects, never the whole table. */
  readonly filter: Condition;
  /** Items evaluated per page, 1–1000 (default 100). */
  readonly limit?: number;
  readonly after?: StartKey;
}

export interface KeyValueStore {
  get(key: Key): Promise<Item | undefined>;
  put(item: Item, condition?: Condition): Promise<void>;
  /** Creates the item when it is absent (unless the condition says otherwise) and returns it as stored. */
  update(key: Key, changes: Changes, condition?: Condition): Promise<Item>;
  delete(key: Key, condition?: Condition): Promise<void>;
  query(query: Query): Promise<Page>;
  /** See {@link Scan}: the scheduler's temporary sweep, never a request path. */
  scan(scan: Scan): Promise<Page>;
  /** All or nothing, at most 100 operations, at most one per item. */
  transact(ops: readonly WriteOp[]): Promise<void>;
}

export class StorageError extends Error { override name = 'StorageError'; }
/** A condition did not hold; `failed` lists the operations that failed (the only one, `[0]`, outside a transaction). */
export class ConditionFailedError extends StorageError {
  override name = 'ConditionFailedError';
  constructor(readonly failed: readonly number[]) { super(`Condition failed (operations ${failed.join(', ')})`); }
}
/** A concurrent transaction touched the same items; nothing was written: retry with backoff. */
export class TransactionConflictError extends StorageError { override name = 'TransactionConflictError'; }
/**
 * The same transaction (by its client token) is still running after the SDK's retries: it may yet commit. The
 * outcome is unknown, so never repeat it as a new transaction; read the state back instead.
 */
export class TransactionInProgressError extends StorageError { override name = 'TransactionInProgressError'; }
/** The request breaks a rule of the port (or of DynamoDB): nothing was written. */
export class InvalidRequestError extends StorageError { override name = 'InvalidRequestError'; }

// ---------------------------------------------------------------------------------------------
// Validation, shared by every backend
// ---------------------------------------------------------------------------------------------

export const MAX_ITEM_BYTES = 400 * 1024;
export const MAX_TRANSACTION_ITEMS = 100;
const MAX_TRANSACTION_BYTES = 4 * 1024 * 1024;
/** DynamoDB nests documents at most 32 levels deep. */
const MAX_DEPTH = 32;
/**
 * Comparisons per condition and attributes per update. Every composed expression is also rendered and held to
 * DynamoDB's own limits (4 KB, 300 operators: `expressions.ts`), so both back ends refuse the same requests.
 */
export const MAX_CONDITION_TERMS = 50;
export const MAX_UPDATE_ATTRIBUTES = 100;
/** Each `add` brings a two-term guard of its own (see `addGuards`). */
export const MAX_ADD_ATTRIBUTES = 25;
/** DynamoDB's key sizes, which apply to index keys too. */
const MAX_PARTITION_KEY_BYTES = 2048, MAX_SORT_KEY_BYTES = 1024;
/** Names that cannot round-trip through JavaScript objects (the SDK's unmarshalling assigns them). */
const FORBIDDEN_NAMES = new Set(['__proto__']);
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** A lone UTF-16 surrogate: DynamoDB stores it as U+FFFD, so two different strings would become one key. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const encoder = new TextEncoder();
export const utf8Length = (text: string) => encoder.encode(text).length;

/** Orders strings by their UTF-8 bytes, as DynamoDB orders sort keys. */
export function compareUtf8(a: string, b: string): number {
  const x = encoder.encode(a), y = encoder.encode(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
}

const invalid = (message: string): never => { throw new InvalidRequestError(message); };
const checkName = (name: string) => { if (typeof name !== 'string' || !NAME.test(name) || FORBIDDEN_NAMES.has(name)) invalid(`Invalid attribute name: ${JSON.stringify(name)}`); };
const wellFormed = (text: string, what: string) => { if (LONE_SURROGATE.test(text)) invalid(`${what} is not well-formed Unicode`); return text; };

export function checkKey(key: Key): Key {
  if (typeof key?.pk !== 'string' || !key.pk || utf8Length(key.pk) > MAX_PARTITION_KEY_BYTES) invalid('pk must be a string of 1-2048 bytes');
  if (typeof key.sk !== 'string' || !key.sk || utf8Length(key.sk) > MAX_SORT_KEY_BYTES) invalid('sk must be a string of 1-1024 bytes');
  return { pk: wellFormed(key.pk, 'pk'), sk: wellFormed(key.sk, 'sk') };
}

/** A deep copy of a value with `undefined` map entries dropped; refuses anything DynamoDB would not store as given. */
function copyValue(value: unknown, path: string, depth = 0): Value {
  if (depth > MAX_DEPTH) invalid(`${path}: documents nest at most ${MAX_DEPTH} levels`);
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') return wellFormed(value, path);
  // DynamoDB has no negative zero: it stores 0.
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value + 0 : invalid(`${path}: numbers must be safe integers (decimals are strings)`);
  if (Array.isArray(value)) {
    // Each element takes at least a byte, so a longer array cannot fit an item; holes are refused like undefined.
    if (value.length > MAX_ITEM_BYTES) invalid(`${path}: an array of ${value.length} elements cannot fit an item`);
    return Array.from({ length: value.length }, (_, index) => !(index in value) || value[index] === undefined ? invalid(`${path}[${index}] is undefined`) : copyValue(value[index], `${path}[${index}]`, depth + 1));
  }
  if (typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined).map(([name, entry]) => {
      if (!name || FORBIDDEN_NAMES.has(name)) invalid(`${path}: map keys are non-empty and never __proto__`);
      return [wellFormed(name, `${path} key`), copyValue(entry, `${path}.${name}`, depth + 1)];
    }));
  }
  return invalid(`${path}: unsupported value type`);
}

const INDEX_SORT_KEYS = new Set(Object.values(LEDGER_INDEXES).map(index => index.sk));
function checkReserved(name: string, value: Value) {
  if (INDEX_KEYS.has(name)) {
    const max = INDEX_SORT_KEYS.has(name) ? MAX_SORT_KEY_BYTES : MAX_PARTITION_KEY_BYTES;
    if (typeof value !== 'string' || !value || utf8Length(value) > max) invalid(`${name} must be a string of 1-${max} bytes`);
  }
  if (name === TTL_ATTRIBUTE && (typeof value !== 'number' || value < 0)) invalid('ttl must be epoch seconds');
}

/** DynamoDB's item size, closely enough for the 400 KB guard: names plus values, with list and map overheads. */
function valueSize(value: Value): number {
  if (value === null || typeof value === 'boolean') return 1;
  if (typeof value === 'string') return utf8Length(value);
  // Digits are stored in base-100 pairs aligned on the decimal point (trailing zero pairs dropped), plus one byte,
  // and one more for a negative number.
  if (typeof value === 'number') return Math.ceil(String(Math.abs(value)).replace(/(00)+$/, '').length / 2) + 1 + (value < 0 ? 1 : 0);
  if (Array.isArray(value)) return 3 + value.reduce<number>((sum, element) => sum + 1 + valueSize(element), 0);
  return 3 + Object.entries(value).reduce((sum, [name, entry]) => sum + 1 + utf8Length(name) + valueSize(entry as Value), 0);
}
export const itemSize = (item: Item) => Object.entries(item).reduce((sum, [name, value]) => sum + utf8Length(name) + valueSize(value as Value), 0);

export function checkItem(item: Item): Item {
  checkKey(item);
  const copy = copyValue(item, 'item') as Record<string, Value>;
  for (const [name, value] of Object.entries(copy)) { checkName(name); checkReserved(name, value); }
  if (itemSize(copy as Item) > MAX_ITEM_BYTES) invalid('Item size has exceeded the maximum allowed size (400 KB)');
  return copy as Item;
}

export function checkChanges(changes: Changes): Changes {
  const set = copyValue(changes.set ?? {}, 'set') as Record<string, Value>;
  const remove = [...(changes.remove ?? [])];
  const add = { ...changes.add };
  const names = [...Object.keys(set), ...remove, ...Object.keys(add)];
  if (!names.length) invalid('An update needs at least one change');
  if (names.length > MAX_UPDATE_ATTRIBUTES) invalid(`An update changes at most ${MAX_UPDATE_ATTRIBUTES} attributes`);
  if (Object.keys(add).length > MAX_ADD_ATTRIBUTES) invalid(`An update adds to at most ${MAX_ADD_ATTRIBUTES} attributes`);
  if (new Set(names).size !== names.length) invalid('An attribute may appear once per update');
  for (const name of names) { checkName(name); if (name === 'pk' || name === 'sk') invalid('Key attributes cannot be updated'); }
  for (const [name, value] of Object.entries(set)) checkReserved(name, value);
  for (const [name, value] of Object.entries(add)) if (!Number.isSafeInteger(value) || INDEX_KEYS.has(name)) invalid(`add.${name} must be a safe integer on a number attribute`);
  return { set, remove, add };
}

export function checkCondition(condition: Condition, depth = 0): Condition {
  if (depth > 8) invalid('Conditions nest at most 8 levels');
  switch (condition?.op) {
    case 'exists': case 'not_exists': checkName(condition.attr); return condition;
    case 'eq': case 'ne': checkName(condition.attr); if (!['string', 'number', 'boolean'].includes(typeof condition.value)) invalid('eq/ne compare a string, number or boolean'); break;
    case 'lt': case 'le': case 'gt': case 'ge': checkName(condition.attr); if (!['string', 'number'].includes(typeof condition.value)) invalid('Ordering compares a string or number'); break;
    case 'begins_with': checkName(condition.attr); if (typeof condition.value !== 'string') invalid('begins_with takes a string'); break;
    case 'and': case 'or':
      if (!Array.isArray(condition.all) || !condition.all.length) invalid(`${condition.op} needs at least one condition`);
      // An indexed walk: a hole reads as undefined and is refused, as DynamoDB would refuse the expression.
      for (let index = 0; index < condition.all.length; index++) checkCondition(condition.all[index]!, depth + 1);
      break;
    case 'not': checkCondition(condition.condition, depth + 1); break;
    default: return invalid('Unknown condition');
  }
  if (depth === 0 && conditionAttributes(condition).length > MAX_CONDITION_TERMS) invalid(`A condition has at most ${MAX_CONDITION_TERMS} terms`);
  if ('value' in condition && typeof condition.value === 'string') wellFormed(condition.value, 'A condition value');
  if ('value' in condition && typeof condition.value === 'number' && !Number.isSafeInteger(condition.value)) invalid('Numbers must be safe integers');
  return condition;
}

export function conditionAttributes(condition: Condition): string[] {
  switch (condition.op) {
    case 'and': case 'or': return condition.all.flatMap(conditionAttributes);
    case 'not': return conditionAttributes(condition.condition);
    default: return [condition.attr];
  }
}

export function opKey(op: WriteOp): Key {
  if ('put' in op) return op.put;
  if ('update' in op) return op.update;
  if ('delete' in op) return op.delete;
  return op.check;
}

/**
 * `add` keeps a number a safe integer, on every back end alike: it applies only to a missing or numeric attribute
 * that stays in range, so anything else fails as the operation's condition (DynamoDB would otherwise store a number
 * JavaScript cannot read back, or refuse a non-numeric operand with a different error).
 */
function addGuards(add: Readonly<Record<string, number>>): Condition[] {
  return Object.entries(add).map(([attr, amount]) => ({ op: 'or', all: [{ op: 'not_exists', attr }, amount >= 0
    ? { op: 'le', attr, value: Number.MAX_SAFE_INTEGER - amount }
    : { op: 'ge', attr, value: Number.MIN_SAFE_INTEGER - amount }] }));
}

/**
 * The expressions DynamoDB would receive for the operation, rendered as `DynamoKV` renders them: each within 4 KB and
 * 300 operators, so both back ends refuse the same requests.
 */
function checkExpressions<T extends WriteOp>(op: T): T {
  const expressions = new Expressions();
  const texts = ['update' in op ? expressions.update(op.changes) : '', op.when ? expressions.condition(op.when) : ''];
  if (texts.some(text => text.length > MAX_EXPRESSION_LENGTH)) invalid('Expression size has exceeded the maximum allowed size (4 KB)');
  if (op.when && operatorCount(op.when) > MAX_EXPRESSION_OPERATORS) invalid(`An expression has at most ${MAX_EXPRESSION_OPERATORS} operators`);
  return op;
}

const KINDS = ['put', 'update', 'delete', 'check'] as const;
/** A validated copy of a write operation; one with two kinds (a check and a delete, say) is refused, never half-read. */
export function checkOp(op: WriteOp): WriteOp {
  if (KINDS.filter(kind => kind in op).length !== 1) invalid('An operation has exactly one of put, update, delete and check');
  const condition = op.when === undefined ? undefined : checkCondition(op.when);
  if ('put' in op) return checkExpressions({ put: checkItem(op.put), when: condition });
  if ('update' in op) {
    const changes = checkChanges(op.changes);
    const guards = addGuards(changes.add ?? {});
    // The guards are the port's own terms: the caller's condition alone was held to the term limit above; the
    // composed expression still has to fit DynamoDB's.
    const all = [...(condition ? [condition] : []), ...guards];
    return checkExpressions({ update: checkKey(op.update), changes, when: all.length > 1 ? { op: 'and', all } : all[0] });
  }
  if ('delete' in op) return checkExpressions({ delete: checkKey(op.delete), when: condition });
  if ('check' in op) return condition ? checkExpressions({ check: checkKey(op.check), when: condition }) : invalid('A check needs a condition');
  return invalid('Unknown operation');
}

export function checkTransaction(ops: readonly WriteOp[]): WriteOp[] {
  if (!Array.isArray(ops) || ops.length < 1 || ops.length > MAX_TRANSACTION_ITEMS) invalid(`A transaction has 1-${MAX_TRANSACTION_ITEMS} operations`);
  const checked = ops.map(checkOp);
  const keys = new Set(checked.map(op => JSON.stringify([opKey(op).pk, opKey(op).sk])));
  if (keys.size !== checked.length) invalid('Transaction request cannot include multiple operations on one item');
  const written = (op: WriteOp) => 'put' in op ? itemSize(op.put) : 'update' in op ? itemSize({ pk: op.update.pk, sk: op.update.sk, ...op.changes.set }) : 0;
  if (checked.reduce((sum, op) => sum + written(op), 0) > MAX_TRANSACTION_BYTES) invalid('A transaction writes at most 4 MB');
  return checked;
}

/** True when an index query returns the attribute: the base and index keys, plus the projection (`all`: every one). */
export const projects = (index: IndexDefinition, attribute: string): boolean =>
  index.projection === 'all' || ['pk', 'sk', index.pk, index.sk].includes(attribute) || (index.projection !== 'keys' && index.projection.includes(attribute));

/** True when a sort-key value satisfies the condition (UTF-8 byte order). */
export function inSortRange(value: string, condition: SortKeyCondition | undefined): boolean {
  if (!condition) return true;
  const [op, bound] = Object.entries(condition)[0]! as [string, string | readonly [string, string]];
  if (op === 'prefix') return value.startsWith(bound as string);
  if (op === 'between') return compareUtf8(value, bound[0]!) >= 0 && compareUtf8(value, bound[1]!) <= 0;
  const order = compareUtf8(value, bound as string);
  return ({ eq: order === 0, lt: order < 0, le: order <= 0, gt: order > 0, ge: order >= 0 } as Record<string, boolean>)[op]!;
}

export function checkQuery(query: Query, indexes: Readonly<Record<IndexName, IndexDefinition>>): Query {
  if (typeof query?.pk !== 'string' || !query.pk || utf8Length(query.pk) > MAX_PARTITION_KEY_BYTES) invalid('A query needs a partition value of 1-2048 bytes');
  const index = query.index === undefined ? undefined : indexes[query.index] ?? invalid(`Unknown index ${query.index}`);
  if (index && query.consistent) invalid('Consistent reads are not supported on global secondary indexes');
  const limit = query.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) invalid('limit is 1-1000');
  if (query.order !== undefined && query.order !== 'asc' && query.order !== 'desc') invalid('order is asc or desc');
  const sk = query.sk === undefined ? undefined : Object.entries(query.sk);
  if (sk && (sk.length !== 1 || !['prefix', 'between', 'eq', 'lt', 'le', 'gt', 'ge'].includes(sk[0]![0]))) invalid('Invalid sort key condition');
  const bounds = sk ? [sk[0]![1]].flat() as unknown[] : [];
  if (bounds.some(bound => typeof bound !== 'string' || !bound || utf8Length(bound) > MAX_SORT_KEY_BYTES)) invalid('Sort key bounds are strings of 1-1024 bytes');
  for (const text of [query.pk, ...bounds as string[]]) wellFormed(text, 'A query key');
  if (sk?.[0]![0] === 'between' && (bounds.length !== 2 || compareUtf8(bounds[0] as string, bounds[1] as string) > 0)) invalid('between needs [lower, upper] with lower <= upper');
  if (query.filter) {
    checkCondition(query.filter);
    // Room is left for the expiry filter the back end adds (4 operators, under 64 characters).
    if (new Expressions().condition(query.filter).length > MAX_EXPRESSION_LENGTH - 64 || operatorCount(query.filter) > MAX_EXPRESSION_OPERATORS - 4) invalid('The filter exceeds DynamoDB\'s expression limits');
    const attributes = conditionAttributes(query.filter);
    if (index && attributes.some(name => !projects(index, name))) invalid(`Index ${query.index} does not project every filter attribute`);
    const keyNames = index ? [index.pk, index.sk] : ['pk', 'sk'];
    if (attributes.some(name => keyNames.includes(name))) invalid('Filter Expression can only contain non-primary key attributes');
  }
  if (query.after !== undefined) {
    const names = ['pk', 'sk', ...(index ? [index.pk, index.sk] : [])];
    if (typeof query.after !== 'object' || Object.keys(query.after).sort().join() !== [...names].sort().join() || names.some(name => typeof query.after![name] !== 'string' || !query.after![name])) invalid('Invalid start key');
    for (const name of names) if (utf8Length(query.after[name]!) > (name === 'pk' || name === index?.pk ? MAX_PARTITION_KEY_BYTES : MAX_SORT_KEY_BYTES)) invalid('Invalid start key');
    if (query.after[index?.pk ?? 'pk'] !== query.pk) invalid('The start key belongs to another partition');
    if (!inSortRange(query.after[index?.sk ?? 'sk']!, query.sk)) invalid('The provided starting key does not match the range key predicate');
  }
  return { ...query, limit, order: query.order ?? 'asc', consistent: index ? false : query.consistent ?? true };
}

export function checkScan(scan: Scan): Scan & { limit: number } {
  if (!scan || typeof scan !== 'object' || !scan.filter) invalid('A scan needs a filter');
  // The same filter rules as a base-table query, with a partition value that never matches a key condition.
  checkQuery({ pk: 'SCAN', filter: scan.filter }, LEDGER_INDEXES);
  const limit = scan.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) invalid('limit is 1-1000');
  if (scan.after !== undefined) {
    const { after } = scan;
    if (!after || typeof after !== 'object' || Object.keys(after).sort().join() !== 'pk,sk') invalid('Invalid start key');
    checkKey(after as unknown as Key);
  }
  return { ...scan, limit };
}

export const nowSeconds = (clock: () => number) => Math.floor(clock() / 1000);
/** True when the item's `ttl` has passed: get and query hide it, though it may still exist. */
export const isExpired = (item: Item, now: number) => typeof item[TTL_ATTRIBUTE] === 'number' && (item[TTL_ATTRIBUTE] as number) <= now;

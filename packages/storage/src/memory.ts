import {
  checkItem, checkKey, checkOp, checkQuery, checkScan, checkTransaction, compareUtf8, ConditionFailedError, InvalidRequestError, inSortRange, isExpired,
  itemSize, LEDGER_INDEXES, MAX_ITEM_BYTES, nowSeconds, opKey, projects, TTL_ATTRIBUTE,
  type Changes, type Condition, type IndexDefinition, type IndexName, type Item, type Key, type KeyValueStore, type Page, type Query, type Scan, type StartKey, type Value, type WriteOp,
} from './port.js';

export interface MemoryKVOptions {
  /** Milliseconds since the epoch; decides which items have expired (default `Date.now`). */
  clock?: () => number;
  indexes?: Readonly<Record<IndexName, IndexDefinition>>;
}

const id = (key: Key) => JSON.stringify([key.pk, key.sk]);
const sameScalar = (a: unknown, b: unknown) => typeof a === typeof b && a === b;

/** Evaluates a condition against an item (`undefined`: absent) with DynamoDB's semantics (see port.ts). */
/** An item's own attribute: never one inherited from `Object.prototype` (`constructor`, `toString`, …). */
const attribute = (item: Item | undefined, name: string) => item && Object.hasOwn(item, name) ? item[name] : undefined;

export function holds(condition: Condition, item: Item | undefined): boolean {
  switch (condition.op) {
    case 'exists': return attribute(item, condition.attr) !== undefined;
    case 'not_exists': return attribute(item, condition.attr) === undefined;
    case 'eq': return sameScalar(attribute(item, condition.attr), condition.value);
    case 'ne': return !sameScalar(attribute(item, condition.attr), condition.value);
    case 'begins_with': { const value = attribute(item, condition.attr); return typeof value === 'string' && value.startsWith(condition.value); }
    case 'and': return condition.all.every(inner => holds(inner, item));
    case 'or': return condition.all.some(inner => holds(inner, item));
    case 'not': return !holds(condition.condition, item);
    default: {
      const value = attribute(item, condition.attr);
      if (typeof value !== typeof condition.value) return false;
      const order = typeof value === 'string' ? compareUtf8(value, condition.value as string) : (value as number) - (condition.value as number);
      return { lt: order < 0, le: order <= 0, gt: order > 0, ge: order >= 0 }[condition.op];
    }
  }
}

function applyChanges(current: Item | undefined, key: Key, changes: Changes): Item {
  const next: Record<string, Value | undefined> = current ? structuredClone(current) : { pk: key.pk, sk: key.sk };
  for (const [name, value] of Object.entries(changes.set ?? {})) next[name] = structuredClone(value);
  for (const name of changes.remove ?? []) delete next[name];
  for (const [name, amount] of Object.entries(changes.add ?? {})) {
    const previous = (Object.hasOwn(next, name) ? next[name] : undefined) ?? 0;
    if (typeof previous !== 'number' || !Number.isSafeInteger(previous + amount)) throw new InvalidRequestError(`add.${name}: an operand in the update expression has an incorrect data type`);
    next[name] = previous + amount;
  }
  if (itemSize(next as Item) > MAX_ITEM_BYTES) throw new InvalidRequestError('Item size has exceeded the maximum allowed size (400 KB)');
  return next as Item;
}

/**
 * The in-memory implementation: tests, local development and the in-browser demo. It never deletes expired items
 * on its own (DynamoDB may take days); `sweepExpired` does what the TTL process eventually does.
 */
export class MemoryKV implements KeyValueStore {
  private readonly items = new Map<string, Item>();
  private readonly clock: () => number;
  private readonly indexes: Readonly<Record<IndexName, IndexDefinition>>;

  constructor(options: MemoryKVOptions = {}) {
    this.clock = options.clock ?? Date.now;
    this.indexes = options.indexes ?? LEDGER_INDEXES;
  }

  /** Every stored item, expired ones included, ordered by key: for tests and exports. */
  snapshot(): Item[] {
    return [...this.items.values()].sort((a, b) => compareUtf8(a.pk, b.pk) || compareUtf8(a.sk, b.sk)).map(item => structuredClone(item));
  }

  sweepExpired(): number {
    const now = nowSeconds(this.clock);
    let removed = 0;
    for (const [key, item] of this.items) if (isExpired(item, now)) { this.items.delete(key); removed++; }
    return removed;
  }

  async get(key: Key): Promise<Item | undefined> {
    const item = this.items.get(id(checkKey(key)));
    return item && !isExpired(item, nowSeconds(this.clock)) ? structuredClone(item) : undefined;
  }

  async put(item: Item, condition?: Condition): Promise<void> { this.write([checkOp({ put: item, when: condition })]); }
  async update(key: Key, changes: Changes, condition?: Condition): Promise<Item> {
    this.write([checkOp({ update: key, changes, when: condition })]);
    return structuredClone(this.items.get(id(key))!);
  }
  async delete(key: Key, condition?: Condition): Promise<void> { this.write([checkOp({ delete: key, when: condition })]); }
  async transact(ops: readonly WriteOp[]): Promise<void> { this.write(checkTransaction(ops)); }

  /** Checks every condition, computes every result, then applies them: nothing is written unless everything can be. */
  private write(ops: WriteOp[]) {
    const failed = ops.flatMap((op, index) => op.when && !holds(op.when, this.items.get(id(opKey(op)))) ? [index] : []);
    if (failed.length) throw new ConditionFailedError(failed);
    const results = ops.flatMap((op): Array<[string, Item | undefined]> => {
      const key = opKey(op);
      if ('put' in op) return [[id(key), structuredClone(op.put)]];
      if ('update' in op) return [[id(key), applyChanges(this.items.get(id(key)), key, op.changes)]];
      if ('delete' in op) return [[id(key), undefined]];
      return [];
    });
    for (const [key, item] of results) if (item) this.items.set(key, item); else this.items.delete(key);
  }

  /** Key order: one fixed order, so pages continue after the start key like DynamoDB's. */
  async scan(input: Scan): Promise<Page> {
    const scan = checkScan(input);
    const order = (a: Key, b: Key) => compareUtf8(a.pk, b.pk) || compareUtf8(a.sk, b.sk);
    const evaluated = [...this.items.values()].sort(order).filter(item => !scan.after || order(item, scan.after as unknown as Key) > 0).slice(0, scan.limit);
    const last = evaluated.length === scan.limit ? evaluated[evaluated.length - 1] : undefined;
    const now = nowSeconds(this.clock);
    const items = evaluated.filter(item => !isExpired(item, now) && holds(scan.filter, item)).map(item => structuredClone(item));
    return last ? { items, next: { pk: last.pk, sk: last.sk } } : { items };
  }

  async query(input: Query): Promise<Page> {
    const query = checkQuery(input, this.indexes);
    const index = query.index ? this.indexes[query.index] : undefined;
    const pkName = index?.pk ?? 'pk', skName = index?.sk ?? 'sk';
    const position = (item: StartKey | Item) => [item[skName], ...(index ? [item.pk, item.sk] : [])] as string[];
    const compare = (a: string[], b: string[]) => a.reduce((order, part, i) => order || compareUtf8(part, b[i]!), 0);
    const direction = query.order === 'desc' ? -1 : 1;
    const evaluated = [...this.items.values()]
      .filter(item => item[pkName] === query.pk && typeof item[skName] === 'string' && inSortRange(item[skName] as string, query.sk))
      .sort((a, b) => direction * compare(position(a), position(b)))
      .filter(item => !query.after || direction * compare(position(item), position(query.after)) > 0)
      .slice(0, query.limit);
    const last = evaluated.length === query.limit ? evaluated[evaluated.length - 1] : undefined;
    const next = last && Object.fromEntries(['pk', 'sk', ...(index ? [index.pk, index.sk] : [])].map(name => [name, last[name] as string]));
    const now = nowSeconds(this.clock);
    const items = evaluated
      .map(item => index && index.projection !== 'all' ? Object.fromEntries(Object.entries(item).filter(([name]) => projects(index, name))) as Item : item)
      .filter(item => (index && !projects(index, TTL_ATTRIBUTE)) || !isExpired(item, now))
      .filter(item => !query.filter || holds(query.filter, item))
      .map(item => structuredClone(item));
    return next ? { items, next } : { items };
  }
}

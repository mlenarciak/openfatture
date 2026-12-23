import type { Item } from '@openfatture/storage';
import { STATEMENT_PREFIXES, statementBooksQuery, type StatementPrefix, type Storage, type TenantScope } from '../repo/index.js';
import { canonical } from './canonical.js';
import { damaged } from './collections-balance.js';
import { changed, readRows } from './period-sources.js';

export type StatementBooks = Record<StatementPrefix, Item[]>;

// Keep statement rows out of ordinary closes, including their quotas and concurrency comparisons.
export async function collectStatements(storage: Storage, scope: TenantScope) {
  const first = await readRows(storage, scope, true, STATEMENT_PREFIXES, statementBooksQuery);
  const second = await readRows(storage, scope, false, STATEMENT_PREFIXES, statementBooksQuery);
  if (canonical(first.hashes) !== canonical(second.hashes)) throw changed();
  return first.journal;
}

/** One primary record must have exactly one corresponding lookup. Leftovers include orphaned pointers. */
export function pointers(rows: Item[]) {
  const items = new Map(rows.map(row => [row.sk, row]));
  if (items.size !== rows.length) throw damaged();
  return {
    take(key: { sk: string }) {
      const row = items.get(key.sk);
      if (!row) throw damaged();
      items.delete(key.sk);
      return row;
    },
    finish() { if (items.size) throw damaged(); },
  };
}

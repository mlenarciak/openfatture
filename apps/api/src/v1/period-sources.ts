import type { Item } from '@openfatture/storage';
import { todayInRome } from '@openfatture/domain';
import { BOOK_PREFIXES, booksQuery, type BookPrefix, type Storage, type TenantScope } from '../repo/index.js';
import { canonical } from './canonical.js';
import { ProblemError } from './errors/problem.js';
import { head } from './history-store.js';
import { sha256 } from './invoice-files.js';

export const tooLarge = () => new ProblemError('period_too_large');
export const changed = () => new ProblemError('period_changed');
export type Journal = Record<BookPrefix, Item[]>;
export const limits = { rows: 15_000, readBytes: 32 * 1024 * 1024, reportBytes: 3 * 1024 * 1024 } as const;

export function dates(period: string, now: Date) {
  const today = todayInRome(now);
  if (period > today.slice(0, 7)) throw new ProblemError('period_future');
  const end = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(-2)), 0)).toISOString().slice(0, 10);
  return { period, through: end < today ? end : today, start: period + '-01' };
}
export type Range = ReturnType<typeof dates>;

export async function readRows<T extends string>(storage: Storage, scope: TenantScope, retain: boolean,
  prefixes: readonly T[], query: (scope: TenantScope, prefix: T) => ReturnType<typeof booksQuery>) {
  const codec = await storage.cursors();
  const repo = storage.repository;
  const journal = {} as Record<T, Item[]>;
  const hashes: Record<string, string> = {};
  let rows = 0;
  let bytes = 0;
  async function load(prefix: T) {
    const group: Item[] = journal[prefix] = [];
    let cursor: string | null = null;
    const binding = { list: 'period_source', scope, filters: { prefix } };
    const digests: string[] = [];
    do {
      const page = await repo.list(codec, { query: query(scope, prefix), binding, consistent: true,
        limit: 100, ...(cursor ? { cursor } : {}) });
      for (const raw of page.items) {
        const value = canonical(raw);
        bytes += Buffer.byteLength(value);
        if (++rows > limits.rows || bytes > limits.readBytes) throw tooLarge();
        digests.push(sha256(value));
        if (retain) group.push(raw);
      }
      cursor = page.next_cursor;
    } while (cursor);
    hashes[prefix] = sha256(canonical(digests));
  }
  for (let i = 0; i < prefixes.length; i += 3) await Promise.all(prefixes.slice(i, i + 3).map(load));
  return { journal, hashes };
}

async function read(storage: Storage, scope: TenantScope, retain: boolean) {
  const { journal, hashes } = await readRows(storage, scope, retain, BOOK_PREFIXES, booksQuery);
  const history = await head(storage.repository, scope);
  return { journal, history, digest: sha256(canonical({ hashes, history })) };
}

/**
 * Strongly consistent primary reads, repeated in full. Include the versions of mutable rows,
 * immutable journal entries and the separate import root. No locks on send or receipt workers.
 * This is a repeatable observed report, never a write barrier or a closed fiscal period.
 */
export async function collect(storage: Storage, scope: TenantScope) {
  const first = await read(storage, scope, true);
  const verify = await read(storage, scope, false);
  if (first.digest !== verify.digest) throw changed();
  return { journal: first.journal, history: first.history };
}

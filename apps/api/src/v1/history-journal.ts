/** Read the scoped primary import journal including every superseded version. Consumers
 * must fence the returned head through their transaction. Never silently omit a page. */
import { importedRecordsQuery, keys, type Storage, type TenantScope } from '../repo/index.js';
import { historyEntry, zero, type HistoryEntry } from './history-schema.js';
import { head } from './history-store.js';
import { checksum } from './numbering-report.js';

export async function currentImports(storage: Storage, scope: TenantScope, mismatch: () => Error) {
  const repository = storage.repository;
  const root = await head(repository, scope);
  if (!root.entries) return { root, records: [] as HistoryEntry[] };
  if (root.entries > 15_000) throw mismatch();
  const entries = new Map<number, HistoryEntry>();
  const revisions = new Set<string>();
  const codec = await storage.cursors();
  let bytes = 0;
  let cursor: string | null = null;
  do {
    const page = await repository.list(codec, {
      query: importedRecordsQuery(scope), binding: { list: 'import_history', scope, filters: {} },
      consistent: true, limit: 100, ...(cursor ? { cursor } : {}),
    });
    for (const raw of page.items) {
      bytes += Buffer.byteLength(JSON.stringify(raw));
      if (bytes > 32 * 1024 * 1024 || entries.size >= root.entries) throw mismatch();
      const parsed = historyEntry.safeParse(raw.record);
      if (!parsed.success) throw mismatch();
      const { record_sha256, ...rest } = parsed.data;
      if (rest.company !== scope.company || rest.livemode !== (scope.mode === 'live') || entries.has(rest.sequence) ||
          keys.entity(scope, 'IMP', rest.id).sk !== raw.sk || checksum(rest) !== record_sha256) throw mismatch();
      if (rest.revises) revisions.add(rest.revises);
      entries.set(rest.sequence, parsed.data);
    }
    cursor = page.next_cursor;
  } while (cursor);
  let current = zero;
  const records: HistoryEntry[] = [];
  for (let n = 1; n <= root.entries; n++) {
    const entry = entries.get(n);
    if (!entry || entry.previous_sha256 !== current) throw mismatch();
    current = entry.record_sha256;
    if (!revisions.has(entry.id)) records.push(entry);
  }
  if (current !== root.root_sha256) throw mismatch();
  return { root, records };
}

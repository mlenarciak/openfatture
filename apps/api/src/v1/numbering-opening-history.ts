/** The source manifest is compared locally. Existing historical imports can still contradict its cutover.
 * Read the scoped primary journal and fence its root through the approval transaction. */
import { isCivilDate } from '@openfatture/domain';
import { importedRecordsQuery, keys, type Storage, type TenantScope } from '../repo/index.js';
import { ProblemError } from './errors/problem.js';
import { historyEntry, zero, type HistoryEntry } from './history-schema.js';
import { head } from './history-store.js';
import { checksum } from './numbering-report.js';

const mismatch = () => new ProblemError('numbering_history_conflict');

export async function inspectPrior(storage: Storage, scope: TenantScope, chosen: {
  code: string; year: number; last_date: string; next_invoice_number: number;
}, vat: string) {
  const repository = storage.repository;
  const root = await head(repository, scope);
  if (!root.entries) return root;
  if (root.entries > 15_000) throw mismatch();
  const entries = new Map<number, HistoryEntry>();
  const revisions = new Set<string>();
  const codec = await storage.cursors();
  let bytes = 0;
  let cursor: string | null = null;
  do {
    const page = await repository.list(codec, {
      query: importedRecordsQuery(scope), binding: { list: 'opening_history', scope, filters: {} },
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
  const seen = new Set<string>();
  for (let n = 1; n <= root.entries; n++) {
    const entry = entries.get(n);
    if (!entry || entry.previous_sha256 !== current) throw mismatch();
    current = entry.record_sha256;
    if (revisions.has(entry.id) || entry.direction !== 'outbound') continue;
    if (entry.company_vat_number !== vat || entry.supplier?.vat_number !== vat || entry.supplier.vat_country !== 'IT' ||
        !entry.documents.length || entry.documents.length !== entry.body_count) throw mismatch();
    for (const body of entry.documents) {
      if (!isCivilDate(body.date) || !body.number) throw mismatch();
      if (!body.date.startsWith(chosen.year + '-')) continue;
      const parsed = /^([1-9]\d{0,8})(?:\/([A-Z0-9][A-Z0-9_-]{0,9}))?$/.exec(body.number);
      if (!parsed || parsed[2] === 'FV') throw mismatch();
      if ((parsed[2] ?? 'FV') !== chosen.code) continue;
      if (seen.has(body.number) || body.date > chosen.last_date || Number(parsed[1]) >= chosen.next_invoice_number) throw mismatch();
      seen.add(body.number);
    }
  }
  if (current !== root.root_sha256) throw mismatch();
  return root;
}

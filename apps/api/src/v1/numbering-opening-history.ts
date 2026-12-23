/** The source manifest is compared locally. Existing historical imports can still contradict its cutover.
 * Read the scoped primary journal and fence its root through the approval transaction. */
import { isCivilDate } from '@openfatture/domain';
import type { Storage, TenantScope } from '../repo/index.js';
import { ProblemError } from './errors/problem.js';
import { currentImports } from './history-journal.js';

const mismatch = () => new ProblemError('numbering_history_conflict');

export async function inspectPrior(storage: Storage, scope: TenantScope, chosen: {
  code: string; year: number; last_date: string; next_invoice_number: number;
}, vat: string) {
  const { root, records } = await currentImports(storage, scope, mismatch);
  const seen = new Set<string>();
  for (const entry of records) {
    if (entry.direction !== 'outbound') continue;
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
  return root;
}

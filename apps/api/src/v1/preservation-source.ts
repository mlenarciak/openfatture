import { when } from '@openfatture/storage';
import { civilDateSchema, todayInRome } from '@openfatture/domain';
import { documentOf, keys, type TenantScope, type UnitOfWork } from '../repo/index.js';
import { asInvoice, confirmed, notFound } from './collections-balance.js';
import { ProblemError } from './errors/problem.js';
import { readImport } from './history-store.js';
import { checksum } from './numbering-report.js';
import type { Basis } from './preservation-schema.js';
import { source, type PurchasePorts } from './purchases-files.js';

export const changed = () => new ProblemError('preservation_changed');
export type Original = { basis: Basis; guard: (unit: UnitOfWork) => void };

/** A document-level link is to the exact original. The preservation journal never labels an
 * SdI delivery, portal observation or our own working archive as proof from a preservation service. */
export async function original(ports: PurchasePorts, scope: TenantScope, id: string): Promise<Original> {
  const repo = ports.storage.repository;
  if (id.startsWith('rin_')) {
    const file = await source(ports, scope, id);
    const basis: Basis = { source: id, date_basis: 'received', source_date: todayInRome(new Date(file.received_at)),
      direction: 'received', original_sha256: file.sha256 };
    return { basis, guard: unit => unit.check(keys.entity(scope, 'RIN', id), when.eq('sha256', file.sha256), 'original') };
  }
  if (id.startsWith('imp_')) {
    const row = await readImport(repo, scope, id);
    const file = row.files[0];
    const date = civilDateSchema.safeParse(row.documents[0]?.date);
    if (!row.valid || row.documents.length !== 1 || !date.success || row.findings.length ||
        !file || file.kind !== 'original' || row.sdi_id === null) throw changed();
    const key = keys.historyClaim(scope, 'source', checksum([row.direction, file.sha256]));
    if ((await repo.read(scope, key))?.id !== id) throw changed();
    const basis: Basis = { source: id, date_basis: 'imported_document', source_date: date.data,
      direction: row.direction === 'outbound' ? 'issued' : 'received', original_sha256: file.sha256 };
    return { basis, guard: unit => unit.check(key, when.eq('id', id), 'original') };
  }
  const raw = await repo.entity(scope, 'INV', id);
  if (!raw) throw notFound();
  const sale = asInvoice(scope, raw);
  if (!confirmed(sale)) throw changed();
  const latest = (await repo.transmissions(scope, id)).at(-1);
  const a = latest?.attempt;
  if (!latest || !a || a.invoice_id !== sale.id || !a.sdi_id || a.sdi_id !== sale.sdi?.sdi_id ||
      a.state !== sale.status || !a.prepared?.sha256 || a.provider_signs) throw changed();
  const basis: Basis = { source: id, date_basis: 'document', source_date: documentOf(sale).date,
    direction: 'issued', original_sha256: a.prepared.sha256 };
  return { basis, guard: unit => {
    unit.check(keys.entity(scope, 'INV', id), when.eq('version', sale.version), 'original');
    unit.check(keys.transmission(scope, id, a.number), when.eq('version', latest.version), 'attempt');
  } };
}

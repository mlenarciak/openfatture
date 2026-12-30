import { when } from '@openfatture/storage';
import { civilDateSchema, todayInRome } from '@openfatture/domain';
import { documentOf, keys, type TenantScope, type UnitOfWork } from '../repo/index.js';
import { MAX_EVIDENCE_BYTES } from '../artifacts.js';
import { archivePair } from './attempt-archive.js';
import { asInvoice, confirmed, notFound } from './collections-balance.js';
import { ProblemError } from './errors/problem.js';
import { readImport } from './history-store.js';
import { checksum, issuerDigest } from './numbering-report.js';
import { handoffSchemas, type Basis, type HandoffFile } from './preservation-schema.js';
import { source, type PurchasePorts } from './purchases-files.js';

export const changed = () => new ProblemError('preservation_changed');
/** Keep transfer metadata out of the immutable evidence and existing item tokens. */
export type Original = {
  basis: Basis; guard: (unit: UnitOfWork) => void;
  forTransfer: (issuer: string, fingerprint: string) => HandoffFile | null;
};

function downloadable(file: HandoffFile) {
  return handoffSchemas().handoffFile.safeParse(file).data ?? null;
}

/** A document-level link is to the exact original. The preservation journal never labels an
 * SdI delivery, portal observation or our own working archive as proof from a preservation service. */
export async function original(ports: PurchasePorts, scope: TenantScope, id: string): Promise<Original> {
  const repo = ports.storage.repository;
  if (id.startsWith('rin_')) {
    const file = await source(ports, scope, id);
    const basis: Basis = { source: id, date_basis: 'received', source_date: todayInRome(new Date(file.received_at)),
      direction: 'received', original_sha256: file.sha256 };
    return {
      basis, guard: unit => unit.check(keys.entity(scope, 'RIN', id), when.eq('sha256', file.sha256), 'original'),
      forTransfer: () => {
        if (!file.metadata || file.simulation === 'wrong_hash') return null;
        const link = file.file.bytes > MAX_EVIDENCE_BYTES;
        if (link && !file.livemode) return null;
        return downloadable({ bytes: file.file.bytes, sdi_id: file.sdi_id, file_name: file.file_name,
          download_path: '/v1/received_invoices/' + id + (link ? '/xml' : '/files/original'), response: link ? 'artifact_link' : 'base64' });
      },
    };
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
    const sdi_id = row.sdi_id;
    return {
      basis, guard: unit => unit.check(key, when.eq('id', id), 'original'),
      forTransfer: issuer => file.index === 0 && issuer === issuerDigest(scope.company, scope.mode === 'live', row.company_vat_number)
        ? downloadable({ bytes: file.bytes, sdi_id, file_name: file.file_name,
          download_path: '/v1/invoice_imports/' + id + '/files/0', response: 'base64' }) : null,
    };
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
  return { basis, forTransfer: (_, fingerprint) => {
    // The working XML can differ from the transmitted bytes. Its first live download can also fix a number.
    if (scope.mode !== 'live' || sale.issuer_fingerprint !== fingerprint) return null;
    const invoice = archivePair(a)?.invoice;
    if (invoice?.artifact !== 'fiscal_original' || invoice.sha256 !== basis.original_sha256 || !a.sdi_id) return null;
    return downloadable({ bytes: invoice.bytes, sdi_id: a.sdi_id, file_name: invoice.file_name,
      download_path: '/v1/invoices/' + id + '/transmissions/' + a.number + '/files/invoice', response: 'artifact_link' });
  }, guard: unit => {
    unit.check(keys.entity(scope, 'INV', id), when.eq('version', sale.version), 'original');
    unit.check(keys.transmission(scope, id, a.number), when.eq('version', latest.version), 'attempt');
  } };
}

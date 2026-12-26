import { z } from 'zod';
import { when } from '@openfatture/storage';
import type { Invoice } from '@openfatture/domain';
import { documentOf, INVOICE_ID, keys, stampOf, type InvoiceRecord, type Repository, type TenantScope, type UnitOfWork } from '../repo/index.js';
import { asInvoice, cents, damaged, eur } from './collections-balance.js';
import { changed, remaining } from './historical-credit-evidence.js';
import { linkedNote, noteLimit, row, type LinkedNote, type Row } from './historical-credit-schema.js';
import { importId } from './history-schema.js';
import { digest } from './invoice-files.js';
import { checksum } from './numbering-report.js';

const link = z.strictObject({
  id: z.string().regex(INVOICE_ID), source: importId, review_sha256: digest,
  phase: z.enum(['draft', 'reserved', 'voided']), rows: z.array(row).min(1).max(4),
});
const pool = z.strictObject({
  sha256: digest, version: z.int().positive(), notes: z.array(link).max(noteLimit),
});
type Ledger = z.output<typeof pool>;
export type Phase = z.output<typeof link>['phase'];

export function summaryRows(document: Invoice): Row[] {
  const values = document.vat_summary.map(v => ({
    rate: v.rate, taxable: v.taxable_amount, tax: v.vat_amount, total: eur(cents(v.taxable_amount) + cents(v.vat_amount)),
  }));
  const checked = z.array(row).min(1).max(4).safeParse(values);
  if (!checked.success || new Set(values.map(v => v.rate)).size !== values.length ||
      values.some(v => cents(v.taxable) <= 0n || cents(v.tax) < 0n) ||
      values.reduce((n, v) => n + cents(v.total), 0n) !== cents(document.totals.document_total)) throw changed();
  return checked.data;
}

async function read(repo: Repository, scope: TenantScope, hash: string): Promise<Ledger> {
  const raw = await repo.read(scope, keys.historicalCreditPool(scope, hash));
  if (!raw) return { version: 0, sha256: hash, notes: [] };
  const shape = pool.safeParse(raw.record);
  if (!shape.success || shape.data.sha256 !== hash || shape.data.version !== raw.version ||
      new Set(shape.data.notes.map(v => v.id)).size !== shape.data.notes.length || checksum(shape.data) !== raw.checksum) throw damaged();
  return shape.data;
}
function asLink(note: InvoiceRecord) {
  const origin = note.origin_import;
  if (!origin || note.origin_invoice || documentOf(note).type !== 'credit_note') throw damaged();
  const phase: Phase = note.status === 'draft' ? 'draft' : note.status === 'voided' ? 'voided' : 'reserved';
  return { id: note.id, source: origin.id, review_sha256: origin.review_sha256, phase, rows: summaryRows(documentOf(note)) };
}
const costs = (data: Ledger) => data.notes.filter(item => item.phase === 'reserved').map(item => item.rows);

/** The per-original pool is separate from native receivables. A historical credit has no
 * matching OpenFatture receivable. Its fiscal reservation follows the bytes, not a revision. */
export async function inspectPool(repo: Repository, scope: TenantScope, hash: string, rows: Row[]) {
  const data = await read(repo, scope, hash);
  const notes: LinkedNote[] = [];
  for (let i = 0; i < data.notes.length; i += 8) {
    const current = await Promise.all(data.notes.slice(i, i + 8).map(async item => {
      const raw = await repo.entity(scope, 'INV', item.id);
      if (!raw) throw changed();
      const record = asInvoice(scope, raw);
      if (record.origin_import?.sha256 !== hash || checksum(asLink(record)) !== checksum(item)) throw changed();
      return linkedNote.parse({
        ...item, reserved: item.phase === 'reserved', number: record.numbering?.number ?? null, status: record.status,
        date: documentOf(record).date, version: record.version,
      });
    }));
    notes.push(...current);
  }
  return { version: data.version, notes, available: remaining(rows, costs(data)) };
}

export function fencePool(unit: UnitOfWork, scope: TenantScope, hash: string, version: number) {
  unit.check(keys.historicalCreditPool(scope, hash), version ? when.eq('version', version) : when.itemAbsent, 'version');
}

/** One compare-and-set with the invoice, number and durable retry checkpoint. A rejection
 * holds its reservation until an explicit, permitted reopen. Deletion is for unnumbered drafts. */
export async function transition(repo: Repository, unit: UnitOfWork, scope: TenantScope,
  before: InvoiceRecord | undefined, after: InvoiceRecord | undefined, cap?: Row[], verifyOnly = false) {
  const hash = (after ?? before)?.origin_import?.sha256;
  if (!hash) return;
  const prior = await read(repo, scope, hash);
  const item = prior.notes.find(n => n.id === (after ?? before)!.id);
  if (before && (!item || checksum(item) !== checksum(asLink(before)) || before.origin_import?.sha256 !== hash)) throw changed();
  if (!before && (item || prior.notes.length >= noteLimit)) throw changed();
  const next = prior.notes.filter(row => row !== item);
  if (after) {
    const moved = asLink(after);
    const reserved = next.filter(r => r.phase === 'reserved').map(r => r.rows);
    if (cap && !remaining(cap, [...reserved, moved.rows])) throw changed();
    if (!cap && moved.phase === 'reserved') throw damaged();
    next.push(moved);
  }
  if (verifyOnly) {
    if (!before || after !== before || item?.phase !== 'reserved' || !cap) throw damaged();
    fencePool(unit, scope, hash, prior.version);
    return;
  }
  const record = pool.parse({ sha256: hash, version: prior.version + 1, notes: next });
  unit.put({ ...keys.historicalCreditPool(scope, hash), tenant: stampOf(scope), record, version: record.version,
    checksum: checksum(record) }, { when: prior.version ? when.eq('version', prior.version) : when.itemAbsent, label: 'version' });
}

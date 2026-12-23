import { isCivilDate, todayInRome } from '@openfatture/domain';
import { booksQuery, type TenantScope } from '../repo/index.js';
import type { CompanyAccess } from './auth.js';
import { asInvoice, cents, damaged, eur } from './collections-balance.js';
import { ProblemError } from './errors/problem.js';
import { limit, proof, type Block, type Proof, type Row } from './historical-credit-schema.js';
import type { HistoryEntry } from './history-schema.js';
import { readEvidence } from './history-store.js';
import { inspectSource, schemaSelection } from './invoice-files.js';
import type { PurchasePorts } from './purchases-files.js';
import { callWorker } from './worker.js';

export const changed = () => new ProblemError('historical_credit_changed');
const normalize = (value: string | null) => value?.trim().normalize('NFC');
const outbound = (e: HistoryEntry) => e.direction === 'outbound';
const domestic = (e: HistoryEntry) => e.supplier?.country === 'IT' && e.supplier.vat_country === 'IT' &&
  e.supplier.vat_number === e.company_vat_number && e.buyer?.country === 'IT' && e.buyer.vat_country === 'IT' &&
  !!e.buyer.name && !!e.buyer.vat_number && /^\d{11}$/.test(e.buyer.vat_number);
type Inspection = {
  blocked_by: Block | null; related_import: string | null;
  original: Proof | null; prior_credits: Proof[]; available_after_imports: Row[];
};
export const blocked = (blocked_by: Block, related_import: string | null = null): Inspection =>
  ({ blocked_by, related_import, original: null, prior_credits: [], available_after_imports: [] });

/** A matching filename alone says nothing about the notice. Require a single intact XML,
 * matching register summary and one completed attempt whose separate receipt names those exact bytes. */
async function crossCheck(ports: PurchasePorts, ctx: CompanyAccess, e: HistoryEntry, kind: 'TD01' | 'TD04'): Promise<Proof | null> {
  const [original] = e.files;
  const notices = e.files.filter(file => file.kind === 'notice');
  const notice = notices[0];
  const attempt = e.attempts[0];
  const doc = e.documents[0];
  if (!outbound(e) || !domestic(e) || !e.valid || e.format !== 'FPR12' || !e.sdi_id ||
      e.findings.some(code => kind !== 'TD04' || code !== 'credit_requires_reconciliation') ||
      e.documents.length !== 1 || e.body_count !== 1 || e.expected.length !== 1 || !doc ||
      doc.document_type !== kind || !doc.number || doc.duplicate_of || doc.currency !== 'EUR' || !isCivilDate(doc.date) ||
      doc.date < '2000-01-01' || doc.date > todayInRome(ports.now()) ||
      !original || original.kind !== 'original' || original.index !== 0 || !notice || notices.length !== 1 ||
      notice.bytes > 262144 || !attempt || e.attempts.length !== 1 || notice.attempt !== attempt.reference ||
      attempt.sdi_id !== e.sdi_id || attempt.file_sha256 !== original.sha256 ||
      (attempt.status !== 'delivered' && attempt.status !== 'not_delivered')) return null;
  const [xml, receipt] = await Promise.all([original, notice].map(file => readEvidence(ctx.scope, ports.artifacts, file)));
  const selection = schemaSelection(undefined, ctx.mode === 'test' ? 'sandbox' : ctx.company.live_adapter ?? 'manual',
    'FPR12', ports.now, 'en');
  const [parsed, result] = await Promise.all([
    inspectSource(ports.worker, { xml_base64: xml! }, selection),
    callWorker(ports.worker, { op: 'inspect_receipt', xml_base64: receipt! }),
  ]);
  if (!result.ok || result.op !== 'inspect_receipt') throw damaged();
  const r = result.receipt;
  const file = parsed.inspection;
  const body = file?.bodies[0];
  const stem = original.file_name.slice(0, -4);
  if (!r || (ctx.mode === 'live' && r.simulated_or_empty) || r.file_name !== original.file_name || r.sdi_id !== e.sdi_id || r.sha256 !== original.sha256 ||
      r.type !== (attempt.status === 'delivered' ? 'RC' : 'MC') || !notice.file_name.startsWith(stem + '_' + r.type + '_') ||
      !/^\d{3}\.xml$/.test(notice.file_name.slice(stem.length + 4)) ||
      !parsed.valid || !file || file.body_count !== 1 || file.signed || file.truncated || file.issuer_role ||
      file.tax_regime !== 'RF01' || file.format !== 'FPR12' || (ctx.mode === 'live' && file.test_marker) ||
      file.supplier.vat_number !== e.company_vat_number || file.buyer.vat_number !== e.buyer?.vat_number ||
      !body?.ordinary_vat || body.number !== doc.number || body.date !== doc.date || body.document_type !== kind ||
      !body.document_total || body.document_total !== body.summary_total || body.document_total !== doc.document_total) return null;
  const rows = body.tax_rows.map(x => ({ rate: x.rate, taxable: x.taxable, tax: x.tax,
    total: eur(cents(x.taxable!) + cents(x.tax!)) })).sort((a, b) => Number(a.rate) - Number(b.rate));
  return proof.parse({ source: e.id, number: doc.number, date: doc.date, sdi_id: e.sdi_id,
    original_sha256: original.sha256, receipt_sha256: notice.sha256, receipt_type: r.type, rows });
}

/** The import claim fences future numbering. Check the primary ledger for pre-existing allocations
 * with the same fiscal identity, including custom series formats and reopened documents. */
async function alreadyNumbered(ports: PurchasePorts, scope: TenantScope, entries: HistoryEntry[]) {
  const { storage } = ports;
  const refs = new Map(entries.map(e => [e.documents[0]!.date!.slice(0, 4) + ':' + normalize(e.documents[0]!.number), e.id]));
  const codec = await storage.cursors();
  let bytes = 0;
  let count = 0;
  let cursor: string | null = null;
  do {
    const page = await storage.repository.list(codec, {
      query: booksQuery(scope, 'INV'), consistent: true, limit: 100, ...(cursor ? { cursor } : {}),
      binding: { list: 'credit_sources', scope, filters: {} },
    });
    for (const raw of page.items) {
      bytes += Buffer.byteLength(JSON.stringify(raw));
      if (++count > 15000 || bytes > 32 * 1024 * 1024) throw changed();
      const seq = asInvoice(scope, raw).numbering;
      const duplicate = seq && refs.get(seq.year + ':' + normalize(seq.number));
      if (duplicate) return duplicate;
    }
    cursor = page.next_cursor;
  } while (cursor);
}

export function remaining(original: readonly Row[], credits: readonly Row[][]): Row[] | null {
  const capped = original.map(row => ({ ...row }));
  for (const row of credits.flat()) {
    const dest = capped.find(v => v.rate === row.rate);
    if (!dest || cents(row.taxable) < 0n || cents(row.tax) < 0n || cents(row.total) !== cents(row.taxable) + cents(row.tax)) return null;
    for (const field of ['taxable', 'tax', 'total'] as const) {
      const left = cents(dest[field]) - cents(row[field]);
      if (left < 0n) return null;
      dest[field] = eur(left);
    }
  }
  return capped;
}

export async function reconcile(ports: PurchasePorts, ctx: CompanyAccess, e: HistoryEntry, current: HistoryEntry[]): Promise<Inspection> {
  const sale = e.documents[0];
  if (!current.some(row => row.id === e.id)) return blocked('superseded');
  if (!outbound(e) || !domestic(e) || e.body_count !== 1 || sale?.document_type !== 'TD01' ||
      !sale.date || !sale.number || sale.referenced_invoices.length) return blocked('unsupported_sale');
  const original = await crossCheck(ports, ctx, e, 'TD01');
  if (!original) return blocked('original_evidence');
  const prior: HistoryEntry[] = [];
  for (const item of current) {
    if (!outbound(item) || item.id === e.id) continue;
    if (item.company_vat_number !== e.company_vat_number || !item.documents.length ||
        item.documents.length !== item.body_count || item.findings.includes('inspection_limit')) return blocked('ambiguous_history', item.id);
    for (const doc of item.documents) {
      if (!doc.document_type || !doc.number || !isCivilDate(doc.date) ||
          (normalize(doc.number) === normalize(sale.number) && doc.date.slice(0, 4) === sale.date.slice(0, 4))) return blocked('ambiguous_history', item.id);
      if (doc.document_type !== 'TD04' && doc.document_type !== 'TD08') continue;
      const links = doc.referenced_invoices;
      const sameBuyer = item.buyer?.vat_number === e.buyer!.vat_number && item.buyer?.vat_country === e.buyer!.vat_country;
      const targets = links.some(ref => normalize(ref.number) === normalize(sale.number) && (!ref.date || ref.date === sale.date));
      if (!targets) {
        if (links.some(ref => normalize(ref.number) === normalize(sale.number) && ref.date?.slice(0, 4) === sale.date!.slice(0, 4)) ||
            ((!item.buyer?.vat_number || sameBuyer) && (!links.length || links.some(ref => !ref.number || !isCivilDate(ref.date))))) {
          return blocked('ambiguous_history', item.id);
        }
        continue;
      }
      if (!sameBuyer || item.body_count !== 1 || doc.document_type !== 'TD04' || links.length !== 1 ||
          links[0]!.date !== sale.date || doc.date < sale.date) return blocked('ambiguous_history', item.id);
      prior.push(item);
    }
  }
  if (prior.length > limit) return blocked('too_many_credits');
  const duplicate = await alreadyNumbered(ports, ctx.scope, [e, ...prior]);
  if (duplicate) return blocked('native_sale', duplicate);
  const prior_credits: Proof[] = [];
  for (const entry of prior) {
    const verified = await crossCheck(ports, ctx, entry, 'TD04');
    if (!verified) return blocked('prior_evidence', entry.id);
    prior_credits.push(verified);
  }
  const available = remaining(original.rows, prior_credits.map(c => c.rows));
  const blocked_by = !available ? 'excess_credit' : !available.some(v => cents(v.taxable) > 0n) ? 'fully_credited' : null;
  return { blocked_by, related_import: null, original, prior_credits, available_after_imports: available ?? [] };
}

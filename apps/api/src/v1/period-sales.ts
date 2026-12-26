import { creditBalanceKey, documentOf, keys, transmissionOf, type InvoiceRecord, type TenantScope } from '../repo/index.js';
import { asInvoice, cents, confirmed, damaged, isCredit } from './collections-balance.js';
import { credits } from './invoice-notes.js';
import type { Entry, Exception, Leg } from './period-schema.js';
import type { Journal, Range } from './period-sources.js';

function document(row: InvoiceRecord, applied: boolean): Entry {
  const doc = documentOf(row);
  const party = doc.customer_details;
  if (!row.numbering || (row.status !== 'delivered' && row.status !== 'not_delivered') ||
      cents(doc.totals.taxable) + cents(doc.totals.vat) !== cents(doc.totals.document_total) ||
      cents(doc.totals.document_total) - cents(doc.totals.withholding) !== cents(doc.totals.amount_payable) ||
      doc.vat_summary.reduce((n, v) => n + cents(v.taxable_amount), 0n) !== cents(doc.totals.taxable) ||
      doc.vat_summary.reduce((n, v) => n + cents(v.vat_amount), 0n) !== cents(doc.totals.vat)) throw damaged();
  return {
    id: row.id, side: 'receivable', version: row.version, kind: doc.type, document_type: doc.document_type,
    tax_regime: doc.tax_regime, counterparty: 'name' in party ? party.name : [party.first_name, party.last_name].join(' '),
    date: doc.date, number: row.numbering.number, series: row.numbering.series_code,
    ...(row.origin_import ? { origin_import: row.origin_import } : {}),
    origin_invoice: row.origin_invoice ?? null, origin_lines: row.origin_lines ?? null, due_date: doc.payment?.due_date ?? null,
    document_total: doc.totals.document_total, taxable: doc.totals.taxable, tax: doc.totals.vat, withholding: doc.totals.withholding,
    payable: doc.totals.amount_payable, vat_summary: doc.vat_summary.map(v => ({
      rate: v.rate, nature: v.nature ?? null, esigibilita: v.esigibilita ?? null, taxable: v.taxable_amount, tax: v.vat_amount,
    })),
    delivery: row.status, sdi_id: row.sdi?.sdi_id ?? null, sha256: row.artifacts?.canonical?.sha256 ?? null,
    metadata_sha256: null, received_invoice: null, body_index: null, review: null, approved_at: null, applied_to_balance: applied,
  };
}

function problem(row: InvoiceRecord, code: Exception['code']): Exception {
  return { code, id: row.id, version: row.version, date: documentOf(row).date,
    number: row.numbering?.number ?? null, status: row.status, body_index: null };
}

export function salesEntries(scope: TenantScope, { INV, TX, CLINK, CREDIT }: Journal, { through }: Range, issues: Exception[]) {
  const sales = new Map(INV.map(raw => {
    const row = asInvoice(scope, raw);
    return [row.id, row] as const;
  }));
  const counts = new Map<string, number>();
  const attempts: Leg[] = [];
  for (const raw of TX) {
    const { attempt: a, version } = transmissionOf(raw);
    const sale = sales.get(a.invoice_id);
    if (!sale || raw.sk !== keys.transmission(scope, sale.id, a.number).sk ||
        a.number !== (counts.get(sale.id) ?? 0) + 1) throw damaged();
    counts.set(sale.id, a.number);
    if (documentOf(sale).date > through) continue;
    attempts.push({ invoice: sale.id, attempt: a.number, version, state: a.state, file_name: a.file_name ?? null, sdi_id: a.sdi_id ?? null,
      prepared_sha256: a.prepared?.sha256 ?? null, created: a.created_at, updated: a.updated_at,
      notifications: a.notifications.map(n => ({ type: n.type, file_name: n.file_name, sha256: n.xml.sha256 })) });
  }
  // Old credit reservations without a corresponding allocation must remain visible and separate.
  const due = new Map<string, bigint>();
  for (const raw of CREDIT) {
    const row = credits.parse(raw);
    if (!sales.has(row.source) || raw.sk !== creditBalanceKey(scope, row.source).sk || row.amounts.total === undefined) throw damaged();
    due.set(row.source, BigInt(row.amounts.total));
  }
  const linked = new Set<string>();
  const review = new Set<string>();
  for (const raw of CLINK) {
    const row = typeof raw.note === 'string' && sales.get(raw.note);
    if (!row || !isCredit(row) || !row.origin_invoice || row.origin_invoice !== raw.source ||
        !due.has(row.origin_invoice) || raw.sk !== keys.creditLink(scope, row.origin_invoice, row.id).sk ||
        !row.numbering || row.status === 'draft' || row.status === 'voided') throw damaged();
    const doc = documentOf(row);
    due.set(row.origin_invoice, due.get(row.origin_invoice)! - cents(doc.totals.document_total));
    linked.add(row.id);
    if (doc.date <= through && (!confirmed(row) || cents(doc.totals.amount_payable) < 0n)) review.add(row.origin_invoice);
  }
  for (const [id, unmatched] of due) if (unmatched !== 0n) review.add(id);

  const documents: Entry[] = [];
  for (const row of sales.values()) {
    const doc = documentOf(row);
    if (doc.date > through || row.status === 'voided') continue;
    if (row.sdi && (counts.get(row.id) ?? 0) !== row.sdi.attempts) throw damaged();
    if (!confirmed(row)) {
      if (row.status === 'draft' && !row.numbering && !row.sdi) continue;
      const code = row.sdi?.operator_alarm || row.sdi?.uncertain || row.fiscal_issuance === 'contested' || row.status === 'transmission_failed'
        ? 'uncertain' : row.status === 'rejected' ? 'rejected'
          : row.status === 'submitted' || row.status === 'submitting' ? 'awaiting_outcome' : 'awaiting_send';
      issues.push(problem(row, code));
      continue;
    }
    const original = row.origin_invoice && sales.get(row.origin_invoice);
    const applied = doc.type !== 'credit_note' || !!(original && confirmed(original) && linked.has(row.id) &&
      documentOf(original).date <= through && cents(doc.totals.amount_payable) >= 0n);
    if (!applied) issues.push(problem(row, 'unallocated_credit'));
    if (review.has(row.id)) issues.push(problem(row, 'credit_review'));
    if (row.status === 'not_delivered') issues.push(problem(row, 'not_delivered'));
    if (!row.artifacts?.canonical) issues.push(problem(row, 'missing_original'));
    documents.push(document(row, applied));
  }
  return { documents, attempts, review };
}

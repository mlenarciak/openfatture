import { todayInRome } from '@openfatture/domain';
import { keys, type TenantScope } from '../repo/index.js';
import { receivedId } from '../repo/sdi-direct.js';
import { cents, damaged, sourceOf } from './collections-balance.js';
import type { Entry, Exception, Intake } from './period-schema.js';
import type { Journal, Range } from './period-sources.js';
import { classificationJournal } from './purchase-classification.js';
import { purchase, review, storedDelivery, type Purchase } from './purchases-schema.js';

/** Check both directions of the file → review → purchase link, even when the approval came in a later month. */
export function purchaseEntries(scope: TenantScope, { RIN, PREV, PUR, PCAT }: Journal, { through }: Range, issues: Exception[]) {
  const files = new Map<string, Intake>();
  const included = new Set<string>();
  const live = scope.mode === 'live';
  for (const raw of RIN) {
    const row = storedDelivery.parse(raw);
    if (row.livemode !== live || row.file.sha256 !== row.sha256 || live === !!row.simulation ||
        receivedId(row.sdi_id, live ? undefined : scope.company) !== row.id || keys.entity(scope, 'RIN', row.id).sk !== raw.sk) throw damaged();
    files.set(row.id, { id: row.id, sdi_id: row.sdi_id, received_at: row.received_at, sha256: row.sha256,
      metadata_sha256: row.metadata?.sha256 ?? null, document_count: null, reviews: [] });
    if (todayInRome(new Date(row.received_at)) <= through) included.add(row.id);
  }
  const approvals = new Map<string, Intake['reviews'][number]>();
  for (const raw of PREV) {
    const decision = review.parse(raw);
    const file = files.get(decision.received_invoice);
    if (!file || decision.livemode !== live || decision.sha256 !== file.sha256 ||
        keys.purchaseReview(scope, file.id, decision.body_index).sk !== raw.sk) throw damaged();
    if (raw.document_count !== undefined) {
      const n = raw.document_count;
      if (typeof n !== 'number' || !Number.isInteger(n) || n < decision.body_index || n > 999 ||
          (file.document_count !== null && n !== file.document_count)) throw damaged();
      file.document_count = n;
    }
    file.reviews.push(decision);
    if (decision.state === 'approved') {
      if (!decision.purchase || approvals.has(decision.purchase)) throw damaged();
      approvals.set(decision.purchase, decision);
    } else if (decision.purchase) throw damaged();
  }
  const documents: Entry[] = [];
  const approved = new Map<string, Purchase>();
  for (const raw of PUR) {
    const row = purchase.parse(raw);
    const source = sourceOf(scope, raw);
    const file = files.get(row.received_invoice);
    const proof = approvals.get(row.id);
    if (!source || !file || !proof || proof.id !== row.review || proof.received_invoice !== file.id || proof.body_index !== row.body_index ||
        file.sdi_id !== row.sdi_id || file.sha256 !== row.sha256 || file.metadata_sha256 !== row.metadata_sha256 ||
        cents(row.document_total) !== cents(row.taxable) + cents(row.tax) || cents(row.payable) < 0n) throw damaged();
    approvals.delete(row.id);
    approved.set(row.id, row);
    if (row.date > through) continue;
    included.add(file.id);
    documents.push({
      id: row.id, side: 'payable', version: row.version, kind: 'purchase', document_type: row.document_type,
      tax_regime: null, counterparty: source.counterparty, date: row.date, number: row.number, series: null,
      origin_invoice: null, origin_lines: null, due_date: row.due_date, document_total: row.document_total, taxable: row.taxable,
      tax: row.tax, withholding: null, payable: row.payable, vat_summary: null, delivery: 'received', sdi_id: row.sdi_id,
      sha256: row.sha256, metadata_sha256: row.metadata_sha256, received_invoice: row.received_invoice,
      body_index: row.body_index, review: row.review, approved_at: row.created, applied_to_balance: true,
    });
  }
  if (approvals.size) throw damaged();

  const received = [...files.values()].filter(file => included.has(file.id));
  for (const file of received) {
    function mark(code: Exception['code'], index: number | null, status: string, version = 0) {
      issues.push({ code, id: file.id, body_index: index, version, date: todayInRome(new Date(file.received_at)), status, number: null });
    }
    if (!file.metadata_sha256) mark('supplier_evidence', null, 'metadata_missing');
    const current = new Map(file.reviews.map(row => [row.body_index, row]));
    if (file.document_count === null && file.reviews.length) mark('supplier_body_count', null, 'unknown');
    const indices = file.document_count ? Array.from({ length: file.document_count }, (_, i) => i + 1)
      : current.size ? [...current.keys()] : [0];
    for (const index of indices) {
      const record = current.get(index);
      if (record?.state === 'held') mark('supplier_hold', index, record.state, record.version);
      if (!record || record.state === 'pending') mark('supplier_review', index, 'pending', record?.version);
    }
  }
  const categories = classificationJournal(scope, approved, PCAT);
  const classifications = categories.entries.filter(row => approved.get(row.purchase)!.date <= through);
  for (const doc of documents) {
    const current = categories.latest.get(doc.id);
    if (current?.action === 'reopen') issues.push({ code: 'supplier_classification', id: doc.id, version: current.version,
      body_index: doc.body_index, number: doc.number, status: current.reason, date: doc.date });
  }
  return { documents, received, ...(classifications.length && { classifications }) };
}

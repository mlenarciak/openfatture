/**
 * Offline CC archive comparison. No network, draft creation, signing, dispatch or database access.
 * The production entry uses the same pinned local receipt verifier as the historical sale review.
 */
import { civilDateSchema, isSyntheticPartitaIva, SYNTHETIC_CF_SURNAME, todayInRome } from '@openfatture/domain';
import { childAt, childrenOf, located, localName, parseXml, textAt, validateXsd } from '@openfatture/fatturapa';
import { isSandboxReceipt } from '@openfatture/providers';
import { z } from 'zod';
import { hasLateProcessingInstruction } from '../../apps/api/src/sdi/soap.js';
import {
  batchSchema, caseSchema, check, checked, deliveryRecord, Hold,
  type Blocker, type CommissionBatch, type CommissionCase, type CommissionReview,
} from './commission-model.js';
import { inspectCommission } from './commission-xml.js';
import { verifyArchivedReceipt } from './legacy-signature.js';

export type { CommissionBatch, CommissionCase, CommissionDelivery, CommissionReview } from './commission-model.js';
export { encodeCommissionDelivery } from './commission-model.js';
export type ReceiptVerifier = (bytes: Uint8Array, observedAt: string) => boolean | Promise<boolean>;
const remaining = Object.freeze(['custody_and_coverage', 'counterparty_authority', 'tax_and_stamp_treatment',
  'number_continuity', 'payment_destination', 'future_routing'] as const);
const restrictions = {
  can_issue: false, can_send: false, can_import: false, remaining_reviews: remaining,
} as const;
export type CommissionReport = Readonly<typeof restrictions & (
  | { status: 'hold'; blocker: Blocker; case_index?: number }
  | { status: 'requires_review' | 'fixture_only'; matched: number; delivered: number; unavailable: number }
)>;

function validateReview(batch: CommissionBatch, entry: CommissionReview, used: Set<string>, fixture: boolean) {
  const { customer, scope } = batch;
  const { supplier, document, role_evidence: role, channel } = entry;
  check(JSON.stringify(scope) === JSON.stringify(entry.scope) && scope.customer_vat === customer.vat
    && entry.supplier_vat === supplier.vat && Number(document.date.slice(0, 4)) === scope.year, 'scope');
  check(customer.vat !== supplier.vat && customer.tax_code !== supplier.vat && supplier.tax_code !== customer.vat
    && !(customer.tax_code && customer.tax_code === supplier.tax_code), 'roles');
  const ids = [customer.vat, supplier.vat, channel.transmitter];
  if (fixture) check(ids.every(isSyntheticPartitaIva), 'test_material');
  else check(![...ids, customer.tax_code, supplier.tax_code].some(id =>
    id && (isSyntheticPartitaIva(id) || id.startsWith(SYNTHETIC_CF_SURNAME))), 'test_material');
  check(role.customer_vat === customer.vat && role.supplier_vat === supplier.vat
    && role.valid_from <= document.date && document.date <= role.valid_through
    && ![entry.provider, entry.invoice, entry.receipt].some(file => file.sha256 === role.sha256), 'role_evidence');
  check(document.series !== 'PP' && /^\d+\/[A-Z0-9_-]+$/.test(document.number)
    && document.number.split('/')[1] === document.series && !/^0+\//.test(document.number), 'document');
  check(!batch.occupied_numbers.includes(document.number), 'occupied_number');
  // One customer and year per batch. A change of supplier never frees a number already used by this customer.
  const claims = {
    record: entry.source_record, number: document.number, sdi: entry.sdi_id,
    name: entry.invoice.file_name.toUpperCase(), xml: entry.invoice.sha256, receipt: entry.receipt.sha256,
  };
  for (const [kind, value] of Object.entries(claims)) {
    const key = kind + ':' + value;
    check(!used.has(key), 'duplicate');
    used.add(key);
  }
}

function time(value: unknown) {
  const parsed = z.iso.datetime({ offset: true }).safeParse(value);
  check(parsed.success, 'receipt_time');
  return Date.parse(parsed.data);
}

async function inspectReceipt(receipt: Buffer, review: CommissionReview, receivedAt: string, reviewedAt: string) {
  const { type, file_name } = review.receipt;
  const prefix = review.invoice.file_name.slice(0, -4) + '_' + type + '_';
  check(file_name.startsWith(prefix) && /^\d{3}\.xml$/.test(file_name.slice(prefix.length)), 'delivery');
  check(!isSandboxReceipt(receipt), 'test_material');
  check(!hasLateProcessingInstruction(receipt) && (await validateXsd(receipt, 'receipts-b2b-1.0')).valid, 'receipt');
  const root = await parseXml(receipt);
  const doc = located(root);
  check(root.attributes?.versione === '1.0' && !root.attributes?.FlussoSemplificato && !childAt(doc, 'RiferimentoArchivio')
    && localName(root.name) === (type === 'RC' ? 'RicevutaConsegna' : 'RicevutaImpossibilitaRecapito'), 'receipt');
  const sdi = textAt(doc, 'IdentificativoSdI') ?? '';
  check(/^\+?0*[1-9]\d{0,11}$/.test(sdi) && sdi.replace(/^\+?0*/, '') === review.sdi_id
    && textAt(doc, 'NomeFile') === review.invoice.file_name && textAt(doc, 'Hash')?.toLowerCase() === review.invoice.sha256, 'delivery');
  const received = time(textAt(doc, 'DataOraRicezione'));
  const observed = time(review.receipt_observed_at);
  check(received === time(receivedAt) && received <= observed && observed <= time(reviewedAt), 'receipt_time');
  if (type === 'RC') {
    // The historical delivery destination may differ from the requested address. Verify each independently.
    check(textAt(doc, 'Destinatario', 'Codice') === review.channel.delivered_to, 'channel');
    const delivered = time(textAt(doc, 'DataOraConsegna'));
    check(delivered >= received && delivered <= observed, 'receipt_time');
  } else {
    check(review.channel.delivered_to === null, 'channel');
    const date = civilDateSchema.safeParse(textAt(doc, 'DataMessaADisposizione'));
    check(date.success && todayInRome(new Date(received)) <= date.data && date.data <= todayInRome(new Date(observed)), 'receipt_time');
  }
  const signature = childAt(doc, 'Signature');
  check(childrenOf(doc, 'Signature').length === 1 && textAt(signature, 'SignatureValue')?.trim()
    && textAt(signature, 'KeyInfo', 'X509Data', 'X509Certificate')?.trim(), 'receipt_signer');
}

async function review(
  control: unknown, rows: readonly CommissionCase[], verify: ReceiptVerifier | undefined, fixture: boolean,
): Promise<CommissionReport> {
  let index: number | undefined;
  try {
    const parsed = batchSchema.safeParse(control);
    check(parsed.success && Array.isArray(rows) && rows.length === parsed.data.case_count, 'batch');
    const batch = parsed.data;
    check(batch.prepared_by.toLowerCase() !== batch.reviewed_by.toLowerCase() && Date.parse(batch.reviewed_at) <= Date.now(), 'batch');
    const used = new Set<string>();
    const cases = Array.from(rows, (row, i) => {
      index = i;
      const parsed = caseSchema.safeParse(row?.review);
      check(parsed.success, 'register');
      validateReview(batch, parsed.data, used, fixture);
      return { row, entry: parsed.data };
    });
    let delivered = 0;
    for (const [i, { row, entry }] of cases.entries()) {
      index = i;
      checked(row.role_evidence, entry.role_evidence, 16 * 1024 * 1024);
      const provider = deliveryRecord(row.provider, entry);
      const invoice = checked(row.invoice, entry.invoice);
      const receipt = checked(row.receipt, entry.receipt, 4_000_000);
      await inspectCommission(invoice, batch.customer, entry, provider.sdi_received_at);
      await inspectReceipt(receipt, entry, provider.sdi_received_at, batch.reviewed_at);
      check(verify, 'verifier_unavailable');
      let trusted: boolean;
      try { trusted = await verify(receipt, entry.receipt_observed_at); }
      catch { throw new Hold('verifier_unavailable'); }
      check(trusted === true, 'receipt_signer');
      if (entry.receipt.type === 'RC') delivered++;
    }
    return Object.freeze({ ...restrictions, status: fixture ? 'fixture_only' : 'requires_review',
      matched: cases.length, delivered, unavailable: cases.length - delivered });
  } catch (error) {
    return Object.freeze({ ...restrictions, status: 'hold', blocker: error instanceof Hold ? error.blocker : 'unreadable',
      ...(index !== undefined ? { case_index: index } : {}) });
  }
}

/** An archive manifest or callback cannot supply its own signer verdict. */
export function reviewCommissions(batch: unknown, rows: readonly CommissionCase[]) {
  return review(batch, rows, verifyArchivedReceipt, false);
}

/** Synthetic identifiers only. Even a positive test-double decision cannot produce a real review result. */
export function exerciseCommissionFixtures(batch: unknown, rows: readonly CommissionCase[], verify?: ReceiptVerifier) {
  return review(batch, rows, verify, true);
}

import { decimalToUnits, isCivilDate, isPartitaIva, todayInRome } from '@openfatture/domain';
import type { FileBody, FileInspection } from '@openfatture/fatturapa-worker/contract';
import { MAX_EVIDENCE_BYTES } from '../artifacts.js';
import { keys, type TenantScope } from '../repo/index.js';
import { canonical } from './canonical.js';
import type { Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { inspectSource, schemaSelection, sha256, type SourceAnalysis } from './invoice-files.js';
import { partBytes, source, type PurchasePorts } from './purchases-files.js';
import { detail, purchaseId, review, reviewBody, type PurchaseIssue } from './purchases-schema.js';

export function supplierDocument(scope: TenantScope, file: FileInspection, doc: FileBody) {
  const seller = file.supplier;
  if (!seller.vat_number || !doc.number || !isCivilDate(doc.date)) return null;
  return keys.purchaseClaim(scope, sha256(canonical([seller.vat_country, seller.vat_number, doc.date.slice(0, 4), doc.number.trim().normalize('NFC')])));
}

function bodyIssues(doc: FileBody) {
  const issues = new Set<PurchaseIssue>();
  if (doc.document_type !== 'TD01') issues.add('document_type');
  if (doc.currency !== 'EUR') issues.add('currency');
  if (!doc.number?.trim() || !isCivilDate(doc.date) || !doc.document_total || !doc.taxable || !doc.tax || !doc.summary_total ||
      (doc.due_date && !isCivilDate(doc.due_date))) issues.add('incomplete');
  const payable = doc.payable ?? doc.document_total;
  if (doc.payment_count > 1 || (doc.payment_count === 1 && !doc.payable)) issues.add('payment_schedule');
  if (!doc.document_total || !doc.summary_total || doc.has_discount || doc.has_withholding || payable !== doc.document_total ||
      decimalToUnits(doc.document_total, 'amount') <= 0 ||
      decimalToUnits(doc.summary_total, 'amount') + decimalToUnits(doc.rounding ?? '0.00', 'amount') !== decimalToUnits(doc.document_total, 'amount')) {
    issues.add('amount');
  }
  return { issues, payable };
}

export async function inspectDeliveryForPurchase(ports: PurchasePorts, scope: TenantScope, id: string, locale: Locale) {
  const { repository } = ports.storage;
  const row = await source(ports, scope, id);
  const live = scope.mode === 'live';
  const [profile, binding, original, metadata] = await Promise.all([
    repository.profile(scope), live ? repository.directBinding(scope) : undefined,
    partBytes(ports, scope, row, 'original'), partBytes(ports, scope, row, 'metadata'),
  ]);
  if (!profile) throw new ProblemError('service_unavailable');
  const issues = new Set<PurchaseIssue>();
  if (!original) issues.add('missing_original');
  if (!metadata) issues.add('missing_metadata');
  if (row.simulation === 'wrong_hash') issues.add('metadata_mismatch');
  if (live && (!binding || binding.profile.version !== profile.version)) issues.add('inactive_buyer');
  let inspected: SourceAnalysis | undefined;
  if (original && original.length > MAX_EVIDENCE_BYTES) issues.add('file_too_large');
  else if (original) {
    // Use the receipt date even after a schema change. Production has already tied MT, digest, peer, channel and buyer together.
    const selection = schemaSelection(todayInRome(new Date(row.received_at)), live ? 'sdi-direct' : 'sandbox', 'FPR12', ports.now, locale);
    inspected = await inspectSource(ports.worker, { xml_base64: original.toString('base64') }, selection);
    if (inspected.container) issues.add(inspected.container);
    else if (!inspected.inspection) issues.add('invalid_xml');
    if (!inspected.valid) issues.add('validation_failed');
  }
  const file = inspected?.inspection;
  const vat = profile.profile.identity.vat_number;
  const buyer_matches = file?.buyer.vat_country === 'IT' && file.buyer.vat_number === vat &&
    file.buyer.country === 'IT' && (!live || binding?.vat === vat);
  if (!buyer_matches) issues.add('buyer_mismatch');
  if (file) {
    if (file.format !== 'FPR12' || file.root !== 'FatturaElettronica' || !file.body_count) issues.add('unsupported_format');
    if (file.truncated) issues.add('inspection_limit');
    if (file.signed) issues.add('xml_signature');
    if (file.test_marker && live) issues.add('test_marker');
    if (file.issuer_role) issues.add('issuer_role');
    if (file.supplier.vat_country !== 'IT' || file.supplier.country !== 'IT' ||
       !isPartitaIva(file.supplier.vat_number) || file.supplier.vat_number === vat) issues.add('supplier_unverified');
  }

  const latest = async (index: number) => {
    const current = await repository.read(scope, keys.purchaseReview(scope, id, index));
    if (!current) return null;
    const value = review.parse(current);
    if (value.body_index !== index || value.received_invoice !== id || value.sha256 !== row.sha256 || value.livemode !== live) {
      throw new ProblemError('service_unavailable');
    }
    return value;
  };
  const bodies = file?.bodies ?? [];
  const claims = bodies.map(doc => supplierDocument(scope, file!, doc));
  const fileReview = await latest(0);
  const documents = await Promise.all(bodies.map(async (doc, i) => {
    const claim = claims[i];
    const [decision, prior] = await Promise.all([latest(doc.index), claim ? repository.read(scope, claim) : undefined]);
    const checks = bodyIssues(doc);
    if (!claim || claims.some((key, index) => index !== i && claim.sk === key?.sk)) checks.issues.add('duplicate');
    const duplicate = prior && prior.id !== decision?.purchase ? purchaseId.parse(prior.id) : null;
    if (duplicate) checks.issues.add('duplicate');
    const state = decision?.state ?? 'pending';
    return reviewBody.parse({ ...doc, payable: checks.payable, latest: decision, state, version: decision?.version ?? 0,
      issues: [...checks.issues], possible_duplicate: duplicate,
      eligible: !issues.size && !checks.issues.size && state === 'pending' && (!fileReview || fileReview.state === 'pending'),
    });
  }));
  const data = detail.parse({
    ...row, company: scope.company, source: live ? 'sdicoop' : 'simulation', bytes: row.file.bytes, buyer_matches,
    supplier: file?.supplier ?? null, buyer: file?.buyer ?? null, format: file?.format ?? null, body_count: file?.body_count ?? 0,
    issues: [...issues], issue_codes: inspected?.issue_codes ?? [], file_review: fileReview, documents, sdi_changed: false,
  });
  return { data, profile, binding, claims };
}

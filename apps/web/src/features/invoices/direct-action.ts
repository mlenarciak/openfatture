import { isSyntheticPartitaIva, SYNTHETIC_CF_SURNAME } from '@openfatture/domain/identifiers';
import { isCompany } from '../onboarding/company-model';
import { managedDelivery, sameAssignments } from './delivery-links';
import type { Invoice, Preview, Profile } from './model';

/** The only live documents this editor can present in full. An operation regime must still be enabled. */
export function directDocument(invoice: Invoice, fiscal?: Profile) {
  if (invoice.livemode !== true || invoice.document_channel !== 'sdi' || invoice.delivery.channel === 'pa_office' ||
      (fiscal && !fiscal.livemode) || (invoice.origin_deliveries && !managedDelivery(invoice))) return false;
  if (!fiscal || fiscal.profile.tax_regime === 'RF19') {
    return invoice.tax_regime === 'RF19' && invoice.type === 'invoice' && invoice.document_type === 'TD01' &&
      !invoice.origin_import && !invoice.origin_invoice && !invoice.operation_regime;
  }
  if (!isCompany(fiscal.profile) || !/^[0-9a-f]{64}$/.test(invoice.review_hash)) return false;
  const operation = invoice.operation_regime;
  if (operation ? (invoice.tax_regime !== operation || !fiscal.profile.ordinario?.additional_tax_regimes?.includes(operation))
    : invoice.tax_regime !== 'RF01') return false;
  if (invoice.type === 'invoice') {
    return !invoice.origin_import && !invoice.origin_invoice && !invoice.related_document &&
      (invoice.document_type === 'TD01' || (!operation && (invoice.document_type === 'TD02' || managedDelivery(invoice))));
  }
  if (!invoice.related_document?.number || !invoice.related_document.date || !invoice.related_document.sdi_id ||
      !!invoice.origin_invoice === !!invoice.origin_import) return false;
  if (invoice.type === 'credit_note') return invoice.document_type === 'TD04' && (!invoice.origin_import || !operation);
  return invoice.type === 'debit_note' && invoice.document_type === 'TD05' && !!invoice.origin_invoice;
}

/** Without profile access the API may still grant draft work. Restrict changes to ordinary sales with
 * no prior number or submission. This cannot authorize a numbering, a correction or a transmission. */
export function limitedDraft(invoice: Invoice) {
  return invoice.livemode && invoice.status === 'draft' && invoice.document_channel === 'sdi' &&
    invoice.delivery.channel !== 'pa_office' && invoice.type === 'invoice' && !invoice.number && !invoice.sdi &&
    !invoice.origin_import && !invoice.origin_invoice && !invoice.operation_regime && !invoice.related_document &&
    !invoice.artifacts.canonical && !invoice.exported_at && (!invoice.origin_deliveries || managedDelivery(invoice)) &&
    ((invoice.tax_regime === 'RF19' && invoice.document_type === 'TD01') ||
      (invoice.tax_regime === 'RF01' && (invoice.document_type === 'TD01' || invoice.document_type === 'TD02' || managedDelivery(invoice))));
}

/** Unknown outcomes always go back to the operator. */
export type DirectAction = 'number' | 'send';
export function canConfirm(invoice: Invoice, action: DirectAction, fiscal?: Profile) {
  const vat = invoice.customer_tax_ids.vat;
  if (!directDocument(invoice, fiscal) || !invoice.derivation_fingerprint || invoice.sdi_blocked !== false ||
      !Number.isSafeInteger(invoice.version) || invoice.version < 1 ||
      (!vat?.id && !invoice.customer_tax_ids.tax_code) || !invoice.delivery.recipient_code ||
      invoice.derivation_stale !== false || invoice.fiscal_issuance !== 'not_issued' || invoice.exported_at ||
      invoice.sdi?.operator_alarm || invoice.sdi?.phase || invoice.artifacts.canonical?.downloaded_at ||
      (invoice.sdi && invoice.sdi.adapter !== 'sdi-direct') ||
      ['RC00000', 'MC00000'].includes(invoice.delivery.recipient_code) ||
      (vat?.country === 'IT' && isSyntheticPartitaIva(vat.id)) ||
      invoice.customer_tax_ids.tax_code?.startsWith(SYNTHETIC_CF_SURNAME)) return false;
  if (action === 'number') return invoice.status === 'draft' && !invoice.artifacts.canonical;
  return invoice.status === 'finalized' && !!invoice.number && !!invoice.artifacts.canonical?.sha256 && invoice.artifacts.canonical.bytes > 0;
}

/** Match the preview or frozen invoice to the data just returned by the API. */
export function sameDocument(snapshot: Preview | Invoice, current: Invoice) {
  return snapshot.livemode === true && current.livemode === true && snapshot.date === current.date && sameAssignments(snapshot, current) &&
    snapshot.review_hash === current.review_hash && snapshot.type === current.type && snapshot.document_type === current.document_type &&
    snapshot.tax_regime === current.tax_regime && snapshot.operation_regime === current.operation_regime &&
    snapshot.related_document?.sdi_id === current.related_document?.sdi_id && snapshot.related_document?.number === current.related_document?.number &&
    snapshot.related_document?.date === current.related_document?.date &&
    snapshot.totals.document_total === current.totals.document_total && snapshot.totals.amount_payable === current.totals.amount_payable &&
    snapshot.delivery.channel === current.delivery.channel && snapshot.series === current.series &&
    snapshot.derivation_fingerprint === current.derivation_fingerprint &&
    snapshot.customer_tax_ids.vat?.country === current.customer_tax_ids.vat?.country &&
    snapshot.delivery.pec === current.delivery.pec && snapshot.delivery.recipient_code === current.delivery.recipient_code &&
    snapshot.customer_tax_ids.vat?.id === current.customer_tax_ids.vat?.id &&
    snapshot.customer_tax_ids.tax_code === current.customer_tax_ids.tax_code;
}

/** The confirmation remains bound to the displayed snapshot, including after a focus refetch. */
export function sameDecision(snapshot: Invoice, current: Invoice, action: DirectAction, fiscal?: Profile) {
  return canConfirm(snapshot, action, fiscal) && canConfirm(current, action, fiscal) && sameDocument(snapshot, current) &&
    snapshot.id === current.id && snapshot.version === current.version &&
    snapshot.origin_invoice === current.origin_invoice && snapshot.origin_import?.id === current.origin_import?.id &&
    snapshot.origin_import?.sha256 === current.origin_import?.sha256 &&
    snapshot.origin_import?.review_sha256 === current.origin_import?.review_sha256 &&
    snapshot.revision === current.revision && snapshot.number === current.number &&
    snapshot.artifacts.canonical?.sha256 === current.artifacts.canonical?.sha256;
}

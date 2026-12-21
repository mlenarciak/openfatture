import { isSyntheticPartitaIva, SYNTHETIC_CF_SURNAME } from '@openfatture/domain/identifiers';
import type { Invoice, Preview } from './model';

export function ordinary(invoice: Invoice) {
  return invoice.livemode === true && invoice.tax_regime === 'RF19' && invoice.type === 'invoice' &&
    invoice.document_type === 'TD01' && invoice.document_channel === 'sdi' && invoice.delivery.channel !== 'pa_office';
}

/** Deliberately narrow first live workflow. Unknown outcomes always go back to the operator. */
export type DirectAction = 'number' | 'send';
export function canConfirm(invoice: Invoice, action: DirectAction) {
  const vat = invoice.customer_tax_ids.vat;
  if (!ordinary(invoice) || !invoice.derivation_fingerprint || invoice.sdi_blocked !== false ||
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
  return snapshot.livemode === true && current.livemode === true && snapshot.date === current.date &&
    snapshot.totals.document_total === current.totals.document_total && snapshot.totals.amount_payable === current.totals.amount_payable &&
    snapshot.delivery.channel === current.delivery.channel && snapshot.series === current.series &&
    snapshot.derivation_fingerprint === current.derivation_fingerprint &&
    snapshot.customer_tax_ids.vat?.country === current.customer_tax_ids.vat?.country &&
    snapshot.delivery.pec === current.delivery.pec && snapshot.delivery.recipient_code === current.delivery.recipient_code &&
    snapshot.customer_tax_ids.vat?.id === current.customer_tax_ids.vat?.id &&
    snapshot.customer_tax_ids.tax_code === current.customer_tax_ids.tax_code;
}

/** The confirmation remains bound to the displayed snapshot, including after a focus refetch. */
export function sameDecision(snapshot: Invoice, current: Invoice, action: DirectAction) {
  return canConfirm(snapshot, action) && canConfirm(current, action) && sameDocument(snapshot, current) &&
    snapshot.id === current.id && snapshot.version === current.version &&
    snapshot.revision === current.revision && snapshot.number === current.number &&
    snapshot.artifacts.canonical?.sha256 === current.artifacts.canonical?.sha256;
}

import { addDays, daysBetween, isCivilDate, todayInRome } from '@openfatture/domain/civil-date';
import { LocalizedError } from '@/i18n';
import type { Invoice } from './model';

/** The UI only offers setup for a standard domestic invoice. The server independently
 * requires current issuer identity, customer, receipt and eligibility on every write. */
export function repeatable(doc: Invoice, live: boolean) {
  if (!isCivilDate(doc.date)) return false;
  const due = doc.payment?.due_date;
  if (due != null && (!isCivilDate(due) || due < doc.date || daysBetween(doc.date, due) > 366)) return false;
  return doc.livemode === live && !!doc.number && doc.fiscal_issuance === 'issued' &&
    ['delivered', 'not_delivered'].includes(doc.status) && !!doc.sdi && !doc.sdi.operator_alarm &&
    !doc.origin_recurrence && !doc.origin_invoice && !doc.origin_import && !doc.origin_deliveries &&
    doc.type === 'invoice' && doc.document_type === 'TD01' && !doc.operation_regime &&
    (doc.tax_regime === 'RF19' || doc.tax_regime === 'RF01') && typeof doc.customer === 'string' &&
    ['it_business', 'it_entity', 'it_individual'].includes(doc.customer_details.type) &&
    !doc.sdi_blocked && doc.document_channel === 'sdi' && doc.delivery.channel !== 'pa_office' &&
    !doc.references && !doc.related_document && !doc.altri_dati_gestionali?.length &&
    doc.lines.every(line => !line.period) && /^\d+\.\d{2}$/.test(doc.totals.document_total) && /[1-9]/.test(doc.totals.document_total);
}

export function earliest(doc: Invoice, day = todayInRome()) {
  if (!isCivilDate(doc.date)) throw new LocalizedError('plan.recheck');
  return doc.date >= day ? addDays(doc.date, 1) : day;
}

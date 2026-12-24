import { canonical } from '@/lib/checksum';
import type { Invoice, Preview } from './model';

type Ddt = { number: string; date: string; lines: number[] };
export const validBilling = (value: string) => /^dbi_[0-9A-HJKMNP-TV-Z]{26}$/.test(value);
export const validNumber = (value: string) => /^OF-DDT-\d{4}-\d{6}$/.test(value);
export const validHash = (value: string) => /^[a-f0-9]{64}$/.test(value);

/** Only references already visible on the invoice. Do not fetch a warehouse record to show these. */
export function deliveryRefs(raw: unknown): Ddt[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 20 || !raw.every((x: Partial<Ddt> | null) =>
    x && typeof x.number === 'string' && x.number.length > 0 && x.number.length <= 20 &&
    typeof x.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.date) && Number.isFinite(Date.parse(x.date)) &&
    new Date(x.date).toISOString().slice(0, 10) === x.date && Array.isArray(x.lines) && x.lines.length && x.lines.length <= 200 &&
    x.lines.every(n => Number.isSafeInteger(n) && n > 0 && n <= 200))) return [];
  return raw as Ddt[];
}

/** Native goods drafts have a saved domestic buyer and a complete, ordered assignment by dispatch.
 * A generic TD24 (e.g. services), or a delivery reference on its own, cannot unlock production. */
export function managedDelivery(invoice: Invoice) {
  const origin = invoice.origin_deliveries;
  if (!origin || !validBilling(origin.id) || !validHash(origin.review_sha256) || !validHash(origin.draft_review_hash) ||
      invoice.document_type !== 'TD24' || !invoice.customer || typeof invoice.customer !== 'string' ||
      invoice.customer_details?.type !== 'it_business' || invoice.customer_tax_ids.vat?.country !== 'IT' ||
      invoice.date_source !== 'input' || !invoice.lines?.length || invoice.lines.length > 200 ||
      invoice.lines.some(line => line.derived) || invoice.origin_quote) return false;
  const refs = deliveryRefs(invoice.references?.delivery_notes);
  let index = 0;
  return !!refs.length && new Set(refs.map(r => r.number)).size === refs.length &&
    refs.every(r => validNumber(r.number) && r.number.slice(7, 11) === r.date.slice(0, 4) &&
      invoice.date.slice(0, 7) === r.date.slice(0, 7) && r.lines.length <= 50 && r.lines.every(n => n === ++index)) &&
    refs.map(r => r.date).sort().at(-1) === invoice.date && index === invoice.lines.length;
}

export function sameAssignments(snapshot: Preview | Invoice, current: Invoice) {
  return canonical(snapshot.references?.delivery_notes) === canonical(current.references?.delivery_notes) &&
    (!('id' in snapshot) || canonical(snapshot.origin_deliveries) === canonical(current.origin_deliveries));
}

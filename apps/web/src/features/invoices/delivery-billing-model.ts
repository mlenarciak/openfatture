import { decimalToUnits, DECIMAL_SCALE, unitsToDecimal } from '@openfatture/domain/money';
import type { components } from '@/api/v1-schema';
import { LocalizedError, type Locale } from '@/i18n';
import { checksum, canonical } from '@/lib/checksum';
import { canBill, reviewed, units, validHash, validNote, validNumber, validReference, type Note } from './delivery-model';
import type { Invoice } from './model';
import { managedDelivery, validBilling } from './delivery-links';
export { validBilling } from './delivery-links';
import { fromValue, type Amount } from './money';

export type Plan = components['schemas']['DeliveryBillingPreviewRequest'];
export type Preview = components['schemas']['DeliveryBillingPreview'];
export type Reservation = components['schemas']['DeliveryBilling'];
export type History = components['schemas']['DeliveryBillingList'];
export type Picked = { note: Note; lines: { include: boolean; amount: Amount }[] };
type Scope = { company: string; live: boolean };
type Facts = Omit<Preview, 'object' | 'review_sha256' | 'document'>;
export const invalid = () => new LocalizedError('deferred.invalid');

export const compatible = (a: Note, b: Note) => canBill(a) && canBill(b) && a.company === b.company && a.livemode === b.livemode &&
  a.details.customer === b.details.customer && a.details.date.slice(0, 7) === b.details.date.slice(0, 7) &&
  a.buyer.vat_number === b.buyer.vat_number && a.buyer.tax_code === b.buyer.tax_code &&
  a.issuer.identity.vat_number === b.issuer.identity.vat_number && a.issuer.identity.tax_code === b.issuer.identity.tax_code;

export const pick = (note: Note, locale: Locale): Picked => ({ note, lines: note.quantities.map(({ remaining }) =>
  ({ include: units(remaining) > 0n, amount: fromValue(remaining, locale, 'quantity') })) });
const cent = 10n ** BigInt(DECIMAL_SCALE.quantity + DECIMAL_SCALE.unit_price - DECIMAL_SCALE.amount);

/** A partial allocation must be worth whole cents. The remainder must still round to at least one cent. */
export function quantityError(picked: Picked, index: number) {
  const { amount, include } = picked.lines[index]!;
  if (!include) return;
  const available = units(picked.note.quantities[index]!.remaining);
  if (!amount.value || units(amount.value) <= 0n || units(amount.value) > available) return 'deferred.badQuantity' as const;
  const chosen = units(amount.value);
  const price = decimalToUnits(picked.note.details.lines[index]!.unit_price, 'unit_price');
  if (chosen < available && (chosen * price % cent !== 0n || (available - chosen) * price * 2n < cent)) return 'deferred.split' as const;
}

export function remaining(picked: Picked, index: number) {
  const { amount, include } = picked.lines[index]!;
  const left = picked.note.quantities[index]!.remaining;
  if (!include) return left;
  if (quantityError(picked, index)) return;
  return unitsToDecimal(units(left) - units(amount.value!), 'quantity');
}

export function selection(rows: Picked[], reference: string): Plan | undefined {
  const first = rows[0]?.note;
  if (!first || !validReference(reference) || rows.length > 20 || new Set(rows.map(r => r.note.id)).size !== rows.length) return;
  const notes: Plan['notes'] = [];
  let total = 0;
  for (const row of rows) {
    if (!compatible(first, row.note) || row.lines.length !== row.note.quantities.length || row.lines.some((_, i) => quantityError(row, i))) return;
    const lines = row.lines.flatMap(({ include, amount }, i) => include ? [{ line: i + 1, quantity: amount.value! }] : []);
    total += lines.length;
    if (!lines.length || total > 200) return;
    notes.push({ id: row.note.id, ...reviewed(row.note), lines });
  }
  return { reference, notes };
}

async function verify(facts: Facts, hash: string, ctx: Scope) {
  if (facts.company !== ctx.company || facts.livemode !== ctx.live || !validReference(facts.reference) ||
      !validHash(facts.draft_review_hash) || await checksum(facts) !== hash || !facts.notes.length ||
      facts.notes.length > 20 || new Set(facts.notes.map(n => n.id)).size !== facts.notes.length ||
      facts.date !== facts.notes.map(n => n.date).sort().at(-1)) throw invalid();
  let ix = 0;
  for (const note of facts.notes) {
    if (!validNote(note.id) || !validNumber(note.number) || !validHash(note.terms_sha256) ||
        !validHash(note.dispatch_sha256) || !validHash(note.state_sha256) || note.date.slice(0, 7) !== facts.date.slice(0, 7) ||
        !note.lines.length || note.lines.length > 50) throw invalid();
    let last = 0;
    for (const item of note.lines) {
      if (!Number.isInteger(item.line) || item.line <= last || item.line > 50 || item.invoice_line !== ++ix ||
          ix > 200 || units(item.quantity) <= 0n || units(item.remaining_after) < 0n) throw invalid();
      last = item.line;
    }
  }
}

export function references(notes: Facts['notes']) {
  return notes.map(note => ({ number: note.number, date: note.date, lines: note.lines.map(item => item.invoice_line) }));
}

/** Bind every quantity rendered for confirmation to the selected source and the actual TD24 preview. */
export async function inspectPreview(value: Preview, plan: Plan, rows: Picked[], ctx: Scope) {
  const { object, document, review_sha256, ...facts } = value;
  await verify(facts, review_sha256, ctx);
  const first = rows[0]?.note;
  const buyer = document.customer_details;
  if (object !== 'delivery_billing_preview' || !first || !compatible(first, first) || rows.length !== facts.notes.length ||
      canonical(selection(rows, plan.reference)) !== canonical(plan) || facts.reference !== plan.reference ||
      facts.customer !== first.details.customer || document.customer !== facts.customer || buyer.type !== 'it_business' ||
      buyer.vat_number !== first.buyer.vat_number || buyer.tax_code !== first.buyer.tax_code ||
      document.review_hash !== facts.draft_review_hash || document.document_type !== 'TD24' || document.date_source !== 'input' ||
      document.date !== facts.date || document.type !== 'invoice' || document.tax_regime !== 'RF01' || document.sdi_blocked ||
      document.totals.document_total !== facts.document_total || canonical(document.references?.delivery_notes) !== canonical(references(facts.notes))) throw invalid();
  let ix = 0;
  for (const [i, source] of facts.notes.entries()) {
    const row = rows[i]!;
    const expected = plan.notes[i]!;
    const note = row.note;
    if (source.id !== note.id || source.version !== note.version || source.state_sha256 !== note.state_sha256 ||
        source.terms_sha256 !== note.terms_sha256 || source.number !== note.number || source.date !== note.details.date ||
        source.dispatch_sha256 !== await checksum(note.dispatch) || source.lines.length !== expected.lines.length) throw invalid();
    for (const [j, item] of source.lines.entries()) {
      const current = item.line - 1;
      const line = note.details.lines[current];
      const sale = document.lines[ix++];
      const selected = expected.lines[j]!;
      if (!line || !sale || item.line !== selected.line || item.quantity !== selected.quantity || sale.quantity !== item.quantity ||
          sale.derived || sale.description !== line.description || sale.unit !== line.unit || sale.item_code !== line.item_code ||
          sale.unit_price !== line.unit_price || sale.vat.rate !== line.vat_rate || remaining(row, current) !== item.remaining_after) throw invalid();
    }
  }
  if (document.lines.length !== ix) throw invalid();
  return value;
}

export async function inspectReservation(row: Reservation, ctx: Scope, source?: Note) {
  const { object, id, invoice, actor, created, status, release, review_sha256, ...facts } = row;
  await verify(facts, review_sha256, ctx);
  const selected = source && facts.notes.find(n => n.id === source.id);
  if (object !== 'delivery_billing' || !validBilling(id) || !/^inv_[0-9A-HJKMNP-TV-Z]{26}$/.test(invoice) ||
      !actor.id || !Number.isFinite(Date.parse(created)) || (status !== 'released' && status !== 'committed') ||
      (status === 'released') !== !!release || (source && (!selected || selected.number !== source.number ||
        selected.terms_sha256 !== source.terms_sha256 || selected.dispatch_sha256 !== await checksum(source.dispatch) ||
        selected.lines.some(item => item.line > source.details.lines.length) ||
        facts.customer !== source.details.customer || selected.date !== source.details.date))) throw invalid();
  return row;
}

export async function inspectHistory(value: History, scope: Scope, source: Note, cursor?: string) {
  if (value.object !== 'list' || new Set(value.data.map(row => row.id)).size !== value.data.length ||
      value.has_more !== !!value.next_cursor || (cursor && value.next_cursor === cursor)) throw invalid();
  await Promise.all(value.data.map(row => inspectReservation(row, scope, source)));
  return value;
}

/** A warehouse link is actionable only for the reservation that backs this exact invoice. */
export async function inspectLink(row: Reservation, ctx: Scope, document: Invoice) {
  await inspectReservation(row, ctx);
  const origin = document.origin_deliveries;
  if (!origin || !managedDelivery(document) || row.invoice !== document.id || !document.id || row.id !== origin.id ||
      row.review_sha256 !== origin.review_sha256 || row.draft_review_hash !== origin.draft_review_hash ||
      row.document_total !== document.totals.document_total || row.date !== document.date || document.livemode !== ctx.live ||
      row.customer !== document.customer || (document.status === 'voided' ? row.release?.reason !== 'invoice_voided' : row.status !== 'committed') ||
      canonical(document.references?.delivery_notes) !== canonical(references(row.notes)) ||
      row.notes.some(note => note.lines.some(item => document.lines[item.invoice_line - 1]?.quantity !== item.quantity))) throw invalid();
  return row;
}

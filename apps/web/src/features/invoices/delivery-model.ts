import { decimalToUnits } from '@openfatture/domain/money';
import type { components } from '@/api/v1-schema';
import { LocalizedError } from '@/i18n';
import { checksum } from '@/lib/checksum';

export type Note = components['schemas']['DeliveryNote'];
export type Register = components['schemas']['DeliveryNoteList'];
export type Header = Register['data'][number];
export type Place = Note['buyer']['address'];
export type Filters = { month?: string; reference?: string; number?: string; status?: Note['status']; customer?: string; available?: 'true' };
export const states = ['draft', 'issued', 'dispatched', 'cancelled'] as const;
export const validNote = (id: string) => /^ddt_[0-9A-HJKMNP-TV-Z]{26}$/.test(id);
export const validReference = (value: string) => /^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$/.test(value);
export const validNumber = (value: string) => /^OF-DDT-\d{4}-\d{6}$/.test(value);
export const validHash = (value: string) => /^[a-f0-9]{64}$/.test(value);
export const address = (p: Place) => [p.street, p.street_number, p.postal_code, p.city, p.province, p.country].filter(Boolean).join(' ');
export const invalid = () => new LocalizedError('ddt.invalid');
export const units = (quantity: string) => decimalToUnits(quantity, 'quantity');
export const canBill = (row: Note) => row.status === 'dispatched' && row.quantities.some(line => units(line.remaining) > 0n);
export const reviewed = ({ state_sha256, version }: Note) => ({ state_sha256, version });
type Context = { company: string; live: boolean };

function header(value: Pick<Header, 'id' | 'reference' | 'object' | 'company' | 'livemode' | 'state_sha256' | 'status' | 'version' | 'number'>, day: string, ctx: Context) {
  const { number, status } = value;
  if (value.company !== ctx.company || value.livemode !== ctx.live || value.object !== 'delivery_note' ||
      !validNote(value.id) || !validReference(value.reference) || !validHash(value.state_sha256) ||
      !Number.isSafeInteger(value.version) || value.version < 1 || !states.includes(status) ||
      (number === null ? status === 'issued' || status === 'dispatched'
        : status === 'draft' || !validNumber(number) || !number.startsWith('OF-DDT-' + day.slice(0, 4) + '-'))) throw invalid();
}

export function inspectRegister(data: Register, ctx: Context, filters: Filters, cursor?: string) {
  if (data.object !== 'list' || new Set(data.data.map(row => row.id)).size !== data.data.length ||
      data.has_more !== !!data.next_cursor || (cursor && cursor === data.next_cursor)) throw invalid();
  for (const row of data.data) {
    header(row, row.date, ctx);
    if ((filters.status && row.status !== filters.status) || (filters.month && filters.month !== row.date.slice(0, 7)) ||
        (filters.customer && row.customer !== filters.customer) || (filters.number && row.number !== filters.number) ||
        (filters.reference && row.reference !== filters.reference) || (filters.available && !row.available) ||
        (row.available && row.status !== 'dispatched')) throw invalid();
  }
  return data;
}

/** Match both server fingerprints and reconcile exact quantities before showing a decision. The proposed
 * number is independent of the draft revision, so issue must also compare that value on a fresh read. */
export async function inspectNote(data: Note, ctx: Context, expectedId?: string) {
  const { state_sha256, next_number, ...state } = data;
  const { object, id, company, livemode, reference, details, buyer, issuer, profile_version, customer_version,
    terms_sha256, status, issuance, dispatch, cancellation, quantities, number } = state;
  header(data, details.date, ctx);
  const shipment = { object, id, company, livemode, reference, details, buyer, issuer, profile_version, customer_version };
  if ((expectedId && expectedId !== id) || await checksum(state) !== state_sha256 || await checksum(shipment) !== terms_sha256 ||
      (next_number !== null && (status !== 'draft' || !validNumber(next_number) || next_number.slice(7, 11) !== details.date.slice(0, 4))) ||
      !issuer.identity.name.denomination || issuer.tax_regime !== 'RF01' || !buyer.name ||
      !!issuance !== !!number || (status === 'cancelled') !== !!cancellation || (status === 'dispatched') !== !!dispatch ||
      (dispatch && !validHash(dispatch.evidence_sha256)) || (cancellation && (!!number !== !!cancellation.evidence_sha256 ||
        (cancellation.evidence_sha256 && !validHash(cancellation.evidence_sha256)))) ||
      (details.shipping.transport_by === 'carrier') !== !!details.shipping.carrier ||
      !details.lines.length || details.lines.length > 50 || quantities.length !== details.lines.length) throw invalid();
  quantities.forEach(({ line, quantity, remaining, committed }, i) => {
    const total = units(quantity), booked = units(committed), left = units(remaining);
    if (line !== i + 1 || quantity !== details.lines[i]!.quantity || total <= 0n || booked < 0n || left < 0n ||
        booked + left !== total || (status !== 'dispatched' && booked !== 0n)) throw invalid();
  });
  return data;
}

export function changed(row: Note, fresh: Note, issue = false) {
  return row.id !== fresh.id || row.state_sha256 !== fresh.state_sha256 || (issue && row.next_number !== fresh.next_number);
}

export function pdfName(row: Note) {
  return (row.livemode ? '' : 'TEST-') + (row.status === 'cancelled' ? 'ANNULLATO-' : '') +
    (row.number ?? 'DDT-' + row.id.slice(-8)) + '-v' + row.version + '.pdf';
}

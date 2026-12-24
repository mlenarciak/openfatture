import { validatePartitaIva } from '@openfatture/domain/identifiers';
import type { components } from '@/api/v1-schema';
import { ROME_TIME_ZONE, type Locale } from '@/i18n';
import { canonical } from '@/lib/checksum';
import { romeInstant } from '../access/term';
import { type Note, type Place, validReference } from './delivery-model';
import { fromValue, type Amount } from './money';
import { today } from './series-query';

export type Proposal = components['schemas']['DeliveryNoteCreateRequest'];
export type Buyer = Note['buyer'] & { id: string };
export type Goods = Proposal['details']['lines'][number];
export type Row = Omit<Goods, 'vat_rate' | 'quantity' | 'unit_price'> & {
  key: number; vat_rate: Goods['vat_rate'] | ''; quantity: Amount; unit_price: Amount;
};
export type Form = {
  customer?: Buyer; reference: string; date: string; lines: Row[];
  transport_by: 'buyer' | 'seller' | 'carrier'; freight: 'collect' | 'prepaid' | '';
  packages: string; appearance: string; destination: Place; carrier: NonNullable<Note['details']['shipping']['carrier']>;
  weight: Amount; time: string;
};

let count = 0;
export function product(locale: Locale, row?: Goods): Row {
  return {
    key: ++count, description: row?.description ?? '', unit: row?.unit ?? 'PZ', item_code: row?.item_code ?? '',
    quantity: fromValue(row?.quantity ?? '1.00', locale, 'quantity'),
    unit_price: fromValue(row?.unit_price, locale, 'price'), vat_rate: row?.vat_rate ?? '',
  };
}
export const place = (): Place => ({ street: '', city: '', postal_code: '', province: '', country: 'IT' });
function wall(instant: string) {
  return new Intl.DateTimeFormat('it-IT', { timeZone: ROME_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(instant));
}
export function initial(locale: Locale, row?: Note): Form {
  const d = row?.details;
  const s = d?.shipping;
  return {
    customer: row && { ...row.buyer, id: row.details.customer }, reference: row?.reference ?? '',
    date: d?.date ?? today(), lines: d?.lines.map(item => product(locale, item)) ?? [product(locale)],
    transport_by: s?.transport_by ?? 'seller', freight: s?.freight ?? '', packages: String(s?.packages ?? 1),
    appearance: s?.appearance ?? '', destination: s?.destination ?? place(),
    carrier: s?.carrier ?? { name: '', vat_number: '', address: place() },
    weight: fromValue(s?.weight_kg, locale, 'quantity'), time: s?.starts_at ? wall(s.starts_at) : '',
  };
}

export const positive = (amount: Amount) => !!amount.value && !amount.value.startsWith('-') && /[1-9]/.test(amount.value);
export const validPlace = (a: Place) => !!a.street.trim() && !!a.city.trim() && /^\d{5}$/.test(a.postal_code) && /^[A-Z]{2}$/.test(a.province);
const normalized = ({ street, street_number, city, province, postal_code }: Place): Place => ({
  street: street.trim(), ...(street_number?.trim() && { street_number: street_number.trim() }),
  city: city.trim(), province, postal_code, country: 'IT',
});
export function scheduled(form: Pick<Form, 'date' | 'time'>, row?: Note) {
  const previous = row?.details.shipping.starts_at;
  // Do not truncate an API-supplied timestamp with seconds or change its offset during an unrelated edit.
  if (previous && form.date === row?.details.date && form.time === wall(previous)) return previous;
  return form.time ? romeInstant(form.date + 'T' + form.time) : undefined;
}

export function prepare(form: Form, row?: Note, now = Date.now()): Proposal | undefined {
  const { customer, date, lines, packages, appearance, transport_by, carrier, freight, weight, destination } = form;
  const reference = form.reference.trim();
  const starts_at = scheduled(form, row);
  if (!customer || !validReference(reference) || (row && (row.status !== 'draft' || row.reference !== reference)) ||
      !date || date < today() || date > '2999-12-31' || (form.time && (!starts_at || Date.parse(starts_at) <= now)) ||
      !lines.length || lines.length > 50 || !validPlace(destination) || !/^[1-9]\d{0,5}$/.test(packages) ||
      !appearance.trim() || (weight.text && !positive(weight)) || (transport_by === 'carrier' &&
        (!carrier.name.trim() || !validatePartitaIva(carrier.vat_number).valid || !validPlace(carrier.address)))) return;
  const goods: Goods[] = [];
  for (const { description, item_code, unit, quantity, unit_price, vat_rate } of lines) {
    if (!description.trim() || !unit.trim() || (item_code?.trim() && !/^[\x21-\x7E]{1,35}$/.test(item_code.trim())) ||
        !positive(quantity) || !positive(unit_price) || !vat_rate) return;
    goods.push({ description: description.trim(), ...(item_code?.trim() && { item_code: item_code.trim() }),
      quantity: quantity.value!, unit_price: unit_price.value!, unit: unit.trim(), vat_rate });
  }
  return {
    reference, details: { customer: customer.id, date, lines: goods, shipping: {
      cause: 'sale', transport_by, destination: normalized(destination), appearance: appearance.trim(), packages: Number(packages),
      ...(transport_by === 'carrier' && { carrier: {
        name: carrier.name.trim(), vat_number: carrier.vat_number, address: normalized(carrier.address),
      } }),
      ...(starts_at && { starts_at }), ...(freight && { freight }), ...(weight.text && { weight_kg: weight.value! }),
    } },
  };
}

export function sameBuyer(a: Buyer, b: Buyer) {
  return a.id === b.id && a.vat_number === b.vat_number && a.tax_code === b.tax_code && a.name === b.name &&
    canonical(a.address) === canonical(b.address);
}

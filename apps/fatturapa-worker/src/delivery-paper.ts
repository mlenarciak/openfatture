/** The transport printout has its own allowlist. It must not receive the commercial prices,
 * contact channels, evidence, account identifiers or a copy of the invoice. */
import { z } from 'zod';
import {
  civilDateSchema, decimalToUnits, invoiceLineInputSchema, italianAddressSchema, itBusinessSchema, partitaIvaSchema,
  quantitySchema, reaSchema, todayInRome,
} from '@openfatture/domain';

const positive = quantitySchema.refine(v => decimalToUnits(v, 'quantity') > 0n);
const carrier = z.strictObject({
  name: itBusinessSchema.shape.name, vat_number: partitaIvaSchema, address: italianAddressSchema,
});
const party = carrier.extend({ tax_code: itBusinessSchema.shape.tax_code });
const { description, unit, item_code } = invoiceLineInputSchema.shape;

export const deliveryPaper = z.strictObject({
  op: z.literal('delivery_pdf'), mode: z.enum(['test', 'live']), locale: z.enum(['it', 'en']),
  status: z.enum(['draft', 'issued', 'cancelled', 'dispatched']),
  updated: z.iso.datetime(), number: z.string().regex(/^OF-DDT-\d{4}-\d{6}$/).nullable(),
  date: civilDateSchema, reference: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$/),
  revision: z.int().positive(), terms_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  issuer: party.extend({ tax_code: itBusinessSchema.shape.tax_code.unwrap(), rea: reaSchema.optional() }),
  buyer: party,
  shipping: z.strictObject({
    cause: z.literal('sale'), destination: italianAddressSchema, transport_by: z.enum(['seller', 'buyer', 'carrier']),
    carrier: carrier.optional(), starts_at: z.iso.datetime({ offset: true }).optional(),
    freight: z.enum(['collect', 'prepaid']).optional(), packages: z.int().positive().max(999999),
    weight_kg: positive.optional(), appearance: z.string().trim().min(1).max(80).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u),
  }),
  lines: z.array(z.strictObject({ description, item_code, unit: unit.unwrap(), quantity: positive })).min(1).max(50),
}).refine(({ number, date, shipping, status }) =>
  (number ? status !== 'draft' && number.startsWith('OF-DDT-' + date.slice(0, 4) + '-') : status === 'draft' || status === 'cancelled') &&
  (shipping.transport_by === 'carrier') === !!shipping.carrier &&
  (!shipping.starts_at || todayInRome(new Date(shipping.starts_at)) === date));

export type DeliveryPdfRequest = z.output<typeof deliveryPaper>;

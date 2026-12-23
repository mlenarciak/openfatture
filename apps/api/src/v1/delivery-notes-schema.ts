import { z } from 'zod';
import {
  civilDateSchema, createPresetProfile, decimalToUnits, invoiceLineInputSchema, italianAddressSchema,
  itBusinessSchema, partitaIvaSchema, quantitySchema, unitPriceSchema,
} from '@openfatture/domain';
import { COMPANY_ID, CUSTOMER_ID, listQuerySchema } from '../repo/index.js';
import { actorSchema, digestOf, seller, sellerOf } from './commercial.js';
import { digest } from './invoice-files.js';
import { EXAMPLE_INPUT } from './invoice-schemas.js';

export const noteId = z.string().regex(/^ddt_[0-9A-HJKMNP-TV-Z]{26}$/);
const customer = z.string().regex(CUSTOMER_ID);
const reference = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$/).describe('Permanent commercial reference, unique in this company and mode. Never include personal data.');
const number = z.string().regex(/^OF-DDT-\d{4}-\d{6}$/);
const states = z.enum(['draft', 'issued', 'dispatched', 'cancelled']);
const quantity = quantitySchema.refine(v => decimalToUnits(v, 'quantity') > 0n);
const fields = invoiceLineInputSchema.shape;
const goods = {
  description: fields.description, quantity, unit: fields.unit.unwrap(), item_code: fields.item_code,
  unit_price: unitPriceSchema.refine(v => decimalToUnits(v, 'unit_price') > 0n),
  vat_rate: z.enum(['4.00', '5.00', '10.00', '22.00']),
};
const packages = z.int().min(1).max(999999);
const carrier = { name: itBusinessSchema.shape.name, vat_number: partitaIvaSchema };
const transport = {
  cause: z.literal('sale'), transport_by: z.enum(['seller', 'buyer', 'carrier']), packages,
  appearance: z.string().trim().min(1).max(80).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u),
  freight: z.enum(['prepaid', 'collect']).optional(), weight_kg: quantity.optional(),
  starts_at: z.iso.datetime({ offset: true }).optional().describe('Transport starts on the delivery date in Rome, after issue. Include the UTC offset.'),
};
const details = {
  date: civilDateSchema, customer, lines: z.array(z.strictObject(goods)).min(1).max(50),
  shipping: z.strictObject({
    ...transport, destination: italianAddressSchema, carrier: z.strictObject({ ...carrier, address: italianAddressSchema }).optional(),
  }),
};
const address = z.object(italianAddressSchema.shape);
const displayDetails = z.object({
  ...details, lines: z.array(z.object(goods)), shipping: z.object({
    ...transport, destination: address, carrier: z.object({ ...carrier, address }).optional(),
  }),
});
const party = z.object({
  ...carrier, address, tax_code: itBusinessSchema.shape.tax_code,
});
const stamp = { actor: actorSchema, at: z.iso.datetime() };
const facts = { ...stamp, evidence_sha256: digest };
const terms = {
  object: z.literal('delivery_note'), id: noteId, company: z.string().regex(COMPANY_ID), livemode: z.boolean(),
  reference, details: displayDetails, issuer: seller, profile_version: z.int().positive(),
  customer_version: z.int().positive(), buyer: party,
};
const version = z.int().min(1).max(999999998);
const guard = { version, state_sha256: digest };
const confirmation = { ...guard, expected_number: number, reviewed: z.literal(true), before_departure: z.literal(true), dedicated_series_checked: z.literal(true) };
const outcome = {
  ...guard, action: z.enum(['dispatched', 'cancel_unused']), evidence_sha256: digest, evidence_checked: z.literal(true),
};
const record = {
  ...terms, version, status: states, created: z.object(stamp), updated: z.object(stamp),
  terms_sha256: digest, number: number.nullable(), issuance: z.object(stamp).nullable(),
  dispatch: z.object(facts).nullable(), cancellation: z.object({ ...stamp, evidence_sha256: digest.nullable() }).nullable(),
  quantities: z.array(z.object({
    line: z.int().positive(), quantity, remaining: quantitySchema, committed: quantitySchema,
  })).describe('Only a dispatched note can enter billing. Committed includes existing drafts as well as finalized sales.'),
};
export const savedNote = z.object(record);
export type SavedNote = z.infer<typeof savedNote>;
export const summary = z.object({
  object: terms.object, id: noteId, company: terms.company, livemode: terms.livemode, reference,
  ...guard, date: civilDateSchema, customer, customer_name: z.string(), status: states, number: record.number,
  available: z.boolean(), updated: record.updated,
});

const place = { street: 'Via degli Esempi', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI', country: 'IT' };
const sample = { reference: 'ORDER-2026/01', details: {
  date: '2026-12-07', customer: 'cus_01JF9B6Z3V8Q4W2N7R5T0YXKCB',
  lines: [{ description: 'Quaderno A4', quantity: '10.00', unit: 'PZ', unit_price: '1.50', vat_rate: '22.00' }],
  shipping: { cause: 'sale', transport_by: 'seller', packages: 1, appearance: 'Cartone', destination: place },
} };
const actor = { actor: { type: 'user', id: 'warehouse' }, at: '2026-12-07T08:30:00.000Z' };
const fixed = {
  object: 'delivery_note', id: 'ddt_01JF9B6Z3V8Q4W2N7R5T0YXKCB', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false,
  ...sample, issuer: sellerOf(createPresetProfile('srl')), profile_version: 1, customer_version: 1,
  buyer: party.parse(EXAMPLE_INPUT.customer),
};
const example = savedNote.parse({
  ...fixed, version: 1, status: 'draft', created: actor, updated: actor, number: null, terms_sha256: digestOf(fixed),
  issuance: null, dispatch: null, cancellation: null, quantities: [{ line: 1, quantity: '10.00', remaining: '10.00', committed: '0.00' }],
});
const token = { version: 1, state_sha256: digestOf(example) };
const next_number = 'OF-DDT-2026-000001';
const strictDetails = z.strictObject(details);
export const create = z.strictObject({ reference, details: strictDetails })
  .meta({ id: 'DeliveryNoteCreateRequest', examples: [sample] });
export const revise = z.strictObject({ ...guard, details: strictDetails })
  .meta({ id: 'DeliveryNoteRevisionRequest', examples: [{ ...token, details: sample.details }] });
export const cancel = z.strictObject({ ...guard, discard_unissued: z.literal(true) })
  .meta({ id: 'DeliveryNoteCancellationRequest', examples: [{ ...token, discard_unissued: true }] });
const issueExample = { ...token, expected_number: next_number, reviewed: true, before_departure: true, dedicated_series_checked: true };
export const issue = z.strictObject(confirmation).meta({ id: 'DeliveryNoteIssueRequest', examples: [issueExample] });
const issued = { ...example, status: 'issued', version: 2, number: next_number, issuance: actor };
export const dispatch = z.strictObject(outcome).meta({ id: 'DeliveryNoteDispatchRequest', examples: [{
  version: 2, state_sha256: digestOf(issued), action: 'dispatched', evidence_checked: true, evidence_sha256: 'a'.repeat(64),
}] });
export const deliveryNote = savedNote.extend({
  state_sha256: digest.describe('Canonical SHA-256 of all fields except state_sha256 and next_number.'),
  next_number: number.nullable().describe('Current suggestion for a draft. Only issue consumes it.'),
}).meta({ id: 'DeliveryNote', examples: [{ ...example, ...token, next_number }] });
export const deliveryNoteList = z.object({
  object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable(), data: z.array(summary),
}).meta({ id: 'DeliveryNoteList', examples: [{ object: 'list', has_more: false, next_cursor: null, data: [summary.parse({
  ...example, ...token, customer: sample.details.customer, customer_name: fixed.buyer.name, date: sample.details.date, available: false,
})] }] });
export const filter = listQuerySchema.extend({
  status: states.optional(), customer: customer.optional(), reference: reference.optional(), number: number.optional(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(), available: z.enum(['true', 'false']).optional(),
});
export type Create = z.infer<typeof create>;
export type Change = z.infer<typeof revise> | z.infer<typeof issue> | z.infer<typeof cancel> | z.infer<typeof dispatch>;

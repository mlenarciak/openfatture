import { z } from 'zod';
import {
  amountSchema, civilDateSchema, createPresetProfile, decimalToUnits, derive, itBusinessSchema,
  IT_RULE_PACKS, paymentTermsSchema, quantitySchema, seriesSchema, type Invoice,
} from '@openfatture/domain';
import { COMPANY_ID, CUSTOMER_ID, INVOICE_ID } from '../repo/index.js';
import { actorSchema, digestOf } from './commercial.js';
import { noteId } from './delivery-notes-schema.js';
import { digest } from './invoice-files.js';
import { reviewHash } from './invoice-review.js';
import { EXAMPLE_INPUT, invoiceDocumentShape } from './invoice-schemas.js';

export const billingId = z.string().regex(/^dbi_[0-9A-HJKMNP-TV-Z]{26}$/);
const reference = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$/).describe('One unique reference per consolidation. Permanent even after release.');
const source = { id: noteId, version: z.int().positive(), state_sha256: digest };
const selection = { line: z.int().min(1).max(50), quantity: quantitySchema.refine(value => decimalToUnits(value, 'quantity') > 0n) };
const request = {
  reference, series: seriesSchema.optional(), payment: paymentTermsSchema.optional(),
  notes: z.array(z.strictObject({ ...source, lines: z.array(z.strictObject(selection)).min(1).max(50) })).min(1).max(20)
    .describe('Distinct dispatched notes for one buyer and calendar month. Select original lines in ascending order, at most 200 lines in all.'),
};
const allocation = z.object({
  ...source, number: z.string(), date: civilDateSchema, terms_sha256: digest, dispatch_sha256: digest,
  lines: z.array(z.object({ ...selection, invoice_line: z.int().positive(), remaining_after: quantitySchema })),
});
const plan = {
  company: z.string().regex(COMPANY_ID), livemode: z.boolean(), customer: z.string().regex(CUSTOMER_ID),
  reference, notes: z.array(allocation), date: civilDateSchema, document_total: amountSchema,
  profile_version: z.int().positive(), customer_version: z.int().positive(), draft_review_hash: digest,
};
const note = { id: 'ddt_01JF9B6Z3V8Q4W2N7R5T0YXKCB', version: 3, state_sha256: 'a'.repeat(64) };
const selected = { line: 1, quantity: '4.00' };
const sample = { reference: 'DEC-1', notes: [{ ...note, lines: [selected] }] };
const date = '2026-12-07';
const customer = 'cus_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const number = 'OF-DDT-2026-000001';
const invoice = derive({
  document_type: 'TD24', date, customer,
  lines: [{ description: 'Quaderno A4', quantity: selected.quantity, unit: 'PZ', unit_price: '1.50', vat: { rate: '22.00' } }],
  references: { delivery_notes: [{ number, date, lines: [1] }] },
}, { profile: createPresetProfile('srl'), customer: itBusinessSchema.parse(EXAMPLE_INPUT.customer), today: date, rules: IT_RULE_PACKS }).invoice as Invoice;
export const documentView = (document: Invoice, live: boolean) =>
  z.object(invoiceDocumentShape).parse({ ...document, review_hash: reviewHash(document, live) });
const terms = {
  company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false, customer, date, reference: sample.reference,
  profile_version: 1, customer_version: 1, document_total: invoice.totals.document_total, draft_review_hash: reviewHash(invoice, false),
  notes: [{ ...note, number, date, terms_sha256: 'b'.repeat(64), dispatch_sha256: 'c'.repeat(64),
    lines: [{ ...selected, invoice_line: 1, remaining_after: '6.00' }] }],
};
const proof = { review_sha256: digestOf(terms) };
const record = {
  object: z.literal('delivery_billing'), id: billingId, ...plan, review_sha256: digest,
  invoice: z.string().regex(INVOICE_ID), actor: actorSchema, created: z.iso.datetime(),
  status: z.enum(['committed', 'released']).describe('Committed includes unnumbered drafts. Always read the invoice itself for the fiscal state.'),
  release: z.object({ reason: z.enum(['draft_deleted', 'invoice_voided']), at: z.iso.datetime(), actor: actorSchema }).nullable(),
};
const example = { object: 'delivery_billing', id: 'dbi_01JF9B6Z3V8Q4W2N7R5T0YXKCB', ...terms, ...proof,
  invoice: 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCB', actor: { type: 'user', id: 'billing' }, created: '2026-12-07T10:00:00.000Z',
  status: 'committed', release: null };
export const previewInput = z.strictObject(request).meta({ id: 'DeliveryBillingPreviewRequest', examples: [sample] });
export const billingInput = z.strictObject({
  ...request, review_sha256: digest, expected_total: amountSchema, documents_checked: z.literal(true),
}).meta({ id: 'DeliveryBillingRequest', examples: [{ ...sample, ...proof, expected_total: terms.document_total, documents_checked: true }] });
export const preview = z.object({
  object: z.literal('delivery_billing_preview'), ...plan, review_sha256: digest, document: z.object(invoiceDocumentShape),
}).meta({ id: 'DeliveryBillingPreview', examples: [{ object: 'delivery_billing_preview', ...terms, ...proof, document: documentView(invoice, false) }] });
export const billing = z.object(record).meta({ id: 'DeliveryBilling', examples: [example] });
export const page = z.object({
  object: z.literal('list'), data: z.array(billing), has_more: z.boolean(), next_cursor: z.string().nullable(),
}).meta({ id: 'DeliveryBillingList', examples: [{ object: 'list', data: [example], has_more: false, next_cursor: null }] });
export const stored = z.object({ ...record, request_sha256: digest, basis_sha256: digest, version: z.union([z.literal(1), z.literal(2)]) });
export type Source = z.infer<typeof allocation>;
export type PreviewInput = z.infer<typeof previewInput>;
export type BillingInput = z.infer<typeof billingInput>;
export type Stored = z.infer<typeof stored>;

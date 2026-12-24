import { z } from 'zod';
import {
  amountSchema, civilDateSchema, createPresetProfile, foreignDateBases, foreignPurchaseInput,
  integrationTypes, reviewForeignPurchase,
} from '@openfatture/domain';
import { COMPANY_ID, listQuerySchema } from '../repo/index.js';
import { actorSchema, digestOf, seller } from './commercial.js';
import { digest } from './invoice-files.js';

export const sourceId = z.string().regex(/^fpu_[0-9A-HJKMNP-TV-Z]{26}$/);
export const draftId = z.string().regex(/^sinv_[0-9A-HJKMNP-TV-Z]{26}$/);
const company = z.string().regex(COMPANY_ID);
const version = z.int().positive();
const type = z.enum(integrationTypes);
const stamp = z.object({ actor: actorSchema, at: z.iso.datetime() });
const fields = foreignPurchaseInput.shape;
const supplier = z.object({ ...fields.supplier.shape, address: z.object(fields.supplier.shape.address.shape) });
const original = z.object(fields.original.shape);
const lines = z.array(z.object(fields.lines.element.shape)).min(1).max(100);
const output = z.object({ ...fields, supplier, original, lines });
export const buyerSchema = seller.omit({ rea: true });
const vat = z.object({ vat_rate: z.string(), amount: amountSchema, tax: amountSchema, nature: z.literal('N2.2').nullable() });
const totals = {
  supplier_amount: amountSchema, tax: amountSchema, revenue_effect: z.literal('0.00'),
  summaries: z.array(vat).min(1).max(10),
};
const assessment = z.object({
  supplier_area: z.enum(['eu', 'non_eu']), result: z.enum(['outside_reporting', 'review_document']),
  document_type: type.nullable(), document_date: civilDateSchema.nullable(), date_basis: z.enum(foreignDateBases).nullable(),
  reporting_target: civilDateSchema.nullable().describe('Planning date before any postponements. Never a VAT payment date.'),
  ...totals, document_total: amountSchema.nullable(), rules_version: z.string(),
  outside_limit: amountSchema.nullable(), limit_source: z.string().nullable(),
});
const file = z.object({
  test_marker: z.literal(true), number: z.literal('TEST-AF/0'), sha256: digest, bytes: z.int().positive(),
  schemas: z.array(z.string()).min(1),
});
const terms = {
  company, livemode: z.boolean(), profile_version: version, buyer: buyerSchema,
  reviewed_on: civilDateSchema, purchase: output, assessment, example: file.nullable(),
};
export const reviewTerms = z.object(terms);
const result = { ...terms, review_sha256: digest };
const confirmation = {
  review_sha256: digest,
  classification_checked: z.literal(true).describe('Confirmed one EUR operation, a foreign supplier, the tax treatment and the original evidence.'),
  prior_filing_checked: z.literal(true).describe('Checked all other reporting channels and confirmed this operation was not already reported.'),
};
const source = z.object({
  object: z.literal('foreign_purchase'), id: sourceId, ...result,
  self_invoice: draftId.nullable(), recorded: stamp, classification_checked: z.literal(true), prior_filing_checked: z.literal(true),
});
const header = z.object({
  object: z.literal('foreign_purchase'), id: sourceId, company, livemode: z.boolean(), recorded: stamp, self_invoice: draftId.nullable(),
  supplier_name: z.string(), supplier_country: z.string(), original, kind: fields.kind, assessment, review_sha256: digest,
});
export const sourceSummary = (row: Source) => header.parse({ ...row, original: row.purchase.original, kind: row.purchase.kind,
  supplier_name: row.purchase.supplier.name, supplier_country: row.purchase.supplier.address.country });

const entry = z.object({
  object: z.literal('self_invoice'), id: draftId, version, company, livemode: z.boolean(), foreign_purchase: sourceId,
  status: z.literal('draft'), number: z.null(), document_type: type, date: civilDateSchema, currency: z.literal('EUR'),
  supplier_name: z.string(), supplier_country: z.string(), supplier_number: z.string(), date_basis: z.enum(foreignDateBases),
  supplier_amount: amountSchema, tax: amountSchema, document_total: amountSchema, revenue_effect: z.literal('0.00'),
  reporting_target: civilDateSchema, review_sha256: digest, created: stamp,
});
const draft = entry.extend({
  supplier_details: supplier, original, buyer: buyerSchema, profile_version: version,
  lines, summaries: totals.summaries, rules_version: z.string(), example: file,
});
export function fromPurchase(row: Source) {
  const { id, company, livemode, purchase, assessment, profile_version, buyer, recorded, review_sha256, example } = row;
  const { supplier, original, lines, currency } = purchase;
  return draft.parse({
    object: 'self_invoice', id: row.self_invoice, version: 1, company, livemode, foreign_purchase: id,
    status: 'draft', number: null, ...assessment, date: assessment.document_date,
    supplier_name: supplier.name, supplier_country: supplier.address.country, supplier_number: original.number, currency,
    supplier_details: supplier, original, buyer, profile_version, lines, example, review_sha256, created: recorded,
  });
}
export type Source = z.output<typeof source>;
export type Draft = z.output<typeof draft>;
export const storedSource = source.extend({ request_sha256: digest });
export const storedEntry = entry;
export const publicSource = (raw: unknown) => source.parse(raw);
export const listSources = listQuerySchema.extend({ kind: fields.kind.optional() });
export const listDrafts = listQuerySchema.extend({
  date_from: civilDateSchema.optional(), date_to: civilDateSchema.optional(), document_type: type.optional(),
});

const ulid = '01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const reviewed_on = '2026-12-03';
const sample = {
  origin: 'foreign_supplier_invoice', kind: 'services', currency: 'EUR',
  supplier: { name: 'Fornitore Esempio', tax_regime: 'RF18', tax_id: '1234567AA',
    address: { country: 'IE', city: 'Dublin', street: 'Example Road', street_number: '3' } },
  original: { number: 'S-487', date: '2026-11-30', received_on: reviewed_on, sha256: 'a'.repeat(64) },
  operation_on: '2026-11-29', lines: [{ amount: '49.00', vat_rate: '22.00', description: 'Software' }],
};
const choice = reviewTerms.parse({
  company: 'cmp_' + ulid, livemode: false, reviewed_on, ...reviewForeignPurchase(sample, reviewed_on),
  profile_version: 1, buyer: buyerSchema.parse(createPresetProfile('srl', { seed: 13 })),
  example: { test_marker: true, number: 'TEST-AF/0', sha256: '1b1f9555ec2f780a85b1fe88f3284c3d5e3227a83cea64a0eb53fb47d5a45179', bytes: 2846, schemas: ['fatturapa-1.2.3'] },
});
const review_sha256 = digestOf(choice);
const checks = { review_sha256, classification_checked: true, prior_filing_checked: true };
const saved = source.parse({ ...choice, ...checks, object: 'foreign_purchase', id: 'fpu_' + ulid, self_invoice: 'sinv_' + ulid,
  recorded: { actor: { type: 'user', id: 'demo' }, at: reviewed_on + 'T09:00:00.000Z' } });
const example = fromPurchase(saved);
const page = { object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable() };
const one = (item: unknown) => ({ object: 'list', data: [item], has_more: false, next_cursor: null });

export const input = z.strictObject({ purchase: foreignPurchaseInput }).meta({
  id: 'ForeignPurchasePreviewRequest', examples: [{ purchase: sample }],
});
export const preview = z.object({ object: z.literal('foreign_purchase_preview'), ...result }).meta({
  id: 'ForeignPurchasePreview', examples: [{ object: 'foreign_purchase_preview', ...choice, review_sha256 }],
});
export const create = z.strictObject({ purchase: foreignPurchaseInput, ...confirmation }).meta({
  id: 'ForeignPurchaseCreateRequest', examples: [{ purchase: sample, ...checks }],
});
export const purchase = source.meta({ id: 'ForeignPurchase', examples: [saved] });
export const purchases = z.object({ ...page, data: z.array(header) }).meta({
  id: 'ForeignPurchaseList', examples: [one(sourceSummary(saved))],
});
export const self = draft.meta({ id: 'SelfInvoice', examples: [example] });
export const invoices = z.object({ ...page, data: z.array(entry) }).meta({ id: 'SelfInvoiceList', examples: [one(entry.parse(example))] });
export type Create = z.output<typeof create>;

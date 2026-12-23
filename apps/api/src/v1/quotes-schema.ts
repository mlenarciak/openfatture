import { z } from 'zod';
import { amountSchema, civilDateSchema, createPresetProfile, type Invoice } from '@openfatture/domain';
import { COMPANY_ID, INVOICE_ID, listQuerySchema } from '../repo/index.js';
import { actorSchema, digestOf, seller, sellerOf } from './commercial.js';
import { digest } from './invoice-files.js';
import { reviewHash } from './invoice-review.js';
import { EXAMPLE_DOCUMENT, EXAMPLE_INPUT, invoiceDocumentShape, invoiceRequestSchema } from './invoice-schemas.js';

export const quoteId = z.string().regex(/^qte_[0-9A-HJKMNP-TV-Z]{26}$/);
const reference = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$/).describe('Unique, case-sensitive commercial reference. Avoid customer data. Independent of invoice numbering.');
const states = z.enum(['open', 'expired', 'accepted', 'declined', 'withdrawn', 'converted']);
const dates = {
  reference, valid_until: civilDateSchema.describe('Last calendar day in Rome on which a decision may be recorded.'),
};
const decisionFields = {
  action: z.enum(['accept', 'decline', 'withdraw']), channel: z.enum(['email', 'signed_form', 'portal', 'other']),
  occurred_on: civilDateSchema,
  evidence_sha256: digest.describe('SHA-256 of the privately kept correspondence or withdrawal record. No file is uploaded.'),
  quote_sha256: digest,
};
const entry = { actor: actorSchema, recorded_at: z.iso.datetime() };
const decision = z.object({ ...decisionFields, ...entry, decision_sha256: digest });
const draftFields = { decision_sha256: digest, date: civilDateSchema, expected_total: amountSchema };
const conversion = z.object({ ...draftFields, ...entry, invoice: z.string().regex(INVOICE_ID), draft_review_hash: digest });
const heading = {
  object: z.literal('quote'), id: quoteId, company: z.string().regex(COMPANY_ID), livemode: z.boolean(),
  ...dates, created: z.iso.datetime(), actor: actorSchema, profile_version: z.int().positive(),
  customer_version: z.int().positive().nullable(), issuer: seller,
};
const view = z.object(invoiceDocumentShape);
const meta = {
  quote_sha256: digest.describe('Immutable terms and quote identity. Stays the same when the decision or conversion changes.'),
  status: states, decision: decision.nullable(), conversion: conversion.nullable(),
};
export const summary = z.object({
  object: heading.object, id: quoteId, company: heading.company, livemode: z.boolean(), ...dates, created: heading.created,
  status: states, date: civilDateSchema, customer_name: z.string(), document_total: amountSchema,
  quote_sha256: digest, invoice: z.string().regex(INVOICE_ID).nullable(),
});
const reviewed = reviewHash(EXAMPLE_DOCUMENT, false);
const example = { reference: 'OFF-2026-07', valid_until: '2026-12-20', review_hash: reviewed, offer: EXAMPLE_INPUT };
const fixed = {
  object: 'quote', id: 'qte_01JF9B6Z3V8Q4W2N7R5T0YXKCB', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false,
  reference: example.reference, valid_until: example.valid_until, created: '2026-12-07T10:00:00.000Z',
  actor: { type: 'user', id: 'owner' }, profile_version: 1, customer_version: null,
  issuer: sellerOf(createPresetProfile('forfettario_professional')), offer: view.parse({ ...EXAMPLE_DOCUMENT, review_hash: reviewed }),
};
const sample = { ...fixed, quote_sha256: digestOf(fixed), status: 'open', decision: null, conversion: null };
const choice = {
  quote_sha256: sample.quote_sha256, evidence_sha256: 'a'.repeat(64), occurred_on: '2026-12-08',
  action: 'accept', channel: 'email',
};
export const quoteInput = z.strictObject({
  ...dates, review_hash: digest.describe('The review_hash of the invoice preview for this offer.'), offer: invoiceRequestSchema,
}).meta({ id: 'QuoteCreateRequest', examples: [example] });
export const decisionInput = z.strictObject({
  ...decisionFields, evidence_checked: z.literal(true),
}).meta({ id: 'QuoteDecisionRequest', examples: [{ ...choice, evidence_checked: true }] });
export const draftInput = z.strictObject({
  ...draftFields, terms_checked: z.literal(true),
}).meta({ id: 'QuoteDraftRequest', examples: [{
  decision_sha256: digestOf({ ...choice, actor: fixed.actor, recorded_at: '2026-12-08T10:00:00.000Z' }),
  date: '2026-12-08', expected_total: fixed.offer.totals.document_total, terms_checked: true,
}] });
export const quote = z.object({
  ...heading, offer: view, ...meta,
}).meta({ id: 'Quote', examples: [sample] });
export const quoteList = z.object({
  object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable(), data: z.array(summary),
}).meta({ id: 'QuoteList', examples: [{ object: 'list', has_more: false, next_cursor: null, data: [summary.parse({
  ...sample, date: fixed.offer.date, customer_name: EXAMPLE_INPUT.customer.name, document_total: fixed.offer.totals.document_total, invoice: null,
})] }] });
export const quoteFilter = listQuerySchema.extend({ status: states.optional() });
export const stored = z.object({
  ...heading, document: z.record(z.string(), z.unknown()), quote_sha256: digest, request_sha256: digest,
  decision: decision.nullable(), conversion: conversion.nullable(), version: z.int().min(1).max(3),
});
export type Stored = z.output<typeof stored>;
export type Quote = z.output<typeof quote>;
export type QuoteInput = z.output<typeof quoteInput>;
export type DecisionInput = z.output<typeof decisionInput>;
export type DraftInput = z.output<typeof draftInput>;
export const offerOf = (invoice: Invoice, live: boolean) => view.parse({ ...invoice, review_hash: reviewHash(invoice, live) });

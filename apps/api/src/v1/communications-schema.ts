import { z } from 'zod';
import { amountSchema, civilDateSchema } from '@openfatture/domain';
import { COMPANY_ID, INVOICE_ID } from '../repo/index.js';
import { digest } from './invoice-files.js';

export const messageId = z.string().regex(/^msg_[0-9A-HJKMNP-TV-Z]{26}$/);
export const kind = z.enum(['courtesy', 'reminder']);
const language = z.enum(['it', 'en']);
const actor = z.object({ type: z.enum(['user', 'api_key']), id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
const company = z.string().regex(COMPANY_ID);
const invoice = z.string().regex(INVOICE_ID);
const selector = { kind, language };
const check = { kind: 'courtesy', language: 'it' };
const token = 'b'.repeat(64);
const exampleId = 'msg_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const fields = { ...selector, company, invoice, livemode: z.boolean(), number: z.string(), day: civilDateSchema };
const example = { ...check, company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', invoice: 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCB',
  livemode: false, number: '1', day: '2026-12-01' };
export const previewInput = z.strictObject(selector).meta({ id: 'CommunicationPreviewRequest', examples: [check] });
export const prepareInput = z.strictObject({
  ...selector, review_token: digest, recipient_reviewed: z.literal(true), content_reviewed: z.literal(true),
}).meta({ id: 'CommunicationPrepareRequest', examples: [{ ...check, review_token: token, recipient_reviewed: true, content_reviewed: true }] });
const outcome = z.enum(['sent', 'delivered', 'failed', 'bounced', 'complaint', 'cancelled']);
const reported = { status: outcome, observed_on: civilDateSchema, evidence_sha256: digest.nullable() };
export const reportInput = z.strictObject({
  ...reported, version: z.int().positive(), evidence_reviewed: z.literal(true),
}).refine(value => (value.status === 'cancelled') === (value.evidence_sha256 === null))
  .meta({ id: 'CommunicationObservationRequest', examples: [
    { version: 1, status: 'sent', observed_on: '2026-12-01', evidence_sha256: 'a'.repeat(64), evidence_reviewed: true },
    { version: 1, status: 'cancelled', observed_on: '2026-12-01', evidence_sha256: null, evidence_reviewed: true },
  ] });
const content = z.object({
  recipient: z.email().max(254), subject: z.string().min(1).max(280), body: z.string().min(1).max(1600),
  attach_pdf: z.boolean(), remaining: amountSchema.nullable(), due_date: civilDateSchema.nullable(),
});
const sample = { recipient: 'customer@example.invalid', subject: '[TEST] Fattura n. 1 di Esempio Srl',
  body: 'Prova di consegna', attach_pdf: true, remaining: null, due_date: null };
export const reason = z.enum(['not_issued', 'issuer_changed', 'missing_address', 'customer_changed', 'opted_out',
  'suppressed', 'not_due', 'on_hold', 'credit_review', 'not_delivered', 'settled', 'already_prepared', 'daily_limit']);
export const preview = z.object({
  object: z.literal('communication_preview'), ...fields, content: content.nullable(), blocked: reason.nullable(),
  review_token: digest.nullable(), automatic_delivery: z.literal(false),
}).meta({ id: 'CommunicationPreview', examples: [{ object: 'communication_preview', ...example, content: sample, blocked: null, review_token: token, automatic_delivery: false }] });
export const observation = z.object({
  ...reported, actor, created: z.iso.datetime(), version: z.int().min(2),
});
export const message = z.object({
  object: z.literal('communication'), ...fields, id: messageId, content, created: z.iso.datetime(), actor,
  status: z.enum(['captured', 'prepared', ...outcome.options]), version: z.int().positive(), observations: z.array(observation),
  delivery_verified: z.literal(false), automatic_delivery: z.literal(false),
}).meta({ id: 'Communication', examples: [{ object: 'communication', ...example, id: exampleId, content: sample, created: '2026-12-01T10:00:00.000Z',
  actor: { type: 'user', id: 'member' }, status: 'captured', version: 1, observations: [], delivery_verified: false, automatic_delivery: false }] });
export const messages = z.object({
  object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable(), data: z.array(message),
}).meta({ id: 'CommunicationList', examples: [{ object: 'list', has_more: false, next_cursor: null, data: [] }] });
export const draft = z.object({
  object: z.literal('communication_draft'), id: messageId, company, invoice, livemode: z.literal(true),
  file_name: z.string(), bytes: z.int().positive(), sha256: digest, attachment_sha256: digest.nullable(),
  eml: z.string().describe('Save the ASCII message exactly as returned, including CRLF. Check bytes and SHA-256 before opening. The email client must supply the sender.'),
}).meta({ id: 'CommunicationDraft', examples: [{ object: 'communication_draft', id: exampleId, company: example.company,
  invoice: example.invoice, livemode: true, file_name: exampleId + '.eml', bytes: 15, sha256: token, attachment_sha256: null, eml: 'X-Unsent: 1\r\n\r\n' }] });
export type Message = z.output<typeof message>;
export type Preview = z.output<typeof preview>;
export type Selection = z.output<typeof previewInput>;
export type Prepare = z.output<typeof prepareInput>;
export type Report = z.output<typeof reportInput>;

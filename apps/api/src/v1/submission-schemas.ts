import { z } from 'zod';
import { amountSchema, civilDateSchema } from '@openfatture/domain';
import { COMPANY_ID, SERIES_ID } from '../repo/index.js';
import { actorSchema } from './commercial.js';
import { digest, fileFields, oneFile } from './invoice-files.js';

export const trialId = z.string().regex(/^ers_[0-9A-HJKMNP-TV-Z]{26}$/);
const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,95}$/);
const series = z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,9}$/);
const vat = z.string().regex(/^\d{11}$/);
const outcome = z.enum(['NS', 'RC', 'MC']);
const expected = {
  source_sha256: digest, review_sha256: digest, number: z.string().min(1).max(20),
  date: civilDateSchema, document_total: amountSchema, buyer_vat_number: vat,
};
const number = '7/ERP';
const exampleSource = 'a'.repeat(64);
const exampleReview = 'b'.repeat(64);
const exampleTerms = {
  number, date: '2026-12-01', document_total: '122.00', buyer_vat_number: '73635221994',
  source_sha256: exampleSource, review_sha256: exampleReview,
};
const ref = 'order-113';
export const command = z.strictObject({
  ...fileFields, series, filing_status: z.literal('not_submitted'), expected: z.strictObject(expected),
  client_reference_id: token.describe('One stable ERP transaction reference. Keep it when correcting a simulated rejection.'),
  corrects: trialId.optional().describe('Only the most recent rejected simulation in this lineage, confirmed again in the comparison.'),
  outcome: outcome.describe('Choose one sandbox outcome. Only NS can be corrected.'),
}).refine(oneFile, { message: 'exactly_one_of_xml' }).meta({
  id: 'InvoiceSubmissionSimulationRequest', oneOf: [{ required: ['xml'] }, { required: ['xml_base64'] }],
  examples: [{ series: 'ERP', client_reference_id: ref, filing_status: 'not_submitted', expected: exampleTerms,
    outcome: 'RC', xml: '<FatturaElettronica versione="FPR12"/>' }],
});

export const fields = z.object({
  object: z.literal('invoice_submission_simulation'), id: trialId, company: z.string().regex(COMPANY_ID),
  livemode: z.literal(false), simulated: z.literal(true), dispatch_allowed: z.literal(false), test_marker: z.literal(true),
  actor: actorSchema, created: z.iso.datetime(), profile_version: z.int().positive(),
  client_reference_id: token, corrects: trialId.nullable(), first_attempt: trialId, attempt: z.int().positive(), outcome,
  numbering_authority: z.literal('erp'), series, series_id: z.string().regex(SERIES_ID),
  year: z.int().min(2000).max(2999), sequence: z.int().positive().max(999999999),
  supplier_vat_number: vat, ...expected, document_type: z.literal('TD01'), currency: z.literal('EUR'),
  bytes: z.int().positive(), simulated_file_sha256: digest, transformation: z.literal('none'),
  schemas: z.array(z.string()).min(1),
});
const id = 'ers_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const example = {
  object: 'invoice_submission_simulation', id, company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD', livemode: false, simulated: true,
  dispatch_allowed: false, test_marker: true, actor: { type: 'user', id: 'operator' }, created: '2026-12-01T10:00:00.000Z',
  profile_version: 1, client_reference_id: ref, corrects: null, first_attempt: id, attempt: 1, outcome: 'RC',
  numbering_authority: 'erp', series: 'ERP', series_id: 'ser_01JF9B6Z3V8Q4W2N7R5T0YXKCE', year: 2026, sequence: 7,
  supplier_vat_number: '20150261996', ...exampleTerms, document_type: 'TD01', currency: 'EUR', bytes: 3050,
  simulated_file_sha256: exampleSource, transformation: 'none', schemas: ['fatturapa-1.2.3'], simulation_sha256: 'c'.repeat(64),
};
export const simulationFields = fields.extend({ simulation_sha256: digest });
export const simulation = simulationFields.meta({ id: 'InvoiceSubmissionSimulation', examples: [example] });
export const page = z.object({
  object: z.literal('list'), data: z.array(simulation), next_cursor: z.string().nullable(), has_more: z.boolean(),
}).meta({ id: 'InvoiceSubmissionSimulationList', examples: [{ object: 'list', data: [example], next_cursor: null, has_more: false }] });
export const file = z.object({
  object: z.literal('invoice_submission_file'), id: trialId, company: z.string().regex(COMPANY_ID), livemode: z.literal(false),
  bytes: z.int().positive(), source_sha256: digest, simulated_file_sha256: digest, content_base64: z.base64(),
}).meta({ id: 'InvoiceSubmissionFile', examples: [{ object: 'invoice_submission_file', id, company: example.company,
  livemode: false, bytes: 6, source_sha256: '6eb820e0f9762c611c2a77189f686afeca64dfb212e023017e0346e7ab826c39',
  simulated_file_sha256: '6eb820e0f9762c611c2a77189f686afeca64dfb212e023017e0346e7ab826c39', content_base64: 'PHhtbC8+' }] });

export type Command = z.output<typeof command>;
export type Simulation = z.output<typeof simulationFields>;

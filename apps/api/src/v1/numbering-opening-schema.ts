import { z } from 'zod';
import { civilDateSchema } from '@openfatture/domain';
import { COMPANY_ID, SERIES_ID } from '../repo/index.js';
import { auditedSeries, checksum, evidence, issuerDigest, openingCode, openingDigest, openingId } from './numbering-report.js';

const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCF';
const time = '2026-12-10T11:00:00.000Z';
const first = { code: '01', year: 2026, format: '{seq}/{code}', next_invoice_number: 213, last_date: '2026-12-03' };
const summary = {
  object: 'register_handover.v1', company, livemode: false, source: 'aruba', numbering: 'annual', evidence: 'local_xml',
  issuer_sha256: issuerDigest(company, false, '20150261996'), manifest_sha256: '1'.repeat(64),
  counts: { register: 212, aruba: 212, delivered: 208, missed_delivery: 4, received: 0, xml_verified: 212, blockers: 0 },
  numbering_series: [first],
};
const example = { report: { ...summary, report_sha256: checksum(summary) }, code: '01', not_before: '2026-12-04', separate_reviewer: true };

export const proposal = z.strictObject({
  report: evidence.describe('Private output from prepare-openings.ts. The issuer, scope, complete verified counts and canonical checksum are checked again.'),
  code: openingCode, not_before: civilDateSchema.describe('First document date under OpenFatture, in the same year, on or after the last allocated date.'),
  separate_reviewer: z.boolean().describe('Require an owner other than the proposer to approve. Cannot be relaxed by replacing the proposal.'),
  supersedes: openingId.optional().describe('Replace this pending opening, keeping the register locked throughout.'),
}).meta({ id: 'NumberingOpeningRequest', examples: [example] });
export type Proposal = z.output<typeof proposal>;

const seed = {
  object: 'numbering_opening', id: 'nop_01JF9B6Z3V8Q4W2N7R5T0YXKCF', company, livemode: false,
  series: 'ser_01JF9B6Z3V8Q4W2N7R5T0YXKCF', ...first, not_before: example.not_before,
  previous_next: null, next_number: '213/01', authority: 'openfatture', reset: 'annual', source: 'aruba',
  manifest_sha256: summary.manifest_sha256, report_sha256: example.report.report_sha256,
  issuer_sha256: summary.issuer_sha256, xml_verified: 212, profile_version: 1,
  history_entries: 0, history_sha256: '0'.repeat(64), supersedes: null,
  created: time, created_by: 'operator', separate_reviewer: true,
};
export const openingTerms = z.object({
  ...auditedSeries.shape,
  object: z.literal('numbering_opening'), id: openingId, company: z.string().regex(COMPANY_ID), livemode: z.boolean(),
  series: z.string().regex(SERIES_ID), not_before: civilDateSchema, previous_next: z.int().positive().nullable(),
  next_number: z.string(), authority: z.literal('openfatture'), reset: z.literal('annual'), source: z.literal('aruba'),
  manifest_sha256: openingDigest, report_sha256: openingDigest, issuer_sha256: openingDigest, xml_verified: z.int().positive(),
  profile_version: z.int().positive(), history_entries: z.int().nonnegative(), history_sha256: openingDigest,
  supersedes: openingId.nullable(), created: z.iso.datetime(), created_by: z.string(), separate_reviewer: z.boolean(),
});
const pending = { ...seed, review_sha256: checksum(seed), status: 'pending', approved_at: null, approved_by: null, superseded_by: null };
export const opening = openingTerms.extend({
  review_sha256: openingDigest, status: z.enum(['pending', 'approved', 'superseded']),
  approved_at: z.iso.datetime().nullable(), approved_by: z.string().nullable(), superseded_by: openingId.nullable(),
}).meta({ id: 'NumberingOpening', examples: [pending] });
export type Opening = z.output<typeof opening>;

export const approval = z.strictObject({
  review_sha256: openingDigest, expected_next_number: z.string().min(1).max(20),
  register_reconciled: z.literal(true), previous_writer_stopped: z.literal(true), exclusive_writer: z.literal('openfatture'),
}).meta({ id: 'NumberingOpeningApprovalRequest', examples: [{
  review_sha256: pending.review_sha256, expected_next_number: seed.next_number,
  register_reconciled: true, previous_writer_stopped: true, exclusive_writer: 'openfatture',
}] });
export type Approval = z.output<typeof approval>;
export const openings = z.object({
  object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable(), data: z.array(opening),
}).meta({ id: 'NumberingOpeningList', examples: [{ object: 'list', has_more: false, next_cursor: null, data: [pending] }] });

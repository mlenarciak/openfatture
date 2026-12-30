import { z } from 'zod';
import { civilDateSchema } from '@openfatture/domain';
import { COMPANY_ID } from '../repo/index.js';
import { digest } from './invoice-files.js';

export const sourceId = z.string().regex(/^(inv|rin|imp)_[0-9A-HJKMNP-TV-Z]{26}$/);
const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/).describe('Opaque reference. Exclude names, document contents and credentials.');
const sequence = z.int().positive();
const direction = z.enum(['issued', 'received']);
const agreement = {
  provider: z.enum(['agenzia_entrate', 'external', 'in_house']),
  provider_reference: token, agreement_sha256: digest,
  direction: z.enum(['both', 'issued', 'received']),
  coverage_from: civilDateSchema, coverage_through: civilDateSchema.nullable(),
  backfill_from: civilDateSchema.nullable().describe('Earlier date explicitly included for backfill. Null leaves earlier files outside this declaration.'),
  responsibility_reviewed: z.literal(true),
};
const policyExample = {
  provider: 'external', provider_reference: 'agreement-01', agreement_sha256: '1'.repeat(64), direction: 'both',
  coverage_from: '2026-12-01', coverage_through: null, backfill_from: '2026-01-01', responsibility_reviewed: true,
};
export const policyRequest = z.strictObject({ ...agreement, policy_token: digest })
  .meta({ id: 'PreservationPolicyRequest', examples: [{ ...policyExample, policy_token: 'a'.repeat(64) }] });
export type PolicyInput = z.output<typeof policyRequest>;
export const policy = z.object({ ...agreement, sequence, issuer_sha256: digest });
export type Policy = z.output<typeof policy>;

export const step = z.enum(['submitted', 'rejected', 'receipt', 'retrieval_failed', 'retrieved', 'disputed']);
export type Step = z.output<typeof step>;
const observation = {
  action: step, deposit_reference: token, observed_on: civilDateSchema, evidence_sha256: digest,
  original_sha256: digest.describe('Expected digest of the original in this workspace.'),
  retrieved_original_sha256: digest.nullable().describe('For retrieval only. Independently hash the exact original extracted from the distribution package.'),
  evidence_reviewed: z.literal(true),
};
const observationExample = {
  action: 'submitted', deposit_reference: 'deposit-001', observed_on: '2026-12-03', evidence_sha256: '3'.repeat(64),
  original_sha256: '4'.repeat(64), retrieved_original_sha256: null, evidence_reviewed: true,
};
export const observationRequest = z.strictObject({ ...observation, item_token: digest })
  .meta({ id: 'PreservationObservationRequest', examples: [{ ...observationExample, item_token: '5'.repeat(64) }] });
export type ObservationInput = z.output<typeof observationRequest>;
const basis = {
  source: sourceId, source_date: civilDateSchema, direction, original_sha256: digest,
  date_basis: z.enum(['document', 'received', 'imported_document']),
};
const detail = z.object({ ...observation, ...basis, policy_sequence: sequence, prior_observation: sequence.nullable() });
const shared = { company: z.string().regex(COMPANY_ID), livemode: z.boolean(), preservation_verified: z.literal(false) };
const sample = { company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false, preservation_verified: false };
const samplePolicy = { ...policyExample, sequence: 1, issuer_sha256: 'b'.repeat(64) };
const recordExample = {
  ...sample, object: 'preservation_record', sequence: 1, kind: 'policy', policy: samplePolicy, observation: null,
  recorded_by: 'owner', recorded_at: '2026-12-03T08:00:00.000Z', previous_sha256: '0'.repeat(64), record_sha256: '2'.repeat(64),
};
export const record = z.object({
  ...shared, object: z.literal('preservation_record'), sequence,
  kind: z.enum(['policy', 'observation']), policy: policy.nullable(), observation: detail.nullable(),
  recorded_by: z.string().min(1), recorded_at: z.iso.datetime(), previous_sha256: digest, record_sha256: digest,
}).meta({ id: 'PreservationRecord', examples: [recordExample] });
export type RecordEntry = z.output<typeof record>;
export const page = z.object({ object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable(), data: z.array(record) })
  .meta({ id: 'PreservationRecordList', examples: [{ object: 'list', data: [recordExample], has_more: false, next_cursor: null }] });

export const summary = z.object({
  ...shared, object: z.literal('preservation'), sequence: z.int().nonnegative(), root_sha256: digest,
  policy_token: digest, policy: policy.nullable(), policy_matches_profile: z.boolean(),
}).meta({ id: 'Preservation', examples: [{
  ...sample, object: 'preservation', sequence: 1, root_sha256: recordExample.record_sha256,
  policy_token: 'a'.repeat(64), policy: samplePolicy, policy_matches_profile: true,
}] });
export const item = z.object({
  ...shared, ...basis, object: z.literal('preservation_item'), item_token: digest,
  coverage: z.enum(['no_policy', 'issuer_changed', 'outside', 'backfill', 'included']),
  policy_sequence: sequence.nullable(), latest: record.nullable(), allowed_actions: z.array(step),
}).meta({ id: 'PreservationItem', examples: [{
  ...sample, object: 'preservation_item', source: 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCB', source_date: '2026-12-02',
  direction: 'issued', date_basis: 'document', original_sha256: observationExample.original_sha256,
  item_token: '5'.repeat(64), coverage: 'included', policy_sequence: 1, latest: null, allowed_actions: ['submitted', 'receipt'],
}] });
export type ItemView = z.output<typeof item>;
export type Basis = Pick<ItemView, keyof typeof basis>;

// Build only for the HTTP API. The background invoicing workers do not expose this operation.
function buildHandoffSchemas() {
  const handoffFile = z.object({
    file_name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_. -]{0,176}\.[xX][mM][lL]$/),
    bytes: z.int().positive(),
    sdi_id: z.string().regex(/^[1-9][0-9]{0,19}$/),
    download_path: z.string().startsWith('/v1/').describe('Relative GET path on this API. Check the source, path and digest before use.'),
    response: z.enum(['base64', 'artifact_link']).describe('Read content_base64 or request a temporary link. Keep links private. Never forward API credentials to storage.'),
  });
  const transfer = handoffFile.extend({
    provider_reference: token, agreement_sha256: digest,
    deduplication_key: digest.describe('Stable across agreement changes and repeated copies of the same original in this company, mode and direction. Track it in your own ledger. This read reserves nothing.'),
  });
  const exampleReceived = 'rin_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
  const handoff = z.object({
    ...shared, ...basis, object: z.literal('preservation_handoff'),
    coverage: item.shape.coverage, policy_sequence: item.shape.policy_sequence, item_token: digest,
    provider: policy.shape.provider.nullable(),
    next_action: z.enum(['review_agreement', 'review_coverage', 'review_existing', 'check_ade', 'manage_in_house', 'review_original', 'prepare_external']),
    transfer: transfer.nullable().describe('Read-only preparation data for an unobserved, eligible external original. Null for every other action. No provider has been contacted.'),
  }).meta({ id: 'PreservationHandoff', examples: [{
    ...sample, object: 'preservation_handoff', source: exampleReceived, direction: 'received', source_date: '2026-12-03',
    date_basis: 'received', coverage: 'included', policy_sequence: 1, provider: 'external', item_token: '5'.repeat(64),
    original_sha256: '4'.repeat(64), next_action: 'prepare_external',
    transfer: { file_name: 'example.xml', bytes: 2148, sdi_id: '18200',
      download_path: '/v1/received_invoices/' + exampleReceived + '/files/original', response: 'base64',
      provider_reference: policyExample.provider_reference, agreement_sha256: policyExample.agreement_sha256, deduplication_key: '6'.repeat(64) },
  }] });
  return { handoff, handoffFile };
}
let schemas: ReturnType<typeof buildHandoffSchemas> | undefined;
export function handoffSchemas() { return schemas ??= buildHandoffSchemas(); }
export type HandoffFile = z.output<ReturnType<typeof handoffSchemas>['handoffFile']>;
export type Handoff = z.output<ReturnType<typeof handoffSchemas>['handoff']>;

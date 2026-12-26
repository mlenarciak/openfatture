import { z } from 'zod';
import { civilDateSchema } from '@openfatture/domain';
import { COMPANY_ID, INVOICE_ID } from '../repo/index.js';
import { digest } from './invoice-files.js';

const action = z.enum(['record', 'withdraw']);
const method = z.enum(['email', 'pec', 'paper', 'phone', 'other']);
const reason = z.enum(['wrong_recipient', 'not_reached', 'incorrect_record']);
const actor = z.object({ type: z.enum(['user', 'api_key']), id: z.string().regex(/^[0-9A-Za-z_-]{1,128}$/) });
const version = z.int().nonnegative().max(999_999_999_999);
const context = {
  company: z.string().regex(COMPANY_ID), livemode: z.boolean(), invoice: z.string().regex(INVOICE_ID),
  attempt: z.int().min(1).max(9999), invoice_version: z.int().positive(), attempt_version: z.int().positive(),
};
const declaration = {
  action, method: method.nullable(), notified_on: civilDateSchema.nullable(), reason: reason.nullable(),
  evidence_sha256: digest.nullable().describe('Digest of privately retained contact evidence. Never upload an address, message, receipt or customer details.'),
  availability_explained: z.boolean().describe('True only after explaining where the buyer can access the original.'),
  review_sha256: digest, previous_sha256: digest.nullable(),
};
const source = { company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', invoice: 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false,
  invoice_version: 6, attempt_version: 3, attempt: 1 };
const sample = { action: 'record', method: 'email', notified_on: '2026-12-07', reason: null, evidence_sha256: 'a'.repeat(64),
  availability_explained: true, review_sha256: 'b'.repeat(64), previous_sha256: null };

export const noticeInput = z.strictObject({
  ...declaration, version: version.max(999_999_999_998).describe('Previous journal version, zero for the first report.'),
}).refine(value =>
  (value.version === 0) === (value.previous_sha256 === null) && (value.action === 'record'
    ? value.availability_explained && value.method && value.notified_on && value.evidence_sha256 && !value.reason
    : !value.availability_explained && !!value.reason && !value.notified_on && !value.method && !value.evidence_sha256 && value.version > 0))
  .meta({ id: 'CustomerNoticeRequest', examples: [{ ...sample, version: 0 }] });
export const customerNotice = z.object({
  object: z.literal('customer_notice'), ...context, ...declaration, version: version.positive(),
  available_at: civilDateSchema, sdi_id: z.string().min(1), created: z.iso.datetime(), actor,
  record_sha256: digest,
}).meta({ id: 'CustomerNotice', description: 'First-party record only. Neither external delivery proof nor a change to the original SdI outcome.',
  examples: [{ object: 'customer_notice', ...source, ...sample, version: 1, available_at: '2026-12-07', sdi_id: '18200',
    created: '2026-12-07T10:00:00.000Z', actor: { type: 'user', id: 'operator' }, record_sha256: 'c'.repeat(64) }] });
export const noticeList = z.object({
  object: z.literal('customer_notice_list'), ...context, sdi_id: z.string().nullable(), available_at: civilDateSchema.nullable(),
  status: z.enum(['needed', 'reported', 'unavailable']).describe('Reported means someone recorded the contact for this exact MC. Unavailable preserves the journal after the source changed.'),
  version, previous_sha256: digest.nullable(), review_sha256: digest.nullable(),
  data: z.array(customerNotice), has_more: z.boolean(), next_cursor: z.string().nullable(),
}).meta({ id: 'CustomerNoticeList', examples: [{ object: 'customer_notice_list', ...source, sdi_id: '18200', available_at: '2026-12-07',
  status: 'needed', version: 0, previous_sha256: null, review_sha256: 'b'.repeat(64), data: [], has_more: false, next_cursor: null }] });

export type Notice = z.output<typeof customerNotice>;
export type Input = z.output<typeof noticeInput>;
export type Header = Omit<z.output<typeof noticeList>, 'object' | 'data' | 'has_more' | 'next_cursor'>;

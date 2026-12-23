/** Independent reviewer controls and the retiring provider's delivery record. Neither grants authority. */
import { createHash } from 'node:crypto';
import { amountSchema, civilDateSchema, isPartitaIva, percentageSchema, validateCodiceFiscale } from '@openfatture/domain';
import { MAX_INVOICE_FILE_BYTES } from '@openfatture/fatturapa';
import { z } from 'zod';
import { ACCOUNT_ID, COMPANY_ID } from '../../apps/api/src/repo/ids.js';

const token = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const instant = z.iso.datetime();
const vat = z.string().regex(/^\d{11}$/).refine(isPartitaIva);
const cf = z.string().regex(/^[A-Z0-9]{11,16}$/).refine(value => validateCodiceFiscale(value).valid);
const label = z.string().min(1).max(80).refine(value => value === value.trim());
const organization = z.strictObject({ vat, tax_code: vat.nullable(), denomination: label });
const party = z.union([organization, z.strictObject({ vat, tax_code: cf.length(16), first_name: label, last_name: label })]);
const number = z.string().regex(/^[\x21-\x7e]{1,20}$/).regex(/\d/);
const pin = z.strictObject({ sha256: z.string().regex(/^[a-f0-9]{64}$/), byte_length: z.int().positive() });
const file = pin.extend({ file_name: z.string().min(1).max(100) });
const scope = z.strictObject({
  account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID), mode: z.literal('live'),
  source: token, year: z.int().min(2000).max(9999), customer_vat: vat,
});
export const batchSchema = z.strictObject({
  object: z.literal('cc_register_review_v1'), scope, customer: organization,
  // Previously used numbers owned by the company in this year across all channels, outside this batch.
  occupied_numbers: z.array(number).max(100_000), case_count: z.int().min(1).max(500),
  prepared_by: token, reviewed_by: token, reviewed_at: instant,
});
const recipient = z.string().regex(/^[A-Z0-9]{7}$/).refine(code => !['0000000', 'XXXXXXX'].includes(code));
const delivery = {
  scope, source_record: token, issued_by: z.literal('CC'), supplier_vat: vat,
  sdi_id: z.string().regex(/^[1-9]\d{0,11}$/), invoice: file,
  receipt: file.extend({ type: z.enum(['RC', 'MC']) }),
};
export const providerSchema = z.strictObject({
  object: z.literal('cc_delivery_v1'), ...delivery, sdi_received_at: instant, body_count: z.literal(1),
});
export const bandSchema = z.strictObject({
  rate: percentageSchema, nature: z.enum(['N1', 'N2.2', 'N3.6', 'N4', 'N5']).nullable(),
  taxable_amount: amountSchema, vat_amount: amountSchema,
  legal_reference: z.string().min(1).max(100).nullable(), esigibilita: z.enum(['I', 'D']).nullable(),
});
export const caseSchema = z.strictObject({
  object: z.literal('cc_travel_commission_v1'), ...delivery,
  supplier: party, supplier_regime: z.enum(['RF01', 'RF11', 'RF18']),
  // Dates and purpose are reviewer assertions about these exact source bytes. Never parse an attached contract.
  role_evidence: pin.extend({
    purpose: z.literal('travel_commission'), customer_vat: vat, supplier_vat: vat,
    valid_from: civilDateSchema, valid_through: civilDateSchema,
  }),
  provider: pin, receipt_observed_at: instant,
  channel: z.strictObject({
    transmitter: cf, progressivo_invio: z.string().regex(/^[a-zA-Z0-9]{1,10}$/),
    recipient_code: recipient, delivered_to: recipient.nullable(),
  }),
  document: z.strictObject({
    type: z.literal('TD01'), date: civilDateSchema, number, series: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,9}$/),
    currency: z.literal('EUR'), total: amountSchema, stamp: z.enum(['none', 'absorbed', 'recharged']),
    vat_bands: z.array(bandSchema).min(1).max(100),
  }),
});
export type CommissionBatch = z.infer<typeof batchSchema>;
export type CommissionReview = z.infer<typeof caseSchema>;
export type CommissionDelivery = z.infer<typeof providerSchema>;
export interface CommissionCase {
  /** The independent reviewed register entry, never derived from the provider file. */
  readonly review: CommissionReview;
  readonly role_evidence: Uint8Array;
  readonly provider: Uint8Array;
  readonly invoice: Uint8Array;
  readonly receipt: Uint8Array;
}
export type Blocker =
  | 'batch' | 'register' | 'scope' | 'duplicate' | 'occupied_number' | 'role_evidence' | 'delivery'
  | 'missing_evidence' | 'length' | 'digest' | 'container' | 'test_material' | 'unsupported_xml' | 'invalid_xml'
  | 'roles' | 'channel' | 'document' | 'vat' | 'amount' | 'stamp' | 'receipt' | 'receipt_time'
  | 'receipt_signer' | 'verifier_unavailable' | 'unreadable';

export class Hold extends Error {
  constructor(readonly blocker: Blocker) { super(blocker); }
}
export function check(value: unknown, blocker: Blocker): asserts value {
  if (!value) throw new Hold(blocker);
}
export function checked(input: Uint8Array, expected: z.infer<typeof pin>, limit = MAX_INVOICE_FILE_BYTES) {
  check(input instanceof Uint8Array && input.length, 'missing_evidence');
  check(input.length === expected.byte_length && input.length <= limit, 'length');
  const bytes = Buffer.from(input);
  check(createHash('sha256').update(bytes).digest('hex') === expected.sha256, 'digest');
  return bytes;
}

/** Use this encoder when normalizing provider metadata before independent review. Never re-encode reviewed XML. */
export function encodeCommissionDelivery(record: CommissionDelivery): Buffer {
  return Buffer.from(JSON.stringify(providerSchema.parse(record)));
}

/** Require one exact JSON encoding, including every key and its order. Reject duplicate keys and hidden fields. */
export function deliveryRecord(input: Uint8Array, review: CommissionReview) {
  const blob = checked(input, review.provider, 128 * 1024);
  let provider: CommissionDelivery;
  try { provider = providerSchema.parse(JSON.parse(blob.toString('utf8'))); }
  catch { throw new Hold('delivery'); }
  check(blob.equals(encodeCommissionDelivery(provider)), 'delivery');
  for (const key of ['scope', 'source_record', 'issued_by', 'supplier_vat', 'sdi_id', 'invoice', 'receipt'] as const) {
    check(JSON.stringify(review[key]) === JSON.stringify(provider[key]), 'delivery');
  }
  return provider;
}

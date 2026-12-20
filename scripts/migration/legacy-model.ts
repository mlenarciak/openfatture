import { createHash } from 'node:crypto';
import { amountSchema, civilDateSchema, isPartitaIva, percentageSchema, validateCodiceFiscale } from '@openfatture/domain';
import { MAX_INVOICE_FILE_BYTES } from '@openfatture/fatturapa';
import { z } from 'zod';
import { ACCOUNT_ID, COMPANY_ID } from '../../apps/api/src/repo/ids.js';

const vat = z.string().regex(/^\d{11}$/).refine(isPartitaIva);
const cf = z.string().regex(/^[A-Z0-9]+$/).refine(value => validateCodiceFiscale(value).valid);
const token = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,79}$/);
const instant = z.iso.datetime();
const scope = z.strictObject({
  account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID), mode: z.literal('live'),
  source: token, source_record: token, issuer_vat: vat, issuer_tax_code: vat, year: z.int().min(2000).max(9999),
});
const pin = z.strictObject({ byte_length: z.int().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const file = pin.extend({ file_name: z.string().min(1).max(128) });
export const approvalSchema = z.strictObject({
  object: z.literal('approved_legacy_pair_v1'), scope, prepared_by: token, reviewed_by: token, approval_id: token,
  approved_at: instant, expires_at: instant.optional(), register: pin, provider: pin, receipt_log: pin,
});
const buyer = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('it_business'), vat_number: vat, tax_code: cf.optional() }),
  z.strictObject({ type: z.literal('it_entity'), tax_code: vat }),
  z.strictObject({ type: z.literal('it_individual'), tax_code: cf.length(16) }),
]);
export const vatBand = z.strictObject({
  rate: percentageSchema, nature: z.string().optional(), legal_reference: z.string().min(1).max(100).optional(),
  esigibilita: z.enum(['I', 'D']).optional(), taxable_amount: amountSchema, vat_amount: amountSchema,
});
export const saleSchema = z.strictObject({
  buyer, document_type: z.enum(['TD01', 'TD02', 'TD24']), date: civilDateSchema,
  number: z.string().regex(/^[\x20-\x7e]{1,20}$/).regex(/\d/), tax_regime: z.enum(['RF01', 'RF11', 'RF18']),
  currency: z.literal('EUR'), document_total: amountSchema, vat_bands: z.array(vatBand).min(1).max(500),
  stamp_amount: amountSchema.nullable(), insurance_marker: z.literal('NB1').optional(),
});
const common = {
  scope, sdi_id: z.string().regex(/^[1-9]\d{0,11}$/), invoice: file, body_count: z.literal(1), issued_by: z.literal('supplier'),
};
const receipt = file.extend({ type: z.enum(['RC', 'MC']) });
export const registerSchema = z.strictObject({ object: z.literal('legacy_sales_register_v1'), ...common, sale: saleSchema });
export const providerSchema = z.strictObject({
  object: z.literal('legacy_provider_delivery_v1'), ...common, receipt, sdi_received_at: instant,
});
export const logSchema = z.strictObject({
  object: z.literal('legacy_receipt_archive_v1'), scope, sdi_id: common.sdi_id, receipt, observed_at: instant,
});

export type LegacyApproval = z.infer<typeof approvalSchema>;
export type LegacyRegister = z.infer<typeof registerSchema>;
export type LegacyProvider = z.infer<typeof providerSchema>;
export type ReceiptLog = z.infer<typeof logSchema>;
export type Sale = z.infer<typeof saleSchema>;
export interface LegacyFiles {
  readonly register: Uint8Array;
  readonly provider: Uint8Array;
  readonly receipt_log: Uint8Array;
  readonly invoice: Uint8Array;
  readonly receipt: Uint8Array;
}
export interface LegacySnapshot {
  readonly object: 'historical_sale_evidence_v1';
  readonly delivery_key: string;
  readonly body_index: 1;
  readonly signer: 'pinned_sdi' | 'test_double';
  readonly scope: LegacyApproval['scope'];
  readonly approval_id: string;
  readonly approval_digest: string;
  readonly sdi_id: string;
  readonly invoice: LegacyRegister['invoice'];
  readonly sale: Sale;
  readonly receipt: LegacyProvider['receipt'];
  readonly sdi_received_at: string;
  readonly observed_at: string;
  readonly outcome: { delivered_at: string } | { available_on: string };
}

export type Blocker = 'invalid_approval' | 'approval_expired' | 'missing_evidence' | 'invalid_manifest' | 'scope_mismatch'
  | 'length_mismatch' | 'digest_mismatch' | 'delivery_mismatch' | 'invalid_receipt' | 'unsupported_container'
  | 'unsupported_receipt' | 'receipt_hash' | 'receipt_time' | 'receipt_signer' | 'verifier_unavailable'
  | 'invalid_invoice' | 'unsupported_invoice' | 'unsupported_role' | 'issuer_mismatch' | 'buyer_mismatch'
  | 'unsupported_vat' | 'amount_mismatch' | 'register_mismatch' | 'snapshot_unavailable' | 'unverified';
export class Hold extends Error {
  constructor(readonly code: Blocker) { super(code); }
}
export function requireEvidence(value: unknown, code: Blocker): asserts value {
  if (!value) throw new Hold(code);
}
export function digest(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Compact JSON with sorted object keys, original array order, UTF-8 and no BOM or trailing newline. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return '{' + Object.keys(record).sort().map(key => JSON.stringify(key) + ':' + canonical(record[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function checkedBytes(input: Uint8Array, expected: z.infer<typeof pin>, limit = MAX_INVOICE_FILE_BYTES): Buffer {
  requireEvidence(input instanceof Uint8Array && input.length > 0, 'missing_evidence');
  requireEvidence(input.length === expected.byte_length && input.length <= limit, 'length_mismatch');
  const bytes = Buffer.from(input);
  requireEvidence(digest(bytes) === expected.sha256, 'digest_mismatch');
  return bytes;
}

function readManifest<T extends z.ZodType>(input: Uint8Array, expected: z.infer<typeof pin>, schema: T): z.output<T> {
  const bytes = checkedBytes(input, expected, 256 * 1024);
  try {
    const parsed: unknown = JSON.parse(bytes.toString('utf8'));
    const record = schema.parse(parsed);
    // Duplicate JSON keys, malformed UTF-8, alternative representations and hidden fields are ambiguous.
    requireEvidence(bytes.equals(Buffer.from(canonical(record))), 'invalid_manifest');
    return record;
  } catch { throw new Hold('invalid_manifest'); }
}

/** The review control must come from the trusted review channel independently of the files. */
export function openEvidence(approval: unknown, files: LegacyFiles, now: number) {
  const parsed = approvalSchema.safeParse(approval);
  requireEvidence(parsed.success, 'invalid_approval');
  const control = parsed.data;
  requireEvidence(control.prepared_by !== control.reviewed_by && Date.parse(control.approved_at) <= now, 'invalid_approval');
  requireEvidence(!control.expires_at || Date.parse(control.expires_at) > now, 'approval_expired');
  requireEvidence(files, 'missing_evidence');
  const register = readManifest(files.register, control.register, registerSchema);
  const provider = readManifest(files.provider, control.provider, providerSchema);
  const log = readManifest(files.receipt_log, control.receipt_log, logSchema);
  for (const row of [register, provider, log]) requireEvidence(canonical(row.scope) === canonical(control.scope), 'scope_mismatch');
  requireEvidence(register.sdi_id === provider.sdi_id && register.sdi_id === log.sdi_id
    && canonical(register.invoice) === canonical(provider.invoice) && canonical(provider.receipt) === canonical(log.receipt), 'delivery_mismatch');
  requireEvidence(Date.parse(provider.sdi_received_at) <= Date.parse(log.observed_at)
    && Date.parse(log.observed_at) <= Date.parse(control.approved_at), 'receipt_time');
  return {
    control, register, provider, log,
    invoice: checkedBytes(files.invoice, provider.invoice), receipt: checkedBytes(files.receipt, provider.receipt, 4_000_000),
  };
}
export type OpenEvidence = ReturnType<typeof openEvidence>;

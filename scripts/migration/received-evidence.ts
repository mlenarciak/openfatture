/** Comparison is intentionally limited to single-body, supplier-issued domestic FPR12 documents. */
import { createHash } from 'node:crypto';
import { civilDateSchema, isPartitaIva } from '@openfatture/domain';
import { childAt, childrenOf, hasTestModeMarker, localName, located, MAX_INVOICE_FILE_BYTES, parseXml, textAt } from '@openfatture/fatturapa';
import { z } from 'zod';
import { ACCOUNT_ID, COMPANY_ID } from '../../apps/api/src/repo/ids.js';
import { validDirectXml } from '../../apps/api/src/sdi/schema.js';

export const utc = z.iso.datetime();
const vat = z.string().regex(/^\d{11}$/).refine(isPartitaIva);
export const sha = z.string().regex(/^[0-9a-f]{64}$/);
export const sdiId = z.string().regex(/^[1-9]\d{0,11}$/);
export const scopeSchema = z.strictObject({
  account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID), mode: z.literal('live'),
  buyer_vat: vat, buyer_tax_code: vat, from: utc, until: utc,
});
export type ReceiptScope = z.infer<typeof scopeSchema>;

export const ledgerSchema = z.strictObject({
  source: z.enum(['former_provider', 'accounting']), scope: scopeSchema,
  complete: z.literal(true), row_count: z.int().nonnegative(), rows: z.array(z.unknown()),
});
const evidenceSchema = z.strictObject({
  sdi_id: sdiId, received_at: utc, sha256: sha, byte_length: z.int().positive().max(MAX_INVOICE_FILE_BYTES),
  body_index: z.int().positive(), body_count: z.int().positive(), format: z.string(), container: z.string(), issued_by: z.string(),
  buyer_vat: vat, supplier_country: z.string(), supplier_vat: z.string(),
  document_type: z.string(), date: civilDateSchema, number: z.string().regex(/^[\x20-\x7e]{1,20}$/).regex(/\d/),
});
export type Evidence = z.infer<typeof evidenceSchema>;
export type Source = 'former_provider' | 'accounting' | 'openfatture' | 'run';
export type Reason =
  | 'invalid_scope' | 'incomplete_ledger' | 'missing_evidence' | 'outside_window' | 'invalid_credential' | 'company_mismatch'
  | 'buyer_mismatch' | 'buyer_changed' | 'api_failure' | 'invalid_page' | 'cursor_loop' | 'page_limit' | 'redirect'
  | 'invalid_link' | 'expired_link' | 'untrusted_origin' | 'artifact_unavailable' | 'length_mismatch' | 'digest_mismatch'
  | 'invalid_xml' | 'unsupported_format' | 'unsupported_container' | 'multi_body' | 'unsupported_type'
  | 'unsupported_supplier' | 'unsupported_role' | 'pp' | 'test_document'
  | 'duplicate_delivery' | 'duplicate_invoice' | 'evidence_mismatch' | 'missing_register' | 'missing_delivery';

/** A fixed reason is the only detail permitted across the report boundary. */
export class ReviewError extends Error {
  constructor(readonly reason: Reason) { super(reason); }
}
export function check(value: unknown, reason: Reason): asserts value {
  if (!value) throw new ReviewError(reason);
}
export function reasonOf(error: unknown, fallback: Reason): Reason {
  return error instanceof ReviewError ? error.reason : fallback;
}
export function inWindow(scope: ReceiptScope, time: string) {
  return Date.parse(time) >= Date.parse(scope.from) && Date.parse(time) < Date.parse(scope.until);
}

export function evidence(raw: unknown, scope: ReceiptScope): Evidence {
  const parsed = evidenceSchema.safeParse(raw);
  check(parsed.success, 'missing_evidence');
  const row = parsed.data;
  check(inWindow(scope, row.received_at), 'outside_window');
  check(row.buyer_vat === scope.buyer_vat, 'buyer_mismatch');
  check(row.container === 'xml', 'unsupported_container');
  check(row.format === 'FPR12', 'unsupported_format');
  check(row.body_count === 1 && row.body_index === 1, 'multi_body');
  check(row.issued_by.toUpperCase() !== 'PP' && !/(^|[^A-Z])PP($|[^A-Z])/i.test(row.number), 'pp');
  check(row.issued_by === 'supplier' && row.supplier_vat !== scope.buyer_vat, 'unsupported_role');
  check(row.supplier_country === 'IT' && vat.safeParse(row.supplier_vat).success, 'unsupported_supplier');
  check(['TD01', 'TD02', 'TD04', 'TD05', 'TD24'].includes(row.document_type), 'unsupported_type');
  return row;
}

export function compareEvidence(actual: Evidence, expected: Evidence): Reason | undefined {
  if (actual.sha256 !== expected.sha256) return 'digest_mismatch';
  if (actual.byte_length !== expected.byte_length) return 'length_mismatch';
  // The receiving instant, not the accounting posting time, belongs in both exports.
  if (Date.parse(actual.received_at) !== Date.parse(expected.received_at)) return 'evidence_mismatch';
  for (const key of Object.keys(evidenceSchema.shape) as (keyof Evidence)[]) {
    if (key !== 'received_at' && actual[key] !== expected[key]) return 'evidence_mismatch';
  }
}

/** Check the exact archived bytes before parsing. Never decode and reserialize to compute a digest. */
export async function inspectOriginal(
  bytes: Uint8Array, delivery: Pick<Evidence, 'sdi_id' | 'received_at' | 'sha256' | 'byte_length'>, scope: ReceiptScope,
): Promise<Evidence> {
  check(bytes instanceof Uint8Array && bytes.length === delivery.byte_length && bytes.length > 0 && bytes.length <= MAX_INVOICE_FILE_BYTES, 'length_mismatch');
  check(createHash('sha256').update(bytes).digest('hex') === delivery.sha256, 'digest_mismatch');
  // ZIP and binary CMS do not become XML merely because the filename changed.
  check(!(bytes[0] === 0x50 && bytes[1] === 0x4b) && bytes[0] !== 0x30, 'unsupported_container');
  const root = await parseXml(bytes).catch(() => { throw new ReviewError('invalid_xml'); });
  const doc = located(root);
  check(localName(root.name) === 'FatturaElettronica' && root.attributes?.versione === 'FPR12', 'unsupported_format');
  check(!hasTestModeMarker(root), 'test_document');
  const bodies = childrenOf(doc, 'FatturaElettronicaBody');
  check(bodies.length === 1, 'multi_body');
  check(await validDirectXml(bytes, new Date(delivery.received_at), 'incoming'), 'invalid_xml');
  const header = childAt(doc, 'FatturaElettronicaHeader');
  check(textAt(header, 'DatiTrasmissione', 'FormatoTrasmissione') === 'FPR12', 'unsupported_format');
  check(!childAt(header, 'SoggettoEmittente') && !childAt(header, 'TerzoIntermediarioOSoggettoEmittente'), 'unsupported_role');
  const buyer = childAt(header, 'CessionarioCommittente', 'DatiAnagrafici');
  const cf = textAt(buyer, 'CodiceFiscale');
  check(textAt(buyer, 'IdFiscaleIVA', 'IdPaese') === 'IT' && textAt(buyer, 'IdFiscaleIVA', 'IdCodice') === scope.buyer_vat
    && (cf === undefined || cf === scope.buyer_tax_code), 'buyer_mismatch');
  const supplier = childAt(header, 'CedentePrestatore', 'DatiAnagrafici', 'IdFiscaleIVA');
  const general = childAt(bodies[0], 'DatiGenerali', 'DatiGeneraliDocumento');
  return evidence({
    sdi_id: delivery.sdi_id, received_at: delivery.received_at, sha256: delivery.sha256, byte_length: bytes.length,
    body_count: 1, body_index: 1, format: 'FPR12', container: 'xml', issued_by: 'supplier', buyer_vat: scope.buyer_vat,
    supplier_country: textAt(supplier, 'IdPaese'), supplier_vat: textAt(supplier, 'IdCodice'),
    document_type: textAt(general, 'TipoDocumento'), date: textAt(general, 'Data'), number: textAt(general, 'Numero'),
  }, scope);
}

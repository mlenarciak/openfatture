/**
 * The contract between the API and the fatturapa worker (plan §3.7, §5.1, SEC-12): one Lambda, invoked
 * synchronously by the API only, that runs the untrusted or heavy FatturaPA work with no data access (no DynamoDB,
 * no Secrets Manager). The API sends JSON and gets JSON back; nothing here touches storage.
 *
 * - `validate`: L0 (the XSD, by libxml2 WebAssembly) and L1/L2 (the SdI-equivalent checks) of a file;
 * - `render_check`: render a derived invoice and validate the result, for previews and finalize;
 * - `pdf`: draw a courtesy copy from a verified canonical render, or a pro forma from a saved draft;
 * - `delivery_pdf`: print a transport document from the frozen parties, shipment and goods without prices.
 * - `self_invoice_example`: generate a marked foreign purchase example and validate it, without a live rendering mode.
 * - `parse`: bounded document headers, one summary per body and a validation report, with no arbitrary XML fragments;
 * - `inspect_receipt`: bounded RC or MC cross-check fields, without authenticating an external receipt;
 * - `unwrap` is reserved for later.
 *
 * Every payload stays under the 6 MB synchronous-invoke limit: the API forwards the file in the encoding it received
 * it in (text or base64), so the request is never larger than the API's own event, and a report lists at most
 * `MAX_REPORTED_ISSUES` issues. This module is types only: the API imports it without loading the worker.
 */
import type { CivilDate, ForeignPurchase, Invoice, InvoiceCriticalProfile } from '@openfatture/domain';
import type { InvoiceFormat, RenderChange, RenderIssue, RenderIssuer, SchemaId, ValidationIssue } from '@openfatture/fatturapa';

import type { DeliveryPdfRequest } from './delivery-paper.js';
export type { DeliveryPdfRequest };

export const WORKER_OPERATIONS = ['validate', 'render_check', 'parse', 'unwrap', 'pdf', 'delivery_pdf', 'inspect_receipt', 'self_invoice_example'] as const;
export type WorkerOperation = (typeof WORKER_OPERATIONS)[number];

/** Issues beyond this many are dropped (`truncated: true`), so a pathological file cannot overflow the response. */
export const MAX_REPORTED_ISSUES = 200;

interface Checked {
  /** The schemas to validate against (`selectInvoiceSchemas(...).schemas`). */
  readonly schemas: readonly SchemaId[];
  /** The latest allowed invoice date (00403): the API sends the send date, the earliest day SdI can receive the file. */
  readonly reception_date: CivilDate;
}
/** `xml` is text (a JSON string is Unicode, so it is read as UTF-8 whatever its declaration says); `xml_base64` the exact bytes. Exactly one. */
export type ValidateRequest = Checked & {
  readonly op: 'validate';
  readonly xml?: string;
  readonly xml_base64?: string;
  readonly file_name?: string;
  /** When set, the worker selects this list for a parsed FatturaElettronicaSemplificata. */
  readonly simplified_schemas?: readonly SchemaId[];
};
/** `invoice` is a derived invoice (`derive()`); the worker trusts it, since only the API can invoke it. */
export type SelfInvoiceExampleRequest = Checked & {
  readonly op: 'self_invoice_example'; readonly purchase: ForeignPurchase; readonly buyer: InvoiceCriticalProfile;
  readonly test_sequence?: number;
};

export type RenderCheckRequest = Checked & { readonly op: 'render_check'; readonly invoice: Invoice; readonly issuer: RenderIssuer; readonly number: string; readonly mode: 'test' | 'live' };
/** The API checks the stored render's tenant, size and digest. A pro forma never carries a number.
 * Only the saved, derived fields needed for display cross this boundary. */
export type PdfInvoice = Pick<Invoice, 'date' | 'type' | 'document_type' | 'customer_details' | 'customer_tax_ids' |
  'tax_regime' | 'lines' | 'altri_dati_gestionali' | 'social_security' | 'withholding_taxes' | 'stamp_duty' | 'notes' | 'vat_summary' |
  'totals' | 'payment' | 'delivery' | 'related_document' | 'references' | 'document_channel'>;
export const PDF_STATES = ['finalized', 'submitting', 'submitted', 'delivered', 'not_delivered', 'rejected', 'transmission_failed'] as const;
export type PdfRequest = { readonly op: 'pdf'; readonly updated: string; readonly invoice: PdfInvoice; readonly mode: 'live' | 'test'; readonly locale: 'it' | 'en' } & (
  | { readonly status: 'draft'; readonly issuer: RenderIssuer }
  | { readonly status: 'quote'; readonly issuer: RenderIssuer;
      readonly quote: { readonly reference: string; readonly valid_until: string; readonly quote_sha256: string } }
  | { readonly status: typeof PDF_STATES[number]; readonly number: string; readonly xml: string }
);
export const MAX_PDF_BYTES = 4 * 1024 * 1024; // 5.34 MiB base64, below the synchronous response limit.
export type ParseRequest = Omit<ValidateRequest, 'op'> & { readonly op: 'parse' };
export interface FileParty {
  country: string | null; vat_country: string | null; vat_number: string | null; tax_code: string | null; name: string | null;
}
export interface FileBody {
  index: number; document_type: string | null; currency: string | null; date: string | null; number: string | null;
  document_total: string | null; taxable: string | null; tax: string | null; summary_total: string | null;
  payable: string | null; due_date: string | null; rounding: string | null; attachment_count: number;
  payment_count: number;
  referenced_invoices: { number: string | null; date: string | null }[];
  has_discount: boolean; has_withholding: boolean; ordinary_vat?: boolean;
  tax_rows: { rate: string | null; nature: string | null; taxable: string | null; tax: string | null }[];
}
export interface FileInspection {
  root: string; format: string | null; signed: boolean; test_marker: boolean; issuer_role: string | null;
  supplier: FileParty; buyer: FileParty; tax_regime: string | null; transmitter: string | null; recipient_code: string | null;
  body_count: number; bodies: FileBody[]; truncated: boolean;
}
export interface ReceiptSummary {
  type: 'RC' | 'MC'; file_name: string; sha256: string; sdi_id: string; simulated_or_empty: boolean;
}
export type WorkerRequest = { readonly op: 'inspect_receipt'; readonly xml_base64: string } | ValidateRequest | SelfInvoiceExampleRequest | ParseRequest | RenderCheckRequest | PdfRequest | DeliveryPdfRequest | { readonly op: 'unwrap' };

export interface WorkerReport {
  readonly format?: InvoiceFormat;
  /** True when every schema passed and no L1/L2 rule failed. */
  readonly valid: boolean;
  readonly schemas: readonly { readonly schema: SchemaId; readonly valid: boolean }[];
  readonly issues: readonly ValidationIssue[];
  readonly truncated: boolean;
  /** The size of the file as validated (UTF-8 bytes for text). */
  readonly file_bytes: number;
}

export type WorkerResponse =
  | { readonly ok: true; readonly op: 'self_invoice_example'; readonly xml: string; readonly report: WorkerReport }
  | { readonly ok: true; readonly op: 'inspect_receipt'; readonly receipt: ReceiptSummary | null }
  | { readonly ok: true; readonly op: 'delivery_pdf'; readonly base64: string }
  | { readonly ok: false; readonly op: 'delivery_pdf'; readonly error: 'pdf_too_large' }
  | { readonly ok: true; readonly op: 'pdf'; readonly base64: string }
  | { readonly ok: false; readonly op: 'pdf'; readonly error: 'pdf_too_large' }
  | { readonly ok: true; readonly op: 'validate'; readonly report: WorkerReport }
  | { readonly ok: true; readonly op: 'parse'; readonly report: WorkerReport; readonly inspection: FileInspection | null }
  | { readonly ok: true; readonly op: 'render_check'; readonly xml: string; readonly report: WorkerReport; readonly warnings: readonly RenderIssue[]; readonly changes: readonly RenderChange[] }
  /** The renderer refused the invoice: nothing was rendered. */
  | { readonly ok: false; readonly op: 'render_check'; readonly error: 'render_failed'; readonly errors: readonly RenderIssue[]; readonly warnings: readonly RenderIssue[]; readonly changes: readonly RenderChange[] }
  | { readonly ok: false; readonly op: WorkerOperation | 'unknown'; readonly error: 'invalid_request' | 'not_implemented' };

/** How the API reaches the worker: a Lambda invoke when hosted, the handler in process when local or self-hosted. */
export type FatturapaWorker = (request: WorkerRequest) => Promise<WorkerResponse>;

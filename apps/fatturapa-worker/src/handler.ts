/**
 * The fatturapa worker's operations (`contract.ts`), as a plain async function: the Lambda entry (`lambda.ts`) wraps
 * it, and a local or self-hosted API calls it in process. It reads nothing and writes nothing: its only input is the
 * request, its only output the response.
 */
import { z } from 'zod';
import { civilDateSchema, foreignPurchaseInput, ForeignPurchaseError, invoiceCriticalProfileSchema } from '@openfatture/domain';
import { MAX_INVOICE_FILE_BYTES, renderInvoice, renderSelfInvoiceExample, ruleSourceOn, validateInvoiceXml, type RenderIssue, type ValidateOptions, type ValidationReport } from '@openfatture/fatturapa';
import { referenceSource, schemaIds } from '@openfatture/fatturapa/references';
import { deliveryPaper } from './delivery-paper.js';
import { inspectReceipt } from './receipt.js';
import { inspectDocument } from './inspection.js';
import { MAX_PDF_BYTES, PDF_STATES, type PdfRequest, MAX_REPORTED_ISSUES, WORKER_OPERATIONS, type RenderCheckRequest, type WorkerReport, type WorkerResponse } from './contract.js';

const checked = { schemas: z.array(z.enum(schemaIds)).min(1).max(schemaIds.length), reception_date: civilDateSchema };
/** Defence in depth: only the API can invoke the worker, but a malformed request is refused, never half-processed. */
const requestSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.enum(['validate', 'parse']), xml: z.string().optional(), xml_base64: z.base64().optional(), file_name: z.string().max(255).optional(), ...checked,
    simplified_schemas: checked.schemas.refine(ids => ids.every(id => referenceSource(id).root === 'FatturaElettronicaSemplificata')).optional(),
  })
    .refine(request => (request.xml === undefined) !== (request.xml_base64 === undefined)),
  z.strictObject({
    op: z.literal('self_invoice_example'), purchase: foreignPurchaseInput, buyer: invoiceCriticalProfileSchema,
    test_sequence: z.int().min(1).max(999999999).optional(), ...checked,
  }),
  z.object({ op: z.literal('render_check'), invoice: z.record(z.string(), z.unknown()), issuer: z.record(z.string(), z.unknown()), number: z.string().max(64), mode: z.enum(['test', 'live']), ...checked }),
  z.strictObject({
    op: z.literal('pdf'), updated: z.iso.datetime(), invoice: z.record(z.string(), z.unknown()), mode: z.enum(['test', 'live']), locale: z.enum(['it', 'en']),
    quote: z.strictObject({
      reference: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$/), valid_until: civilDateSchema,
      quote_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    }).optional(),
    status: z.enum(['draft', 'quote', ...PDF_STATES]), issuer: z.record(z.string(), z.unknown()).optional(),
    xml: z.string().min(1).max(MAX_INVOICE_FILE_BYTES).optional(), number: z.string().min(1).max(64).optional(),
  }).refine(request => {
    if (request.status === 'quote') return !!request.issuer && !request.xml && !request.number && !!request.quote &&
      request.invoice.type === 'invoice' && request.invoice.document_type === 'TD01' && typeof request.invoice.date === 'string' &&
      request.quote.valid_until >= request.invoice.date;
    if (request.quote) return false;
    return request.status === 'draft'
      ? !!request.issuer && !request.xml && !request.number : !!request.xml && !!request.number && !request.issuer;
  }),
  deliveryPaper,
  z.strictObject({ op: z.literal('inspect_receipt'), xml_base64: z.base64().min(4).max(4 * Math.ceil(262144 / 3)) }),
  z.object({ op: z.literal('unwrap') }),
]);

const opOf = (event: unknown) => {
  const op = (event as { op?: unknown } | null)?.op;
  return (WORKER_OPERATIONS as readonly unknown[]).includes(op) ? op as (typeof WORKER_OPERATIONS)[number] : 'unknown';
};

function report(result: ValidationReport, fileBytes: number): WorkerReport {
  return {
    valid: result.valid, ...(result.format ? { format: result.format } : {}), schemas: result.schemas.map(({ schema, valid }) => ({ schema, valid })),
    issues: result.issues.slice(0, MAX_REPORTED_ISSUES), truncated: result.issues.length > MAX_REPORTED_ISSUES, file_bytes: fileBytes,
  };
}

async function validate(xml: string | Uint8Array, options: ValidateOptions): Promise<WorkerReport> {
  const bytes = typeof xml === 'string' ? Buffer.byteLength(xml, 'utf8') : xml.byteLength;
  return report(await validateInvoiceXml(xml, options), bytes);
}

async function renderCheck(request: RenderCheckRequest): Promise<WorkerResponse> {
  const rendered = renderInvoice({ invoice: request.invoice, issuer: request.issuer, number: request.number, mode: request.mode });
  // Both the stateless render endpoint and the invoice lifecycle consume these notices.
  const dated = (issue: RenderIssue) => issue.source_url ? { ...issue, source_url: ruleSourceOn(issue.source_url, request.reception_date) } : issue;
  const warnings = rendered.warnings.map(dated);
  if (!rendered.ok) return { ok: false, op: 'render_check', error: 'render_failed', errors: rendered.errors.map(dated), warnings, changes: rendered.changes };
  return {
    ok: true, op: 'render_check', xml: rendered.xml, warnings, changes: rendered.changes,
    report: await validate(rendered.xml, { schemas: request.schemas, reception_date: request.reception_date, pointers: rendered.pointers }),
  };
}

export async function handle(event: unknown): Promise<WorkerResponse> {
  const parsed = requestSchema.safeParse(event);
  if (!parsed.success) return { ok: false, op: opOf(event), error: 'invalid_request' };
  const request = parsed.data;
  switch (request.op) {
    case 'parse':
    case 'validate': {
      const xml = request.xml ?? new Uint8Array(Buffer.from(request.xml_base64!, 'base64'));
      const options = {
        schemas: request.schemas, reception_date: request.reception_date,
        ...(request.simplified_schemas ? { simplified_schemas: request.simplified_schemas } : {}),
        ...(request.file_name !== undefined ? { file: { name: request.file_name } } : {}),
      };
      const report = await validate(xml, options);
      return request.op === 'parse' ? { ok: true, op: 'parse', report, inspection: await inspectDocument(xml) }
        : { ok: true, op: 'validate', report };
    }
    case 'inspect_receipt': return { ok: true, op: request.op, receipt: await inspectReceipt(Buffer.from(request.xml_base64, 'base64')) };
    case 'self_invoice_example': {
      let xml: string;
      try {
        xml = renderSelfInvoiceExample({ purchase: request.purchase, buyer: request.buyer, as_of: request.reception_date,
          ...(request.test_sequence !== undefined && { test_sequence: request.test_sequence }) }).xml;
      } catch (error) {
        if (error instanceof RangeError || error instanceof ForeignPurchaseError || error instanceof z.ZodError) {
          return { ok: false, op: request.op, error: 'invalid_request' };
        }
        throw error;
      }
      return { ok: true, op: request.op, xml,
        report: await validate(xml, { schemas: request.schemas, reception_date: request.reception_date }) };
    }
    case 'render_check': return renderCheck(request as unknown as RenderCheckRequest);
    case 'delivery_pdf':
    case 'pdf': {
      const bytes = request.op === 'delivery_pdf' ? await (await import('../pdf/delivery.js')).renderDelivery(request)
        : await (await import('../pdf/render.js')).renderPdf(request as unknown as PdfRequest);
      if (bytes.length > MAX_PDF_BYTES) return { ok: false, op: request.op, error: 'pdf_too_large' };
      return { ok: true, op: request.op, base64: bytes.toString('base64') };
    }
    default: return { ok: false, op: request.op, error: 'not_implemented' };
  }
}

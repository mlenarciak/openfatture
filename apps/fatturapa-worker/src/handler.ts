/**
 * The fatturapa worker's operations (`contract.ts`), as a plain async function: the Lambda entry (`lambda.ts`) wraps
 * it, and a local or self-hosted API calls it in process. It reads nothing and writes nothing: its only input is the
 * request, its only output the response.
 */
import { z } from 'zod';
import { civilDateSchema } from '@openfatture/domain';
import { renderInvoice, ruleSourceOn, validateInvoiceXml, type RenderIssue, type ValidateOptions, type ValidationReport } from '@openfatture/fatturapa';
import { referenceSource, schemaIds } from '@openfatture/fatturapa/references';
import { MAX_REPORTED_ISSUES, WORKER_OPERATIONS, type RenderCheckRequest, type WorkerReport, type WorkerResponse } from './contract.js';

const checked = { schemas: z.array(z.enum(schemaIds)).min(1).max(schemaIds.length), reception_date: civilDateSchema };
/** Defence in depth: only the API can invoke the worker, but a malformed request is refused, never half-processed. */
const requestSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('validate'), xml: z.string().optional(), xml_base64: z.base64().optional(), file_name: z.string().max(255).optional(), ...checked,
    simplified_schemas: checked.schemas.refine(ids => ids.every(id => referenceSource(id).root === 'FatturaElettronicaSemplificata')).optional(),
  })
    .refine(request => (request.xml === undefined) !== (request.xml_base64 === undefined)),
  z.object({ op: z.literal('render_check'), invoice: z.record(z.string(), z.unknown()), issuer: z.record(z.string(), z.unknown()), number: z.string().max(64), mode: z.enum(['test', 'live']), ...checked }),
  z.object({ op: z.enum(['parse', 'unwrap', 'pdf']) }),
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
    case 'validate': {
      const xml = request.xml ?? new Uint8Array(Buffer.from(request.xml_base64!, 'base64'));
      const options = {
        schemas: request.schemas, reception_date: request.reception_date,
        ...(request.simplified_schemas ? { simplified_schemas: request.simplified_schemas } : {}),
        ...(request.file_name !== undefined ? { file: { name: request.file_name } } : {}),
      };
      return { ok: true, op: 'validate', report: await validate(xml, options) };
    }
    case 'render_check': return renderCheck(request as unknown as RenderCheckRequest);
    default: return { ok: false, op: request.op, error: 'not_implemented' };
  }
}

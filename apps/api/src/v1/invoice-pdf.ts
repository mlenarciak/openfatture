import { createHash } from 'node:crypto';
import type { Invoice } from '@openfatture/domain';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { MAX_PDF_BYTES, type DeliveryPdfRequest, type PdfInvoice, type PdfRequest } from '@openfatture/fatturapa-worker/contract';
import { pdfKey, renderKey, retainedUntil, type FiscalArchive, type StoredArtifact } from '../artifacts.js';
import { documentOf, type InvoiceRecord, type TenantScope } from '../repo/index.js';
import { archiveKey } from '../sdi/storage.js';
import type { CompanyAccess } from './auth.js';
import { ProblemError } from './errors/problem.js';
import type { LifecycleHelpers, LifecycleOptions } from './invoice-lifecycle.js';
import { idParams } from './invoices.js';
import { problemResponses } from './schemas.js';
import { callWorker } from './worker.js';

export type PdfOptions = Pick<LifecycleOptions, 'now' | 'worker' | 'artifacts' | 'storage'> & { fiscalArchive?: FiscalArchive };

const pdfLinkSchema = () => z.object({
  object: z.literal('artifact_link'), artifact: z.enum(['pdf', 'proforma']), file_name: z.string(),
  url: z.url(), expires_at: z.iso.datetime(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).meta({ id: 'InvoicePdfLink', description: 'One private PDF link. Fetch it without credentials within five minutes. Never log the URL.',
  examples: [{ object: 'artifact_link', artifact: 'pdf', file_name: 'FV-2026-7.pdf', sha256: 'a'.repeat(64),
    url: 'https://storage.example.invalid/document.pdf', expires_at: '2026-12-11T09:23:00.000Z' }] });
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const seconds = 300;
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

/** Do not pass client metadata, notes about a client stored outside the invoice, or the customer's email to the worker. */
export function printFields(d: Invoice): PdfInvoice {
  const customer = { ...d.customer_details };
  if ('email' in customer) delete customer.email;
  return { type: d.type, document_type: d.document_type, date: d.date, customer_details: customer, customer_tax_ids: d.customer_tax_ids,
    tax_regime: d.tax_regime, lines: d.lines, social_security: d.social_security, withholding_taxes: d.withholding_taxes,
    stamp_duty: d.stamp_duty, notes: d.notes, vat_summary: d.vat_summary, totals: d.totals, payment: d.payment, delivery: d.delivery,
    altri_dati_gestionali: d.altri_dati_gestionali, related_document: d.related_document, references: d.references, document_channel: d.document_channel };
}

/** A read for rendering never hands out XML. It cannot consume a number, mark it exported, send or mutate the ledger. */
async function sourceXml(options: PdfOptions, scope: TenantScope, record: InvoiceRecord) {
  const canonical = record.artifacts?.canonical;
  if (!canonical) throw new ProblemError('invoice_not_finalized');
  const key = renderKey(scope.company, record.livemode, canonical.sha256);
  if (key !== canonical.key) throw new Error('Invalid canonical render address');
  const check = (text: string | undefined, ref: StoredArtifact) => {
    if (!text || Buffer.byteLength(text) !== ref.bytes || hash(text) !== ref.sha256) throw new Error('Invalid PDF source');
    return text;
  };
  if (await options.artifacts.exists(key)) return check(await options.artifacts.read(key), canonical);
  if (options.now() < retainedUntil(key, canonical.created)) throw new Error('Missing canonical render within retention');

  // Past Workspace retention an issued direct-channel invoice can still have an archived original.
  // Never substitute a current profile, a previous revision or a different transmission.
  const archive = options.fiscalArchive;
  const sdi = record.sdi;
  if (record.livemode && archive?.read && sdi?.adapter === 'sdi-direct' && !sdi.operator_alarm &&
      ['delivered', 'not_delivered', 'rejected'].includes(record.status)) {
    const attempts = await options.storage.repository.transmissions(scope, record.id);
    const attempt = attempts.find(t => t.attempt.number === sdi.best_attempt)?.attempt;
    const type = record.status === 'delivered' ? 'RC' : record.status === 'not_delivered' ? 'MC' : 'NS';
    if (attempt?.invoice_id === record.id && attempt.adapter === 'sdi-direct' && attempt.prepared &&
        attempt.state === record.status && attempt.file_name === sdi.file_name && attempt.sdi_id === sdi.sdi_id &&
        !attempt.hash_mismatch && !attempt.operator_alarm && attempt.notifications[0]?.type === type) {
      const digest = attempt.prepared.sha256;
      const archived = archiveKey(type === 'NS' ? 'rejected' : 'issued', scope.company, digest);
      if (await archive.exists(archived)) return check(await archive.read(archived), { key: archived, sha256: digest, bytes: attempt.prepared.bytes });
    }
  }
  throw new ProblemError('artifact_unavailable');
}

export async function renderPdf(options: PdfOptions, input: PdfRequest | DeliveryPdfRequest) {
  const response = await callWorker(options.worker, input);
  if (!response.ok && response.error === 'pdf_too_large') throw new ProblemError('payload_too_large');
  if (!response.ok || response.op !== input.op) throw new Error('Invalid PDF worker response');
  const bytes = Buffer.from(response.base64, 'base64');
  if (bytes.length > MAX_PDF_BYTES || bytes.toString('base64') !== response.base64 ||
      bytes.toString('ascii', 0, 5) !== '%PDF-' || !bytes.subarray(-16).toString().trimEnd().endsWith('%%EOF')) throw new Error('Invalid PDF attachment');
  return bytes;
}

/** One source and one validation path for both the PDF download and the attachment in an unsent draft. */
export async function issuedPdf(options: PdfOptions, scope: TenantScope, record: InvoiceRecord, locale: PdfRequest['locale']) {
  const n = record.numbering;
  if (!n || record.status === 'draft' || record.status === 'voided') throw new ProblemError('invoice_not_finalized');
  const bytes = await renderPdf(options, { op: 'pdf', locale, mode: scope.mode, updated: record.updated, invoice: printFields(documentOf(record)),
    status: record.status, number: n.number, xml: await sourceXml(options, scope, record) });
  const name = (n.series_code + '-' + n.year + '-' + n.number + '.pdf').replace(/[^A-Za-z0-9._-]/g, '_');
  return { bytes, name: record.livemode ? name : 'TEST-' + name };
}

/** Hosted and local PDF responses share one size, tenant, digest and private-link policy. */
export async function deliverPdf(options: PdfOptions, scope: TenantScope, reply: FastifyReply, locale: PdfRequest['locale'],
  artifact: 'pdf' | 'proforma' | 'quote' | 'delivery_note', bytes: Buffer, name: string, redirect?: string, recheck?: () => Promise<void>) {
  reply.header('OpenFatture-Artifact', artifact).header('Content-Language', locale).header('Cache-Control', 'private, no-store');
  if (!options.artifacts.putPdf) {
    return reply.type('application/pdf').header('Content-Disposition', 'attachment; filename="' + name + '"').send(bytes);
  }
  const saved = await options.artifacts.putPdf({ company: scope.company, livemode: scope.mode === 'live', bytes });
  if (saved.key !== pdfKey(scope.company, scope.mode === 'live', hash(bytes)) || saved.sha256 !== hash(bytes) || saved.bytes !== bytes.length) throw new Error('Invalid PDF storage reference');
  await recheck?.();
  const url = await options.artifacts.downloadUrl(saved.key, name, seconds);
  if (!url) throw new Error('Missing PDF link');
  if (redirect !== 'false') return reply.code(302).header('Location', url).send();
  return reply.type('application/json; charset=utf-8').send({
    object: 'artifact_link', artifact, file_name: name, url, sha256: saved.sha256, expires_at: new Date(options.now().getTime() + seconds * 1000).toISOString(),
  });
}

type Readers = Pick<LifecycleHelpers, 'authorized' | 'read' | 'scopeOf' | 'matches'> & {
  staleness: (access: CompanyAccess, record: InvoiceRecord, scope?: Awaited<ReturnType<LifecycleHelpers['scopeOf']>>) => Promise<boolean>;
};

export function invoicePdfRoutes(app: FastifyInstance, options: PdfOptions, readers: Readers) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const link = pdfLinkSchema();
  for (const draft of [false, true]) {
    const artifact = draft ? 'proforma' as const : 'pdf' as const;
    api.get(draft ? '/invoices/:id/proforma.pdf' : '/invoices/:id/pdf', {
      exposeHeadRoute: false,
      schema: {
        operationId: draft ? 'retrieveInvoiceProforma' : 'retrieveInvoicePdf', tags: ['Invoices'],
        summary: draft ? 'Download an unnumbered pro forma PDF' : 'Download an invoice PDF',
        'x-i18n': { it: { summary: draft ? 'Scarica la pro forma in PDF' : 'Scarica la fattura in PDF' } },
        description: (draft
          ? 'An unnumbered, non-fiscal pro forma for a saved draft. Save the draft again if derivation_stale is true. '
          : 'A courtesy copy of a numbered invoice, including its current SdI status. Uses the stored invoice and historical XML. ') +
          'Test documents are watermarked on every page. This read leaves `exported_at`, `artifacts.canonical.downloaded_at` and numbering unchanged. It never submits to SdI or emails a customer. Pass If-Match to require a specific version. Hosted, follow the 302 without forwarding credentials, or request the link as JSON with redirect=false. Local stores stream application/pdf.',
        security, 'x-openfatture-scopes': ['invoices:read'], 'x-openfatture-localised': true,
        'x-openfatture-response-headers': { 200: ['OpenFatture-Artifact', 'Content-Disposition'], 302: ['Location', 'OpenFatture-Artifact'] },
        headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional(), 'if-match': z.string().optional() }),
        params: idParams, querystring: z.object({ redirect: z.enum(['true', 'false']).optional().describe('Use false for a five-minute link as JSON when hosted.') }),
        response: {
          200: { description: 'A private download link, or the PDF itself without object storage.', content: {
            'application/json': { schema: link }, 'application/pdf': { schema: z.string().meta({ format: 'binary' }) },
          } },
          302: z.null().describe('Download the PDF using the temporary URL in Location.'), ...problemResponses,
        },
      },
    }, async (request, reply) => {
      const access = await readers.authorized(request, 'invoices.read');
      const { scope, mode } = access;
      const record = await readers.read(scope, request.params.id);
      if (record.id !== request.params.id || record.livemode !== (mode === 'live')) throw new ProblemError('resource_not_found');
      readers.matches(request, record);
      const locale = request.locale!;
      let bytes: Buffer;
      let name: string;
      if (draft) {
        if (record.status !== 'draft') throw new ProblemError('invoice_not_draft');
        const current = await readers.scopeOf(access);
        if (await readers.staleness(access, record, current)) throw new ProblemError('validation_failed', { errors: [{
          pointer: '', code: 'draft_stale', detail: locale === 'it' ? 'Aggiorna e salva la bozza prima di scaricare la pro forma.' : 'Review and save the draft again before downloading the pro forma.',
        }] });
        const { identity, seat, rea, tax_regime } = current.profile;
        bytes = await renderPdf(options, { op: 'pdf', locale, mode, updated: record.updated, invoice: printFields(documentOf(record)),
          status: 'draft', issuer: { identity, seat, rea, tax_regime } });
        name = (record.livemode ? '' : 'TEST-') + 'Pro-forma-' + record.id.slice(-8) + '.pdf';
      } else {
        ({ name, bytes } = await issuedPdf(options, scope, record, locale));
      }
      // Rendering can span an access change, a correction, or the arrival of a receipt.
      const current = await readers.authorized(request, 'invoices.read');
      if (current.scope.company !== scope.company || current.scope.account !== scope.account || current.mode !== mode) throw new ProblemError('access_changed');
      const latest = await readers.read(current.scope, record.id);
      if (latest.version !== record.version || latest.id !== record.id || latest.livemode !== record.livemode ||
          (draft && await readers.staleness(current, latest))) throw new ProblemError('precondition_failed');
      return deliverPdf(options, scope, reply, locale, artifact, bytes, name, request.query.redirect);
    });
  }
}

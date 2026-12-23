import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { digestOf, author } from './commercial.js';
import { noteId } from './delivery-notes-schema.js';
import { damaged, readNote } from './delivery-notes-store.js';
import { ProblemError } from './errors/problem.js';
import { deliverPdf, renderPdf, type PdfOptions } from './invoice-pdf.js';
import { digest } from './invoice-files.js';
import { problemResponses } from './schemas.js';

const link = z.object({
  object: z.literal('artifact_link'), artifact: z.literal('delivery_note'), file_name: z.string(),
  url: z.url(), expires_at: z.iso.datetime(), sha256: digest,
}).meta({ id: 'DeliveryNotePdfLink', description: 'Private link to a DDT. Fetch it without credentials. Never log the URL.',
  examples: [{ object: 'artifact_link', artifact: 'delivery_note', file_name: 'TEST-OF-DDT-2026-000001-v2.pdf', sha256: 'a'.repeat(64),
    url: 'https://storage.example.invalid/delivery.pdf', expires_at: '2026-12-11T09:23:00.000Z' }] });

export function deliveryPdfRoutes(app: FastifyInstance, options: PdfOptions, refresh: (request: FastifyRequest) => Promise<void>) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  api.get('/delivery_notes/:id/pdf', {
    exposeHeadRoute: false,
    schema: {
      operationId: 'retrieveDeliveryNotePdf', summary: 'Print a delivery note without prices', tags: ['Invoices'],
      'x-i18n': { it: { summary: 'Stampa un DDT senza prezzi' } },
      description: 'Print a DDT with the parties and shipment as recorded. Specify version to reject a stale print request. Test, draft and cancelled documents are marked on every page. Check the latest state before handing out a copy. Request redirect=false for a private five-minute link or follow a redirect without credentials. Local storage streams the PDF.',
      security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }], 'x-openfatture-scopes': ['delivery_notes:read'], 'x-openfatture-localised': true,
      'x-openfatture-response-headers': { 200: ['OpenFatture-Artifact', 'Content-Disposition'], 302: ['Location', 'OpenFatture-Artifact'] },
      headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
      params: z.object({ id: noteId }), querystring: z.object({ redirect: z.enum(['true', 'false']).optional(),
        version: z.string().regex(/^[1-9]\d{0,8}$/).optional().describe('Require this revision of the delivery note. A changed document returns 412.') }),
      response: {
        200: { description: 'Temporary link or local PDF.', content: {
          'application/json': { schema: link }, 'application/pdf': { schema: z.string().meta({ format: 'binary' }) },
        } },
        302: z.null().describe('Download the PDF using the temporary URL in Location.'), ...problemResponses,
      },
    },
  }, async (request, reply) => {
    const access = async () => {
      const current = await companyAccess(request, options.storage.repository);
      requirePermission(current.subject, 'delivery_notes.read');
      return current;
    };
    const ctx = await access();
    const { scope } = ctx;
    const source = await readNote(options.storage, scope, request.params.id);
    if (request.query.version && request.query.version !== String(source.version)) throw new ProblemError('precondition_failed');
    const before = digestOf(source);
    const recheck = async () => {
      await refresh(request);
      const current = await access();
      if (current.scope.company !== scope.company || current.scope.account !== scope.account || current.mode !== ctx.mode ||
          digestOf(author(current)) !== digestOf(author(ctx))) throw new ProblemError('access_changed');
      if (digestOf(await readNote(options.storage, current.scope, source.id)) !== before) throw new ProblemError('precondition_failed');
    };
    const locale = request.locale!;
    const { identity, seat, rea } = source.issuer;
    if (!identity.name.denomination) throw damaged();
    const { status, terms_sha256, number, reference, buyer, details: { date, shipping, lines } } = source;
    const bytes = await renderPdf(options, {
      op: 'delivery_pdf', locale, mode: scope.mode, updated: source.updated.at, revision: source.version,
      status, terms_sha256, number, reference, buyer, date, shipping,
      issuer: { name: identity.name.denomination, vat_number: identity.vat_number, tax_code: identity.tax_code, address: seat, rea },
      lines: lines.map(({ description, item_code, unit, quantity }) => ({ description, item_code, unit, quantity })),
    });
    await recheck();
    const name = (source.livemode ? '' : 'TEST-') + (status === 'cancelled' ? 'ANNULLATO-' : '') +
      (number ?? 'DDT-' + source.id.slice(-8)) + '-v' + source.version + '.pdf';
    return deliverPdf(options, scope, reply as FastifyReply, locale, 'delivery_note', bytes, name, request.query.redirect, recheck);
  });
}

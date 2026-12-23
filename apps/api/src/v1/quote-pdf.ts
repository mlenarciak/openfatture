import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { issuerIdentitySchema } from '@openfatture/domain';
import { z } from 'zod';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { digestOf, author } from './commercial.js';
import { ProblemError } from './errors/problem.js';
import { deliverPdf, printFields, renderPdf, type PdfOptions } from './invoice-pdf.js';
import { digest } from './invoice-files.js';
import { quoteId } from './quotes-schema.js';
import { documentOfQuote, readQuote } from './quotes-store.js';
import { problemResponses } from './schemas.js';

const link = z.object({
  object: z.literal('artifact_link'), artifact: z.literal('quote'), file_name: z.string(),
  url: z.url(), expires_at: z.iso.datetime(), sha256: digest,
}).meta({ id: 'QuotePdfLink', description: 'Private link to a commercial offer. Fetch it without credentials. Never log the URL.',
  examples: [{ object: 'artifact_link', artifact: 'quote', file_name: 'TEST-Preventivo-7R5T0YXK.pdf', sha256: 'a'.repeat(64),
    url: 'https://storage.example.invalid/quote.pdf', expires_at: '2026-12-11T09:23:00.000Z' }] });

export function quotePdfRoutes(app: FastifyInstance, options: PdfOptions, refresh: (request: FastifyRequest) => Promise<void>) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  api.get('/quotes/:id/pdf', {
    exposeHeadRoute: false,
    schema: {
      operationId: 'retrieveQuotePdf', summary: 'Download the original quote', tags: ['Invoices'],
      'x-i18n': { it: { summary: 'Scarica il preventivo originale in PDF' } },
      description: 'The immutable offer with commercial reference, validity and terms digest, independent of later decisions or changes. Test copies are marked on every page. Check the current quote separately before sharing. Hosted, request a private five-minute link with redirect=false, or follow the redirect without credentials. Local storage streams the PDF.',
      security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }], 'x-openfatture-scopes': ['quotes:read'], 'x-openfatture-localised': true,
      'x-openfatture-response-headers': { 200: ['OpenFatture-Artifact', 'Content-Disposition'], 302: ['Location', 'OpenFatture-Artifact'] },
      headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
      params: z.object({ id: quoteId }), querystring: z.object({ redirect: z.enum(['true', 'false']).optional() }),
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
      requirePermission(current.subject, 'quotes.read');
      return current;
    };
    const ctx = await access();
    const { scope } = ctx;
    const source = await readQuote(options.storage, scope, request.params.id);
    const recheck = async () => {
      await refresh(request);
      const current = await access();
      if (current.scope.company !== scope.company || current.scope.account !== scope.account || current.mode !== ctx.mode ||
          digestOf(author(current)) !== digestOf(author(ctx))) throw new ProblemError('access_changed');
      const latest = await readQuote(options.storage, current.scope, source.id);
      if (latest.quote_sha256 !== source.quote_sha256) throw new ProblemError('precondition_failed');
    };
    const { reference, valid_until, quote_sha256 } = source;
    const locale = request.locale!;
    const { payment, ...document } = printFields(documentOfQuote(source));
    // Retain prospective terms while omitting the bank account from a commercial offer.
    const invoice = payment ? { ...document, payment: { ...payment, iban: undefined } } : document;
    const bytes = await renderPdf(options, {
      op: 'pdf', locale, mode: scope.mode, updated: source.created, invoice, status: 'quote',
      issuer: { ...source.issuer, identity: issuerIdentitySchema.parse(source.issuer.identity) },
      quote: { reference, valid_until, quote_sha256 },
    });
    await recheck();
    const name = (source.livemode ? '' : 'TEST-') + 'Preventivo-' + source.id.slice(-8) + '.pdf';
    return deliverPdf(options, scope, reply as FastifyReply, locale, 'quote', bytes, name, request.query.redirect, recheck);
  });
}

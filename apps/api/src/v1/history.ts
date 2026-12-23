import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import type { ArtifactStore } from '../artifacts.js';
import type { Storage } from '../repo/index.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { ProblemError } from './errors/problem.js';
import {
  download, exportId, exportQuery, exportRequest, historyEntry, importId, importList, importRequest, listQuery, manifest, snapshot,
} from './history-schema.js';
import { atSequence, createSnapshot, head, pageOfManifest, readEvidence, readImport, writeImport } from './history-store.js';
import { fileRoute } from './invoice-files.js';
import { json, problemResponses } from './schemas.js';

const headers = z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() });
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const spec = (operationId: string, summary: string, it: string, description: string, write = false) => ({
  operationId, summary, 'x-i18n': { it: { summary: it } }, description, tags: ['History'], security, headers,
  'x-openfatture-scopes': write ? ['exports:read', 'invoice_imports:write'] : ['exports:read'],
});

export function historyRoutes(app: FastifyInstance, { storage, artifacts, worker, now }: {
  storage: Storage; artifacts: ArtifactStore; worker: FatturapaWorker | undefined; now: () => Date;
}) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;
  async function access(request: FastifyRequest, reply: FastifyReply, write = false) {
    reply.header('Cache-Control', 'private, no-store');
    const ctx = await companyAccess(request, repo);
    requirePermission(ctx.subject, 'exports.read');
    if (write) requirePermission(ctx.subject, 'invoice_imports.write');
    return ctx;
  }

  api.post('/invoice_imports', {
    ...fileRoute,
    schema: {
      ...spec('createInvoiceImport', 'Import historical evidence', 'Importa i documenti storici',
        'One provider record per request. Include exact original bytes and optional attempts, notices, associated metadata and register expectations. Max 4 MiB decoded across all files. Requires both scopes. A retry of the same bundle returns the immutable record and can restore missing working files. Revisions append. No dispatch, number, purchase, verified outcome or statutory preservation is created.', true),
      body: importRequest,
      response: { 201: json('Import recorded.', historyEntry), 200: json('Exact repeat.', historyEntry), ...problemResponses },
    },
  }, async (request, reply) => {
    const ctx = await access(request, reply, true);
    const imported = await writeImport(repo, ctx, request.body, artifacts, worker, now(), request.locale!);
    return reply.code(imported.created ? 201 : 200).send(imported.data);
  });

  api.get('/invoice_imports', {
    schema: {
      ...spec('listInvoiceImports', 'List imported records', 'Elenca i documenti importati',
        'All immutable revisions, newest first. Pass next_before as before to continue. Only the latest revision per source and reference counts in a reconciliation.'),
      'x-openfatture-default-sort': 'sequence desc',
      querystring: listQuery, response: { 200: json('History entries.', importList), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { before, limit } = request.query;
    const { entries } = await head(repo, scope);
    if (before && before > entries + 1) throw new ProblemError('invalid_cursor');
    const first = before ? before - 1 : entries;
    const data = await Promise.all(Array.from({ length: Math.min(first, limit) }, (_, i) => atSequence(repo, scope, first - i)));
    return { object: 'list' as const, data, has_more: first > limit, next_before: first > limit ? first - limit + 1 : null };
  });

  api.get('/invoice_imports/:id', {
    schema: {
      ...spec('retrieveInvoiceImport', 'Retrieve a historical record', 'Leggi un documento storico',
        'Includes independent checks, former provider claims and file digests. Source status is unverified even when the XML validates.'),
      params: z.object({ id: importId }), response: { 200: json('One import revision.', historyEntry), ...problemResponses },
    },
  }, async (request, reply) => readImport(repo, (await access(request, reply)).scope, request.params.id));

  api.get('/invoice_imports/:id/files/:index', {
    schema: {
      ...spec('retrieveInvoiceImportFile', 'Download original evidence', 'Scarica un file storico',
        'Retrieve the original at index 0 or a supporting file by its index. Working copies expire after 90 days in test and 400 in live. Keep your own originals.'),
      params: z.object({ id: importId, index: z.coerce.number().int().min(0).max(15) }),
      response: { 200: json('Verified working copy in base64.', download), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    const { id, index } = request.params;
    const file = (await readImport(repo, scope, id)).files[index];
    if (!file || file.index !== index) throw new ProblemError('resource_not_found');
    return { object: 'import_file' as const, id, file, content_base64: await readEvidence(scope, artifacts, file) };
  });

  api.post('/exports', {
    schema: {
      ...spec('createHistoryExport', 'Freeze an import manifest', 'Fissa il manifesto dello storico',
        'Capture the current journal head. Later imports and revisions stay outside this snapshot. Includes imported records only. File availability is checked separately when reading a page.'),
      body: exportRequest, response: { 201: json('Export checkpoint.', snapshot), ...problemResponses },
    },
  }, async (request, reply) => reply.code(201).send(await createSnapshot(repo, await access(request, reply), now())));

  api.get('/exports/:id', {
    schema: {
      ...spec('retrieveHistoryExport', 'Read an import manifest', 'Leggi il manifesto dello storico',
        'Read in sequence order. Request the next page using next_after as after. Verify each record and file digest, all revisions and the final root. The unavailable list is evaluated at read time.'),
      'x-openfatture-default-sort': 'sequence asc',
      params: z.object({ id: exportId }), querystring: exportQuery, response: { 200: json('Manifest page.', manifest), ...problemResponses },
    },
  }, async (request, reply) => {
    const { scope } = await access(request, reply);
    return pageOfManifest(repo, scope, artifacts, request.params.id, request.query.after, request.query.limit);
  });
}

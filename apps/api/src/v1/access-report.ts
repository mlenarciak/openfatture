import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { COMPANY_ID, type Repository } from '../repo/index.js';
import { project } from './access-report-projection.js';
import { accessReport, accessSnapshot } from './access-report-schema.js';
import { changed, collect, tooLarge, type AccessReview } from './access-report-sources.js';
import { accessManager } from './auth.js';
import { requirePermission } from './authz.js';
import { canonical } from './canonical.js';
import { ProblemError } from './errors/problem.js';
import type { V1Options } from './index.js';
import { sha256 } from './invoice-files.js';
import { json, problemResponses } from './schemas.js';

async function permission(request: FastifyRequest, repo: Repository, company: string): Promise<AccessReview> {
  if (request.principal?.type !== 'session') throw new ProblemError('permission_denied');
  const header = request.headers['openfatture-company'];
  if (header !== undefined && header !== company) throw new ProblemError('company_mismatch');
  const access = await accessManager(request, repo, 'members:read', company);
  if (access.subject.kind !== 'person') throw new ProblemError('permission_denied');
  requirePermission(access.subject, 'installations.read');
  requirePermission(access.subject, 'webhooks.manage');
  const { test, live } = access.scopes;
  return { reviewer: request.principal.subject, account: access.account, company: access.scope,
    accountKeys: !!access.subject.account_role, modes: live ? [test, live] : [test] };
}

/** A bounded, repeatable observation. Do not retain, publish or use it to authorize a later mutation. */
export function accessReportRoutes(app: FastifyInstance, { storage, now = () => new Date() }: V1Options) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  api.get('/companies/:company/access_report', {
    schema: {
      tags: ['Team'], security: [{ session: [] }], 'x-openfatture-scopes': [], operationId: 'retrieveAccessReport',
      summary: 'Review access before offboarding', 'x-i18n': { it: { summary: 'Verifica gli accessi prima di una revoca' } },
      description: 'Owner or administrator session only. Shared team, management grants and applications, operational keys and webhooks in the covered modes. Default covers both modes for a real company. A sandbox or an explicit test selection limits mode-specific data to test. Only account administrators see account keys. Compare coverage, grant status, parent links and role expiry. No email, key fragments, webhook URLs or secrets. Two consistent reads must agree. On 409 refresh. Over 5,000 rows, 12 MiB of sources or 3 MiB of output returns 422 without partial results.',
      headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
      params: z.object({ company: z.string().regex(COMPANY_ID).describe('The company whose access to review.') }),
      response: { 200: json('Access inventory and checksum.', accessReport), ...problemResponses },
    },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const check = () => permission(request, storage.repository, request.params.company);
    const review = await check();
    const first = project(review, await collect(storage, review), now().getTime());
    const verify = await collect(storage, review);
    const current = await check();
    const asOf = now();
    if (canonical(review) !== canonical(current) || canonical(first) !== canonical(project(current, verify, asOf.getTime()))) throw changed();
    const snapshot = accessSnapshot.parse({ ...first, as_of: asOf.toISOString() });
    const result = { ...snapshot, sha256: sha256(canonical(snapshot)) };
    if (Buffer.byteLength(JSON.stringify(result)) > 3 * 1024 * 1024) throw tooLarge();
    return result;
  });
}

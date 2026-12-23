import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  ACCOUNT_ID, COMPANY_ID, COMPANY_ROLES, directBindingKey, employeeScopes, subject,
} from '../repo/index.js';
import { companyAccess } from './auth.js';
import { authorize, requireLiveActivated } from './authz.js';
import { canonical } from './canonical.js';
import { ProblemError } from './errors/problem.js';
import type { V1Options } from './index.js';
import { sha256 } from './invoice-files.js';
import { json, problemResponses } from './schemas.js';

const workspace = z.object({
  object: z.literal('live_workspace'), livemode: z.literal(true), subject,
  account: z.string().regex(ACCOUNT_ID), company: z.string().regex(COMPANY_ID),
  role: z.enum(COMPANY_ROLES), scopes: employeeScopes.nullable(),
  access_expires_at: z.iso.datetime().nullable(),
  profile_version: z.int().positive().nullable().describe('Only visible with company read permission.'),
  revision: z.string().regex(/^[a-f0-9]{64}$/).describe('Opaque snapshot comparison value. Never accepts or authorizes a request.'),
}).meta({ id: 'LiveWorkspace', examples: [{
  object: 'live_workspace', livemode: true, subject: 'giulia', account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA',
  company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD', role: 'member', scopes: ['received_invoices:read'],
  access_expires_at: '2027-02-01T10:00:00.000Z', profile_version: null, revision: '4'.repeat(64),
}], description: 'Current production workspace grant and direct channel readiness. Contains no issuer, routing or verification evidence.' });

const denied = () => new ProblemError('permission_denied');
const unavailable = () => new ProblemError('live_transmission_unavailable');
const changed = () => new ProblemError('access_changed');
const reads = ['company.read', 'invoices.read', 'received_invoices.read', 'customers.read', 'products.read', 'quotes.read', 'delivery_notes.read'] as const;

/** A user with only supplier inbox access must be able to enter a verified company without reading
 * its tax profile or the receiving mandate. Every resource still enforces its own authorization. */
export function liveWorkspaceRoutes(app: FastifyInstance, { storage, directSdi }: V1Options) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;
  api.get('/live_workspace', {
    schema: {
      tags: ['Companies'], operationId: 'retrieveLiveWorkspace', security: [{ session: [] }], 'x-openfatture-scopes': [],
      summary: 'Check the current production workspace grant',
      'x-i18n': { it: { summary: 'Verifica l’accesso corrente all’azienda in produzione' } },
      description: 'Session only. Requires a live company with an active direct mandate and read access to at least one of the company, sales, supplier inbox, customer, quotes, delivery notes or product sections. No tax IDs or business details. Compare revision after a human review and discard a stale screen. Never use revision as authority. Each operation applies its own permissions and preconditions.',
      headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
      response: { 200: json('Effective access in the selected company.', workspace), ...problemResponses },
    },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    if (request.principal?.type !== 'session') throw denied();
    const current = async () => {
      const access = await companyAccess(request, repo);
      if (access.mode !== 'live') throw new ProblemError('live_credentials_required');
      if (access.subject.kind !== 'person' || !reads.some(action => authorize(access.subject, action).allowed)) throw denied();
      requireLiveActivated(access.company, access.mode);
      if (!directSdi) throw unavailable();
      return { company: access.company, scope: access.scope, grant: access.subject };
    };
    const { company, scope, grant } = await current();
    const actor = request.principal.subject;
    const [active, binding, member] = await Promise.all([
      repo.directBinding(scope), repo.read(scope, directBindingKey(scope)), repo.companyMember(scope, actor),
    ]);
    if (!active || active.company.version !== company.version || company.vat_verification.method !== 'operator_kyc' ||
        !binding || binding.state !== 'active' || binding.company !== scope.company || binding.account !== scope.account ||
        binding.vat !== active.vat || binding.tax_code !== active.profile.profile.identity.tax_code ||
        binding.verified_at !== company.vat_verification.verified_at || typeof binding.updated !== 'string' ||
        typeof binding.evidence_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(binding.evidence_sha256)) throw unavailable();
    const profile = active.profile.profile;
    const individual = profile.segment === 'forfettario' && profile.legal_form === 'individual' && profile.tax_regime === 'RF19';
    const business = profile.segment === 'societa' && ['srl', 'srls'].includes(profile.legal_form) &&
      profile.tax_regime === 'RF01' && profile.activity_kind === 'business' && profile.ordinario &&
      'denomination' in profile.identity.name && profile.identity.name.denomination && profile.identity.tax_code.length === 11;
    if (!business && !(individual && profile.identity.tax_code.length === 16)) throw unavailable();

    const [after, latest] = await Promise.all([current(), repo.companyMember(scope, actor)]);
    if (member?.created !== latest?.created || member?.version !== latest?.version || member?.access_expires_at !== latest?.access_expires_at ||
      after.company.version !== company.version || after.scope.account !== scope.account || after.scope.company !== scope.company ||
      canonical(after.grant) !== canonical(grant) || member?.role !== grant.role ||
      canonical(member?.scopes) !== canonical(grant.scopes)) throw changed();
    const inherited = grant.account_role !== undefined;
    const role = inherited && member?.role !== 'owner' ? 'admin' : member?.role;
    if (!role) throw denied();
    const snapshot = {
      object: 'live_workspace', livemode: true, subject: actor, account: scope.account, company: scope.company, role,
      scopes: inherited ? null : member?.scopes ?? null, access_expires_at: inherited ? null : member?.access_expires_at ?? null,
      profile_version: authorize(after.grant, 'company.read').allowed ? active.profile.version : null,
    };
    // Grant changes matter even when the visible role stays the same. Never hash tax IDs or evidence into a public token.
    const revision = sha256(canonical([snapshot, grant.account_role ?? null, member?.created ?? null, member?.version ?? null,
      company.version, active.profile.version, binding.updated]));
    return workspace.parse({ ...snapshot, revision });
  });
}

import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ManagementScope } from '@openfatture/domain/access';
import {
  ACCOUNT_ID, activeKey, API_KEY_ID, COMPANY_ID, credentialRecord, grantableModes, grantableScopes, keyList, keyName, keyOf, keyPrefix,
  keyScopes, listQuerySchema, managementOf, policyHash, UnitOfWorkConflict, validPolicy, verifyCredentialChange,
  type CredentialCommand, type CredentialRecord, type KeyPolicy, type Storage,
} from '../repo/index.js';
import { installationId } from '../repo/installations.js';
import { generateApiKey } from './api-key-format.js';
import { accessManager, administrationCompany } from './auth.js';
import { ulid } from './context.js';
import { ProblemError } from './errors/problem.js';
import { matches } from './preconditions.js';
import { json, problemResponses } from './schemas.js';

const sample = {
  object: 'api_key', id: 'key_01JF9B6Z3V8Q4W2N7R5T0YXKCB', name: 'CRM', last4: '2mN4', kind: 'operational', mode: 'test',
  company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD', account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA',
  scopes: ['customers:write', 'invoices:write'], agent: false, grantable_scopes: [], grantable_modes: [],
  created: '2026-12-07T10:00:00.000Z', created_by: { id: 'giulia', role: 'owner' }, version: 1, parent_key: null, status: 'active',
  expires_at: '2027-03-07T10:00:00.000Z', revoked_at: null, last_used_at: null, rolled_at: null, previous_expires_at: null,
};
const timestamp = z.iso.datetime();
const id = z.string().regex(API_KEY_ID);
const keySchema = z.object({
  object: z.literal('api_key'), id, name: keyName, last4: z.string().length(4), kind: z.enum(['operational', 'management']),
  mode: z.enum(['test', 'live']).nullable().describe('Management credentials have no data mode.'),
  company: z.string().regex(COMPANY_ID).nullable().describe('Null for account keys.'), account: z.string().regex(ACCOUNT_ID),
  scopes: keyScopes, grantable_scopes: grantableScopes, grantable_modes: grantableModes, agent: z.boolean(),
  status: z.enum(['active', 'expired', 'revoked', 'disabled']).describe('A disabled child has no active granting management key or app installation.'),
  created: timestamp, created_by: credentialRecord.shape.created_by, version: z.number().int().positive(),
  expires_at: timestamp.nullable(), revoked_at: timestamp.nullable(), last_used_at: timestamp.nullable(),
  installation: installationId.optional(),
  rolled_at: timestamp.nullable(), previous_expires_at: timestamp.nullable(), parent_key: id.nullable(),
}).meta({ id: 'ApiKey', examples: [sample] });
const issued = z.object({ object: z.literal('api_key_secret'), key: keySchema, secret: z.string().describe('Shown once. Store in a server-side secret manager immediately.') })
  .meta({ id: 'ApiKeyIssued', examples: [{ object: 'api_key_secret', key: sample, secret: 'of_test_…' }] });
const list = z.object({ object: z.literal('list'), data: z.array(keySchema), next_cursor: z.string().nullable(), has_more: z.boolean() })
  .meta({ id: 'ApiKeyList', examples: [{ object: 'list', data: [sample], next_cursor: null, has_more: false }] });
const owner = z.enum(['company', 'account']).default('company').describe('The company by default. Account keys require an account administrator session and apply across the account.');
const query = z.strictObject({ owner });
const keyParams = z.object({ key: id.describe('The key ID, never its secret.') });
const headers = z.object({ 'openfatture-company': z.string().optional() });
const once = z.string().min(1).max(255).optional();
const versionHeaders = headers.extend({ 'if-match': z.string().optional() });
const createBody = z.strictObject({
  installation: installationId.optional().describe('Only company owners. Bind this operational key to the installed app, mode, scopes and maximum expiry.'),
  name: keyName.describe('A short label for the integration, without secrets.'),
  kind: z.enum(['operational', 'management']).default('operational'),
  mode: z.enum(['test', 'live']).optional().describe('Required for operational keys. Omit for a management key.'),
  scopes: keyScopes.describe('Explicit rights only. A management key takes only members and keys permissions.'),
  expires_at: z.iso.datetime({ offset: true }).nullable().describe('A future ISO 8601 timestamp with timezone, or explicitly null for no expiry.'),
  agent: z.boolean().default(false).describe('Restrict an automated agent to non-fiscal work. Cannot include issue, send, company or account writes.'),
  grantable_scopes: grantableScopes.optional().describe('Management only. Maximum rights this credential may give to people or operational keys.'),
  grantable_modes: grantableModes.optional().describe('Only for management keys allowed to create or rotate keys. Default test only.'),
}).meta({ id: 'ApiKeyCreateRequest', examples: [
  { name: 'CRM', kind: 'operational', mode: 'test', scopes: sample.scopes, expires_at: '2030-01-01T00:00:00Z' },
  { name: 'Provisioning', kind: 'management', scopes: ['members:invite', 'keys:create'], grantable_scopes: ['invoices:read'], grantable_modes: ['test'], expires_at: '2030-01-01T00:00:00Z' },
] });
const rollBody = z.strictObject({ overlap_hours: z.number().int().min(0).max(168).default(0).describe('Hours to keep the current secret valid, capped by the original expiry. Default zero.') })
  .meta({ id: 'ApiKeyRollRequest', examples: [{ overlap_hours: 24 }] });
const config = { management: true };
const security: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const tagged = (permission: ManagementScope) => ({ tags: ['API keys'], security, 'x-openfatture-scopes': [permission] });
const secretResponse = (reply: FastifyReply, key: z.output<typeof keySchema>, secret: string) => {
  reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache').header('ETag', `"${key.version}"`);
  return { object: 'api_key_secret' as const, key, secret };
};
const sha = (secret: string) => createHash('sha256').update(secret, 'utf8').digest('hex');
const denied = () => new ProblemError('permission_denied');
const unavailable = () => new ProblemError('resource_not_found');
type Owner = z.output<typeof owner>;

export function apiKeyRoutes(app: FastifyInstance, storage: Storage, clock: () => Date) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const repo = storage.repository;

  async function manager(request: FastifyRequest, owner: Owner, permission: ManagementScope) {
    const access = await accessManager(request, repo, permission, administrationCompany(request), owner);
    return { ...access, keyScope: owner === 'company' ? access.scope : access.account };
  }
  type Manager = Awaited<ReturnType<typeof manager>>;

  async function load(access: Manager, key: string) {
    const record = await repo.credentials.get(access.keyScope, key);
    if (!record || (access.grantor.role === 'management_key' && record.kind === 'management')) throw unavailable();
    return record;
  }

  async function present(access: Manager, record: CredentialRecord) {
    const now = clock().getTime();
    const status = record.revoked_at ? 'revoked' : !activeKey(record, now) ? 'expired'
      : await repo.credentials.parentActive(access.keyScope, record, now) ? 'active' : 'disabled';
    // Explicitly select public metadata. No secret digests, policy hashes or storage attributes cross the API.
    return keySchema.parse({
      object: record.object, id: record.id, name: record.name, kind: record.kind, mode: record.mode,
      account: record.account, company: record.company ?? null, last4: record.last4, scopes: record.scopes,
      grantable_scopes: record.grantable_scopes, grantable_modes: record.grantable_modes, agent: record.agent,
      status, created: record.created, created_by: record.created_by, version: record.version,
      last_used_at: record.last_used_at ?? null, expires_at: record.expires_at ?? null, revoked_at: record.revoked_at ?? null,
      ...(record.installation ? { installation: record.installation } : {}),
      parent_key: record.parent_key ?? null, rolled_at: record.rolled_at ?? null, previous_expires_at: record.previous_expires_at ?? null,
    });
  }

  async function commit(access: Manager, command: CredentialCommand, request: FastifyRequest) {
    if (command.record.installation && command.kind !== 'revoke') {
      if (access.grantor.role !== 'owner') throw denied();
      const installation = await repo.credentials.installation(access.keyScope, command.record);
      if (!installation) throw unavailable();
      command = { ...command, installation };
    }
    if (!verifyCredentialChange(command, access.company.sandbox_only, clock().getTime())) throw denied();
    try {
      const once = request.headers['idempotency-key'];
      await repo.unitOfWork(access.scope, access.actor, {
        administer: command.record.company ? 'company' : 'account', sandbox: access.company.sandbox_only,
      }).commitCredential({ ...command, ...(access.presentedDigest ? { presentedDigest: access.presentedDigest } : {}),
        ...(typeof once === 'string' ? { once } : {}) });
    } catch (error) {
      if (!(error instanceof UnitOfWorkConflict)) throw error;
      if (error.labels.includes('authority')) throw denied();
      if (error.labels.includes('once')) throw new ProblemError('secret_already_issued');
      if (error.labels.includes('parent')) throw new ProblemError('api_key_inactive');
      throw new ProblemError('access_changed');
    }
  }

  api.get('/api_keys', {
    config,
    schema: {
      ...tagged('keys:read'), operationId: 'listApiKeys', summary: 'List API keys', 'x-i18n': { it: { summary: 'Elenca le chiavi API' } },
      description: 'List credential metadata, including expired and revoked keys. Company owners and admins see all company keys. Management keys see operational keys only. Sessions select OpenFatture-Company. Use owner=account for account-wide credentials.',
      headers, querystring: listQuerySchema.extend({ owner, installation: installationId.optional() }), 'x-openfatture-default-sort': 'created desc',
      'x-openfatture-response-headers': { 200: ['Link'] }, response: { 200: json('The key list.', list), ...problemResponses },
    },
  }, async (request, reply) => {
    const { owner, limit, installation } = request.query;
    const access = await manager(request, owner, 'keys:read');
    if (installation && owner !== 'company') throw new ProblemError('validation_failed');
    const base = keyList(access.keyScope, request.query);
    const page = await repo.list(await storage.cursors(), { ...base,
      binding: { ...base.binding, filters: installation ? { installation } : {} }, consistent: true,
      keep: row => (!installation || row.installation === installation) && (access.grantor.role !== 'management_key' || row.kind === 'operational') });
    if (page.next_cursor) reply.header('Link', `</v1/api_keys?${new URLSearchParams({ owner, ...(installation ? { installation } : {}), limit: String(limit), cursor: page.next_cursor })}>; rel="next"`);
    const records = page.items.flatMap(row => keyOf(access.keyScope, row) ?? []);
    const data = await Promise.all(records.map(record => present(access, record)));
    return { object: 'list' as const, data, next_cursor: page.next_cursor, has_more: page.has_more };
  });

  api.get('/api_keys/:key', {
    config,
    schema: {
      ...tagged('keys:read'), operationId: 'retrieveApiKey', summary: 'Retrieve an API key’s metadata', 'x-i18n': { it: { summary: 'Leggi i dati di una chiave API' } },
      description: 'Read scopes, expiry, creation, last use and rotation status. The secret never appears again. Last use is updated at most once per minute.',
      headers, params: keyParams, querystring: query, 'x-openfatture-response-headers': { 200: ['ETag'] },
      response: { 200: json('Credential metadata.', keySchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await manager(request, request.query.owner, 'keys:read');
    const record = await load(access, request.params.key);
    reply.header('ETag', `"${record.version}"`);
    return present(access, record);
  });

  api.post('/api_keys', {
    config,
    schema: {
      ...tagged('keys:create'), operationId: 'createApiKey', summary: 'Create a scoped API key', 'x-i18n': { it: { summary: 'Crea una chiave API con permessi specifici' } },
      description: 'Choose a mode and explicit scopes. Only a company owner can create a management key. Management credentials can issue only operational children within their delegation ceiling and lifetime. Use a unique Idempotency-Key to prevent duplicate creation for 72 hours. Repeats return 409 secret_already_issued. Save the secret now.',
      headers: headers.extend({ 'idempotency-key': once }), querystring: query, body: createBody,
      'x-openfatture-response-headers': { 201: ['Location', 'ETag'] }, response: { 201: json('A key with its one-time secret.', issued), ...problemResponses },
    },
  }, async (request, reply) => {
    const { owner } = request.query;
    const access = await manager(request, owner, 'keys:create');
    const { grantor } = access;
    const { name, kind, mode, scopes, agent, expires_at, grantable_scopes, grantable_modes } = request.body;
    const { installation } = request.body;
    if (installation && (grantor.role !== 'owner' || owner !== 'company' || kind !== 'operational' || agent)) throw denied();
    if (kind === 'management' && grantor.role !== 'owner') throw denied();
    const now = clock();
    const expires = expires_at === null ? null : Date.parse(expires_at);
    if (expires !== null && (!Number.isFinite(expires) || expires <= now.getTime())) throw new ProblemError('validation_failed', { errors: [{
      pointer: '/expires_at', code: 'invalid_value', detail: request.locale === 'it' ? 'Scegli una scadenza futura o null.' : 'Use a future timestamp or null.',
    }] });
    const policy: KeyPolicy = {
      kind, mode: mode ?? null, scopes, agent, grantable_scopes: grantable_scopes ?? [],
      grantable_modes: grantable_modes ?? (scopes.includes('keys:create') || scopes.includes('keys:rotate') ? ['test'] : []),
    };
    if (!validPolicy(policy, owner === 'account')) throw new ProblemError('validation_failed', { errors: [{
      pointer: '/scopes', code: 'invalid_value', detail: request.locale === 'it'
        ? 'Controlla tipo, modalità, permessi e limiti di delega della chiave.'
        : 'Check the key type, mode, permissions and delegation ceiling.',
    }] });
    if (owner === 'company' && access.company.sandbox_only && (mode === 'live' || policy.grantable_modes.includes('live'))) throw new ProblemError('sandbox_only');
    const secret = generateApiKey(keyPrefix(policy));
    const input = {
      object: 'api_key' as const, id: `key_${ulid(now.getTime())}`, name, ...policy, digest: sha(secret), last4: secret.slice(-4),
      ...(owner === 'company' ? { company: access.company.id } : {}), account: access.company.account,
      created: now.toISOString(), created_by: { id: grantor.role === 'management_key' ? grantor.key : grantor.subject, role: grantor.role }, version: 1,
      ...(expires !== null ? { expires_at: new Date(expires).toISOString() } : {}),
      ...(installation ? { installation } : {}),
      ...(grantor.role === 'management_key' ? { parent_key: grantor.key } : {}),
    };
    const record = credentialRecord.parse({ ...input, ...(kind === 'management' ? { policy_hash: policyHash(managementOf(input)) } : {}) });
    await commit(access, { kind: 'create', grantor, record }, request);
    reply.code(201).header('Location', `/v1/api_keys/${record.id}${owner === 'account' ? '?owner=account' : ''}`);
    return secretResponse(reply, await present(access, record), secret);
  });

  api.post('/api_keys/:key/roll', {
    config,
    schema: {
      ...tagged('keys:rotate'), operationId: 'rollApiKey', summary: 'Rotate an API key', 'x-i18n': { it: { summary: 'Rigenera il segreto di una chiave API' } },
      description: 'Keep ID, permissions, parent and expiry. The new secret works immediately. Keep the current secret for up to 168 hours. A second rotation ends any older overlap. Owners rotate management keys. Management keys may rotate only their own eligible children. Set If-Match and Idempotency-Key for safe retries.',
      headers: versionHeaders.extend({ 'idempotency-key': once }), params: keyParams, querystring: query, body: rollBody.nullish(), 'x-openfatture-optional-body': true,
      'x-openfatture-response-headers': { 200: ['ETag'] }, response: { 200: json('The rotated key and its one-time secret.', issued), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await manager(request, request.query.owner, 'keys:rotate');
    const record = await load(access, request.params.key);
    matches(request, record);
    if ((await present(access, record)).status !== 'active') throw new ProblemError('api_key_inactive');
    const secret = generateApiKey(keyPrefix(record));
    const digest = sha(secret);
    await commit(access, { kind: 'rotate', record, grantor: access.grantor, digest, last4: secret.slice(-4), overlap_hours: request.body?.overlap_hours ?? 0 }, request);
    const updated = await load(access, record.id);
    if (updated.revoked_at || updated.digest !== digest) throw new ProblemError('access_changed');
    return secretResponse(reply, await present(access, updated), secret);
  });

  api.delete('/api_keys/:key', {
    config,
    schema: {
      ...tagged('keys:revoke'), operationId: 'revokeApiKey', summary: 'Revoke an API key', 'x-i18n': { it: { summary: 'Revoca una chiave API' } },
      description: 'Permanently revoke the current secret and any overlapping version. Revoking a management key also disables its children and outstanding invitations. Already accepted members retain their role. Management keys can revoke any operational credential within their own company.',
      headers: versionHeaders, params: keyParams, querystring: query, response: { 204: z.null().describe('Key revoked.'), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await manager(request, request.query.owner, 'keys:revoke');
    const record = await load(access, request.params.key);
    if (record.kind === 'management' && access.grantor.role !== 'owner') throw denied();
    if (!record.revoked_at) {
      matches(request, record);
      await commit(access, { kind: 'revoke', record, grantor: access.grantor }, request);
    }
    return reply.code(204).send(null);
  });
}

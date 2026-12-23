import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  checkIdentity, IdentityUnavailable, eligibleOwner, ownerDecision, prepareReview, proofType, readReview, ReviewChanged, reviewExpiry,
  reviewState, TooManyReviews, UnitOfWorkConflict, validFiles, type ReviewRecord, type ReviewTarget,
} from '../repo/index.js';
import { fileSchema, formSchema, verificationId, type ReviewFiles } from '../review-files.js';
import { captureUrl, IDENTITY_NOTICE, type IdentityService } from '../identity-check.js';
import { companyAccess } from './auth.js';
import { requirePermission } from './authz.js';
import { consentStatus, CURRENT_LEGAL_VERSIONS } from './consents.js';
import { ulid } from './context.js';
import { ProblemError, itemDetail } from './errors/problem.js';
import type { V1Options } from './index.js';
import { verifiedMailbox } from './invitation-mail.js';
import { json, problemResponses } from './schemas.js';

const common = {
  tags: ['Companies'], security: [{ session: [] }], 'x-openfatture-scopes': [],
  headers: z.object({ 'openfatture-company': z.string().optional(), 'openfatture-mode': z.string().optional() }),
};
const example = 'vfy_01JZ8X2Q4M7N3P5R6S7T8V9W0X';
const state = z.object({
  object: z.literal('vat_review'), company: z.string(), profile_version: z.int().positive(),
  identity_available: z.boolean().optional().describe('Hosted document and selfie verification is available for this owner.'),
  identity_pending: z.boolean().optional().describe('Continue the current private check with the identify action.'),
  identity_started: z.boolean().optional().describe('A hosted session is already bound to this unfinished review.'),
  capture_url: captureUrl.optional().describe('Short-lived provider link, only from an explicit identify action. Never cache or log it.'),
  enabled: z.boolean(), can_withdraw: z.boolean().describe('An unfinished or pending submission can still be discarded, including after a profile change or expiry.'), id: verificationId.optional(),
  status: z.enum(['none', 'uploading', 'pending', 'expired', 'changed', 'verified', 'rejected', 'withdrawn']),
  expires_at: z.iso.datetime().nullable(),
}).meta({ id: 'VatReview', description: 'Owner only. A successful review does not activate SdI.',
  examples: [{ object: 'vat_review', company: 'cmp_01JZ8X2Q4M7N3P5R6S7T8V9W0X', profile_version: 1, enabled: true, can_withdraw: true,
    id: example, status: 'pending', expires_at: '2026-12-22T09:00:00.000Z' }] });
const filesRequest = z.strictObject({
  profile_version: z.int().positive(), proof: proofType, vat_number: z.string().regex(/^[0-9]{11}$/).optional(),
  files: z.array(fileSchema).min(1).max(3), acknowledge: z.literal(true),
  identity_consent: z.literal(IDENTITY_NOTICE).optional().describe('Separate, explicit permission for a selfie comparison. Required only with identity proof.'),
}).meta({ id: 'PrepareVatReviewRequest', description: 'Send descriptors only. For hosted identity verification, upload only the signed PDF certificate. For the other methods, include both ID sides.',
  examples: [{ profile_version: 1, proof: 'manual', vat_number: '12345678903', acknowledge: true, files: [
    { slot: 'front', content_type: 'image/jpeg', bytes: 20331, sha256: 'a'.repeat(64) },
    { slot: 'back', content_type: 'image/jpeg', bytes: 19732, sha256: 'b'.repeat(64) },
  ] }] });
const upload = z.object({
  object: z.literal('vat_review_upload'), company: z.string(), id: verificationId,
  expires_at: z.iso.datetime(), forms: z.array(formSchema),
}).meta({ id: 'VatReviewUpload', description: 'Private single-purpose forms. Do not log, persist, share or forward any field.',
  examples: [{ object: 'vat_review_upload', company: 'cmp_01JZ8X2Q4M7N3P5R6S7T8V9W0X', id: example, expires_at: '2026-12-21T09:10:00.000Z',
    forms: [{ slot: 'front', url: 'https://storage.example.invalid/', fields: { key: 'example' } }] }] });
const action = z.strictObject({ id: verificationId, action: z.enum(['submit', 'withdraw', 'identify']) })
  .meta({ id: 'UpdateVatReviewRequest', examples: [{ id: example, action: 'submit' }] });
const statusResponse = { 200: json('The current review.', state), ...problemResponses };
const changed = () => new ProblemError('review_changed');
const validation = (pointer: string, request: FastifyRequest) => new ProblemError('validation_failed', { errors: [{ pointer, code: 'invalid', detail: itemDetail('invalid', request.locale!) }] });
function service<T>(op: Promise<T>) {
  return op.catch(() => { throw new ProblemError('service_unavailable', { headers: { 'Retry-After': '10' } }); });
}
async function commit<T>(promise: Promise<T>, now: Date) {
  try { return await promise; } catch (error) {
    if (error instanceof IdentityUnavailable) throw new ProblemError('service_unavailable', { headers: { 'Retry-After': '10' } });
    if (error instanceof TooManyReviews) {
      const after = 86400 - Math.floor(now.getTime() / 1000) % 86400;
      throw new ProblemError('rate_limited', { headers: { 'Retry-After': String(after) } });
    }
    if (error instanceof UnitOfWorkConflict || error instanceof ReviewChanged) throw changed();
    throw error;
  }
}
async function cleanup(files: ReviewFiles | undefined, previous: ReviewRecord | undefined, request: FastifyRequest, identity?: IdentityService) {
  if (previous?.identity_session && identity) {
    try { await identity.erase(previous.id, previous.identity_session); }
    catch { request.log.warn('Verification provider cleanup deferred'); }
  }
  if (!files || !previous?.files.length) return;
  try { await files.erase(previous.id, previous.files); }
  catch { request.log.warn('Verification file cleanup deferred to the private inbox lifecycle'); }
}

export function vatReviewRoutes(app: FastifyInstance, options: V1Options) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { repository } = options.storage;
  const store = options.reviewFiles;
  const now = options.now ?? (() => new Date());

  async function resolve(request: FastifyRequest, reply: FastifyReply) {
    reply.header('Cache-Control', 'private, no-store');
    if (request.principal?.type !== 'session') throw new ProblemError('permission_denied');
    const { scope, subject, company } = await companyAccess(request, repository);
    requirePermission(subject, 'vat_verification.request');
    if (scope.mode !== 'live') throw new ProblemError('live_credentials_required');
    const [profile, current] = await Promise.all([repository.profile(scope), readReview(repository, scope)]);
    if (!profile || !eligibleOwner(scope, company, profile)) throw changed();
    return { owner: request.principal.subject, target: { scope, company, profile, ...(current ? { current } : {}) } };
  }
  async function authorizeFiles(request: FastifyRequest) {
    if (!store) throw new ProblemError('permission_denied');
    const { subject } = await verifiedMailbox(request, options.session);
    if (consentStatus(await options.consents.consents.list(subject)).action_required) throw new ProblemError('legal_version_outdated');
    return store;
  }
  const identityAvailable = (target: ReviewTarget) => {
    const { name } = target.profile.profile.identity;
    return !!(store && options.identityCheck && 'first_name' in name && name.first_name && name.last_name);
  };
  function present(target: ReviewTarget): z.output<typeof state> {
    const record = target.current?.record;
    const status = reviewState(target, now());
    return { object: 'vat_review', company: target.company.id, enabled: !!store, ...(record ? { id: record.id } : {}),
      ...(identityAvailable(target) ? { identity_available: true, identity_pending: status === 'pending' && record?.proof === 'identity',
        identity_started: status === 'pending' && !!record?.identity_session } : {}),
      can_withdraw: record?.state === 'uploading' || record?.state === 'pending',
      profile_version: target.profile.version, status,
      expires_at: record && (status === 'uploading' || status === 'pending') ? new Date(reviewExpiry(record)).toISOString() : null };
  }
  api.get('/company/vat_review', {
    schema: { ...common, operationId: 'getVatReview', summary: 'Check the VAT review',
      'x-i18n': { it: { summary: 'Controlla la verifica della partita IVA' } },
      description: 'Live owner session only. Returns status and expiry for the selected personal RF19 business. No files or signed fields.',
      response: statusResponse },
  }, async (request, reply) => present((await resolve(request, reply)).target));

  api.post('/company/vat_review/uploads', {
    schema: { ...common, operationId: 'prepareVatReviewUploads', summary: 'Prepare private evidence uploads',
      'x-i18n': { it: { summary: 'Prepara il caricamento riservato dei documenti' } },
      description: 'Live RF19 owner session, confirmed email and current legal acknowledgements required. Each exact file gets a ten-minute S3 POST form. Supply the returned fields and append the file last without API credentials. Six starts per company per UTC day. Never include a filename or file bytes in this API.',
      body: filesRequest, response: { 200: json('Private upload forms.', upload), ...problemResponses } },
  }, async (request, reply) => {
    const { owner, target } = await resolve(request, reply);
    const { files, proof, vat_number, profile_version } = request.body;
    if (profile_version !== target.profile.version) throw changed();
    if (proof === 'identity' && !identityAvailable(target)) throw new ProblemError('permission_denied');
    if ((proof === 'identity') !== (request.body.identity_consent === IDENTITY_NOTICE)) throw validation('/identity_consent', request);
    if (!validFiles(proof, files)) throw validation('/files', request);
    if (proof === 'manual' ? vat_number !== target.profile.profile.identity.vat_number : vat_number !== undefined) throw validation('/vat_number', request);
    const inbox = await authorizeFiles(request);
    const date = now();
    const id = 'vfy_' + ulid(date.getTime());
    const forms = await service(inbox.forms(id, files, date));
    const data = await commit(prepareReview(repository, target, { owner, id, proof, files, ...(proof === 'identity' ? { identity_consent: IDENTITY_NOTICE } : {}), privacy_version: CURRENT_LEGAL_VERSIONS.privacy }, date), date);
    await cleanup(inbox, target.current?.record, request, options.identityCheck);
    return { object: 'vat_review_upload' as const, id, company: target.scope.company, expires_at: new Date(reviewExpiry(data)).toISOString(), forms };
  });

  api.post('/company/vat_review', {
    schema: { ...common, operationId: 'updateVatReview', summary: 'Submit, continue or withdraw a VAT review',
      'x-i18n': { it: { summary: 'Invia, prosegui o ritira una richiesta di verifica' } },
      description: 'Submit after uploading. For an identity request use identify to open the hosted document and selfie check or to fetch its outcome. Only the trusted service can establish a match. Withdraw unfinished requests using the current id. No action creates a mandate or activates transmission.',
      body: action, response: statusResponse },
  }, async (request, reply) => {
    const { owner, target } = await resolve(request, reply);
    const { id, action: command } = request.body;
    const previous = target.current?.record;
    if (!previous || previous.id !== id) throw changed();
    if (command === 'identify') {
      if (!options.identityCheck || !identityAvailable(target) || previous.owner !== owner || previous.proof !== 'identity') {
        throw new ProblemError('permission_denied');
      }
      if (previous.privacy_version !== CURRENT_LEGAL_VERSIONS.privacy || previous.identity_consent !== IDENTITY_NOTICE) throw changed();
      await authorizeFiles(request);
      const result = await commit(checkIdentity(repository, target, owner, options.identityCheck, now), now());
      if (result.status === 'verified' || result.status === 'mismatch') await cleanup(store, previous, request, options.identityCheck);
      const latest = (await resolve(request, reply)).target;
      if (latest.current?.record.id !== id) throw changed();
      const status = present(latest);
      if (result.status === 'capture') {
        if (!status.identity_pending) throw changed();
        return { ...status, capture_url: result.url };
      }
      return status;
    }
    if (command === 'submit') {
      if (previous.proof === 'identity' && !identityAvailable(target)) throw new ProblemError('permission_denied');
      if (previous.owner !== owner) throw new ProblemError('permission_denied');
      const status = reviewState(target, now());
      if (status === 'pending') return present(target);
      if (status !== 'uploading' || previous.privacy_version !== CURRENT_LEGAL_VERSIONS.privacy) throw changed();
      const inbox = await authorizeFiles(request);
      if (!await service(inbox.complete(id, previous.files))) throw changed();
    } else if (previous.state === 'withdrawn') return present(target);
    const date = now();
    await commit(ownerDecision(repository, target, owner, id, command, date), date);
    if (command === 'withdraw') await cleanup(store, previous, request, options.identityCheck);
    return present((await resolve(request, reply)).target);
  });
}

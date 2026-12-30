import { createHash, randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cors, { type FastifyCorsOptions } from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { z, ZodError } from 'zod';
import { addMonths, bulkJobInputSchema, calculateTotals, clientInputSchema, documentInputSchema, paymentInputSchema, sdiOperatorReadinessSchema, todayInRome, type CivilDate, type Dashboard, type Integration, type TenantState } from '@openfatture/domain';
import { authenticator, sessionVerifier, type Authenticate } from './auth.js';
import { safeRequestPath as loggedUrl } from './v1/key-url.js';
import { HttpError } from './errors.js';
import { DynamoStore, LocalStore, type Membership, type Store } from './store.js';
import { consentIpHasher, type IpHasher } from './consent-ip.js';
import { dynamoConsents, MemoryConsents, type ConsentStore } from './repo/consents.js';
import { draftInvoiceXml } from './xml.js';
import { artifactsFromEnv, s3Artifacts, type ArtifactStore, type FiscalArchive } from './artifacts.js';
import { isSessionPath, isV1Path, sessionCors, stampV1, V1_CORS, v1Routes } from './v1/index.js';
import type { ResolveApiKey, VerifySession } from './v1/auth.js';
import { requestId } from './v1/context.js';
import { reviewInbox, type ReviewFiles } from './review-files.js';
import { sendProblem } from './v1/errors/problem.js';
import { lambdaWorker } from './v1/worker.js';
import type { HookOptions } from './v1/events.js';
import { signingVault } from './webhooks/secrets.js';
import { invitationMailer, type InvitationMailer } from './v1/invitation-mail.js';
import { sessionOptions, type SessionOptions } from './v1/session.js';
import { storageFromEnv, type Storage } from './repo/index.js';
import type { ViesClient } from './vies.js';
import { crossesGatewayRoute, type GatewayEvent } from './gateway.js';
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import type { Key } from '@openfatture/storage';

declare module 'fastify' { interface FastifyRequest { subject: string; membership: Membership | null; } }
export type AppOptions = {
  env?: NodeJS.ProcessEnv; store?: Store; authenticate?: Authenticate; logger?: boolean; now?: () => Date;
  /** Only server.ts --pilot opts into the example scripts. Demo auth alone does not imply disposable storage. */
  localPilot?: boolean;
  /** `/v1` session tokens (default: the current Cognito pool, or the literal `demo` token in local demo mode). */
  verifySession?: VerifySession;
  sendInvitation?: InvitationMailer;
  /** Override the repository-backed credential lookup, for example in isolated tests. */
  resolveApiKey?: ResolveApiKey;
  /**
   * The fatturapa worker of `/v1/fatturapa/*`: by default the Lambda named by FATTURAPA_WORKER_FUNCTION (hosted). The
   * local server passes the handler in process (src/server.ts); without either, those routes answer 500.
   */
  fatturapaWorker?: FatturapaWorker;
  /** The session token handler of `/v1/session*` (default: from the environment, src/v1/session.ts; absent without it). */
  session?: SessionOptions;
  /** `/v1/me/consents` acceptance records (default: the Ledger when TABLE_NAME is set, otherwise in memory). */
  consents?: ConsentStore;
  /** The IP hash of acceptance records (default: HMAC with the CONSENT_IP_KEY_SECRET_ARN secret, src/consent-ip.ts). */
  ipHash?: IpHasher;
  /** The `/v1` storage: the Ledger when TABLE_NAME is set, otherwise memory (src/repo, PR-14). */
  storage?: Storage;
  /** The VIES client of `/v1/lookups/vat` (default: the EU service, src/vies.ts). */
  vies?: ViesClient;
  /** Where finalized invoices' XML is stored (default: the Workspace bucket when WORKSPACE_BUCKET is set, otherwise memory; src/artifacts.ts). */
  artifacts?: ArtifactStore;
  webhooks?: HookOptions;
  reviewFiles?: ReviewFiles;
  fiscalArchive?: FiscalArchive;
  /** Runs a job `send` committed, in process (src/server.ts, PR-35); hosted, the stream router queues it for the provider worker. */
  dispatchJob?: (key: Key) => void;
  /** Registers the OpenAPI generator before the routes (npm run openapi:gen); never bundled into the Lambda. */
  openapi?: (app: FastifyInstance) => void;
};
const validCompanyId = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export { loggedUrl };
export function buildApp(options: AppOptions = {}) {
  const env = options.env ?? process.env;
  if (Boolean(env.SDI_OPERATOR_TENANT_ID) !== Boolean(env.SDI_OPERATOR_READINESS_JSON)) throw new Error('Configure both SDI_OPERATOR_TENANT_ID and SDI_OPERATOR_READINESS_JSON');
  const sdiOperatorTenantId = env.SDI_OPERATOR_TENANT_ID ? validCompanyId.parse(env.SDI_OPERATOR_TENANT_ID) : undefined;
  const sdiReadiness = env.SDI_OPERATOR_READINESS_JSON ? sdiOperatorReadinessSchema.parse(JSON.parse(env.SDI_OPERATOR_READINESS_JSON)) : undefined;
  const multiTenant = z.enum(['true', 'false']).default('true').parse(env.MULTI_TENANT) === 'true';
  const pinnedCompanyId = multiTenant ? undefined : validCompanyId.parse(env.SELF_HOSTED_COMPANY_ID);
  // An injected legacy authenticator (tests) defers the /v1 verifier, so its environment needs no pool settings.
  // /v1 verifies UsersV2 tokens where the stage has that pool; /api keeps the legacy pool of its JWT authorizer.
  let lazyVerifier: VerifySession | undefined;
  const verifySession: VerifySession = options.verifySession ?? (options.authenticate ? token => (lazyVerifier ??= sessionVerifier(env))(token) : sessionVerifier(env));
  const authenticate = options.authenticate ?? authenticator(env);
  const session = options.session ?? sessionOptions(env);
  if (!options.store && (env.NODE_ENV === 'production' || env.AWS_LAMBDA_FUNCTION_NAME) && !env.TABLE_NAME) throw new Error('TABLE_NAME is required in production');
  const store = options.store ?? (env.TABLE_NAME ? new DynamoStore(env.TABLE_NAME) : new LocalStore(env.DATA_FILE ?? '.data/openfatture.json'));
  const now = options.now ?? (() => new Date());
  const consents = options.consents ?? (env.TABLE_NAME ? dynamoConsents(env.TABLE_NAME) : new MemoryConsents());
  const ipHash = options.ipHash ?? consentIpHasher(env);
  const artifacts = options.artifacts ?? artifactsFromEnv(env);
  const reviewFiles = options.reviewFiles ?? (env.VAT_REVIEW_BUCKET && env.AUTH_MODE === 'cognito' && multiTenant ? reviewInbox(env.VAT_REVIEW_BUCKET) : undefined);
  const fiscalArchive = options.fiscalArchive ?? (env.FISCAL_ARCHIVE_BUCKET ? s3Artifacts(env.FISCAL_ARCHIVE_BUCKET) : undefined);
  const app = Fastify({
    logger: options.logger ? { serializers: { req: request => ({ method: request.method, url: loggedUrl(request.url), host: request.host, remoteAddress: request.ip }) } } : false,
    // /v1 request IDs are `req_` ULIDs; the legacy /api keeps its UUID X-Request-Id until PR-57.
    bodyLimit: 256 * 1024, genReqId: request => isV1Path(request.url ?? '') ? requestId() : randomUUID(), requestIdHeader: false,
  });
  app.decorateRequest('subject', '');
  app.decorateRequest('membership', null);
  // First hook: under Lambda, Fastify must serve the route API Gateway matched (src/gateway.ts). Then the /v1
  // headers for CORS preflights, which @fastify/cors answers at the root, outside the /v1 plugin.
  app.addHook('onRequest', async (request, reply) => {
    const event = (request as { awsLambda?: { event?: GatewayEvent } }).awsLambda?.event;
    if (event && crossesGatewayRoute(event, request.url)) { stampV1(request, reply); return sendProblem(reply, request, 'route_not_found'); }
    if (request.method === 'OPTIONS' && isV1Path(request.url)) stampV1(request, reply);
  });
  const origin = (env.CORS_ORIGINS ?? 'http://localhost:5173').split(',').map(s => s.trim());
  const legacyCors: FastifyCorsOptions = { origin, allowedHeaders: ['Content-Type', 'Authorization', 'X-Company-Id', 'Idempotency-Key'], exposedHeaders: ['X-Request-Id', 'Content-Disposition', 'X-OpenFatture-Draft'], methods: ['GET', 'POST', 'OPTIONS'] };
  // Not strict: a /v1 OPTIONS without Origin or Access-Control-Request-Method gets a 204 rather than a text/plain 400.
  const v1Cors: FastifyCorsOptions = { origin, ...V1_CORS, strictPreflight: false };
  // Credentials only on the token handler's routes, for the web app's one origin (ADR-0020).
  const credentialedCors: FastifyCorsOptions | undefined = session && { ...sessionCors(session.origin), strictPreflight: false };
  app.register(cors, { delegator: (request, callback) => callback(null, credentialedCors && isSessionPath(request.url) ? credentialedCors : isV1Path(request.url) ? v1Cors : legacyCors) });
  app.register(helmet, { contentSecurityPolicy: false });
  app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
  options.openapi?.(app);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    // /v1 has its own request context, authentication and problem responses (src/v1).
    if (isV1Path(request.url)) return;
    reply.header('X-Request-Id', request.id);
    if (request.method === 'OPTIONS' || request.url.split('?')[0] === '/health') return;
    request.subject = (await authenticate(request)).subject;
    const memberships = await store.memberships(request.subject);
    if (request.url.split('?')[0] === '/api/companies') return;
    const selected = request.headers['x-company-id'];
    if (pinnedCompanyId && selected && selected !== pinnedCompanyId) throw new HttpError(403, 'COMPANY_FORBIDDEN', 'This deployment is restricted to its configured company');
    const candidate = selected ?? pinnedCompanyId ?? memberships[0]?.tenantId;
    if (!candidate) throw new HttpError(403, 'NO_MEMBERSHIP', 'No company membership is configured for this account');
    const companyId = validCompanyId.parse(candidate);
    const member = memberships.find(membership => membership.tenantId === companyId);
    if (!member) throw new HttpError(403, 'COMPANY_FORBIDDEN', 'You do not have access to this company');
    if (request.method !== 'GET' && member.role === 'viewer') throw new HttpError(403, 'READ_ONLY', 'This membership permits read access only');
    request.membership = member;
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: 'Check the supplied data', requestId: request.id, details: error.issues } });
    const known = error instanceof HttpError;
    const statusCode = known ? error.statusCode : (typeof (error as { statusCode?: unknown }).statusCode === 'number' ? (error as { statusCode: number }).statusCode : 500);
    if (statusCode >= 500) request.log.error({ err: error, requestId: request.id }, 'Request failed');
    return reply.code(statusCode).send({ error: { code: known ? error.code : statusCode === 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR', message: known ? error.message : statusCode === 500 ? 'The request could not be completed' : (error as Error).message, requestId: request.id } });
  });
  app.setNotFoundHandler((request, reply) => reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found', requestId: request.id } }));
  async function stateFor(request: FastifyRequest) {
    const id = request.membership!.tenantId;
    const state = await store.get(id);
    if (!state) throw new HttpError(404, 'COMPANY_NOT_CONFIGURED', 'Company setup is incomplete');
    return state;
  }
  async function save(request: FastifyRequest, state: TenantState) { await store.put(request.membership!.tenantId, state, state.version); }
  function documentFor(state: TenantState, request: FastifyRequest) {
    const { id } = z.object({ id: z.string().min(1).max(100) }).parse(request.params);
    const document = state.documents.find(document => document.id === id);
    if (!document) throw new HttpError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
    return document;
  }
  app.get('/health', async () => ({ status: 'ok', service: 'openfatture-api', version: '0.1.0', mode: env.AUTH_MODE ?? (env.NODE_ENV === 'production' ? 'cognito' : 'demo'), deploymentMode: multiTenant ? 'multi_tenant' : 'self_hosted', ...(options.localPilot ? { localPilot: true } : {}) }));
  app.get('/api/companies', async request => {
    const members = (await store.memberships(request.subject)).filter(member => !pinnedCompanyId || member.tenantId === pinnedCompanyId);
    const states = await Promise.all(members.map(member => store.get(member.tenantId)));
    return states.flatMap(state => state ? [state.company] : []);
  });
  app.get('/api/clients', async request => (await stateFor(request)).clients);
  app.post('/api/clients', async (request, reply) => {
    const input = clientInputSchema.parse(request.body); const state = await stateFor(request);
    if (state.clients.some(client => client.vatNumber === input.vatNumber)) throw new HttpError(409, 'CLIENT_EXISTS', 'A client with this VAT number already exists');
    const client = { ...input, id: randomUUID(), createdAt: now().toISOString() };
    state.clients.unshift(client); await save(request, state); return reply.code(201).send(client);
  });
  app.get('/api/documents', async request => {
    const state = await stateFor(request);
    const query = z.object({ search: z.string().max(160).optional(), status: z.string().optional(), kind: z.string().optional() }).parse(request.query);
    return state.documents.filter(document => (!query.status || document.status === query.status) && (!query.kind || document.kind === query.kind) && (!query.search || `${document.number} ${document.clientName}`.toLocaleLowerCase().includes(query.search.toLocaleLowerCase()))).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });
  app.post('/api/documents', async (request, reply) => {
    const input = documentInputSchema.parse(request.body); const state = await stateFor(request);
    const client = state.clients.find(client => client.id === input.clientId);
    if (!client) throw new HttpError(400, 'INVALID_CLIENT', 'Select a client belonging to this company');
    let totals;
    try { totals = calculateTotals(input.lines); } catch { throw new HttpError(422, 'DOCUMENT_LIMIT_EXCEEDED', 'Document total exceeds the maximum supported amount'); }
    const timestamp = now().toISOString();
    state.sequence += 1;
    const document = { ...input, ...totals, id: randomUUID(), number: `${String(state.sequence).padStart(3, '0')}/${input.date.slice(0, 4)}`, clientName: client.name, status: 'draft' as const, paidCents: 0, createdAt: timestamp, updatedAt: timestamp, version: 1 };
    state.documents.unshift(document); await save(request, state); return reply.code(201).send(document);
  });
  app.get('/api/documents/:id', async request => documentFor(await stateFor(request), request));
  app.post('/api/documents/:id/issue', async request => {
    const state = await stateFor(request); const document = documentFor(state, request);
    if (document.status !== 'draft') throw new HttpError(409, 'INVALID_DOCUMENT_STATE', 'Only draft documents can be marked ready');
    document.status = 'ready'; document.version += 1; document.updatedAt = now().toISOString();
    await save(request, state); return document;
  });
  app.get('/api/documents/:id/xml', async (request, reply) => {
    const state = await stateFor(request); const document = documentFor(state, request);
    const client = state.clients.find(client => client.id === document.clientId)!;
    return reply.header('Content-Disposition', `attachment; filename="DRAFT-${document.id}.xml"`).header('X-OpenFatture-Draft', 'true').type('application/xml; charset=utf-8').send(draftInvoiceXml(state.company, client, document));
  });
  app.get('/api/payments', async request => (await stateFor(request)).payments.sort((a, b) => b.date.localeCompare(a.date)));
  app.post('/api/payments', async (request, reply) => {
    const input = paymentInputSchema.parse(request.body); const state = await stateFor(request);
    const rawKey = request.headers['idempotency-key'];
    const key = rawKey === undefined ? undefined : z.string().regex(/^[a-zA-Z0-9_-]{8,128}$/).parse(rawKey);
    const paymentId = key ? createHash('sha256').update(`${request.membership!.tenantId}:${key}`).digest('hex') : randomUUID();
    const existing = state.payments.find(payment => payment.id === paymentId);
    if (existing) {
      if (existing.documentId !== input.documentId || existing.amountCents !== input.amountCents || existing.date !== input.date || existing.method !== input.method || existing.reference !== input.reference) throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', 'This idempotency key was already used for a different payment');
      return reply.code(200).send(existing);
    }
    const document = state.documents.find(document => document.id === input.documentId);
    if (!document) throw new HttpError(400, 'INVALID_DOCUMENT', 'Select a document belonging to this company');
    if (document.kind !== 'invoice' || ['draft', 'rejected'].includes(document.status)) throw new HttpError(409, 'DOCUMENT_NOT_PAYABLE', 'Payments require a ready or delivered invoice');
    if (input.amountCents > document.totalCents - document.paidCents) throw new HttpError(409, 'OVERPAYMENT', 'Payment exceeds the outstanding amount');
    if (input.date > todayInRome(now())) throw new HttpError(400, 'FUTURE_PAYMENT', 'Recorded payments cannot have a future date');
    const payment = { ...input, id: paymentId, documentNumber: document.number, clientName: document.clientName, createdAt: now().toISOString() };
    document.paidCents += input.amountCents; if (document.paidCents === document.totalCents) document.status = 'paid';
    document.updatedAt = payment.createdAt; document.version += 1;
    state.payments.unshift(payment); await save(request, state); return reply.code(201).send(payment);
  });
  app.get('/api/bulk-jobs', async request => (await stateFor(request)).bulkJobs);
  app.post('/api/bulk-jobs', async (request, reply) => {
    const input = bulkJobInputSchema.parse(request.body); const state = await stateFor(request);
    const job = { ...input, id: randomUUID(), status: 'awaiting_configuration' as const, createdAt: now().toISOString(), records: 0, message: 'Richiesta locale. Necessari canale SdICoop accreditato, certificati, deleghe e XML firmato. Nessuna richiesta inviata all’Agenzia.' };
    state.bulkJobs.unshift(job); await save(request, state); return reply.code(201).send(job);
  });
  app.get('/api/integrations', async (request): Promise<Integration[]> => [
    { id: 'sdi-channel', name: 'Canale SdI · collaudo', status: 'not_configured', description: 'Ricezione SOAP sul canale di collaudo. Nessun invio reale da questa schermata.', capabilities: ['Fatture di test', 'Notifiche di test'],
      ...(env.AUTH_MODE === 'cognito' && request.membership?.role === 'admin' && request.membership.tenantId === sdiOperatorTenantId && sdiReadiness ? { operatorReadiness: sdiReadiness } : {}),
    },
    { id: 'sdicoop', name: 'Agenzia delle Entrate · SMTS', status: 'not_configured', description: 'Servizi massivi: richieste locali, nessun collegamento al canale accreditato.', capabilities: ['Download fatture', 'Corrispettivi', 'Elenchi bollo A/B'] },
    { id: 'conservation', name: 'Conservazione digitale', status: 'unavailable', description: 'Per la conservazione consigliamo il servizio gratuito dell’Agenzia delle Entrate, da attivare sul suo portale.', capabilities: [] },
  ]);
  app.get('/api/dashboard', async request => dashboard(await stateFor(request), now()));
  const fatturapaWorker = options.fatturapaWorker ?? (env.FATTURAPA_WORKER_FUNCTION ? lambdaWorker(env.FATTURAPA_WORKER_FUNCTION) : undefined);
  const webhooks = options.webhooks ?? (env.WEBHOOK_SIGNING_KEY_ARN ? { vault: signingVault(env.WEBHOOK_SIGNING_KEY_ARN) } : undefined);
  app.register(v1Routes, { prefix: '/v1', webhookAlerts: env.WEBHOOK_ALERTS_ENABLED === 'true', recurringDrafts: env.RECURRING_DRAFTS_ENABLED === 'true', ...(webhooks ? { webhooks } : {}), ...(reviewFiles ? { reviewFiles } : {}), ...(fiscalArchive ? { fiscalArchive } : {}), ...(env.SDI_RECIPIENT_CODE ? { recipientCode: env.SDI_RECIPIENT_CODE } : {}), directSdi: env.SDI_STAGE === 'prod' && env.SDI_DIRECT_ENABLED === 'true' && env.AUTH_MODE === 'cognito' && multiTenant, verifySession, sendInvitation: options.sendInvitation ?? invitationMailer(env, session), resolveApiKey: options.resolveApiKey, fatturapaWorker, now, session, consents: { consents, ipHash, now }, storage: options.storage ?? storageFromEnv(env), artifacts, ...(options.vies ? { vies: options.vies } : {}), ...(options.dispatchJob ? { dispatchJob: options.dispatchJob } : {}) });
  return app;
}
function dashboard(state: TenantState, now: Date): Dashboard {
  // Fiscal "today" is the Europe/Rome civil date, not the UTC date [R:repo-map P1.15].
  const today = todayInRome(now);
  const issued = state.documents.filter(d => d.kind !== 'quote' && !['draft', 'rejected'].includes(d.status));
  const invoices = issued.filter(d => d.kind === 'invoice');
  const signedNet = (d: TenantState['documents'][number]) => d.kind === 'credit_note' ? -d.netCents : d.netCents;
  const outstanding = invoices.filter(d => d.totalCents > d.paidCents);
  const months = Array.from({ length: 6 }, (_, i) => addMonths(`${today.slice(0, 7)}-01` as CivilDate, i - 5).slice(0, 7));
  const activity = [
    // `label` stays for older clients; the structured fields let the web app write the entry in its own language.
    ...state.documents.map(d => ({ id: d.id, label: `${d.status === 'draft' ? 'Bozza creata' : 'Documento'} · ${d.number} · ${d.clientName}`, date: d.updatedAt, type: 'document' as const, number: d.number, clientName: d.clientName, status: d.status })),
    ...state.payments.map(p => ({ id: p.id, label: `Pagamento registrato · ${p.documentNumber}`, date: p.createdAt, type: 'payment' as const, number: p.documentNumber })),
    ...state.bulkJobs.map(j => ({ id: j.id, label: 'Richiesta massiva salvata', date: j.createdAt, type: 'bulk' as const })),
  ].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 7);
  return {
    metrics: { revenueCents: issued.filter(d => d.date.startsWith(today.slice(0, 4))).reduce((sum, d) => sum + signedNet(d), 0), outstandingCents: outstanding.reduce((sum, d) => sum + d.totalCents - d.paidCents, 0), overdueCents: outstanding.filter(d => d.dueDate < today).reduce((sum, d) => sum + d.totalCents - d.paidCents, 0), draftCount: state.documents.filter(d => d.status === 'draft').length, documentCount: state.documents.length, clientCount: state.clients.length },
    monthly: months.map(month => ({ month, invoicedCents: issued.filter(d => d.date.startsWith(month)).reduce((sum, d) => sum + signedNet(d), 0), collectedCents: state.payments.filter(p => p.date.startsWith(month)).reduce((sum, p) => sum + p.amountCents, 0) })),
    recentDocuments: [...state.documents].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5), upcomingPayments: [...outstanding].sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, 5), activity,
  };
}

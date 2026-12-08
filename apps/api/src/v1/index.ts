import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors, serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { codeLists, domainIssueMessage, isDomainIssueCode, type CodeListId } from '@openfatture/domain';
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import { InvalidCursorError } from '../repo/cursor.js';
import type { Storage } from '../repo/index.js';
import { authenticate, membershipsOf, noApiKeys, preCheck, type Principal, type ResolveApiKey, type VerifySession } from './auth.js';
import { companyRoutes } from './companies.js';
import { API_VERSIONS, CURRENT_API_VERSION, negotiateLocale, requestedVersion } from './context.js';
import type { Locale, ProblemCode } from './errors/catalog.js';
import { hasItemDetail, itemDetail, ProblemError, sendProblem, type ProblemItem } from './errors/problem.js';
import { catalogueRoutes } from './customers.js';
import { lookupRoutes } from './lookups.js';
import { productRoutes } from './products.js';
import { viesClient, type ViesClient } from '../vies.js';
import { fatturapaRoutes } from './fatturapa.js';
import { codeListSchema, json, meSchema, problemResponses, rulePackListSchema } from './schemas.js';
import { sessionRoutes, type SessionOptions } from './session.js';
import { consentRoutes, type ConsentOptions } from './consents.js';

declare module 'fastify' {
  interface FastifyRequest { locale?: Locale; principal?: Principal }
  interface FastifyContextConfig { public?: boolean }
}

export interface V1Options {
  verifySession: VerifySession;
  resolveApiKey?: ResolveApiKey;
  /** The fatturapa worker behind `/v1/fatturapa/*`; without one those routes answer `500 internal_error` (a misconfiguration). */
  fatturapaWorker?: FatturapaWorker;
  now?: () => Date;
  /** The session token handler (`/v1/session*`); absent where the deployment has none. */
  session?: SessionOptions;
  /** The acceptance records of `/v1/me/consents` (PR-24). */
  consents: ConsentOptions;
  /** Accounts, companies and profiles (repo/, PR-25). */
  storage: Storage;
  /** The VIES client of `/v1/lookups/vat` (PR-28; default: the EU service). */
  vies?: ViesClient;
}

/**
 * CORS for `/v1` (plan §2.2, PR-10): exact origins from CORS_ORIGINS, the methods the API will use, the `OpenFatture-*`
 * and `Idempotency-Key` request headers, and the response headers a browser client must read. No credentials: only
 * the `/v1/session*` routes of the token handler send cookies, with `sessionCors`.
 */
export const V1_CORS = {
  methods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE'],
  allowedHeaders: ['Authorization', 'Content-Type', 'Accept-Language', 'Idempotency-Key', 'OpenFatture-Version', 'OpenFatture-Company', 'OpenFatture-Mode'],
  exposedHeaders: ['Request-Id', 'OpenFatture-Version', 'Content-Language', 'Idempotent-Replayed', 'RateLimit', 'RateLimit-Policy', 'Retry-After', 'Link'],
  credentials: false,
  maxAge: 600,
};

/**
 * CORS for the token handler's `/v1/session*` routes (ADR-0020): credentials, for the web app's one origin only, POST
 * only, and the CSRF header. Every other `/v1` route stays without credentials.
 */
export const sessionCors = (origin: string) => ({
  origin: [origin], credentials: true, methods: ['POST'], maxAge: 600,
  allowedHeaders: ['Content-Type', 'Accept-Language', 'OpenFatture-Version', 'OpenFatture-CSRF'],
  exposedHeaders: ['Request-Id', 'OpenFatture-Version', 'Content-Language', 'Retry-After'],
});

/** Decodes percent-escapes of unreserved characters (RFC 3986 §2.3), as the router does before matching. */
const unreserved = (url: string) => url.replace(/%([0-9a-f]{2})/gi, (escape, hex: string) => {
  const char = String.fromCharCode(Number.parseInt(hex, 16));
  return /[A-Za-z0-9._~-]/.test(char) ? char : escape;
});
/**
 * `/v1` paths, including `/v1` itself; the legacy `/api` hooks skip them. The router decodes `/%76%31/me` to the
 * `/v1/me` route, so the test does too: a path decides its namespace the same way for the router and for the hooks.
 */
export const isV1Path = (url: string) => /^\/v1(?:[/?#]|$)/.test(unreserved(url));
/** The token handler's paths (`/v1/session`, `/v1/session/…`), decoded as the router decodes them. */
export const isSessionPath = (url: string) => /^\/v1\/session(?:[/?#]|$)/.test(unreserved(url));

/** The informational headers of the per-container safety-net limiter (plan §4.9): never part of the /v1 contract. */
const CONTAINER_RATE_LIMIT_HEADERS = ['x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset'];

interface ZodIssueLike { code: string; message?: string; path?: PropertyKey[]; params?: { reason?: unknown }; errors?: ZodIssueLike[][]; keys?: string[]; note?: string }
const pointerOf = (path: readonly PropertyKey[] = []) => path.map(key => `/${String(key).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
const depth = (branch: ZodIssueLike[]) => Math.max(0, ...branch.map(issue => (issue.path?.length ?? 0) + (issue.errors ? 1 : 0)));
/**
 * A failed check as a problem item. A union reports the branch that got furthest (the deepest path), so an inline
 * customer with a bad VAT number is `invalid_vat_number` at `…/customer/vat_number`, not "invalid union". A domain
 * schema names its failure with a catalogue code (its message): the item keeps it, with its IT/EN text.
 */
/** True when the body has the parent of `pointer` but not the member itself: a missing field, whatever check failed. */
function missingAt(body: unknown, pointer: string): boolean {
  if (!pointer) return false;
  const keys = pointer.slice(1).split('/').map(key => key.replace(/~1/g, '/').replace(/~0/g, '~'));
  let parent: unknown = body;
  for (const key of keys.slice(0, -1)) {
    if (!parent || typeof parent !== 'object') return false;
    parent = (parent as Record<string, unknown>)[key];
  }
  return !!parent && typeof parent === 'object' && !Array.isArray(parent) && !Object.hasOwn(parent, keys.at(-1)!);
}
function issueItems(issue: ZodIssueLike, pointer: string, locale: Locale, body?: unknown): { pointer: string; code: string; detail: string }[] {
  // A missing field is `required`, whichever check (a type, a union, a code list) it failed: never zod's own wording.
  // A domain rule on a missing field (`vat.nature_required`, 00400) is more precise and keeps its own code.
  if (issue.code !== 'unrecognized_keys' && issue.code !== 'custom' && missingAt(body, pointer)) return [{ pointer, code: 'required', detail: itemDetail('required', locale) }];
  // A discriminator that matches no branch (`sandbox_only: "true"`) is a value outside the allowed ones.
  if (issue.code === 'invalid_union' && issue.note === 'No matching discriminator') return [{ pointer, code: 'invalid_value', detail: itemDetail('invalid_value', locale) }];
  if (issue.code === 'invalid_union' && issue.errors?.length) {
    const branch = issue.errors.reduce((best, next) => (depth(next) > depth(best) ? next : best));
    return branch.flatMap(inner => issueItems(inner, pointer + pointerOf(inner.path), locale, body));
  }
  // Each unknown field by name.
  if (issue.code === 'unrecognized_keys' && issue.keys?.length) return issue.keys.map(key => ({ pointer: pointer + pointerOf([key]), code: issue.code, detail: itemDetail(issue.code, locale) }));
  if (issue.code === 'custom' && issue.message && hasItemDetail(issue.message)) return [{ pointer, code: issue.message, detail: itemDetail(issue.message, locale) }];
  const domain = issue.message !== undefined && issue.message !== issue.code && isDomainIssueCode(issue.message) ? issue.message : undefined;
  const reason = typeof issue.params?.reason === 'string' ? issue.params.reason : undefined;
  return [{ pointer, code: domain ?? issue.code, detail: (domain && domainIssueMessage(domain, locale, reason)) ?? itemDetail(issue.code, locale) }];
}

/**
 * A schema a handler checks itself (a merged JSON Merge Patch, for example) as `422 validation_failed`, with the
 * same items as a route's body schema: `base` is the pointer of the checked value in `body`.
 */
export function validationProblem(error: z.ZodError, locale: Locale, body: unknown, base = ''): ProblemError {
  return new ProblemError('validation_failed', { errors: error.issues.flatMap(issue => issueItems(issue as unknown as ZodIssueLike, base + pointerOf(issue.path), locale, body)) });
}

/** A lone surrogate: with the `u` flag a valid pair is one astral code point, so only an unpaired half matches. */
const LONE_SURROGATE = /\p{Cs}/u;
const LONE_SURROGATES = /\p{Cs}/gu;
/** At most this many items name the malformed places of a body. */
const MALFORMED_ITEMS = 20;
interface Step { readonly value: unknown; readonly parent?: Step; readonly key?: string }
/** The JSON Pointer of a step, its member names' lone surrogates shown as U+FFFD so the problem body stays clean. */
const pointerOfStep = (step: Step): string => {
  const keys: string[] = [];
  for (let at: Step | undefined = step; at?.key !== undefined; at = at.parent) keys.push(at.key.replace(LONE_SURROGATES, '\ufffd'));
  return pointerOf(keys.reverse());
};
/**
 * The pointers of the strings and member names of a JSON value that are not well-formed Unicode (a lone surrogate).
 * Iterative, so no nesting depth can overflow the stack; a pointer is built only for a hit, and the walk stops at
 * the item cap.
 */
function malformed(body: unknown): string[] {
  const found: string[] = [];
  if (!body || typeof body !== 'object') return typeof body === 'string' && LONE_SURROGATE.test(body) ? [''] : [];
  const pending: Step[] = [{ value: body }];
  /** A child: a string is checked at once, an object or array walked later, anything else skipped. */
  const visit = (parent: Step, key: string, value: unknown) => {
    if (typeof value === 'string') { if (LONE_SURROGATE.test(value) && found.length < MALFORMED_ITEMS) found.push(pointerOfStep({ value, parent, key })); }
    else if (value && typeof value === 'object') pending.push({ value, parent, key });
  };
  while (pending.length && found.length < MALFORMED_ITEMS) {
    const step = pending.pop()!;
    const value = step.value as object;
    if (Array.isArray(value)) { for (let index = value.length - 1; index >= 0; index--) visit(step, String(index), value[index]); continue; }
    const names = Object.keys(value);
    for (let index = names.length - 1; index >= 0; index--) {
      const name = names[index]!;
      if (LONE_SURROGATE.test(name) && found.length < MALFORMED_ITEMS) found.push(pointerOfStep({ value: null, parent: step, key: name }));
      visit(step, name, (value as Record<string, unknown>)[name]);
    }
  }
  return found;
}
/**
 * A JSON body with a lone surrogate anywhere (`"\ud800"`, in a value or a member name) is `422`, item
 * `invalid_unicode`, before any route checks it: UTF-8, and so storage and FatturaPA, cannot carry it.
 */
async function wellFormedBody(request: FastifyRequest) {
  const pointers = malformed(request.body);
  if (pointers.length) throw new ProblemError('validation_failed', { errors: pointers.map(pointer => ({ pointer, code: 'invalid_unicode', detail: itemDetail('invalid_unicode', request.locale!) })) });
}

/** Maps a Fastify or plugin error to a catalogue code. Unknown errors are a 500 whose message is never returned. */
function classify(error: FastifyError, locale: Locale, requestBody?: unknown): { code: ProblemCode; errors?: ProblemItem[] } {
  if (hasZodFastifySchemaValidationErrors(error)) {
    const where = (error as { validationContext?: string }).validationContext;
    const body = where === 'body';
    return { code: body ? 'validation_failed' : 'invalid_request', errors: error.validation.flatMap(issue => {
      const items = issueItems({ ...(issue.params as object), code: issue.keyword, message: issue.message }, issue.instancePath === '/' ? '' : issue.instancePath, locale, body ? requestBody : undefined);
      // The body itself is the empty pointer (RFC 6901), as in every other /v1 item.
      return items.map(({ pointer, ...item }) => ({ ...(body ? { pointer } : { parameter: pointer.split('/')[1] || where || 'request' }), ...item }));
    }) };
  }
  if (error.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') return { code: 'unsupported_media_type' };
  if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return { code: 'payload_too_large' };
  if (error.code === 'FST_ERR_CTP_INVALID_JSON_BODY' || error.code === 'FST_ERR_CTP_EMPTY_JSON_BODY' || error instanceof SyntaxError) return { code: 'invalid_json' };
  if (error.statusCode === 429) return { code: 'rate_limited' };
  if (error.statusCode === 404) return { code: 'route_not_found' };
  if (error.statusCode === 401) return { code: 'authentication_required' };
  if (error.statusCode === 403) return { code: 'permission_denied' };
  if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) return { code: 'invalid_request' };
  return { code: 'internal_error' };
}

/**
 * The headers every `/v1` response carries, problems included. Idempotent: an error raised by a root hook (the
 * rate limiter) reaches the error handler before the `/v1` hook has run. `Vary` is appended to, never replaced, so
 * the CORS plugin's `Vary: Origin` survives.
 */
export function stampV1(request: FastifyRequest, reply: FastifyReply, version: string = CURRENT_API_VERSION) {
  request.locale ??= negotiateLocale(request.headers['accept-language']);
  if (reply.getHeader('request-id') === undefined) reply.header('Request-Id', request.id);
  if (reply.getHeader('openfatture-version') === undefined) reply.header('OpenFatture-Version', version);
  const vary = String(reply.getHeader('vary') ?? '');
  if (!/(^|,)\s*accept-language\s*(,|$)/i.test(vary)) reply.header('Vary', vary ? `${vary}, Accept-Language` : 'Accept-Language');
}

/**
 * The public `/v1` contract (plan §2.2, PR-10): RFC 9457 problems in English or Italian, `req_` request IDs, the
 * `OpenFatture-Version` echo, and authentication by the current pool's access token. API keys are checked for shape
 * and checksum before anything else; issuing them comes later. Registered under the `/v1` prefix.
 */
export async function v1Routes(app: FastifyInstance, options: V1Options) {
  const resolveApiKey = options.resolveApiKey ?? noApiKeys;
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  // JSON Merge Patch bodies (RFC 7396) are JSON.
  app.addContentTypeParser('application/merge-patch+json', { parseAs: 'string' }, app.getDefaultJsonParser('error', 'error'));

  app.addHook('onRequest', async (request, reply) => {
    const version = requestedVersion(request.headers['openfatture-version']);
    stampV1(request, reply, version);
    if (!version) throw new ProblemError('unsupported_version', { params: { supported: API_VERSIONS.join(', ') } });
    // Before the public and not-found short cuts: a key in the URL or a malformed key is refused on every /v1 path.
    if (request.method !== 'OPTIONS') preCheck(request);
    if (request.method === 'OPTIONS' || request.is404 || request.routeOptions.config?.public) return;
    request.principal = await authenticate(request, options.verifySession, resolveApiKey);
  });
  app.addHook('preValidation', wellFormedBody);
  // The per-container counts mean nothing to a client across Lambda containers; the contract's RateLimit headers come
  // with the per-key limiter (PR-36). A 429 keeps its Retry-After.
  app.addHook('onSend', async (_request, reply, payload) => {
    for (const header of CONTAINER_RATE_LIMIT_HEADERS) reply.removeHeader(header);
    return payload;
  });

  app.setErrorHandler((error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
    stampV1(request, reply);
    if (error instanceof ProblemError) return sendProblem(reply, request, error.code, error.options);
    // A cursor that fails its signature or names other filters, another list or another tenant (src/repo/cursor.ts).
    if (error instanceof InvalidCursorError) return sendProblem(reply, request, 'invalid_cursor', { errors: [{ parameter: 'cursor', code: 'invalid', detail: itemDetail('invalid', request.locale!) }] });
    const { code, errors } = classify(error, request.locale!, request.body);
    if (code === 'internal_error') request.log.error({ err: error, requestId: request.id }, 'Request failed');
    const retryAfter = reply.getHeader('retry-after');
    return sendProblem(reply, request, code, {
      ...(errors ? { errors } : {}),
      ...(code === 'rate_limited' && retryAfter === undefined ? { headers: { 'Retry-After': '60' } } : {}),
    });
  });
  app.setNotFoundHandler((request, reply) => { stampV1(request, reply); return sendProblem(reply, request, 'route_not_found'); });

  const api = app.withTypeProvider<ZodTypeProvider>();
  api.get('/me', {
    schema: {
      operationId: 'retrieveMe', summary: 'Retrieve the current credential', tags: ['Me'], 'x-i18n': { it: { summary: 'Recupera la credenziale corrente' } },
      description: 'Returns who the request authenticates as, and for a session the accounts and companies the user belongs to, with their role (the account switcher). With none, the user has not created a company yet. An API key shows its account and, for a company key, its company. No company header is needed.',
      security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }], 'x-openfatture-scopes': [],
      response: { 200: json('The credential of the request.', meSchema), ...problemResponses },
    },
  }, async request => {
    const principal = request.principal!;
    return principal.type === 'session'
      ? { object: 'me' as const, credential: { type: 'session' as const }, user: { subject: principal.subject }, locale: request.locale!, memberships: await membershipsOf(principal.subject, options.storage.repository) }
      : { object: 'me' as const, credential: { type: 'api_key' as const, livemode: principal.mode === 'live', account: principal.account, company: principal.company ?? null }, user: null, locale: request.locale!, memberships: null };
  });

  api.get('/meta/rules', {
    config: { public: true },
    schema: {
      operationId: 'listRulePacks', summary: 'List the fiscal rule packs', tags: ['Meta'],
      description: 'Fiscal rule packs are versioned separately from the API (`rules_version`). This endpoint is a stub: the list stays empty until the first rule pack ships. No credential is needed.',
      security: [], 'x-openfatture-scopes': [],
      response: { 200: json('The rule packs.', rulePackListSchema), ...problemResponses },
    },
  }, async () => ({ object: 'list' as const, data: [], has_more: false, next_cursor: null }));

  if (options.session) sessionRoutes(app, options.session);

  const listIds = Object.keys(codeLists) as CodeListId[];
  api.get('/meta/codes/:list', {
    config: { public: true },
    schema: {
      operationId: 'retrieveCodeList', summary: 'Retrieve a FatturaPA code list', tags: ['Meta'],
      description: `Returns a FatturaPA code list with Italian and English labels and its sources. Lists: ${listIds.map(id => `\`${id}\``).join(', ')}. No credential is needed.`,
      security: [], 'x-openfatture-scopes': [],
      params: z.object({ list: z.string().regex(/^[a-z][a-z_]{0,63}$/).describe('The list ID, such as `tipo_documento` or `natura`.') }),
      response: { 200: json('The code list.', codeListSchema), ...problemResponses },
    },
  }, async request => {
    const list = codeLists[request.params.list as CodeListId];
    if (!Object.hasOwn(codeLists, request.params.list) || !list) {
      throw new ProblemError('resource_not_found', { errors: [{ parameter: 'list', code: 'unknown_code_list', detail: (request.locale === 'it' ? 'Elenchi disponibili: ' : 'Available lists: ') + listIds.join(', ') }] });
    }
    // The domain lists are deeply readonly; the response schema re-validates the shape on the way out.
    return { object: 'code_list' as const, ...(list as unknown as Omit<z.output<typeof codeListSchema>, 'object'>) };
  });

  fatturapaRoutes(app, options.fatturapaWorker, options.now ?? (() => new Date()));
  consentRoutes(app, options.consents);
  companyRoutes(app, { storage: options.storage, now: options.now ?? (() => new Date()) });
  // Customers, products and the VIES lookup (PR-28).
  catalogueRoutes(app, { storage: options.storage, now: options.now ?? (() => new Date()) });
  productRoutes(app, { storage: options.storage, now: options.now ?? (() => new Date()) });
  lookupRoutes(app, options.vies ?? viesClient());
}

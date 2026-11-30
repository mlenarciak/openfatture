/**
 * The typed client of the public `/v1` API (plan §8.2 PR-16): openapi-fetch over the types that
 * `npm run openapi:web` generates from openapi/openapi.v1.yaml, so paths, parameters and bodies are checked by `tsc`.
 *
 * Every request carries the pinned `OpenFatture-Version`, the page's language as `Accept-Language` (problem messages
 * come back in it) and, when there is one, the session access token. A non-2xx answer becomes a `V1ProblemError`
 * holding the RFC 9457 problem.
 *
 * The screens still use the legacy `/api` (api.ts); they move to this client with the session token handler (PR-19)
 * and the new flows. Nothing imports it yet, so it adds nothing to the bundle until then.
 */
import createClient from 'openapi-fetch';
import { getConfig } from '../config';
import { getToken } from '../auth';
import { getLocale, t, type Locale } from '../i18n';
import type { components, paths } from './v1-schema';

/** The only `/v1` version (openapi.v1.yaml `info.version`); pinned so a new default never changes a response. */
export const API_VERSION = '2026-12-01';
export type Problem = components['schemas']['Problem'];
export type V1Client = ReturnType<typeof createClient<paths>>;

/**
 * The client's base: the schema's paths already start with `/v1`, so `https://api.openfatture.com/v1` becomes
 * `https://api.openfatture.com`, and the same-origin `/v1` of local development becomes `''`.
 */
export function v1Origin(apiV1BaseUrl: string): string {
  return apiV1BaseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}

const isProblem = (value: unknown): value is Problem => !!value && typeof value === 'object' && typeof (value as Problem).code === 'string' && typeof (value as Problem).status === 'number';

/** A `/v1` request that failed: the problem the API returned, or one built from the HTTP status for a non-problem body. */
export class V1ProblemError extends Error {
  readonly problem: Problem;
  constructor(problem: Problem) {
    super(problem.detail || problem.title);
    this.name = 'V1ProblemError';
    this.problem = problem;
  }
  get status() { return this.problem.status; }
  get code() { return this.problem.code; }
  get requestId() { return this.problem.request_id; }
  get retryable() { return this.problem.retryable; }
}

export function problemFrom(error: unknown, response: Response): Problem {
  if (isProblem(error)) return error;
  return {
    type: 'about:blank', title: response.statusText || `HTTP ${response.status}`, status: response.status,
    detail: t('errors.requestFailed', { status: String(response.status) }), code: 'http_error',
    request_id: response.headers.get('Request-Id') ?? response.headers.get('x-amzn-RequestId') ?? '', retryable: response.status >= 500 || response.status === 429,
  };
}

export interface V1ClientOptions {
  /** `config.json` `apiV1BaseUrl`: `https://api.openfatture.com/v1`, or `/v1` on the same origin. */
  baseUrl: string;
  getToken?: () => string | undefined;
  getLocale?: () => Locale;
  fetch?: (request: Request) => Promise<Response>;
}

export function createV1Client(options: V1ClientOptions): V1Client {
  const client = createClient<paths>({ baseUrl: v1Origin(options.baseUrl), ...(options.fetch ? { fetch: options.fetch } : {}) });
  client.use({
    onRequest({ request }) {
      request.headers.set('OpenFatture-Version', API_VERSION);
      if (options.getLocale) request.headers.set('Accept-Language', options.getLocale());
      const token = options.getToken?.();
      if (token) request.headers.set('Authorization', `Bearer ${token}`);
      return request;
    },
  });
  return client;
}

/** The data of a successful call, or a thrown `V1ProblemError`: `const me = await unwrap(v1().GET('/v1/me'))`. */
export async function unwrap<T>(call: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await call;
  if (!response.ok || error !== undefined) throw new V1ProblemError(problemFrom(error, response));
  return data as T;
}

let shared: V1Client | undefined;
/** The app's client, built on first use from the loaded `config.json`, the session token and the page's language. */
export function v1(): V1Client {
  shared ??= createV1Client({ baseUrl: getConfig().apiV1BaseUrl ?? '/v1', getToken, getLocale });
  return shared;
}

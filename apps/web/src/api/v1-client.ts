/**
 * The typed client of the public `/v1` API (plan §8.2 PR-16): openapi-fetch over the types that
 * `npm run openapi:web` generates from openapi/openapi.v1.yaml, so paths, parameters and bodies are checked by `tsc`.
 *
 * Every request carries the pinned `OpenFatture-Version`, the page's language as `Accept-Language` (problem messages
 * come back in it), the selected company as `OpenFatture-Company` and the session's `OpenFatture-Mode` when there are
 * ones (plan §2.2, API-08), and the session access token. A non-2xx answer, or a request that never got an answer,
 * becomes a `V1ProblemError` holding an RFC 9457 problem.
 *
 * In the public browser demo nothing leaves the page (auth.ts): the app's client refuses to send, with a
 * `demo_offline` problem, before `fetch` runs.
 *
 * The legacy workspace uses `/api` (api.ts). Onboarding and the new workspace use this client.
 * The session token handler (auth.ts) calls `/v1/session*` itself.
 */
import createClient from 'openapi-fetch';
import { API_VERSION, getConfig } from '../config';
import { freshToken, isPublicDemo } from '../auth';
import { selectedCompany, selectedMode } from '../api';
import { getLocale, t, type Locale } from '../i18n';
import type { components, paths } from './v1-schema';

export { API_VERSION };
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

/** A problem for a request that got no HTTP answer: offline, DNS, CORS or an aborted connection. */
export function networkProblem(): Problem {
  return { type: 'about:blank', title: 'Network error', status: 0, detail: t('errors.network'), code: 'network_error', request_id: '', retryable: true };
}

/** The problem the demo guard throws: the public browser demo never sends a request to the API. */
export function demoOfflineProblem(): Problem {
  return { type: 'about:blank', title: 'Browser demo', status: 0, detail: t('errors.demoOffline'), code: 'demo_offline', request_id: '', retryable: false };
}

export interface V1ClientOptions {
  /** `config.json` `apiV1BaseUrl`: `https://api.openfatture.com/v1`, or `/v1` on the same origin. */
  baseUrl: string;
  /** The session access token; may refresh it first (auth.ts `freshToken`). */
  getToken?: () => string | undefined | Promise<string | undefined>;
  getLocale?: () => Locale;
  /** The selected company, sent as `OpenFatture-Company` (every session call needs it: plan §2.2, API-08). */
  getCompany?: () => string | undefined;
  /** The session's mode, sent as `OpenFatture-Mode` (plan §2.2 "Mode"); API keys carry theirs in the prefix. */
  getMode?: () => 'test' | 'live' | undefined;
  /** When it returns true, every request is refused with a `demo_offline` problem before `fetch` runs. */
  offline?: () => boolean;
  fetch?: (request: Request) => Promise<Response>;
}

export function createV1Client(options: V1ClientOptions): V1Client {
  const client = createClient<paths>({ baseUrl: v1Origin(options.baseUrl), ...(options.fetch ? { fetch: options.fetch } : {}) });
  client.use({
    async onRequest({ request }) {
      if (options.offline?.()) throw new V1ProblemError(demoOfflineProblem());
      request.headers.set('OpenFatture-Version', API_VERSION);
      if (options.getLocale) request.headers.set('Accept-Language', options.getLocale());
      const company = options.getCompany?.();
      if (company) request.headers.set('OpenFatture-Company', company);
      const mode = options.getMode?.();
      if (mode) request.headers.set('OpenFatture-Mode', mode);
      const token = await options.getToken?.();
      if (token) request.headers.set('Authorization', `Bearer ${token}`);
      return request;
    },
  });
  return client;
}

/**
 * The data of a successful call, or a thrown `V1ProblemError`: `const me = await unwrap(v1().GET('/v1/me'))`.
 * A request that got no answer (the network failed) throws one too, with the `network_error` code.
 */
export async function unwrap<T>(call: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  let result: { data?: T; error?: unknown; response: Response };
  try { result = await call; }
  catch (failure) {
    if (failure instanceof V1ProblemError) throw failure;
    throw new V1ProblemError(networkProblem());
  }
  const { data, error, response } = result;
  if (!response.ok || error !== undefined) throw new V1ProblemError(problemFrom(error, response));
  return data as T;
}

/**
 * An explicitly bound session client, independent of navigation. Studio can read several companies
 * concurrently, and team and credential operations have no data mode. Never change the global selection.
 */
export function boundV1(company?: string, mode?: 'test' | 'live'): V1Client {
  return createV1Client({
    baseUrl: getConfig().apiV1BaseUrl ?? '/v1', getToken: freshToken, getLocale,
    getCompany: () => company, getMode: () => mode, offline: isPublicDemo,
  });
}

let shared: V1Client | undefined;
/**
 * The app's client, built on first use from the loaded `config.json`: the session token, the page's language and the
 * workspace's selected company and mode. In the public browser demo it sends nothing (`offline`).
 */
export function v1(): V1Client {
  shared ??= createV1Client({ baseUrl: getConfig().apiV1BaseUrl ?? '/v1', getToken: freshToken, getLocale, getCompany: selectedCompany, getMode: selectedMode, offline: isPublicDemo });
  return shared;
}

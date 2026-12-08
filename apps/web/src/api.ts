import { freshToken, getConfig, isPublicDemo } from './auth';
import { LocalizedError, t, type MessageKey, type MessageParams } from './i18n';
import { saveBlob } from './lib/download';

let companyId: string | undefined;
let modeName: 'test' | 'live' | undefined;
export const selectCompany = (id: string) => { companyId = id; };
/** The company the workspace has selected (sent as `X-Company-Id` to `/api`, `OpenFatture-Company` to `/v1`). */
export const selectedCompany = () => companyId;
/** The mode the workspace acts in (`OpenFatture-Mode` on `/v1`, required on the company's routes): test until live activation (PR-50). */
export const selectMode = (mode: 'test' | 'live') => { modeName = mode; };
export const selectedMode = () => modeName;
/** An editor with unsaved changes (PR-40): sign-out asks first, as leaving the page does. */
let unsaved = false;
export const markUnsaved = (value: boolean) => { unsaved = value; };
export const hasUnsaved = () => unsaved;

/**
 * The stable error codes of the legacy `/api` (apps/api/src/app.ts, auth.ts, store.ts, xml.ts) and of the browser demo,
 * mapped to the catalogue. The API's own `message` is English and is never shown: an unknown code reads as
 * "request failed (status)", in the page's language.
 */
const ERROR_KEYS: Record<string, MessageKey> = {
  VALIDATION_ERROR: 'errors.validation',
  UNAUTHORIZED: 'errors.unauthorized',
  COMPANY_FORBIDDEN: 'errors.companyForbidden',
  NO_MEMBERSHIP: 'errors.noMembership',
  READ_ONLY: 'errors.readOnly',
  COMPANY_NOT_CONFIGURED: 'errors.companyNotConfigured',
  TENANT_CAPACITY_REACHED: 'errors.capacity',
  CLIENT_EXISTS: 'errors.clientExists',
  INVALID_CLIENT: 'errors.invalidClient',
  INVALID_DOCUMENT: 'errors.invalidDocument',
  DOCUMENT_NOT_FOUND: 'errors.documentNotFound',
  DOCUMENT_LIMIT_EXCEEDED: 'errors.amountLimit',
  INVALID_DOCUMENT_STATE: 'errors.onlyDraft',
  DOCUMENT_NOT_PAYABLE: 'errors.notPayable',
  OVERPAYMENT: 'errors.overpayment',
  FUTURE_PAYMENT: 'errors.futurePayment',
  IDEMPOTENCY_KEY_REUSED: 'errors.idempotencyReused',
  NOT_A_FISCAL_DOCUMENT: 'errors.quoteNoXml',
  NOT_FOUND: 'errors.notFound',
  INTERNAL_ERROR: 'errors.internal',
};

/** The catalogue entry for an `/api` error answer: by its code, else by its status. */
export function apiErrorKey(code: string | undefined, status: number): { key: MessageKey; params?: MessageParams } {
  const key = code ? ERROR_KEYS[code] : undefined;
  if (key) return { key };
  if (status === 401) return { key: 'errors.unauthorized' };
  if (status >= 500) return { key: 'errors.internal' };
  return { key: 'errors.requestFailed', params: { status: String(status) } };
}

/** A failed `/api` call. Its message is a catalogue entry, so a screen that shows it follows a language switch. */
export class ApiError extends LocalizedError {
  constructor(key: MessageKey, readonly status: number, readonly requestId?: string, readonly code?: string, params?: MessageParams) {
    super(key, params);
    this.name = 'ApiError';
  }
}

/** The code of an `ApiError` for a request that got no answer. */
export const NETWORK_ERROR = 'NETWORK_ERROR';

/**
 * `fetch` against the API. A request that got no answer (offline, DNS, a CORS refusal) throws an `ApiError` with
 * status 0 and the `NETWORK_ERROR` code, so the screen reads `errors.network` in its language rather than the
 * browser's own English text ("Failed to fetch"). A request its caller aborted keeps its `AbortError`.
 */
async function send(path: string, init: RequestInit): Promise<Response> {
  try { return await fetch(`${getConfig().apiBaseUrl.replace(/\/$/, '')}${path}`, init); }
  catch (failure) {
    if (init.signal?.aborted) throw failure;
    throw new ApiError('errors.network', 0, undefined, NETWORK_ERROR);
  }
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (isPublicDemo()) {
    const { demoRequest } = await import('./demo');
    try { return await demoRequest<T>(path, options, companyId); }
    catch (error) {
      // A DemoError already names its catalogue entry; keep it, with the demo's status, code and request ID.
      if (error instanceof LocalizedError && 'status' in error) {
        const demo = error as LocalizedError & { status: number; code?: string; requestId?: string };
        throw new ApiError(demo.key, Number(demo.status), demo.requestId, demo.code, demo.params);
      }
      throw error;
    }
  }
  const headers = new Headers(options.headers);
  if (options.body) headers.set('Content-Type', 'application/json');
  const token = await freshToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (companyId) headers.set('X-Company-Id', companyId);
  const response = await send(path, { ...options, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: { code?: string; requestId?: string }; code?: string; requestId?: string };
    const code = body.error?.code ?? body.code;
    const { key, params } = apiErrorKey(code, response.status);
    throw new ApiError(key, response.status, body.error?.requestId ?? body.requestId, code, params);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function downloadXml(id: string) {
  if (isPublicDemo()) {
    const { demoXml } = await import('./demo');
    saveXml(new Blob([demoXml(id, companyId)], { type: 'application/xml' }), id);
    return;
  }
  const headers = new Headers();
  const token = await freshToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (companyId) headers.set('X-Company-Id', companyId);
  const response = await send(`/api/documents/${id}/xml`, { headers });
  if (!response.ok) throw new LocalizedError('errors.xmlDownload');
  saveXml(await response.blob(), id);
}

function saveXml(blob: Blob, id: string) {
  saveBlob(blob, t('documents.xmlFileName', { id }));
}

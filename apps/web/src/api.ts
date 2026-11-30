import { getConfig, getToken, isPublicDemo } from './auth';
import { LocalizedError, t } from './i18n';
import { saveBlob } from './lib/download';

let companyId: string | undefined;
export const selectCompany = (id: string) => { companyId = id; };
export class ApiError extends Error {
  constructor(message: string, public status: number, public requestId?: string) { super(message); }
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (isPublicDemo()) {
    const { demoRequest } = await import('./demo');
    try { return await demoRequest<T>(path, options, companyId); }
    catch (error) {
      if (error instanceof Error && 'status' in error) throw new ApiError(error.message, Number(error.status));
      throw error;
    }
  }
  const headers = new Headers(options.headers);
  if (options.body) headers.set('Content-Type', 'application/json');
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (companyId) headers.set('X-Company-Id', companyId);
  const response = await fetch(`${getConfig().apiBaseUrl.replace(/\/$/, '')}${path}`, { ...options, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: { message?: string; code?: string; requestId?: string }; message?: string; requestId?: string };
    const message = body.error?.code === 'VALIDATION_ERROR' ? t('errors.validation') : body.error?.message || body.message || t('errors.requestFailed', { status: String(response.status) });
    throw new ApiError(message, response.status, body.error?.requestId ?? body.requestId);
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
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (companyId) headers.set('X-Company-Id', companyId);
  const response = await fetch(`${getConfig().apiBaseUrl.replace(/\/$/, '')}/api/documents/${id}/xml`, { headers });
  if (!response.ok) throw new LocalizedError('errors.xmlDownload');
  saveXml(await response.blob(), id);
}

function saveXml(blob: Blob, id: string) {
  saveBlob(blob, t('documents.xmlFileName', { id }));
}

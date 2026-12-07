import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useItalian } from './italian';
import type { Company, Document } from '@openfatture/domain';
function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return { get length() { return values.size; }, clear() { values.clear(); }, getItem: key => values.get(key) ?? null, key: index => [...values.keys()][index] ?? null, removeItem(key) { values.delete(key); }, setItem(key, value) { values.set(key, String(value)); } };
}
const runtime = {
  apiBaseUrl: 'https://api.example.invalid/', features: { publicDemo: true, multiTenant: true },
  auth: { mode: 'cognito', domain: 'https://login.example.invalid', clientId: 'browser-client', redirectUri: 'https://openfatture.example/auth/callback', logoutUri: 'https://openfatture.example/' },
};
let fetchMock: ReturnType<typeof vi.fn>;
let locationMock: { hostname: string; pathname: string; search: string; assign: ReturnType<typeof vi.fn> };
let downloaded: Blob | undefined;
let anchor: { href: string; download: string; click: ReturnType<typeof vi.fn> };
beforeEach(async () => {
  vi.resetModules(); await useItalian(); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-12T12:00:00.000Z'));
  locationMock = { hostname: 'openfatture.example', pathname: '/', search: '', assign: vi.fn() };
  fetchMock = vi.fn(async () => new Response(JSON.stringify(runtime), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock); vi.stubGlobal('sessionStorage', memoryStorage()); vi.stubGlobal('location', locationMock); vi.stubGlobal('history', { replaceState: vi.fn() });
  downloaded = undefined; anchor = { href: '', download: '', click: vi.fn() };
  vi.stubGlobal('document', { createElement: vi.fn((tag: string) => { if (tag !== 'a') throw new Error('Unexpected element'); return anchor; }) });
  vi.spyOn(URL, 'createObjectURL').mockImplementation(value => { downloaded = value as Blob; return 'blob:isolated-demo'; });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});
afterEach(() => { vi.runOnlyPendingTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('public demo API routing', () => {
  it('serves requests and XML blobs entirely in the browser with the selected demo company', async () => {
    locationMock.pathname = '/demo';
    sessionStorage.setItem('openfatture.session', JSON.stringify({ token: 'real-token-must-be-cleared', expires: Date.now() + 100_000 }));
    const auth = await import('../src/auth'); await auth.loadConfig();
    const api = await import('../src/api');
    expect(auth.getToken()).toBeUndefined(); expect(sessionStorage.getItem('openfatture.session')).toBeNull();
    fetchMock.mockClear(); fetchMock.mockImplementation(() => { throw new Error('Active public demo must never call the backend'); });
    const companies = await api.request<Company[]>('/api/companies'); const selected = companies[1]!.id;
    api.selectCompany(selected);
    const documents = await api.request<Document[]>('/api/documents'); expect(documents.every(document => document.id.startsWith(selected))).toBe(true);
    await api.downloadXml(documents[0]!.id);
    expect(anchor.click).toHaveBeenCalledOnce(); expect(anchor.download).toContain(documents[0]!.id);
    expect(downloaded).toBeInstanceOf(Blob); expect(await downloaded!.text()).toContain('DEMO SINTETICA'); expect(await downloaded!.text()).toContain('Aurora Studio');
    expect(fetchMock).not.toHaveBeenCalled();
    vi.runOnlyPendingTimers(); expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:isolated-demo');
  });

  it('returns browser validation failures without trying the API', async () => {
    locationMock.pathname = '/demo';
    const auth = await import('../src/auth'); await auth.loadConfig(); const api = await import('../src/api');
    fetchMock.mockClear();
    await expect(api.request('/api/documents', { method: 'POST', body: JSON.stringify({ lines: [] }) })).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores a stale demo marker when the public feature is disabled and preserves backend authentication and company selection', async () => {
    sessionStorage.setItem('openfatture.public-demo', 'true');
    // A signed-in browser: the session cookie gives a 15-minute access token at start-up (auth.ts).
    vi.stubGlobal('localStorage', memoryStorage()); localStorage.setItem('openfatture.signed-in', '1');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ...runtime, features: { ...runtime.features, publicDemo: false } })));
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ object: 'session', access_token: 'valid-access-token', id_token: 'id', token_type: 'Bearer', expires_in: 900 })));
    const auth = await import('../src/auth'); await auth.loadConfig(); const api = await import('../src/api');
    expect(auth.isPublicDemo()).toBe(false);
    api.selectCompany('company_production');
    fetchMock.mockResolvedValueOnce(new Response('[]', { status: 200 }));
    await api.request('/api/documents', { headers: { 'Idempotency-Key': 'preserved_key_123' } });
    const [url, options] = fetchMock.mock.calls.at(-1)! as unknown as [string, RequestInit];
    expect(url).toBe('https://api.example.invalid/api/documents');
    const headers = new Headers(options.headers); expect(headers.get('Authorization')).toBe('Bearer valid-access-token'); expect(headers.get('X-Company-Id')).toBe('company_production'); expect(headers.get('Idempotency-Key')).toBe('preserved_key_123');
    expect(sessionStorage.getItem('openfatture.browser-demo.v1')).toBeNull();
    // The token expired and the session ended meanwhile: the refresh is refused, and no stale token is sent.
    vi.setSystemTime(new Date('2026-11-12T12:15:00.000Z'));
    fetchMock.mockResolvedValueOnce(new Response('{"code":"session_expired"}', { status: 401 }));
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'Sign in required' } }), { status: 401 }));
    await expect(api.request('/api/documents')).rejects.toMatchObject({ status: 401 });
    const [, expiredOptions] = fetchMock.mock.calls.at(-1)! as unknown as [string, RequestInit];
    expect(new Headers(expiredOptions.headers).get('Authorization')).toBeNull();
    expect(auth.isPublicDemo()).toBe(false); expect(sessionStorage.getItem('openfatture.browser-demo.v1')).toBeNull();
  });

  it.each([401, 503])('propagates backend HTTP %s without substituting synthetic demo data', async status => {
    const auth = await import('../src/auth'); await auth.loadConfig(); const api = await import('../src/api');
    expect(auth.isPublicDemo()).toBe(false); api.selectCompany('company_real');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'SERVICE_ERROR', message: 'Backend unavailable', requestId: 'server-request-123' } }), { status }));
    // The server's own (English) message is never shown: an unknown code reads by its status, in the page's language.
    await expect(api.request('/api/documents')).rejects.toMatchObject({ status, requestId: 'server-request-123', code: 'SERVICE_ERROR', message: status === 401 ? 'Accedi per continuare.' : 'Non siamo riusciti a completare la richiesta. Riprova tra poco.' });
    const [, options] = fetchMock.mock.calls.at(-1)! as unknown as [string, RequestInit]; expect(new Headers(options.headers).get('Authorization')).toBeNull();
    expect(auth.isPublicDemo()).toBe(false); expect(sessionStorage.getItem('openfatture.public-demo')).toBeNull(); expect(sessionStorage.getItem('openfatture.browser-demo.v1')).toBeNull(); expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shows legacy /api errors from the catalogue by their stable code, in the language of the screen', async () => {
    const auth = await import('../src/auth'); await auth.loadConfig(); const api = await import('../src/api'); const i18n = await import('../src/i18n');
    const answer = (status: number, code: string) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code, message: 'English server text', requestId: 'req-synthetic' } }), { status }));
    answer(409, 'CLIENT_EXISTS');
    const exists = await api.request('/api/clients', { method: 'POST', body: '{}' }).catch(error => error as InstanceType<typeof api.ApiError>);
    expect(exists).toBeInstanceOf(api.ApiError);
    expect(exists).toMatchObject({ status: 409, code: 'CLIENT_EXISTS', key: 'errors.clientExists', message: 'Esiste già un cliente con questa partita IVA.' });
    await i18n.loadCatalogue('en');
    await i18n.setLocale('en', { persist: false });
    expect(i18n.errorMessage(exists)).toBe('A customer with this VAT number already exists.');
    const cases: [number, string, string][] = [
      [409, 'DOCUMENT_NOT_PAYABLE', 'Mark the invoice as ready before recording a payment.'],
      [409, 'OVERPAYMENT', 'The payment exceeds the amount still due.'],
      [400, 'FUTURE_PAYMENT', "The payment date can't be in the future."],
      [409, 'INVALID_DOCUMENT_STATE', 'Only a draft can be marked as ready.'],
      [400, 'VALIDATION_ERROR', i18n.t('errors.validation')],
      [404, 'NOT_FOUND', 'Not found.'],
      [500, 'INTERNAL_ERROR', 'The request could not be completed. Try again shortly.'],
      [418, 'SOMETHING_NEW', 'Request failed (418)'],
    ];
    for (const [status, code, message] of cases) {
      answer(status, code);
      await expect(api.request('/api/payments', { method: 'POST', body: '{}' })).rejects.toMatchObject({ status, code, message });
    }
    await i18n.setLocale('it', { persist: false });
  });

  it('reads a request that got no answer in the language of the screen, not as the browser\'s English TypeError', async () => {
    const auth = await import('../src/auth'); await auth.loadConfig(); const api = await import('../src/api'); const i18n = await import('../src/i18n');
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const offline = await api.request('/api/dashboard').catch(error => error as InstanceType<typeof api.ApiError>);
    expect(offline).toBeInstanceOf(api.ApiError);
    expect(offline).toMatchObject({ status: 0, code: api.NETWORK_ERROR, key: 'errors.network', message: 'Connessione non riuscita. Controlla la rete e riprova.' });
    fetchMock.mockRejectedValueOnce(new TypeError('NetworkError when attempting to fetch resource.'));
    await expect(api.downloadXml('real-document-id')).rejects.toMatchObject({ status: 0, code: api.NETWORK_ERROR, message: 'Connessione non riuscita. Controlla la rete e riprova.' });
    expect(downloaded).toBeUndefined(); expect(anchor.click).not.toHaveBeenCalled();
    await i18n.loadCatalogue('en');
    await i18n.setLocale('en', { persist: false });
    expect(i18n.errorMessage(offline)).toBe('Could not connect. Check your network and try again.');
    await i18n.setLocale('it', { persist: false });
  });

  it('keeps the AbortError of a request its caller cancelled', async () => {
    const auth = await import('../src/auth'); await auth.loadConfig(); const api = await import('../src/api');
    const controller = new AbortController(); controller.abort();
    const aborted = new DOMException('The operation was aborted.', 'AbortError');
    fetchMock.mockRejectedValueOnce(aborted);
    await expect(api.request('/api/documents', { signal: controller.signal })).rejects.toBe(aborted);
  });

  it('never replaces a failed production XML download with a local demo blob', async () => {
    const auth = await import('../src/auth'); await auth.loadConfig(); const api = await import('../src/api'); api.selectCompany('company_real');
    fetchMock.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
    await expect(api.downloadXml('real-document-id')).rejects.toThrow('Impossibile scaricare');
    expect(downloaded).toBeUndefined(); expect(anchor.click).not.toHaveBeenCalled();
    const [url, options] = fetchMock.mock.calls.at(-1)! as unknown as [string, RequestInit]; expect(url).toBe('https://api.example.invalid/api/documents/real-document-id/xml'); expect(new Headers(options.headers).get('X-Company-Id')).toBe('company_real');
  });
});

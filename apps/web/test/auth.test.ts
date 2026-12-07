import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { useItalian } from './italian';
import { createHash, webcrypto } from 'node:crypto';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return { get length() { return data.size; }, clear: () => data.clear(), getItem: key => data.get(key) ?? null, key: index => [...data.keys()][index] ?? null, removeItem: key => { data.delete(key); }, setItem: (key, value) => { data.set(key, String(value)); } };
}
const runtime = {
  apiBaseUrl: 'https://api.example.invalid', apiV1BaseUrl: 'https://api.example.invalid/v1', features: { publicDemo: true, multiTenant: true },
  auth: { mode: 'cognito', domain: 'https://login.example.invalid', clientId: 'public-client', redirectUri: 'https://openfatture.example/auth/callback', logoutUri: 'https://openfatture.example/' },
};
const HINT = 'openfatture.signed-in';
/** Web Locks as browsers implement them (one FIFO lock per name, an abortable wait), whatever the Node version running the tests. */
function webLocks() {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    request(_name: string, first: unknown, second?: unknown) {
      const [options, task] = (typeof first === 'function' ? [{}, first] : [first, second]) as [{ signal?: AbortSignal }, () => Promise<unknown>];
      let started = false;
      const granted = tail.then(() => { if (options.signal?.aborted) throw options.signal.reason; started = true; return task(); });
      tail = granted.catch(() => undefined);
      if (!options.signal) return granted;
      return new Promise((resolve, reject) => { granted.then(resolve, reject); options.signal!.addEventListener('abort', () => { if (!started) reject(options.signal!.reason); }); });
    },
  };
}
const session = (access: string, expiresIn = 900) => new Response(JSON.stringify({ object: 'session', access_token: access, id_token: `id-${access}`, token_type: 'Bearer', expires_in: expiresIn }), { status: 200 });
const problem = (status: number, code: string, headers: Record<string, string> = {}) => new Response(JSON.stringify({ code, status }), { status, headers: { 'Content-Type': 'application/problem+json', ...headers } });
let storage: Storage;
let local: Storage;
let locationMock: { pathname: string; search: string; hostname: string; assign: ReturnType<typeof vi.fn> };
let fetchMock: ReturnType<typeof vi.fn>;
let page: EventTarget;
/** Session-route calls: path and init. */
const sessionCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('/v1/session')) as unknown as [string, RequestInit][];
beforeEach(async () => {
  vi.resetModules();
  await useItalian();
  storage = memoryStorage();
  local = memoryStorage();
  page = new EventTarget();
  locationMock = { pathname: '/', search: '', hostname: 'openfatture.example', assign: vi.fn() };
  fetchMock = vi.fn(async (url: string) => String(url) === '/config.json' ? new Response(JSON.stringify(runtime), { status: 200 }) : problem(401, 'session_expired'));
  vi.stubGlobal('sessionStorage', storage);
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', locationMock);
  vi.stubGlobal('history', { replaceState: vi.fn() });
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('navigator', { locks: webLocks() });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('public entry and isolated demo session', () => {
  it('shows public entry without a session, never asks the API for one, and explicitly enters a browser demo', async () => {
    const auth = await import('../src/auth');
    await auth.loadConfig();
    expect(auth.authenticated()).toBe(false);
    expect(sessionCalls()).toEqual([]);
    auth.startDemo();
    expect(locationMock.assign).toHaveBeenCalledWith('/demo');
    expect(auth.isPublicDemo()).toBe(true);
    expect(auth.authenticated()).toBe(true);
    expect(auth.getToken()).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    auth.exitDemo();
    expect(auth.authenticated()).toBe(false);
    expect(locationMock.assign).toHaveBeenLastCalledWith('/');
  });

  it('direct demo entry sets a real session aside without calling the API, and drops tokens of earlier builds', async () => {
    local.setItem(HINT, '1');
    storage.setItem('openfatture.session', JSON.stringify({ token: 'old-build-access', expires: Date.now() + 100_000 }));
    locationMock.pathname = '/demo';
    const auth = await import('../src/auth');
    await auth.loadConfig();
    expect(auth.isPublicDemo()).toBe(true);
    expect(auth.getToken()).toBeUndefined();
    expect(sessionCalls()).toEqual([]);
    expect(storage.getItem('openfatture.session')).toBeNull();
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/');
  });

  it('cannot enable an anonymous API backend in production or bypass a disabled public demo', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ...runtime, auth: { ...runtime.auth, mode: 'demo' } })));
    const auth = await import('../src/auth');
    await expect(auth.loadConfig()).rejects.toThrow('solo su localhost');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ...runtime, features: { ...runtime.features, publicDemo: false } })));
    locationMock.pathname = '/demo';
    await expect(auth.loadConfig()).rejects.toThrow('non è attiva');
    expect(() => auth.startDemo()).toThrow('non è attiva');
    expect(auth.isPublicDemo()).toBe(false);
  });

  it('the sign-in page leaves the demo; with a session cookie it opens the workspace instead', async () => {
    storage.setItem('openfatture.public-demo', 'true');
    locationMock.pathname = '/login';
    let auth = await import('../src/auth');
    await auth.loadConfig();
    expect([auth.authenticated(), auth.isPublicDemo(), sessionCalls()]).toEqual([false, false, []]);
    vi.resetModules();
    local.setItem(HINT, '1');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(runtime))).mockResolvedValueOnce(session('access-1'));
    auth = await import('../src/auth');
    await auth.loadConfig();
    expect(auth.getToken()).toBe('access-1');
    expect(history.replaceState).toHaveBeenLastCalledWith(null, '', '/');
  });
});

describe('Cognito PKCE sign-in through the session token handler', () => {
  it('sends an S256 challenge and lang, redeems the callback at POST /v1/session and keeps the tokens in memory only', async () => {
    let auth = await import('../src/auth');
    await auth.loadConfig();
    await auth.signIn();
    const url = new URL(locationMock.assign.mock.calls[0]![0]);
    const pkce = JSON.parse(storage.getItem('openfatture.pkce')!);
    expect(url.origin).toBe(runtime.auth.domain);
    expect(url.pathname).toBe('/oauth2/authorize');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(pkce.verifier).digest('base64url'));
    expect(url.searchParams.get('state')).toBe(pkce.state);
    expect(url.searchParams.get('redirect_uri')).toBe(runtime.auth.redirectUri);
    expect(url.searchParams.get('lang')).toBe('it');

    // A real OAuth round trip loads a fresh JS module while preserving sessionStorage.
    vi.resetModules();
    auth = await import('../src/auth');
    locationMock.pathname = '/auth/callback';
    locationMock.search = `?code=one-time-code&state=${pkce.state}`;
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(runtime)));
    fetchMock.mockResolvedValueOnce(session('access-token'));
    await auth.loadConfig();
    expect(auth.authenticated()).toBe(true);
    expect(auth.getToken()).toBe('access-token');
    expect(storage.getItem('openfatture.pkce')).toBeNull();
    const [[endpoint, init]] = sessionCalls();
    expect(endpoint).toBe('https://api.example.invalid/v1/session');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include', headers: { 'OpenFatture-CSRF': '1', 'OpenFatture-Version': '2026-12-01', 'Accept-Language': 'it', 'Content-Type': 'application/json' } });
    expect(JSON.parse(String(init.body))).toEqual({ code: 'one-time-code', code_verifier: pkce.verifier });
    for (const store of [storage, local]) for (let i = 0; i < store.length; i++) expect(store.getItem(store.key(i)!)).not.toContain('access-token');
    expect(local.getItem(HINT)).toBe('1');
    expect(history.replaceState).toHaveBeenLastCalledWith(null, '', '/');
  });

  it.each(['mismatched', 'missing', 'expired', 'malformed', 'future'])('rejects a %s state before contacting the API', async variant => {
    locationMock.pathname = '/auth/callback';
    locationMock.search = '?code=code&state=expected';
    if (variant !== 'missing') storage.setItem('openfatture.pkce', variant === 'malformed' ? 'invalid-json' : JSON.stringify({ verifier: 'verifier', state: variant === 'mismatched' ? 'wrong' : 'expected', createdAt: Date.now() + (variant === 'expired' ? -700_000 : variant === 'future' ? 60_000 : 0) }));
    const auth = await import('../src/auth');
    await expect(auth.loadConfig()).rejects.toThrow(/Sessione di accesso/);
    expect(auth.authenticated()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(storage.getItem('openfatture.pkce')).toBeNull();
  });

  it.each([
    [400, 'sign_in_code_invalid', 'Questo accesso non è più valido'],
    [503, 'service_unavailable', 'Il servizio di accesso non risponde'],
    [403, 'request_blocked', 'Il servizio di accesso non risponde'],
  ] as const)('a %s on the code exchange is a sign-in failure, without a session', async (status, code, message) => {
    storage.setItem('openfatture.pkce', JSON.stringify({ verifier: 'verifier', state: 'expected', createdAt: Date.now() }));
    locationMock.pathname = '/auth/callback';
    locationMock.search = '?code=code&state=expected';
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(runtime))).mockResolvedValueOnce(problem(status, code));
    const auth = await import('../src/auth');
    await expect(auth.loadConfig()).rejects.toThrow(message);
    expect([auth.authenticated(), local.getItem(HINT)]).toEqual([false, null]);
  });
});

describe('the session survives reloads, new tabs and idle time (UX-07)', () => {
  it('a reload or a new tab signs in silently from the cookie: POST /v1/session/refresh with the CSRF header', async () => {
    local.setItem(HINT, '1');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(runtime))).mockResolvedValueOnce(session('fresh-access'));
    const auth = await import('../src/auth');
    await auth.loadConfig();
    expect([auth.authenticated(), auth.getToken()]).toEqual([true, 'fresh-access']);
    const [[endpoint, init]] = sessionCalls();
    expect(endpoint).toBe('https://api.example.invalid/v1/session/refresh');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include', headers: { 'OpenFatture-CSRF': '1' } });
    expect(init.body).toBeUndefined();
  });

  it('refreshes a minute before expiry, and after a two-hour idle on the next request', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-07T10:00:00Z') });
    local.setItem(HINT, '1');
    let serial = 0;
    fetchMock.mockImplementation(async (url: string) => String(url) === '/config.json' ? new Response(JSON.stringify(runtime)) : session(`access-${++serial}`));
    const auth = await import('../src/auth');
    await auth.loadConfig();
    expect(auth.getToken()).toBe('access-1');
    await vi.advanceTimersByTimeAsync(839_000);
    expect(auth.getToken()).toBe('access-1');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(auth.getToken()).toBe('access-2');
    // A sleeping laptop: the clock jumps two hours and no timer ran.
    vi.setSystemTime(new Date('2026-12-07T12:20:00Z'));
    expect(auth.getToken()).toBeUndefined();
    expect(auth.authenticated()).toBe(true);
    const [one, two] = await Promise.all([auth.freshToken(), auth.freshToken()]);
    expect([one, two]).toEqual(['access-3', 'access-3']);
    expect(sessionCalls()).toHaveLength(3);
  });

  it('an outage keeps the tokens and retries (first within the rotation grace); a 401 then ends the session and the sign-in page says so', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-07T10:00:00Z') });
    local.setItem(HINT, '1');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(runtime))).mockResolvedValueOnce(session('access-1'));
    const auth = await import('../src/auth');
    await auth.loadConfig();
    const listener = vi.fn();
    auth.subscribeAuth(listener);
    fetchMock.mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(problem(503, 'service_unavailable'));
    await vi.advanceTimersByTimeAsync(840_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect([auth.authenticated(), auth.getToken(), listener.mock.calls.length, sessionCalls().length]).toEqual([true, 'access-1', 0, 3]);
    fetchMock.mockResolvedValueOnce(problem(401, 'session_expired'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect([auth.authenticated(), auth.getToken(), local.getItem(HINT)]).toEqual([false, undefined, null]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(locationMock.assign).toHaveBeenLastCalledWith('/login');
    // The sign-in page that loads next says so, once.
    for (const expected of [true, false]) {
      vi.resetModules();
      const next = await import('../src/auth');
      await next.loadConfig();
      expect(next.sessionEndedNotice()).toBe(expected);
    }
  });

  it('a WAF block or a throttle is an outage (Retry-After honoured); a permanent refusal ends the session without a notice', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-07T10:00:00Z') });
    local.setItem(HINT, '1');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(runtime))).mockResolvedValueOnce(session('access-1'));
    const auth = await import('../src/auth');
    await auth.loadConfig();
    fetchMock.mockResolvedValueOnce(problem(403, 'request_blocked', { 'Retry-After': '60' }));
    await vi.advanceTimersByTimeAsync(840_000);
    expect([auth.getToken(), local.getItem(HINT), sessionCalls().length]).toEqual(['access-1', '1', 2]);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(sessionCalls()).toHaveLength(2);
    fetchMock.mockResolvedValueOnce(problem(404, 'route_not_found'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect([auth.authenticated(), local.getItem(HINT), sessionCalls().length]).toEqual([false, null, 3]);
    expect(locationMock.assign).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(sessionCalls()).toHaveLength(3);
  });

  it('another tab that sees the server end the session goes to the sign-in page too', async () => {
    local.setItem(HINT, '1');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(runtime))).mockResolvedValueOnce(session('access-1'));
    const auth = await import('../src/auth');
    await auth.loadConfig();
    local.setItem('openfatture.session-ended', String(Date.now()));
    local.removeItem(HINT);
    page.dispatchEvent(Object.assign(new Event('storage'), { key: HINT, newValue: null }));
    expect(auth.authenticated()).toBe(false);
    expect(locationMock.assign).toHaveBeenLastCalledWith('/login');
    expect(storage.getItem('openfatture.session-ended')).toBe('1');
  });

  it('an outage at start-up retries while the browser holds a session, and signs in once the API answers', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-07T10:00:00Z') });
    local.setItem(HINT, '1');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(runtime))).mockResolvedValueOnce(problem(503, 'service_unavailable'));
    const auth = await import('../src/auth');
    await auth.loadConfig();
    expect(auth.authenticated()).toBe(false);
    fetchMock.mockResolvedValueOnce(session('access-1'));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(auth.getToken()).toBe('access-1');
    expect(locationMock.assign).not.toHaveBeenCalled();
  });

  it('a refresh in flight when the session ends (here or in another tab) changes nothing', async () => {
    local.setItem(HINT, '1');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(runtime))).mockResolvedValueOnce(session('access-1'));
    const auth = await import('../src/auth');
    await auth.loadConfig();
    let answer!: (response: Response) => void;
    let answered = false, logoutAfterAnswer: boolean | undefined;
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { answer = response => { answered = true; resolve(response); }; }));
    const inFlight = auth.refresh();
    await vi.waitFor(() => expect(answer).toBeDefined());
    // The cross-tab lock: the sign-out is sent only once the refresh in flight has answered (and rotated the cookie).
    fetchMock.mockImplementationOnce(async () => { logoutAfterAnswer = answered; return new Response(null, { status: 204 }); });
    const signedOut = auth.signOut();
    await new Promise(resolve => setTimeout(resolve, 20));
    answer(session('access-2'));
    await Promise.all([inFlight, signedOut]);
    expect(logoutAfterAnswer).toBe(true);
    expect([auth.authenticated(), auth.getToken(), local.getItem(HINT)]).toEqual([false, undefined, null]);
    expect(sessionCalls().map(([url]) => url.split('/v1')[1])).toEqual(['/session/refresh', '/session/refresh', '/session/logout']);
    expect(sessionCalls().at(-1)![1]).toMatchObject({ keepalive: true });
  });

  it('follows a sign-out and a sign-in in another tab', async () => {
    local.setItem(HINT, '1');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(runtime))).mockResolvedValueOnce(session('access-1'));
    const auth = await import('../src/auth');
    await auth.loadConfig();
    page.dispatchEvent(Object.assign(new Event('storage'), { key: HINT, newValue: null }));
    expect(auth.authenticated()).toBe(false);
    fetchMock.mockResolvedValueOnce(session('access-2'));
    page.dispatchEvent(Object.assign(new Event('storage'), { key: HINT, newValue: '1' }));
    await vi.waitFor(() => expect(auth.getToken()).toBe('access-2'));
  });
});

describe('sign-out', () => {
  it('revokes at POST /v1/session/logout, forgets the tokens, then ends the managed-login session', async () => {
    local.setItem(HINT, '1');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(runtime))).mockResolvedValueOnce(session('access-1')).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const auth = await import('../src/auth');
    await auth.loadConfig();
    await auth.signOut();
    expect([auth.authenticated(), auth.getToken(), local.getItem(HINT)]).toEqual([false, undefined, null]);
    const [endpoint, init] = sessionCalls().at(-1)!;
    expect(endpoint).toBe('https://api.example.invalid/v1/session/logout');
    expect(init).toMatchObject({ method: 'POST', credentials: 'include', headers: { 'OpenFatture-CSRF': '1' } });
    const logout = new URL(locationMock.assign.mock.calls.at(-1)![0]);
    expect(logout.origin + logout.pathname).toBe('https://login.example.invalid/logout');
    expect(logout.searchParams.get('logout_uri')).toBe(runtime.auth.logoutUri);
    expect(logout.searchParams.get('client_id')).toBe(runtime.auth.clientId);
  });
});

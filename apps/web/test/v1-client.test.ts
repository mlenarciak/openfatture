import { describe, expect, it } from 'vitest';
import { API_VERSION, V1ProblemError, createV1Client, unwrap, v1Origin, type Problem } from '../src/api/v1-client';

const problem: Problem = {
  type: 'https://openfatture.com/docs/errors/authentication_required', title: 'Autenticazione richiesta', status: 401,
  detail: 'Invia un token di sessione o una chiave API.', code: 'authentication_required', request_id: 'req_01JF9B6Z3V8Q4W2N7R5T0YXKCD', retryable: false,
};
const json = (body: unknown, status = 200, type = 'application/json') => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': type, 'Request-Id': 'req_01JF9B6Z3V8Q4W2N7R5T0YXKCD' } });

function recording(response: () => Response) {
  const requests: Request[] = [];
  return { requests, fetch: async (request: Request) => { requests.push(request); return response(); } };
}

describe('typed /v1 client', () => {
  it('derives the origin from the configured /v1 base, absolute or same-origin', () => {
    expect(v1Origin('https://api.openfatture.com/v1')).toBe('https://api.openfatture.com');
    expect(v1Origin('https://api.openfatture.com/v1/')).toBe('https://api.openfatture.com');
    expect(v1Origin('/v1')).toBe('');
    expect(v1Origin('https://self-hosted.example/v1')).toBe('https://self-hosted.example');
  });

  it('sends the pinned version, the page language and the session token, and returns typed data', async () => {
    const server = recording(() => json({ object: 'me', credential: { type: 'session' }, user: { subject: 'synthetic-subject' }, locale: 'en' }));
    const client = createV1Client({ baseUrl: 'https://api.example.invalid/v1', getToken: () => 'synthetic-token', getLocale: () => 'en', fetch: server.fetch });
    const me = await unwrap(client.GET('/v1/me'));
    expect(me.locale).toBe('en');
    expect(me.credential.type).toBe('session');
    const [request] = server.requests;
    expect(request!.url).toBe('https://api.example.invalid/v1/me');
    expect(request!.headers.get('OpenFatture-Version')).toBe(API_VERSION);
    expect(request!.headers.get('Accept-Language')).toBe('en');
    expect(request!.headers.get('Authorization')).toBe('Bearer synthetic-token');
  });

  it('fills path parameters and sends no Authorization header without a session', async () => {
    const server = recording(() => json({ object: 'code_list', id: 'natura', title: { it: 'Natura', en: 'Nature' }, sources: [], codes: [] }));
    const client = createV1Client({ baseUrl: 'https://same-origin.example.invalid/v1', getLocale: () => 'it', fetch: server.fetch });
    await unwrap(client.GET('/v1/meta/codes/{list}', { params: { path: { list: 'natura' } } })).catch(() => undefined);
    expect(new URL(server.requests[0]!.url).pathname).toBe('/v1/meta/codes/natura');
    expect(server.requests[0]!.headers.has('Authorization')).toBe(false);
    expect(server.requests[0]!.headers.get('Accept-Language')).toBe('it');
  });

  it('turns an RFC 9457 problem into a V1ProblemError with its code and request ID', async () => {
    const client = createV1Client({ baseUrl: 'https://api.example.invalid/v1', fetch: recording(() => json(problem, 401, 'application/problem+json')).fetch });
    const error = await unwrap(client.GET('/v1/me')).catch(caught => caught);
    expect(error).toBeInstanceOf(V1ProblemError);
    expect(error).toMatchObject({ status: 401, code: 'authentication_required', requestId: problem.request_id, retryable: false, message: problem.detail });
  });

  it('builds a problem from the status when a gateway answers without one', async () => {
    const client = createV1Client({ baseUrl: 'https://api.example.invalid/v1', fetch: recording(() => new Response('<html>Bad gateway</html>', { status: 502, statusText: 'Bad Gateway', headers: { 'Content-Type': 'text/html', 'x-amzn-RequestId': 'gw-synthetic' } })).fetch });
    const error = await unwrap(client.GET('/v1/meta/rules')).catch(caught => caught) as V1ProblemError;
    expect(error).toBeInstanceOf(V1ProblemError);
    expect(error.problem).toMatchObject({ status: 502, code: 'http_error', request_id: 'gw-synthetic', retryable: true });
  });
});

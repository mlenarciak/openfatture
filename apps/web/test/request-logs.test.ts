import { expect, it } from 'vitest';
import { checked, searchTerms, supportNote, type Entry } from '../src/features/developers/request-log-model';

const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const id = 'req_01JF9B6Z3V8Q4W2N7R5T0YXKCC';
const api_key_id = 'key_01JF9B6Z3V8Q4W2N7R5T0YXKCD';
const entry: Entry = {
  id, object: 'request_log', api_key_id, company, livemode: false, method: 'GET', operation_id: 'retrieveMe',
  api_version: '2026-12-01', status: 200, duration_ms: 26, idempotent_replayed: false,
  recorded_at: '2026-12-01T10:00:00.034Z', expires_at: '2026-12-08T10:00:00.000Z',
};
const base = { object: 'list' as const, data: [entry], has_more: false, next_cursor: null };

it('only builds a query from public IDs, an operation and exact filters', () => {
  expect(searchTerms(' ' + id + ' ', 'GET', '403')).toEqual({ id });
  expect(searchTerms('createInvoice', 'POST', '422')).toEqual({ method: 'POST', operation_id: 'createInvoice', status: 422 });
  expect(searchTerms(api_key_id, 'GET', '')).toEqual({ api_key_id, method: 'GET' });
  expect(searchTerms('', '', '')).toEqual({});
  for (const bad of ['of_test_FAKE', 'of_live_FAKE', 'of_manage_FAKE', '/v1/me', '?id=1', 'req_123', 'name@example.invalid', 'x'.repeat(97)]) {
    expect(searchTerms(bad, '', '')).toBeUndefined();
  }
  expect(searchTerms('', 'TRACE', '')).toBeUndefined();
  for (const bad of ['4', '4000', '600', '4e2', '4xx', '-1']) expect(searchTerms('', '', bad)).toBeUndefined();
});

it('fails closed on a mixed scope, mismatched filter, malformed time, reordered IDs or invalid cursor', () => {
  expect(checked(base, company, 'test', { id }).data).toEqual([entry]);
  expect(() => checked(base, company, 'live', {})).toThrow();
  expect(() => checked(base, company, 'test', { status: 403 })).toThrow();
  expect(() => checked(base, company, 'test', { api_key_id: 'another' })).toThrow();
  for (const edit of [{ company: 'another' }, { id: 'secret' }, { api_key_id: 'private' }, { duration_ms: -1 }, { idempotent_replayed: 1 },
    { recorded_at: 'n/a' }, { expires_at: '2027-01-02T10:00:00.000Z' }, { operation_id: 'foo?bar' }, { status: 601 }]) {
    expect(() => checked({ ...base, data: [{ ...entry, ...edit } as Entry] }, company, 'test', {})).toThrow();
  }
  expect(() => checked({ ...base, data: [entry, entry] }, company, 'test', {})).toThrow();
  const next = { ...base, data: [], next_cursor: 'next', has_more: true };
  expect(checked(next, company, 'test', { method: 'GET' }, 'last')).toEqual(next);
  expect(() => checked(next, company, 'test', {}, 'next')).toThrow();
  expect(() => checked(next, company, 'test', { id })).toThrow();
});

it('copies a limited support note even if the contract gains new fields', () => {
  const request = { ...entry, content: 'future response' };
  const note = supportNote(request);
  expect(JSON.parse(note)).toEqual({ request_id: id, operation_id: 'retrieveMe', status: 200, method: 'GET',
    recorded_at: entry.recorded_at, api_version: '2026-12-01', mode: 'test' });
  for (const omitted of [company, api_key_id, request.content]) expect(note).not.toContain(omitted);
});

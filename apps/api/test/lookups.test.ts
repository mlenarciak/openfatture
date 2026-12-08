import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';
import { VIES_URL, viesClient } from '../src/vies.js';
import { harness } from './support/companies.js';

// PR-28: POST /v1/lookups/vat, the advisory VIES check, on responses recorded from the Commission's test service.
const FIXTURES = JSON.parse(readFileSync(new URL('./fixtures/vies-test-service.json', import.meta.url), 'utf8')).responses as Record<string, unknown>;
const ids = createSyntheticIdentifiers(2829);
const [VALID, UNKNOWN, BAD_INPUT, DOWN] = [ids.partitaIva(), ids.partitaIva(), ids.partitaIva(), ids.partitaIva()];
/** Our synthetic numbers stand for the test service's outcome numbers. */
const OUTCOME: Record<string, string> = { [VALID]: '100', [UNKNOWN]: '200', [BAD_INPUT]: '201', [DOWN]: '301', U12345678: '600', '123456789': '100' };
const apps: Array<ReturnType<typeof harness>> = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(entry => entry.app.close())); });

function setup(options: { perMinute?: number; fetch?: typeof fetch } = {}) {
  const calls: Array<{ countryCode: string; vatNumber: string }> = [];
  const recorded: typeof fetch = async (url, init) => {
    expect(String(url)).toBe(VIES_URL);
    const body = JSON.parse(String(init!.body)) as { countryCode: string; vatNumber: string };
    calls.push(body);
    return new Response(JSON.stringify(FIXTURES[OUTCOME[body.vatNumber] ?? '200']), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const h = harness(undefined, { vies: viesClient({ fetch: options.fetch ?? recorded, ...(options.perMinute ? { perMinute: options.perMinute } : {}) }) });
  apps.push(h);
  const lookup = (payload: object, sub = 'alice', headers: Record<string, string> = {}) => h.call({ method: 'POST', url: '/v1/lookups/vat', headers: h.as(sub, headers), payload });
  return { ...h, calls, lookup };
}
const problem = (response: { statusCode: number; json: () => any }, code: keyof typeof PROBLEM_CATALOG) => {
  expect({ status: response.statusCode, code: response.json().code }).toEqual({ status: PROBLEM_CATALOG[code].status, code });
  return response.json();
};

describe('POST /v1/lookups/vat (VIES, advisory)', () => {
  it('answers valid with the name and address VIES holds, then from the caller\'s own 24-hour cache', async () => {
    const { lookup, calls } = setup();
    const first = await lookup({ vat_number: `IT ${VALID}` });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ object: 'vat_lookup', country: 'IT', vat_number: VALID, result: 'valid', name: 'John Doe', address: '123 Main St, Anytown, UK', message: null, checked_at: expect.any(String), cached: false, source_url: 'https://ec.europa.eu/taxation_customs/vies/' });
    expect((await lookup({ vat_number: VALID })).json()).toMatchObject({ result: 'valid', cached: true, checked_at: first.json().checked_at });
    expect(calls).toEqual([{ countryCode: 'IT', vatNumber: VALID }]);
    // Another caller never sees that, or when, someone looked the number up: its own VIES call, not a cache hit.
    expect((await lookup({ vat_number: VALID }, 'bob')).json()).toMatchObject({ result: 'valid', cached: false });
    expect(calls).toHaveLength(2);
  });

  it('says why a number is not found, in the caller\'s language; a VIES failure is unavailable and not cached', async () => {
    const { lookup, calls } = setup();
    const unknown = await lookup({ vat_number: UNKNOWN }, 'alice', { 'accept-language': 'it' });
    expect(unknown.json()).toMatchObject({ result: 'not_found', name: null, address: null });
    expect(unknown.json().message).toMatch(/è normale se è stata aperta da pochi giorni/i);
    expect(unknown.headers['content-language']).toBe('it');
    expect((await lookup({ vat_number: BAD_INPUT })).json()).toMatchObject({ result: 'not_found', message: expect.stringContaining('opened in the last few days') });
    expect((await lookup({ vat_number: DOWN })).json()).toMatchObject({ result: 'unavailable', message: expect.stringContaining('not answering') });
    await lookup({ vat_number: DOWN });
    expect((await lookup({ country: 'AT', vat_number: 'ATU12345678' })).json()).toMatchObject({ country: 'AT', vat_number: 'U12345678', result: 'unavailable' });
    expect(calls.filter(call => call.vatNumber === DOWN)).toHaveLength(2);
    // Greece is EL in VIES, as the country or as the prefix.
    expect((await lookup({ country: 'GR', vat_number: 'EL123456789' })).json()).toMatchObject({ country: 'GR', vat_number: '123456789', result: 'valid' });
    expect(calls.at(-1)).toEqual({ countryCode: 'EL', vatNumber: '123456789' });
    expect((await lookup({ country: 'EL', vat_number: '123456788' })).json()).toMatchObject({ country: 'GR', vat_number: '123456788' });
  });

  it('takes the country from the number\'s prefix when it is not sent, and strips a prefix by the domain\'s rule', async () => {
    const { lookup, calls } = setup();
    expect((await lookup({ vat_number: 'DE 123456789' })).json()).toMatchObject({ country: 'DE', vat_number: '123456789' });
    expect((await lookup({ vat_number: 'EL123456789' })).json()).toMatchObject({ country: 'GR', vat_number: '123456789' });
    expect((await lookup({ vat_number: `IT${UNKNOWN}` })).json()).toMatchObject({ country: 'IT', vat_number: UNKNOWN });
    // A French number is 11 characters and its key may be letters: `FR123456789` is a number, `FRXX123456789` a prefixed one.
    expect((await lookup({ country: 'FR', vat_number: 'FR123456789' })).json()).toMatchObject({ country: 'FR', vat_number: 'FR123456789' });
    expect((await lookup({ vat_number: 'FRXX123456789' })).json()).toMatchObject({ country: 'FR', vat_number: 'XX123456789' });
    expect(calls.slice(-2)).toEqual([{ countryCode: 'FR', vatNumber: 'FR123456789' }, { countryCode: 'FR', vatNumber: 'XX123456789' }]);
    // Northern Ireland (XI), which VIES covers for goods.
    expect((await lookup({ vat_number: 'XI 123456789' })).json()).toMatchObject({ country: 'XI', vat_number: '123456789' });
    expect(calls.at(-1)).toEqual({ countryCode: 'XI', vatNumber: '123456789' });
  });

  it('checks the partita IVA before calling VIES, and needs a credential but no company', async () => {
    const { lookup, calls, call } = setup();
    expect(problem(await lookup({ vat_number: '12345678901' }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/vat_number', code: 'invalid_vat_number' });
    expect(problem(await lookup({ country: 'DE', vat_number: 'DE-1' }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/vat_number' });
    expect(problem(await lookup({ country: 'US', vat_number: '123' }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/country' });
    expect(problem(await lookup({ vat_number: 'IT\ud800' }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/vat_number', code: 'invalid_unicode' });
    // A letter prefix VIES does not cover is never read as Italian; a member state's code before a malformed number is
    // stripped, and the number reported.
    expect(problem(await lookup({ vat_number: 'GB123456789' }), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/vat_number', code: 'unsupported_country' })]);
    expect(problem(await lookup({ vat_number: 'CHE-123.456.788' }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/vat_number', code: 'unsupported_country' });
    expect(problem(await lookup({ country: 'GB', vat_number: '123456789' }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/country' });
    expect(problem(await lookup({ vat_number: 'IT1234567890' }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/vat_number' });
    expect(problem(await lookup({ vat_number: 'XI1' }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/vat_number', code: 'invalid_vat_number' });
    expect(calls).toEqual([]);
    problem(await call({ method: 'POST', url: '/v1/lookups/vat', payload: { vat_number: VALID } }), 'authentication_required');
  });

  it('limits VIES calls per caller (429 with Retry-After); cached answers do not count', async () => {
    const { lookup } = setup({ perMinute: 2 });
    expect((await lookup({ vat_number: VALID })).statusCode).toBe(200);
    expect((await lookup({ vat_number: UNKNOWN })).statusCode).toBe(200);
    expect((await lookup({ vat_number: VALID })).json().cached).toBe(true);
    const limited = problem(await lookup({ vat_number: DOWN }), 'rate_limited');
    expect(limited.retryable).toBe(true);
    expect((await lookup({ vat_number: DOWN })).headers['retry-after']).toMatch(/^\d+$/);
    expect((await lookup({ vat_number: DOWN }, 'bob')).statusCode).toBe(200);
  });

  it('gives up after its timeout: unavailable, never a 5xx', async () => {
    const never: typeof fetch = (_url, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)));
    const client = viesClient({ fetch: never, timeoutMs: 20 });
    expect(await client.check('alice', 'IT', VALID)).toMatchObject({ result: 'unavailable', cached: false });
    const broken = viesClient({ fetch: async () => new Response('<html>', { status: 503 }) });
    expect((await broken.check('alice', 'IT', VALID)).result).toBe('unavailable');
  });
});

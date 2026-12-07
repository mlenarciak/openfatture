import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { TEST_MODE_CAUSALE } from '@openfatture/fatturapa/test-mode';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { buildApp, type AppOptions } from '../src/app.js';
import { MemoryStore } from '../src/store.js';
import { generateApiKey } from '../src/v1/api-key-format.js';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';
import { FATTURAPA_RATE_LIMIT, renderSchema, validationSchema } from '../src/v1/fatturapa.js';

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../packages/fatturapa/test/fixtures');
const fixture = (name: string) => readFileSync(path.join(fixtures, name), 'utf8');
const NOW = new Date('2026-12-07T10:00:00Z');
const SESSION = { authorization: 'Bearer valid.session.token' };
const LIVE_KEY = generateApiKey('live');
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

function api(options: Partial<AppOptions> = {}) {
  const app = buildApp({
    store: new MemoryStore(), env: { AUTH_MODE: 'demo' }, now: () => NOW, fatturapaWorker: handle,
    verifySession: async token => { if (token !== 'valid.session.token') throw new Error('invalid'); return { subject: 'sub-1' }; },
    resolveApiKey: async key => (key.mode === 'live' ? { type: 'api_key', mode: 'live', keyId: 'key_live' } : undefined),
    ...options,
  });
  apps.push(app);
  return app;
}
const post = (app: FastifyInstance, url: string, payload: unknown, headers: Record<string, string> = SESSION) => app.inject({ method: 'POST', url, payload: payload as object, headers });
const problem = (response: { statusCode: number; json: () => any }, code: keyof typeof PROBLEM_CATALOG) => {
  expect(response.statusCode).toBe(PROBLEM_CATALOG[code].status);
  expect(response.json().code).toBe(code);
  return response.json();
};

describe('POST /v1/fatturapa/validate', () => {
  it('reports each repo-map probe file as 00200, with the element, an explanation and a fix, in English and Italian', async () => {
    const app = api();
    for (const [file, element] of [['raw-apostrophe', 'Denominazione'], ['raw-euro', 'Descrizione'], ['raw-street-64', 'Indirizzo'], ['raw-name-81', 'Denominazione']] as const) {
      const response = await post(app, '/v1/fatturapa/validate', { xml: fixture(`schema/${file}.xml`), send_date: '2026-12-07' });
      expect(response.statusCode, file).toBe(200);
      const body = validationSchema.parse(response.json());
      expect(body).toMatchObject({ object: 'fatturapa_validation', valid: false, xsd_version: '1.2.3', expected_reception_date: '2026-12-07' });
      expect(body.issues, file).toEqual([expect.objectContaining({ code: '00200', layer: 'L0', fatturapa_path: expect.stringMatching(new RegExp(`/${element}$`)), detail: 'The value does not have the format this field requires.', hint: expect.stringContaining('Latin-1') })]);
    }
    const it = await app.inject({ method: 'POST', url: '/v1/fatturapa/validate', payload: { xml: fixture('schema/raw-euro.xml') }, headers: { ...SESSION, 'accept-language': 'it' } });
    expect(it.json().issues[0]).toMatchObject({ code: '00200', detail: 'Il valore non ha il formato richiesto per questo campo.', hint: expect.stringContaining('caratteri latini') });
  });

  it('accepts a valid file as text or as exact bytes, picks the schema by reception date, and checks the file name', async () => {
    const app = api();
    const golden = fixture('golden/srl-22.xml');
    const text = (await post(app, '/v1/fatturapa/validate', { xml: golden, file_name: 'IT01234567890_00001.xml' })).json();
    expect(text).toMatchObject({ valid: true, issues: [], send_date: '2026-12-07', adapter: 'sandbox', file_bytes: Buffer.byteLength(golden) });
    const aruba = (await post(app, '/v1/fatturapa/validate', { xml_base64: Buffer.from(golden).toString('base64'), send_date: '2027-01-09', adapter: 'aruba' })).json();
    expect(aruba).toMatchObject({ valid: true, expected_reception_date: '2027-01-11', xsd_version: '1.2.4', schemas: [{ schema: 'fatturapa-1.2.4', valid: true }, { schema: 'fatturapa-1.2.3', valid: true }] });
    const badName = (await post(app, '/v1/fatturapa/validate', { xml: golden, file_name: 'fattura.xml' })).json();
    expect(badName.issues.map((issue: { code: string }) => issue.code)).toEqual(['00001']);
  });

  it('refuses a 6 MB body with a 413 problem before any work, and a body with both or neither file field', async () => {
    const worker = vi.fn(handle);
    const app = api({ fatturapaWorker: worker });
    const big = await post(app, '/v1/fatturapa/validate', { xml: 'x'.repeat(6 * 1024 * 1024) });
    expect(big.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    problem(big, 'payload_too_large');
    expect(problem(await post(app, '/v1/fatturapa/validate', { xml: '<a/>', xml_base64: 'PGEvPg==' }), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/xml' })]);
    problem(await post(app, '/v1/fatturapa/validate', { file_name: 'IT01234567890_00001.xml' }), 'validation_failed');
    expect(problem(await post(app, '/v1/fatturapa/validate', { xml: '<a/>', send_date: '2031-01-01' }), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/send_date', code: 'out_of_range' })]);
    expect(worker).not.toHaveBeenCalled();
  });

  it('needs a test key or a session, never a live key, and no company', async () => {
    const app = api();
    problem(await post(app, '/v1/fatturapa/validate', { xml: '<a/>' }, {}), 'authentication_required');
    problem(await post(app, '/v1/fatturapa/validate', { xml: '<a/>' }, { authorization: `Bearer ${LIVE_KEY}` }), 'live_key_not_allowed');
    expect((await post(app, '/v1/fatturapa/validate', { xml: '<a/>' })).json()).toMatchObject({ valid: false, issues: [expect.objectContaining({ code: '00200' })] });
  });

  it('answers 503 with Retry-After without a worker, 500 when the worker fails, and 429 per credential', async () => {
    const none = await post(api({ fatturapaWorker: undefined }), '/v1/fatturapa/validate', { xml: '<a/>' });
    expect(problem(none, 'service_unavailable')).toBeDefined();
    expect(none.headers['retry-after']).toBe('5');
    problem(await post(api({ fatturapaWorker: async () => { throw new Error('<secret document text>'); } }), '/v1/fatturapa/validate', { xml: '<a/>' }), 'internal_error');
    const app = api({ fatturapaWorker: async () => ({ ok: false, op: 'validate', error: 'invalid_request' }) as never });
    const statuses = [];
    for (let i = 0; i <= FATTURAPA_RATE_LIMIT.max; i++) statuses.push((await post(app, '/v1/fatturapa/validate', { xml: '<a/>' })).statusCode);
    expect(statuses.slice(0, -1).every(status => status === 500)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    expect((await post(app, '/v1/fatturapa/validate', { xml: '<a/>' }, { authorization: 'Bearer valid.session.token', 'x-forwarded-for': '203.0.113.9' })).statusCode).toBe(429);
  });
});

describe('POST /v1/fatturapa/render', () => {
  const ids = createSyntheticIdentifiers(2001);
  const customer = { type: 'it_business', name: 'L’Officina Sandbox SRL', vat_number: ids.partitaIva(), address: { street: 'Via di Prova', street_number: '7', postal_code: '20121', city: 'Milano', province: 'MI' }, delivery: { recipient_code: 'SBX0000' } };
  const invoice = { customer, date: '2026-12-07', lines: [{ description: 'Consulenza – dicembre', unit_price: '1500.00' }] };

  it('derives, renders and validates a forfettario test invoice from a preset, with no company', async () => {
    const response = await post(api(), '/v1/fatturapa/render', { issuer: 'forfettario_professional', invoice, number: 'FV1' });
    expect(response.statusCode).toBe(200);
    const body = renderSchema.parse(response.json());
    expect(body.validation).toMatchObject({ valid: true, issues: [] });
    expect(body.xml).toContain('<RegimeFiscale>RF19</RegimeFiscale>');
    expect(body.xml).toContain('<Numero>FV1</Numero>');
    expect(body.xml).toContain(`<Causale>${TEST_MODE_CAUSALE}</Causale>`);
    expect(body.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ pointer: '/invoice/customer/name', original: '’', replacement: "'" }),
      expect.objectContaining({ pointer: '/invoice/lines/0/description', original: '–', replacement: '-' }),
    ]));
  });

  it('points derivation and render errors into the request, with the domain code and message', async () => {
    const app = api();
    const badVat = problem(await post(app, '/v1/fatturapa/render', { issuer: 'srl', invoice: { ...invoice, customer: { ...customer, vat_number: '12345678901' } } }), 'validation_failed');
    expect(badVat.errors).toEqual([expect.objectContaining({ pointer: '/invoice/customer/vat_number', code: 'invalid_vat_number' })]);
    const saved = problem(await post(app, '/v1/fatturapa/render', { issuer: 'srl', invoice: { ...invoice, customer: 'cus_01SANDBOX' } }), 'validation_failed');
    expect(saved.errors[0].pointer).toMatch(/^\/invoice\/customer/);
    const number = problem(await post(app, '/v1/fatturapa/render', { issuer: 'srl', invoice, number: 'ABC' }), 'validation_failed');
    expect(number.errors).toEqual([expect.objectContaining({ pointer: '/number', sdi_code: '00425' })]);
  });
});

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createPresetProfile, createSyntheticIdentifiers } from '@openfatture/domain';
import { TEST_MODE_CAUSALE } from '@openfatture/fatturapa/test-mode';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { buildApp, type AppOptions } from '../src/app.js';
import { MemoryStore } from '../src/store.js';
import { generateApiKey } from '../src/v1/api-key-format.js';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';
import { FATTURAPA_RATE_LIMIT, renderRequestSchema, renderSchema, validateRequestSchema, validationSchema } from '../src/v1/fatturapa.js';
import { lambdaWorker } from '../src/v1/worker.js';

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
    resolveApiKey: async key => (key.mode === 'live' ? { type: 'api_key', mode: 'live', keyId: 'key_live', account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA', scopes: null, agent: false } : undefined),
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
    expect(it.headers['content-language']).toBe('it');
    expect(it.json().issues[0]).toMatchObject({ code: '00200', detail: 'Il valore non ha il formato richiesto per questo campo.', hint: expect.stringContaining('caratteri latini'), line: expect.any(Number) });
    expect(it.json().issues[0].source_url).toMatch(/Schema_VFPR12_v1\.2\.3\.xsd$/);
    const broken = (await post(app, '/v1/fatturapa/validate', { xml: '<a><b></a>' })).json();
    expect(broken.issues[0]).toMatchObject({ code: '00200', hint: expect.stringContaining('XML syntax') });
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
    const longName = (await post(app, '/v1/fatturapa/validate', { xml: golden, file_name: `IT01234567890_${'1'.repeat(60)}.xml` })).json();
    expect(longName.issues.map((issue: { code: string }) => issue.code)).toEqual(['00001']);
    // base64 as the `base64` tool prints it, with line breaks.
    const wrapped = Buffer.from(golden).toString('base64').replace(/(.{76})/g, '$1\n');
    expect((await post(app, '/v1/fatturapa/validate', { xml_base64: wrapped })).json()).toMatchObject({ valid: true });
  });

  it('checks every schema in force from the send date to the latest reception, and bounds the invoice date by the send date (00403)', async () => {
    const app = api();
    // Dated 2026-12-01 and sent on 2026-11-29: Aruba may deliver it the same day, so SdI could refuse it with 00403.
    const early = (await post(app, '/v1/fatturapa/validate', { xml: fixture('golden/srl-22.xml'), send_date: '2026-11-29', adapter: 'aruba' })).json();
    expect(early).toMatchObject({ valid: false, send_date: '2026-11-29', expected_reception_date: '2026-12-01' });
    expect(early.issues).toContainEqual(expect.objectContaining({ code: '00403', source_url: expect.stringContaining('/v1.4/Elenco-Controlli-versione-2.0.pdf') }));
    // RF21 is valid only from XSD 1.2.4 (2027-01-11): sent by PEC on 2027-01-10, it may arrive under 1.2.3.
    const rf21 = (await post(app, '/v1/fatturapa/validate', { xml: fixture('schema/rf21.xml'), send_date: '2027-01-10', adapter: 'pec' })).json();
    expect(rf21).toMatchObject({ valid: false, xsd_version: '1.2.4', schemas: [{ schema: 'fatturapa-1.2.4', valid: true }, { schema: 'fatturapa-1.2.3', valid: false }] });
    expect((await post(app, '/v1/fatturapa/validate', { xml: fixture('schema/rf21.xml'), send_date: '2027-01-11', adapter: 'pec' })).json()).toMatchObject({ valid: true, schemas: [{ schema: 'fatturapa-1.2.4', valid: true }] });
  });

  it('reports the PA format from the parsed root while applying the shared ordinary schema on both sides of the cutover', async () => {
    const app = api();
    const pa = fixture('golden/srl-22.xml').replaceAll('FPR12', 'FPA12').replace('SBX0000', 'ABC123');
    const check = async (xml: string, send_date: string) => {
      const request = { xml_base64: Buffer.from(xml).toString('base64'), send_date };
      return validationSchema.parse((await post(app, '/v1/fatturapa/validate', request)).json());
    };
    expect(await check(pa, '2027-01-10')).toMatchObject({ valid: true, format: 'FPA12', schemas: [{ schema: 'fatturapa-1.2.3', valid: true }] });
    expect(await check(pa, '2027-01-11')).toMatchObject({ valid: true, format: 'FPA12', schemas: [{ schema: 'fatturapa-1.2.4', valid: true }] });
    const invalid = pa.replace('<Divisa>EUR</Divisa>', '<Divisa>EURO</Divisa>');
    for (const [day, source] of [['2027-01-10', 'Schema_VFPA12_V1.2.3.xsd'], ['2027-01-11', 'Schema_VFPA12_v1.2.4.xsd']] as const) {
      const { issues } = await check(invalid, day);
      expect(issues.find(issue => issue.code === '00200')?.source_url.endsWith('/' + source)).toBe(true);
    }
    const mismatched = await check(pa.replace('>FPA12<', '>FPR12<'), '2027-01-11');
    expect(mismatched).toMatchObject({ valid: false, format: 'FPA12' });
    expect(mismatched.issues.map(issue => issue.code)).toContain('00428');
    const ordinary = fixture('golden/srl-22.xml').replace('<p:FatturaElettronica ', '<!-- versione="FPA12" --><p:FatturaElettronica ');
    expect(await check(ordinary, '2027-01-11')).toMatchObject({ valid: true, format: 'FPR12' });
  });

  it('keeps RF19 valid across the change and gates RF21 by SdI reception for simplified XML', async () => {
    const app = api();
    const check = async (xml: string, send_date: string, adapter = 'sdi-direct') => {
      const result = await post(app, '/v1/fatturapa/validate', { xml, send_date, adapter });
      expect(result.statusCode).toBe(200);
      return validationSchema.parse(result.json());
    };
    const rf21 = fixture('fsm/rf21.xml');
    const before = await check(rf21, '2027-01-10');
    expect(before).toMatchObject({ valid: false, rule_set: 'sdi-1.8.4', schemas: [{ schema: 'fsm-1.0.2', valid: false }] });
    expect(before.issues.some(i => i.code === '00200' && i.source_url.endsWith('/Schema_VFSM10v_1.0.2.xsd'))).toBe(true);
    const across = await check(rf21, '2027-01-10', 'pec');
    expect(across).toMatchObject({ valid: false, rule_set: 'sdi-1.8.5', schemas: [{ schema: 'fsm-1.0.3', valid: true }, { schema: 'fsm-1.0.2', valid: false }] });
    expect(await check(rf21, '2027-01-11')).toMatchObject({ valid: true, rule_set: 'sdi-1.8.5', schemas: [{ schema: 'fsm-1.0.3', valid: true }] });
    expect(await check(rf21.replace('<Importo>100.00</Importo>', '<Importo>401.00</Importo>'), '2027-01-11'))
      .toMatchObject({ valid: false, issues: [expect.objectContaining({ code: '00460', source_url: expect.stringContaining('vers-1-10_') })] });
    expect(await check(fixture('fsm/00460.xml'), '2027-01-10'))
      .toMatchObject({ valid: false, issues: [expect.objectContaining({ code: '00460', source_url: expect.stringContaining('vers-1-9-1') })] });
    expect(await check(fixture('fsm/rf19-over-400.xml'), '2027-01-09', 'aruba')).toMatchObject({
      valid: true, schemas: [{ schema: 'fsm-1.0.3', valid: true }, { schema: 'fsm-1.0.2', valid: true }],
    });
  });

  it('selects schemas from the parsed root beyond a long XML prolog in one worker call per file', async () => {
    const worker = vi.fn(handle);
    const app = api({ fatturapaWorker: worker });
    const xml = fixture('fsm/rf21.xml').replace('?>', `?>\n<!-- <FatturaElettronica/> ${'x'.repeat(70_000)} -->`);
    const validate = async (data: object) => validationSchema.parse((await post(app, '/v1/fatturapa/validate', data)).json());
    expect(await validate({ xml, send_date: '2027-01-10', adapter: 'pec' })).toMatchObject({
      valid: false, format: 'FSM10', schemas: [{ schema: 'fsm-1.0.3', valid: true }, { schema: 'fsm-1.0.2', valid: false }],
    });
    expect(await validate({ xml_base64: Buffer.from(xml).toString('base64'), send_date: '2027-01-11' })).toMatchObject({
      valid: true, format: 'FSM10', schemas: [{ schema: 'fsm-1.0.3', valid: true }],
    });
    const ordinary = fixture('golden/srl-22.xml').replace('?>', '?>\n<!-- <FatturaElettronicaSemplificata/> -->');
    expect(await validate({ xml: ordinary, send_date: '2027-01-11' })).toMatchObject({
      valid: true, format: 'FPR12', schemas: [{ schema: 'fatturapa-1.2.4', valid: true }],
    });
    expect(worker).toHaveBeenCalledTimes(3);
  });

  it('validates a simplified invoice (FSM10) against its own schema, and refuses a signed or ZIP container', async () => {
    const app = api();
    const fsm = (await post(app, '/v1/fatturapa/validate', { xml: fixture('fsm/rf19-over-400.xml'), send_date: '2026-12-07' })).json();
    expect(fsm).toMatchObject({ valid: true, format: 'FSM10', schemas: [{ schema: 'fsm-1.0.2', valid: true }] });
    expect(fsm.issues.map((issue: { code: string }) => issue.code)).not.toContain('00200');
    const badFsm = (await post(app, '/v1/fatturapa/validate', { xml: fixture('fsm/00460.xml').replace('<Divisa>EUR</Divisa>', '<Divisa>EURO</Divisa>'), send_date: '2026-12-07' })).json();
    expect(badFsm.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code: '00200', source_url: expect.stringMatching(/Schema_VFSM10v_1\.0\.2\.xsd$/) })]));
    for (const bytes of [Buffer.from([0x30, 0x80, 0x06, 0x09]), Buffer.from('PK\x03\x04rest', 'latin1')]) {
      const refused = problem(await post(app, '/v1/fatturapa/validate', { xml_base64: bytes.toString('base64') }), 'validation_failed');
      expect(refused.errors).toEqual([expect.objectContaining({ pointer: '/xml_base64', code: 'unsupported_container' })]);
    }
  });

  it('refuses a 6 MB body with a 413 problem before any work, and a body with both or neither file field', async () => {
    const worker = vi.fn(handle);
    const app = api({ fatturapaWorker: worker });
    const big = await post(app, '/v1/fatturapa/validate', { xml: 'x'.repeat(6 * 1024 * 1024) });
    expect(big.headers['content-type']).toBe('application/problem+json; charset=utf-8');
    problem(big, 'payload_too_large');
    for (const body of [{ xml: '<a/>', xml_base64: 'PGEvPg==' }, { file_name: 'IT01234567890_00001.xml' }]) {
      expect(problem(await post(app, '/v1/fatturapa/validate', body), 'validation_failed').errors).toEqual([{ pointer: '', code: 'exactly_one_of_xml', detail: 'Send exactly one of `xml` and `xml_base64`.' }]);
    }
    expect(problem(await post(app, '/v1/fatturapa/validate', { xml: '<a/>', extra: 1, other: 2 }), 'validation_failed').errors.map((item: { pointer: string }) => item.pointer)).toEqual(['/extra', '/other']);
    expect(problem(await post(app, '/v1/fatturapa/validate', { xml_base64: 'not base64!' }), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/xml_base64' })]);
    expect(problem(await post(app, '/v1/fatturapa/validate', { xml: '<a/>', send_date: '2031-01-01' }), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/send_date', code: 'out_of_range' })]);
    expect(worker).not.toHaveBeenCalled();
  });

  it('needs any API key or a session, and no company', async () => {
    const app = api();
    problem(await post(app, '/v1/fatturapa/validate', { xml: '<a/>' }, {}), 'authentication_required');
    expect((await post(app, '/v1/fatturapa/validate', { xml: '<a/>' }, { authorization: `Bearer ${LIVE_KEY}` })).statusCode).toBe(200);
    expect((await post(app, '/v1/fatturapa/validate', { xml: '<a/>' })).json()).toMatchObject({ valid: false, issues: [expect.objectContaining({ code: '00200' })] });
  });

  it('answers 503 with Retry-After when the worker is busy, 500 when it fails or is missing, and 429 per credential', async () => {
    const throttled = Object.assign(new Error('Rate exceeded'), { name: 'TooManyRequestsException' });
    const busy = await post(api({ fatturapaWorker: lambdaWorker('fn', { send: async () => { throw throttled; } } as never) }), '/v1/fatturapa/validate', { xml: '<a/>' });
    expect(problem(busy, 'service_unavailable')).toBeDefined();
    expect(busy.headers['retry-after']).toBe('5');
    problem(await post(api({ fatturapaWorker: undefined }), '/v1/fatturapa/validate', { xml: '<a/>' }), 'internal_error');
    // A default send date (today) no rule pack covers is an operator problem, not a 422 about a field the client never sent.
    problem(await post(api({ now: () => new Date('2031-01-02T10:00:00Z') }), '/v1/fatturapa/validate', { xml: '<a/>' }), 'internal_error');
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
    expect(number.errors).toEqual([expect.objectContaining({ pointer: '/number', sdi_code: '00425', source_url: expect.stringContaining('Elenco-Controlli-versione-2.0.pdf') })]);
    const later = problem(await post(app, '/v1/fatturapa/render', { issuer: 'srl', invoice, number: 'ABC', send_date: '2027-01-11' }), 'validation_failed');
    expect(later.errors).toEqual([expect.objectContaining({ pointer: '/number', sdi_code: '00425', source_url: expect.stringContaining('Elenco-Controlli-versione-2.1.pdf') })]);
    const missing = problem(await post(app, '/v1/fatturapa/render', { issuer: 'srl', invoice: { customer } }), 'validation_failed');
    expect(missing.errors).toEqual([expect.objectContaining({ pointer: '/invoice/lines', code: 'required' })]);
    // A missing field is `required` whatever check it failed: a union, a code list.
    const noIssuer = problem(await post(app, '/v1/fatturapa/render', { invoice }), 'validation_failed');
    expect(noIssuer.errors).toEqual([expect.objectContaining({ pointer: '/issuer', code: 'required' })]);
    const { type: _type, ...untyped } = customer;
    expect(problem(await post(app, '/v1/fatturapa/render', { issuer: 'srl', invoice: { ...invoice, customer: untyped } }), 'validation_failed').errors)
      .toEqual(expect.arrayContaining([expect.objectContaining({ pointer: '/invoice/customer/type', code: 'required' })]));
    // A domain rule on a missing field keeps its code.
    const zero = problem(await post(app, '/v1/fatturapa/render', { issuer: 'srl', invoice: { ...invoice, lines: [{ description: 'Corso', unit_price: '100.00', vat: { rate: '0.00' } }] } }), 'validation_failed');
    expect(zero.errors).toEqual([expect.objectContaining({ pointer: '/invoice/lines/0/vat/nature', code: 'vat.nature_required' })]);
  });

  it('publishes request examples that the API accepts', async () => {
    const app = api();
    for (const [url, schema] of [['/v1/fatturapa/render', renderRequestSchema], ['/v1/fatturapa/validate', validateRequestSchema]] as const) {
      for (const example of (schema.meta()?.examples ?? []) as object[]) {
        const response = await post(app, url, url.endsWith('validate') ? { ...example, xml: fixture('golden/srl-22.xml') } : example);
        expect(response.statusCode, `${url} ${response.body}`).toBe(200);
      }
    }
  });

  it('derives as of the send date, and keeps derived elements apart from the request\'s pointers', async () => {
    const app = api();
    const { date: _date, ...undated } = invoice;
    const later = renderSchema.parse((await post(app, '/v1/fatturapa/render', { issuer: 'forfettario_professional', invoice: undated, send_date: '2027-01-11' })).json());
    expect(later.xml).toContain('<Data>2027-01-11</Data>');
    expect(later.xml).toContain('<RegimeFiscale>RF19</RegimeFiscale>');
    expect(later.xml).not.toContain('RF21');
    expect(later.validation).toMatchObject({ valid: true, schemas: [{ schema: 'fatturapa-1.2.4', valid: true }] });
    const future = problem(await post(app, '/v1/fatturapa/render', { issuer: 'srl', invoice: { ...invoice, date: '2026-12-05' }, send_date: '2026-12-01' }), 'validation_failed');
    expect(future.errors).toEqual([expect.objectContaining({ pointer: '/invoice/date', sdi_code: '00403', detail: 'The invoice date is after the send date (2026-12-01): SdI refuses a file it receives before the invoice date (00403), and it can receive it on the send date.', source_url: expect.stringMatching(/Elenco-Controlli/), fatturapa_path: expect.stringMatching(/^\/FatturaElettronica\/FatturaElettronicaBody\[1\]\//) })]);
    // The forfettario stamp-duty recharge is a derived second line: no request field gives it.
    const derived = renderSchema.parse((await post(app, '/v1/fatturapa/render', { issuer: 'forfettario_professional', invoice })).json());
    for (const item of [...derived.warnings, ...derived.changes]) {
      const line = /^\/invoice\/lines\/(\d+)/.exec(item.pointer)?.[1];
      expect(line === undefined || Number(line) < invoice.lines.length, item.pointer).toBe(true);
    }
    expect(derived.warnings.some(item => item.pointer === '' && item.invoice_pointer?.startsWith('/'))).toBe(true);
    for (const item of derived.warnings.filter(warning => warning.code === 'fiscal.uncertain_default')) expect(item.message).toContain(`(${item.uncertainty}: `);
    const noted = renderSchema.parse((await post(app, '/v1/fatturapa/render', { issuer: 'srl', invoice: { ...invoice, notes: ['L’acconto – ricevuto'] } })).json());
    expect(noted.xml).toContain("L'acconto - ricevuto");
    expect(noted.changes).toEqual(expect.arrayContaining([expect.objectContaining({ pointer: '/invoice/notes/0', original: '’', replacement: "'", fatturapa_path: '/FatturaElettronica/FatturaElettronicaBody[1]/DatiGenerali/DatiGeneraliDocumento/Causale' })]));
    // A summary's legal reference comes from the client line that wrote it.
    const exempt = renderSchema.parse((await post(app, '/v1/fatturapa/render', { issuer: 'srl', invoice: { ...invoice, lines: [{ description: 'Corso', unit_price: '100.00', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Art. 10 – DPR 633/72' } }] } })).json());
    expect(exempt.changes).toEqual(expect.arrayContaining([expect.objectContaining({ pointer: '/invoice/lines/0/vat/legal_reference', invoice_pointer: '/vat_summary/0/legal_reference', original: '–' })]));
    // …of the same summary group (rate, Natura and reference), not a line of another group with the same text.
    const grouped = renderSchema.parse((await post(app, '/v1/fatturapa/render', { issuer: 'srl', invoice: { ...invoice, lines: [
      { description: 'A', unit_price: '10.00', vat: { rate: '0.00', nature: 'N4' } },
      { description: 'B', unit_price: '10.00', vat: { rate: '0.00', nature: 'N2.2', legal_reference: 'Rif – X' } },
      { description: 'C', unit_price: '10.00', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Rif – X' } },
    ] } })).json());
    // C3-6: A's N4 without a reference, B's N2.2 and C's N4 with one are three summaries.
    expect([...grouped.xml.matchAll(/<Natura>(N[^<]*)<\/Natura>\s*<ImponibileImporto>/g)].map(match => match[1])).toEqual(['N4', 'N2.2', 'N4']);
    expect(grouped.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ pointer: '/invoice/lines/1/vat/legal_reference', invoice_pointer: '/vat_summary/1/legal_reference' }),
      expect.objectContaining({ pointer: '/invoice/lines/2/vat/legal_reference', invoice_pointer: '/vat_summary/2/legal_reference' }),
    ]));
    // The missing-reference advice points at A, the line without one.
    expect(grouped.warnings.filter(item => item.code === 'vat.nature_reference_missing').map(item => item.pointer)).toEqual(['/invoice/lines/0/vat/legal_reference']);
    // A taxable rate keeps one summary: a second norm on it is named at its line, in both languages.
    const taxable = { issuer: 'srl', invoice: { ...invoice, lines: [{ description: 'A', unit_price: '0.05', vat: { rate: '10.00', legal_reference: 'Norma A' } }, { description: 'B', unit_price: '0.05', vat: { rate: '10.00', legal_reference: 'Norma B' } }] } };
    for (const [language, text] of [['en', 'is not in the file'], ['it', 'non compare nel file']] as const) {
      const body = renderSchema.parse((await post(app, '/v1/fatturapa/render', taxable, { ...SESSION, 'accept-language': language })).json());
      expect(body.xml.match(/<DatiRiepilogo>/g)).toHaveLength(1);
      const warning = body.warnings.find(item => item.code === 'vat.legal_reference_not_in_summary');
      expect(warning).toMatchObject({ pointer: '/invoice/lines/1/vat/legal_reference', message: expect.stringContaining(text) });
      expect(warning).not.toHaveProperty('invoice_pointer');
    }
    // The stamp-duty override is the request field only when the request sets it.
    const stamp = (overrides?: object) => post(app, '/v1/fatturapa/render', { issuer: 'srl', invoice: { ...invoice, ...(overrides ? { overrides } : {}), lines: [{ description: 'Corso', unit_price: '100.00', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Art. 10 DPR 633/72' } }] } });
    expect(renderSchema.parse((await stamp()).json()).warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'stamp_duty.absorbed', pointer: '', invoice_pointer: '/stamp_duty/charged_to_customer' })]));
    expect(renderSchema.parse((await stamp({ stamp_duty: { charge_customer: false } })).json()).warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'stamp_duty.absorbed', pointer: '/invoice/overrides/stamp_duty/charge_customer' })]));
  });

  it('names each fiscal default and where the request chooses its value', async () => {
    const app = api();
    const uncertain = async (body: object) => Object.fromEntries(renderSchema.parse((await post(app, '/v1/fatturapa/render', body)).json()).warnings
      .filter(item => item.code === 'fiscal.uncertain_default').map(item => [item.uncertainty, item]));
    const preset = await uncertain({ issuer: 'forfettario_professional', invoice });
    // A register setting: no request can choose it.
    expect(preset['U-06']).toMatchObject({ pointer: '', invoice_pointer: '/social_security/0/encoding', message: expect.stringContaining('(U-06: Encoding of the 4% INPS recharge') });
    expect(preset['U-06']!.message).toContain('this route always applies it');
    // A profile setting: a preset always uses the default; a full profile chooses it.
    expect(preset['U-19']).toMatchObject({ pointer: '/issuer', message: expect.stringContaining('send a full issuer profile with `/issuer/forfettario/recharge_in_social_security_base`') });
    const profile = createPresetProfile('forfettario_professional');
    const chosen = await uncertain({ issuer: { ...profile, forfettario: { ...profile.forfettario, recharge_in_social_security_base: true } }, invoice });
    expect(chosen['U-19']).toMatchObject({ pointer: '/issuer/forfettario/recharge_in_social_security_base', message: expect.stringContaining('the value comes from the issuer profile') });
    const full = await uncertain({ issuer: profile, invoice });
    expect(full['U-19']).toMatchObject({ pointer: '/issuer/forfettario/recharge_in_social_security_base', message: expect.stringContaining('the issuer profile gives the default value') });
    // An invoice field: the line's VAT for an EU business customer; a line that sets the Natura chose it.
    const de = { type: 'foreign_business', name: 'Kunde GmbH', country: 'DE', tax_id: '123456789', address: { street: 'Hauptstrasse 1', postal_code: '10115', city: 'Berlin', country: 'DE' } };
    const eu = await uncertain({ issuer: 'forfettario_professional', invoice: { ...invoice, customer: de } });
    expect(eu['U-05']).toMatchObject({ pointer: '/invoice/lines/0/vat', message: expect.stringContaining('to choose another value, set `/invoice/lines/0/vat` or send a full issuer profile') });
    const explicit = await uncertain({ issuer: 'forfettario_professional', invoice: { ...invoice, customer: de, lines: [{ ...invoice.lines[0], vat: { rate: '0.00', nature: 'N2.1' } }] } });
    expect(explicit['U-05']).toMatchObject({ pointer: '/invoice/lines/0/vat/nature', message: expect.stringContaining('the value comes from the request') });
    // An explicit N2.2 raises U-05 on the line itself (C5-6), and the request chose it too.
    const explicitN22 = await uncertain({ issuer: 'forfettario_professional', invoice: { ...invoice, customer: de, lines: [{ ...invoice.lines[0], vat: { rate: '0.00', nature: 'N2.2' } }] } });
    expect(explicitN22['U-05']).toMatchObject({ pointer: '/invoice/lines/0/vat/nature', message: expect.stringContaining('the value comes from the request (`/invoice/lines/0/vat/nature`)') });
    expect(explicitN22['U-05']).not.toHaveProperty('invoice_pointer');
    const italianN22 = renderSchema.parse((await post(app, '/v1/fatturapa/render', { issuer: 'forfettario_professional', invoice: { ...invoice, customer: de, lines: [{ ...invoice.lines[0], vat: { rate: '0.00', nature: 'N2.2' } }] } }, { ...SESSION, 'accept-language': 'it' })).json()).warnings.find(item => item.uncertainty === 'U-05');
    expect(italianN22).toMatchObject({ pointer: '/invoice/lines/0/vat/nature', message: expect.stringContaining('il valore viene dalla richiesta (`/invoice/lines/0/vat/nature`)') });
    // A line that departs from the profile's Natura says the request chose it (a stateless caller cannot verify U-05).
    const otherProfile = { ...profile, forfettario: { ...profile.forfettario, eu_services_nature: 'N2.1' } };
    expect((await uncertain({ issuer: otherProfile, invoice: { ...invoice, customer: de, lines: [{ ...invoice.lines[0], vat: { rate: '0.00', nature: 'N2.2' } }] } }))['U-05']).toMatchObject({ pointer: '/invoice/lines/0/vat/nature', message: expect.stringContaining('the value comes from the request') });
    for (const item of [explicitN22['U-05'], italianN22]) expect(JSON.stringify(item)).not.toMatch(/settings|impostazioni/);
    const profiled = await uncertain({ issuer: { ...profile, forfettario: { ...profile.forfettario, eu_services_nature: 'N2.1' } }, invoice: { ...invoice, customer: de } });
    expect(profiled['U-05']).toMatchObject({ pointer: '/issuer/forfettario/eu_services_nature', message: expect.stringContaining('the value comes from the issuer profile') });
    // An invoice override chooses it too (U-13, the withholding causale).
    expect((await uncertain({ issuer: 'rf01_professional', invoice }))['U-13']).toMatchObject({ pointer: '/invoice/overrides/withholding' });
    // Domain texts that point at the company settings are rewritten for a stateless caller.
    const foreign = problem(await post(app, '/v1/fatturapa/render', { issuer: 'forfettario_professional', invoice: { ...invoice, customer: { type: 'foreign_individual', first_name: 'John', last_name: 'Doe', country: 'US', address: { street: '1 Main St', postal_code: '10001', city: 'New York', country: 'US' } } } }), 'validation_failed');
    expect(foreign.errors).toEqual([expect.objectContaining({ code: 'customer.foreign_consumer_placeholder_missing', detail: expect.stringContaining('give `/invoice/customer/tax_id`') })]);
    for (const item of [...foreign.errors!, ...Object.values(eu)]) expect(JSON.stringify(item)).not.toMatch(/company settings/);
    // A register item stays one: on a credit note, U-14 is not chosen by the stamp-duty override.
    const credit = { ...invoice, type: 'credit_note', related_document: { number: '1', date: '2026-12-01' }, lines: [{ description: 'Corso', unit_price: '100.00', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Art. 10 DPR 633/72' } }] };
    for (const overrides of [undefined, { stamp_duty: { charge_customer: true } }]) {
      expect((await uncertain({ issuer: 'srl', invoice: { ...credit, ...(overrides ? { overrides } : {}) } }))['U-14']).toMatchObject({ pointer: '', message: expect.stringContaining('this route always applies it') });
    }
    const professional = createPresetProfile('rf01_professional');
    const { withholding: _withholding, ...ordinario } = professional.ordinario!;
    const unwithheld = renderSchema.parse((await post(app, '/v1/fatturapa/render', { issuer: { ...professional, ordinario }, invoice })).json());
    expect(unwithheld.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'withholding.not_configured', message: expect.stringContaining('`/invoice/overrides/withholding`') })]));
    const italian = renderSchema.parse((await post(app, '/v1/fatturapa/render', { issuer: 'forfettario_professional', invoice }, { ...SESSION, 'accept-language': 'it' })).json()).warnings.find(item => item.uncertainty === 'U-06');
    expect(italian?.message).toContain('questa rotta lo applica sempre');
  });
});

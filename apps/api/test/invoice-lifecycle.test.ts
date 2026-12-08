import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { InjectOptions } from 'fastify';
import type { KeyValueStore } from '@openfatture/storage';
import { when } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { renderInvoice } from '@openfatture/fatturapa/render';
import { TEST_MODE_CAUSALE } from '@openfatture/fatturapa/test-mode';
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { artifactsFromEnv, MemoryArtifacts, presignGet, s3Artifacts, type ArtifactStore } from '../src/artifacts.js';
import { documentOf, entityOf, invoiceRecordSchema, keys, stampOf, tenantScope, type Mode } from '../src/repo/index.js';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';
import { harness, NOW, pathF } from './support/companies.js';

// PR-31b acceptance (plan §8.2 PR-31): finalize with the ARCH-05 algorithm (one number per invoice, consecutive, no gap,
// even under 50 concurrent finalizes on DynamoDB Local, with the worker's XSD runs counted), the FISC-01 date rules, the
// canonical XML byte-identical to the library's render (FISC-05), reopen and void (FISC-09), and the yearly summary.
const apps: Array<ReturnType<typeof harness>> = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(entry => entry.app.close())); });
const ids = createSyntheticIdentifiers(3132);
const ADDRESS = { street: 'Via degli Esempi', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' };
const CUSTOMER = { type: 'it_business', name: 'Cliente Sintetico S.r.l.', vat_number: ids.partitaIva(), address: ADDRESS, delivery: { recipient_code: 'RC00000' } };
const draft = (extra: Record<string, unknown> = {}) => ({ customer: CUSTOMER, lines: [{ description: 'Consulenza di dicembre', unit_price: '1000.00' }], ...extra });
const problem = (response: { statusCode: number; body: string; json: () => any }, code: keyof typeof PROBLEM_CATALOG) => {
  expect({ status: response.statusCode, code: response.json().code }, response.body).toEqual({ status: PROBLEM_CATALOG[code].status, code });
  return response.json();
};
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** The worker in process, counting its renders (each one runs the XSD and the L1 checks). */
function countingWorker() {
  const counter = { renders: 0 };
  const worker: FatturapaWorker = async request => { if (request.op === 'render_check') counter.renders++; return handle(request); };
  return { worker, counter };
}

/** A Path F company whose series start at `next` (1: a business that has not invoiced this year). */
async function setup(options: { store?: KeyValueStore; artifacts?: ArtifactStore; owner?: string; next?: number } = {}) {
  const owner = options.owner ?? 'owner';
  const { worker, counter } = countingWorker();
  const entry = harness(options.store, { worker, ...(options.artifacts ? { artifacts: options.artifacts } : {}) });
  apps.push(entry);
  const company = await entry.create(owner, pathF({ next_invoice_number: options.next ?? 1 }));
  return context(entry, company, owner, counter);
}
type Company = { id: string; account: string };
/** Calls of one company as `owner`, on a harness (another one may share the store, with another clock). */
function context(entry: ReturnType<typeof harness>, company: Company, owner: string, counter = { renders: 0 }) {
  const headers = (mode: Mode = 'test', extra: Record<string, string> = {}) => entry.as(owner, { 'openfatture-company': company.id, 'openfatture-mode': mode, ...extra });
  // Each call from its own address: the per-IP safety-net limiter (120 a minute) would otherwise answer 429.
  let calls = 0;
  const send = (options: InjectOptions) => { calls++; return entry.call({ remoteAddress: `10.${calls >> 16 & 255}.${calls >> 8 & 255}.${calls & 255}`, ...options }); };
  const create = async (payload: object, mode: Mode = 'test') => {
    const response = await send({ method: 'POST', url: '/v1/invoices', headers: headers(mode), payload });
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as { id: string };
  };
  const act = (id: string, action: 'finalize' | 'reopen' | 'void', mode: Mode = 'test', extra: Record<string, string> = {}) => send({ method: 'POST', url: `/v1/invoices/${id}/${action}`, headers: headers(mode, extra) });
  const finalize = async (id: string, mode: Mode = 'test') => {
    const response = await act(id, 'finalize', mode);
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  };
  const scope = (mode: Mode) => tenantScope({ account: company.account, company: company.id, mode });
  /** The stored record and the profile of the mode, as the worker rendered them. */
  const stored = async (id: string, mode: Mode = 'test') => {
    const record = entityOf(invoiceRecordSchema, (await entry.repository.entity(scope(mode), 'INV', id))!);
    return { record, document: documentOf(record), profile: (await entry.repository.profile(scope(mode)))!.profile };
  };
  /** What the live activation (PR-34) will do: the company becomes `active`. */
  const activate = async () => {
    const unit = entry.repository.unitOfWork(scope('live'), { type: 'system', name: 'test-activation' }, { administer: 'company' });
    unit.update(keys.company(scope('live')), { set: { live_status: 'active' } });
    await unit.commit({ event: { type: 'company.updated', object: { object: 'company', id: company.id } }, audit: { action: 'live.activate', target: company.id } });
  };
  return { ...entry, company, counter, headers, send, create, act, finalize, stored, activate, scope };
}

describe('finalize (ARCH-05, FISC-01)', () => {
  it('numbers drafts in order, renders and stores the canonical XML, and answers with the finalized invoice', async () => {
    const h = await setup();
    const first = await h.create(draft({ client_reference_id: 'ord-1' }));
    const finalized = await h.act(first.id, 'finalize', 'test', { 'if-match': '"1"' });
    expect(finalized.statusCode, finalized.body).toBe(200);
    expect(finalized.headers.etag).toBe('"2"');
    const invoice = finalized.json();
    expect(invoice).toMatchObject({ status: 'finalized', number: '1', series: 'FV', version: 2, revision: 1, date: '2026-12-07', finalized_at: NOW.toISOString(), derivation_stale: false, client_reference_id: 'ord-1' });
    expect(invoice.artifacts.canonical).toMatchObject({ sha256: expect.stringMatching(/^[0-9a-f]{64}$/), bytes: expect.any(Number), created: NOW.toISOString() });
    expect((await h.send({ url: `/v1/invoices/${first.id}`, headers: h.headers() })).json()).toMatchObject({ status: 'finalized', number: '1', artifacts: invoice.artifacts });
    expect((await h.finalize((await h.create(draft())).id)).number).toBe('2');
    // A finalized invoice is not a draft: no second number, no edit, no delete.
    problem(await h.act(first.id, 'finalize'), 'invoice_not_draft');
    problem(await h.send({ method: 'PATCH', url: `/v1/invoices/${first.id}`, headers: h.headers(), payload: { notes: ['x'] } }), 'invoice_not_draft');
    problem(await h.send({ method: 'DELETE', url: `/v1/invoices/${first.id}`, headers: h.headers() }), 'invoice_not_draft');
    // If-Match, a missing invoice, another mode's.
    const third = await h.create(draft());
    problem(await h.act(third.id, 'finalize', 'test', { 'if-match': '"9"' }), 'precondition_failed');
    problem(await h.act('inv_01JF9B6Z3V8Q4W2N7R5T0YXKCF', 'finalize'), 'resource_not_found');
    problem(await h.act(third.id, 'finalize', 'live'), 'live_mode_not_activated');
    // The list shows the number and sorts by it.
    const list = (await h.send({ url: '/v1/invoices?status=finalized', headers: h.headers() })).json();
    expect(list.data.map((row: { number: string }) => row.number)).toEqual(['2', '1']);
    expect(h.counter.renders).toBe(2);
  });

  it('serves the XML byte-identical to the library\'s render of the stored invoice, with the test marker in test mode (FISC-05)', async () => {
    const h = await setup();
    await h.activate();
    const inputs = [
      draft(),
      draft({ lines: [{ description: 'Sviluppo applicazione web', unit_price: '1500.00' }] }),
      draft({ lines: [{ description: 'Consulenza breve', unit_price: '70.00' }] }),
      draft({ lines: [{ description: 'Sviluppo applicazione web', unit_price: '2000.00' }, { description: 'Acconto già fatturato', unit_price: '-500.00' }] }),
      draft({ customer: { type: 'it_individual', first_name: 'Mario', last_name: 'Sintetico', tax_code: ids.codiceFiscale({ sex: 'M', birth_date: '1988-06-15' }), address: ADDRESS }, lines: [{ description: 'Consulenza – “privato” €', unit_price: '300.00' }] }),
      draft({ customer: { ...CUSTOMER, delivery: { pec: 'fatture@pec.sintetico.invalid' } }, date: '2026-12-02', notes: ['Pagamento a 30 giorni'] }),
    ];
    for (const mode of ['test', 'live'] as const) {
      for (const [index, input] of inputs.entries()) {
        const { id } = await h.create(input, mode);
        const invoice = await h.finalize(id, mode);
        const response = await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers(mode) });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.headers).toMatchObject({ 'openfatture-artifact': 'canonical', 'content-type': 'application/xml; charset=utf-8', 'content-disposition': `attachment; filename="FV-2026-${invoice.number}.xml"` });
        const { document, profile } = await h.stored(id, mode);
        const library = renderInvoice({ invoice: document, issuer: profile, number: invoice.number, mode });
        expect(library.ok).toBe(true);
        expect(response.body, `${mode} #${index}`).toBe(library.ok ? library.xml : '');
        expect(sha256(response.body)).toBe(invoice.artifacts.canonical.sha256);
        expect(Buffer.byteLength(response.body)).toBe(invoice.artifacts.canonical.bytes);
        expect(response.body.includes(TEST_MODE_CAUSALE)).toBe(mode === 'test');
      }
    }
    // Each mode has its own counter.
    const live = (await h.send({ url: '/v1/invoices?status=finalized', headers: h.headers('live') })).json();
    expect(live.data.map((row: { number: string }) => row.number).sort()).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it('warns about a date earlier than the series\' last (numbering.date_order) and refuses a future date or another year', async () => {
    const h = await setup();
    await h.finalize((await h.create(draft({ date: '2026-12-05' }))).id);
    const back = await h.create(draft({ date: '2026-12-01' }));
    const finalized = await h.finalize(back.id);
    expect(finalized).toMatchObject({ number: '2', date: '2026-12-01' });
    expect(finalized.warnings).toContainEqual(expect.objectContaining({ code: 'numbering.date_order', pointer: '/date' }));
    expect((await h.send({ url: `/v1/invoices/${back.id}`, headers: h.headers() })).json().warnings).toContainEqual(expect.objectContaining({ code: 'numbering.date_order' }));
    // A floating draft takes today's date at finalize, and the series' last date moves on.
    const floating = await h.create(draft());
    expect(await h.finalize(floating.id)).toMatchObject({ number: '3', date: '2026-12-07', date_source: 'today', warnings: expect.not.arrayContaining([expect.objectContaining({ code: 'numbering.date_order' })]) });
    // The same store a day earlier: a draft dated 2026-12-07 is in the future.
    const dated = await h.create(draft({ date: '2026-12-07' }));
    const earlier = harness(h.kv, { worker: handle, now: new Date('2026-12-06T10:00:00.000Z') });
    apps.push(earlier);
    const yesterday = context(earlier, h.company, 'owner');
    expect(problem(await yesterday.act(dated.id, 'finalize'), 'validation_failed').errors).toContainEqual(expect.objectContaining({ pointer: '/date', code: 'date.in_future', sdi_code: '00403' }));
    // A reopened 2026 invoice moved into 2027 keeps its 2026 number: another year is an error.
    expect((await h.act(floating.id, 'reopen')).statusCode).toBe(200);
    const later = harness(h.kv, { worker: handle, now: new Date('2027-01-05T10:00:00.000Z') });
    apps.push(later);
    const january = context(later, h.company, 'owner');
    expect((await january.send({ method: 'PATCH', url: `/v1/invoices/${floating.id}`, headers: january.headers(), payload: { date: '2027-01-02' } })).statusCode).toBe(200);
    expect(problem(await january.act(floating.id, 'finalize'), 'validation_failed').errors).toContainEqual(expect.objectContaining({ pointer: '/date', code: 'numbering.date_other_year' }));
    // A new 2027 draft starts the 2027 counter at 1.
    expect(await january.finalize((await january.create(draft({ date: '2027-01-04' }))).id)).toMatchObject({ number: '1', date: '2027-01-04' });
  });

  it('refuses what the derivation refuses, and finalizes in live mode only once the company is active, from the next number given at sign-up', async () => {
    const h = await setup({ next: 7 });
    const { id } = await h.create(draft(), 'live');
    problem(await h.act(id, 'finalize', 'live'), 'live_mode_not_activated');
    await h.activate();
    expect(await h.finalize(id, 'live')).toMatchObject({ livemode: true, number: '7' });
    // A saved customer deleted since the draft was written: the draft cannot be derived as it is.
    const customer = (await h.send({ method: 'POST', url: '/v1/customers', headers: h.headers(), payload: CUSTOMER })).json();
    const orphan = await h.create(draft({ customer: customer.id }));
    expect((await h.send({ method: 'DELETE', url: `/v1/customers/${customer.id}`, headers: h.headers() })).statusCode).toBe(200);
    expect(problem(await h.act(orphan.id, 'finalize'), 'validation_failed').errors).toContainEqual(expect.objectContaining({ pointer: '/customer', code: 'customer.unresolved' }));
    // Nothing was numbered by the refusals: test mode starts at the same next number.
    expect((await h.finalize((await h.create(draft())).id)).number).toBe('7');
  });

  it('is refused to roles and keys without invoices.finalize (§5.2)', async () => {
    const h = await setup();
    await h.join(h.company, 'viewer-1', 'viewer');
    await h.join(h.company, 'accountant-1', 'accountant');
    const { id } = await h.create(draft());
    for (const sub of ['viewer-1', 'accountant-1']) problem(await h.send({ method: 'POST', url: `/v1/invoices/${id}/finalize`, headers: h.as(sub, { 'openfatture-company': h.company.id, 'openfatture-mode': 'test' }) }), 'permission_denied');
    const reader = h.key({ account: h.company.account, company: h.company.id }, 'test', ['invoices:read']);
    problem(await h.send({ method: 'POST', url: `/v1/invoices/${id}/finalize`, headers: h.as(reader) }), 'permission_denied');
    const writer = h.key({ account: h.company.account, company: h.company.id }, 'test', ['invoices:write']);
    expect((await h.send({ method: 'POST', url: `/v1/invoices/${id}/finalize`, headers: h.as(writer) })).statusCode).toBe(200);
  });
});

describe('reopen and void (FISC-09)', () => {
  it('reopens a finalized invoice as a new revision that keeps its number, and finalizes it again under that number', async () => {
    const h = await setup();
    const { id } = await h.create(draft());
    await h.finalize(id);
    const reopened = await h.act(id, 'reopen', 'test', { 'if-match': '"2"' });
    expect(reopened.statusCode, reopened.body).toBe(200);
    expect(reopened.json()).toMatchObject({ status: 'draft', number: '1', series: 'FV', revision: 2, version: 3, finalized_at: null, artifacts: { canonical: null } });
    problem(await h.act(id, 'reopen'), 'invoice_not_finalized');
    problem(await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers() }), 'invoice_not_finalized');
    problem(await h.send({ method: 'DELETE', url: `/v1/invoices/${id}`, headers: h.headers() }), 'invoice_number_held');
    // Another invoice takes the next number meanwhile; the reopened one keeps its own.
    expect((await h.finalize((await h.create(draft())).id)).number).toBe('2');
    expect((await h.send({ method: 'PATCH', url: `/v1/invoices/${id}`, headers: h.headers(), payload: { notes: ['Rettifica'] } })).json()).toMatchObject({ status: 'draft', number: '1', version: 4 });
    expect(problem(await h.send({ method: 'PATCH', url: `/v1/invoices/${id}`, headers: h.headers(), payload: { series: 'ZZ' } }), 'validation_failed').errors).toContainEqual(expect.objectContaining({ code: 'series_not_found' }));
    const again = await h.finalize(id);
    expect(again).toMatchObject({ status: 'finalized', number: '1', revision: 2 });
    expect(again.warnings.map((warning: { code: string }) => warning.code)).not.toContain('numbering.date_order');
    expect(h.counter.renders).toBe(3);
    problem(await h.act((await h.create(draft())).id, 'reopen'), 'invoice_not_finalized');
  });

  it('numbers each series on its own counter, created at its first number, and keeps a reopened invoice in its series', async () => {
    const h = await setup();
    // A second series, as PR-37's series resource will create it.
    const scope = h.scope('test'), id = 'ser_01JF9B6Z3V8Q4W2N7R5T0YXKCF', created = NOW.toISOString();
    const unit = h.repository.unitOfWork(scope, { type: 'system', name: 'test-series' });
    unit.put({ ...keys.entity(scope, 'SER', id), tenant: stampOf(scope), object: 'numbering_series', id, code: 'B', format: 'B{seq:3}/{year}', livemode: false, created, updated: created, version: 1 }, { when: when.itemAbsent });
    await unit.commit({ event: { type: 'company.updated', object: { object: 'company', id: h.company.id } }, audit: { action: 'series.create', target: id } });
    const other = await h.create(draft({ series: 'B' }));
    expect(await h.finalize(other.id)).toMatchObject({ number: 'B001/2026', series: 'B' });
    expect((await h.finalize((await h.create(draft())).id))).toMatchObject({ number: '1', series: 'FV' });
    expect((await h.finalize((await h.create(draft({ series: 'B' }))).id))).toMatchObject({ number: 'B002/2026' });
    expect((await h.act(other.id, 'reopen')).statusCode).toBe(200);
    expect((await h.send({ method: 'PATCH', url: `/v1/invoices/${other.id}`, headers: h.headers(), payload: { series: 'FV' } })).statusCode).toBe(200);
    expect(problem(await h.act(other.id, 'finalize'), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/series', code: 'numbering.series_held' })]);
    expect((await h.send({ method: 'PATCH', url: `/v1/invoices/${other.id}`, headers: h.headers(), payload: { series: null } })).statusCode).toBe(200);
    expect(await h.finalize(other.id)).toMatchObject({ number: 'B001/2026', series: 'B' });
  });

  it('voids the highest number, which the next finalize takes again; a lower number is 409 void_not_highest', async () => {
    const h = await setup();
    const one = await h.create(draft());
    const two = await h.create(draft());
    await h.finalize(one.id);
    await h.finalize(two.id);
    problem(await h.act(one.id, 'void'), 'void_not_highest');
    const voided = await h.act(two.id, 'void');
    expect(voided.statusCode, voided.body).toBe(200);
    expect(voided.json()).toMatchObject({ status: 'voided', number: null, version: 3, artifacts: { canonical: null } });
    problem(await h.act(two.id, 'void'), 'invoice_not_finalized');
    problem(await h.act(two.id, 'finalize'), 'invoice_not_draft');
    problem(await h.send({ url: `/v1/invoices/${two.id}/xml`, headers: h.headers() }), 'invoice_not_finalized');
    // The number is free again.
    const three = await h.create(draft());
    expect((await h.finalize(three.id)).number).toBe('2');
    // A reopened draft holding the highest number can be voided too; then number 1 is the highest and can go.
    expect((await h.act(three.id, 'reopen')).statusCode).toBe(200);
    expect((await h.act(three.id, 'void')).json()).toMatchObject({ status: 'voided', number: null });
    expect((await h.act(one.id, 'void')).json()).toMatchObject({ status: 'voided' });
    expect((await h.finalize((await h.create(draft())).id)).number).toBe('1');
    // A draft never numbered has nothing to void.
    problem(await h.act((await h.create(draft())).id, 'void'), 'invoice_not_finalized');
  });
});

describe('the XML artifact and the summary', () => {
  it('redirects to a short-lived download link where the store has one', async () => {
    const memory = new MemoryArtifacts();
    const links: Array<{ key: string; name: string; seconds: number }> = [];
    const artifacts: ArtifactStore = { putRender: input => memory.putRender(input), read: async () => undefined, downloadUrl: async (key, name, seconds) => { links.push({ key, name, seconds }); return `https://workspace.example.invalid/${key}?signed`; } };
    const h = await setup({ artifacts });
    const { id } = await h.create(draft());
    const invoice = await h.finalize(id);
    const response = await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers() });
    expect(response.statusCode, response.body).toBe(302);
    expect(response.headers).toMatchObject({ 'openfatture-artifact': 'canonical', location: `https://workspace.example.invalid/test/renders/${h.company.id}/${invoice.artifacts.canonical.sha256}.xml?signed` });
    expect(response.body).toBe('');
    expect(links).toEqual([{ key: `test/renders/${h.company.id}/${invoice.artifacts.canonical.sha256}.xml`, name: 'FV-2026-1.xml', seconds: 300 }]);
    expect(memory.objects.size).toBe(1);
  });

  it('sums the year\'s numbered invoices with their signed revenue effect, and counts every status', async () => {
    const h = await setup();
    const ids = [];
    for (const price of ['1000.00', '50.00', '200.00']) ids.push((await h.create(draft({ lines: [{ description: 'Consulenza', unit_price: price }] }))).id);
    await h.finalize(ids[0]!);
    await h.finalize(ids[1]!);
    await h.act(ids[1]!, 'void');
    const summary = await h.send({ url: '/v1/invoices/summary?year=2026', headers: h.headers() });
    expect(summary.statusCode, summary.body).toBe(200);
    // 1000 + 4% rivalsa + 2 stamp duty = 1042; 200 + 8 + 2 = 210 (draft); 50 + 2 = 52 (voided).
    expect(summary.json()).toEqual({
      object: 'invoice_summary', livemode: false, year: 2026, currency: 'EUR', count: 1, document_total: '1042.00', revenue_effect: '1042.00', complete: true,
      by_status: [
        { status: 'draft', count: 1, document_total: '210.00', revenue_effect: '210.00' },
        { status: 'finalized', count: 1, document_total: '1042.00', revenue_effect: '1042.00' },
        { status: 'voided', count: 1, document_total: '52.00', revenue_effect: '52.00' },
      ],
    });
    expect((await h.send({ url: '/v1/invoices/summary', headers: h.headers() })).json()).toMatchObject({ year: 2026, count: 1 });
    expect((await h.send({ url: '/v1/invoices/summary?year=2025', headers: h.headers() })).json()).toMatchObject({ count: 0, revenue_effect: '0.00', by_status: expect.arrayContaining([{ status: 'draft', count: 0, document_total: '0.00', revenue_effect: '0.00' }]) });
    expect((await h.send({ url: '/v1/invoices/summary', headers: h.headers('live') })).json()).toMatchObject({ livemode: true, count: 0, revenue_effect: '0.00' });
    // A year's sums may pass the 11 integer digits of one invoice's total.
    for (let index = 0; index < 2; index++) await h.create(draft({ lines: [{ description: 'Consulenza', unit_price: '60000000000.00' }] }), 'live');
    expect((await h.send({ url: '/v1/invoices/summary', headers: h.headers('live') })).json().by_status[0]).toEqual({ status: 'draft', count: 2, document_total: '124800000004.00', revenue_effect: '124800000004.00' });
    problem(await h.send({ url: '/v1/invoices/summary?year=99', headers: h.headers() }), 'invalid_request');
  });
});

describe('the Workspace store (src/artifacts.ts)', () => {
  it('signs a presigned GET as AWS documents it (SigV4 query-string example)', () => {
    // https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html, "Example: Presigned URL".
    const url = presignGet({
      bucket: 'examplebucket', key: 'test.txt', region: 'us-east-1', host: 'examplebucket.s3.amazonaws.com', now: new Date('2013-05-24T00:00:00Z'), expiresIn: 86400,
      credentials: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
    });
    expect(url).toBe('https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
  });

  it('puts renders under their content address with a SHA-256 checksum, and links them as attachments with the session token', async () => {
    const sent: any[] = [];
    const client = { send: async (command: { input: unknown }) => { sent.push(command.input); return {}; }, config: { credentials: async () => ({ accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret', sessionToken: 'token/+=' }), region: async () => 'eu-south-1' } };
    const store = s3Artifacts('openfatture-workspace', client as never, () => new Date('2026-12-07T10:00:00Z'));
    const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCF';
    const stored = await store.putRender({ company, livemode: true, xml: '<a>è</a>' });
    expect(stored).toEqual({ key: `renders/${company}/${sha256('<a>è</a>')}.xml`, sha256: sha256('<a>è</a>'), bytes: 9 });
    expect(sent).toEqual([{ Bucket: 'openfatture-workspace', Key: stored.key, Body: '<a>è</a>', ContentType: 'application/xml; charset=utf-8', ChecksumSHA256: Buffer.from(stored.sha256, 'hex').toString('base64') }]);
    expect((await store.putRender({ company, livemode: false, xml: '<a/>' })).key).toMatch(/^test\/renders\/cmp_/);
    const url = new URL((await store.downloadUrl(stored.key, 'FV-2026-1/x.xml', 300))!);
    expect(url.host).toBe('openfatture-workspace.s3.eu-south-1.amazonaws.com');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      'X-Amz-Expires': '300', 'X-Amz-Security-Token': 'token/+=', 'X-Amz-Date': '20261207T100000Z', 'X-Amz-Credential': 'AKIDEXAMPLE/20261207/eu-south-1/s3/aws4_request',
      'response-content-disposition': 'attachment; filename="FV-2026-1_x.xml"', 'response-content-type': 'application/octet-stream',
    });
    expect(await store.read(stored.key)).toBeUndefined();
    await expect(store.putRender({ company: 'cmp_../x', livemode: true, xml: 'x' })).rejects.toThrow(RangeError);
  });

  it('needs WORKSPACE_BUCKET when hosted, and keeps renders in memory locally', () => {
    expect(() => artifactsFromEnv({ AWS_LAMBDA_FUNCTION_NAME: 'api' })).toThrow(/WORKSPACE_BUCKET/);
    expect(() => artifactsFromEnv({ NODE_ENV: 'production' })).toThrow(/WORKSPACE_BUCKET/);
    expect(artifactsFromEnv({})).toBeInstanceOf(MemoryArtifacts);
    expect(artifactsFromEnv({ WORKSPACE_BUCKET: 'b', AWS_REGION: 'eu-south-1' })).not.toBeInstanceOf(MemoryArtifacts);
  });
});

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(process.env.CI === 'true')('runs on DynamoDB Local in CI', () => expect(endpoint).toBeTruthy());
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
describe.runIf(!!endpoint)('on DynamoDB Local', () => {
  it('gives 50 concurrent finalizes of one series the numbers 1 to 50, with no gap and no duplicate, and bounded renders', { timeout: 600_000 }, async () => {
    const h = await setup({ store: new DynamoKV({ table: ledger!.table, client: ledger!.client, clock: () => NOW.getTime() }), owner: `ddb-${Math.random().toString(36).slice(2, 8)}` });
    const drafts: string[] = [];
    for (let index = 0; index < 50; index++) drafts.push((await h.create(draft({ client_reference_id: `race-${index}` }))).id);
    const renders = h.counter.renders;
    let requests = 0, unavailable = 0;
    const finalize = async (id: string) => {
      // A client retries 503 (retryable, Retry-After); every request makes at most five attempts, so five renders.
      for (let tries = 0; tries < 40; tries++) {
        requests++;
        const response = await h.act(id, 'finalize');
        if (response.statusCode === 200) return response.json().number as string;
        expect(response.statusCode, response.body).toBe(503);
        expect(response.headers['retry-after']).toBe('1');
        unavailable++;
        await new Promise(resolve => setTimeout(resolve, 20 + Math.random() * 80));
      }
      throw new Error(`${id} was never finalized`);
    };
    const numbers = await Promise.all(drafts.map(finalize));
    expect(numbers.map(Number).sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, index) => index + 1));
    const used = h.counter.renders - renders;
    expect(used).toBeGreaterThanOrEqual(50);
    expect(used).toBeLessThanOrEqual(5 * requests);
    // Every stored record holds the number it answered, and the counter moved on exactly to 51.
    for (const [index, id] of drafts.entries()) expect((await h.stored(id)).record.numbering).toMatchObject({ number: numbers[index], sequence: Number(numbers[index]), year: 2026 });
    expect((await h.finalize((await h.create(draft())).id)).number).toBe('51');
    console.info(`50 concurrent finalizes: ${requests} requests (${unavailable} answered 503), ${used} renders`);
  });
});

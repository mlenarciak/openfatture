import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryKV } from '@openfatture/storage';
import { EXAMPLE_INPUT } from '../src/v1/invoice-schemas.js';
import { harness, NOW } from './support/companies.js';

const route = '/v1/invoice_submissions/preview';
const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const profile = createPresetProfile('srl');
const source = readFileSync(new URL('../../../packages/fatturapa/test/fixtures/golden/srl-22.xml', import.meta.url), 'utf8')
  .replaceAll('20150261996', profile.identity.vat_number).replace('<Numero>FV-12/2026</Numero>', '<Numero>1</Numero>');
const encoded = (xml: string) => Buffer.from(xml).toString('base64');
const digest = (xml: string) => createHash('sha256').update(xml, 'utf8').digest('hex');
const original = { xml: source, series: 'FV', filing_status: 'not_submitted' };
async function setup() {
  const jobs = vi.fn();
  const worker = vi.fn(handle);
  const h = harness(new MemoryKV({ clock: () => NOW.getTime() }), { worker, dispatchJob: jobs });
  apps.push(h.app);
  const company = await h.create('owner', { profile });
  const staff = (subject: string, mode = 'test') => h.as(subject, { 'openfatture-company': company.id, 'openfatture-mode': mode });
  const key = (...scopes: string[]) => h.as(h.key({ account: company.account, company: company.id }, 'test', scopes));
  const post = (payload: object, headers = staff('owner')) => h.call({ method: 'POST', url: route, payload, headers });
  const compare = async (payload: object = original, headers?: ReturnType<typeof staff>) => {
    const response = await post(payload, headers);
    expect(response.statusCode, response.body).toBe(200);
    const data = response.json();
    expect(data.dispatch_allowed).toBe(false);
    expect(data.number_reserved).toBe(false);
    expect(response.headers['cache-control']).toContain('no-store');
    return data;
  };
  return { ...h, jobs, worker, company, staff, key, post, compare };
}
describe('existing invoice file comparison', () => {
  it('binds exact bytes, independent ERP expectations and the current register without creating a document, holding a number or sending', async () => {
    const h = await setup();
    const before = h.kv.snapshot();
    const expected = { number: '1', date: '2026-12-01', document_total: '1878.80', buyer_vat_number: '73635221994' };
    const first = await h.compare({ ...original, expected });
    expect(first).toMatchObject({
      valid: true, matches: true, findings: [], transformation: 'none', source_sha256: digest(source), next_number: '1',
      supplier: { vat_number: profile.identity.vat_number }, body_count: 1, bytes: Buffer.byteLength(source),
      documents: [{ index: 1, number: '1', currency: 'EUR', document_total: '1878.80', summary_total: '1878.80', tax: '338.80' }],
    });
    const check = { ...expected, source_sha256: first.source_sha256, review_sha256: first.review_sha256 };
    const same = await h.compare({ xml_base64: encoded(source), expected: check, filing_status: 'not_submitted' });
    expect(same).toEqual(first);
    const modified = await h.compare({ ...original, xml: source.replace('1878.80', '1878.81'), expected: check });
    expect(modified.findings).toEqual(expect.arrayContaining(['source_changed', 'totals_require_review', 'expected_total_mismatch', 'review_changed']));
    expect(modified.matches).toBe(false);
    const mismatch = await h.compare({ ...original, expected: { number: '01', date: '2026-12-02', buyer_vat_number: '12345678901' } });
    expect(mismatch.findings).toEqual(expect.arrayContaining(['expected_number_mismatch', 'expected_date_mismatch', 'expected_buyer_mismatch']));
    expect(h.kv.snapshot()).toEqual(before);
    expect(h.jobs).not.toHaveBeenCalled();
    const attempted = await h.call({ method: 'POST', url: '/v1/invoice_submissions', payload: original, headers: h.staff('owner') });
    expect(attempted.statusCode).toBe(404);
  });

  it('catches an ordinary finalization after preview and refuses stale review evidence', async () => {
    const h = await setup();
    const before = await h.compare();
    const headers = h.staff('owner');
    const draft = await h.call({ method: 'POST', url: '/v1/invoices', headers, payload: { ...EXAMPLE_INPUT, date: '2026-12-06', payment: undefined, series: 'FV' } });
    expect(draft.statusCode, draft.body).toBe(201);
    const finalized = await h.call({ method: 'POST', url: '/v1/invoices/' + draft.json().id + '/finalize', headers });
    expect(finalized.statusCode, finalized.body).toBe(200);
    expect(finalized.json().number).toBe('1');
    const after = await h.compare({ ...original, expected: { review_sha256: before.review_sha256 } });
    expect(after.next_number).toBe('2');
    expect(after.findings).toEqual(expect.arrayContaining(['number_mismatch', 'number_taken', 'review_changed', 'date_rollback']));
    expect(h.jobs).not.toHaveBeenCalled();
  });

  it('recognises exact padded register codes, duplicate history declarations and a register opening date', async () => {
    const h = await setup();
    const opened = await h.call({ method: 'POST', url: '/v1/numbering_series', headers: h.staff('owner'),
      payload: { code: '01', format: '{seq:4}/{code}', year: 2026, next_invoice_number: 213, last_date: '2026-12-02' } });
    expect(opened.statusCode, opened.body).toBe(201);
    const numbered = { ...original, series: '01', xml: source.replace('<Numero>1</Numero>', '<Numero>0213/01</Numero>') };
    expect((await h.compare(numbered)).findings).toContain('date_rollback');
    const current = { ...numbered, xml: numbered.xml.replace('2026-12-01', '2026-12-03') };
    expect(await h.compare(current)).toMatchObject({ matches: true, next_number: '0213/01' });
    expect((await h.compare({ ...current, series: '1' })).findings).toContain('series_not_found');
    expect((await h.compare({ ...current, filing_status: 'submitted' })).findings).toContain('already_submitted');
    expect((await h.compare({ xml: current.xml, series: '01' })).findings).toContain('filing_unverified');
  });

  it('distinguishes unsupported formats, signatures, issuer and buyer roles, dates, multiple bodies and unsafe input', async () => {
    const h = await setup();
    const body = source.match(/<FatturaElettronicaBody>[\s\S]+?<\/FatturaElettronicaBody>/)![0]!;
    for (const [xml, finding] of [
      [source.replace(body, body + body), 'multiple_bodies'],
      [source.replace('<FatturaElettronicaHeader>', '<Signature/><FatturaElettronicaHeader>'), 'xml_signature'],
      [source.replace('2026-12-01', '2026-12-31'), 'future_date'],
      [source.replace('2026-12-01', '2025-12-01'), 'year_not_open'],
      [source.replaceAll(profile.identity.vat_number, '12345678903'), 'issuer_mismatch'],
      [source.replace('RF01', 'RF11'), 'tax_regime_mismatch'],
      [source.replace('</FatturaElettronicaHeader>', '<SoggettoEmittente>CC</SoggettoEmittente></FatturaElettronicaHeader>'), 'unsupported_issuer_role'],
      [source.replace('TD01', 'TD17'), 'unsupported_document_type'],
      [source.replace('FPR12', 'FPA12'), 'unsupported_format'],
      [source.replace('EUR', 'GBP'), 'unsupported_currency'],
      [source.replace('73635221994', profile.identity.vat_number), 'unsupported_buyer'],
      ['<!DOCTYPE x><x/>', 'invalid_xml'], ['not xml', 'invalid_xml'],
    ] as const) {
      const result = await h.compare({ ...original, xml });
      expect(result.findings, finding).toContain(finding);
      expect(result.matches).toBe(false);
    }
    const calls = h.worker.mock.calls.length;
    expect((await h.compare({ xml_base64: 'MIIA' })).findings).toContain('signed_envelope');
    expect((await h.compare({ xml_base64: 'UEsDBA==' })).findings).toContain('zip');
    expect(h.worker).toHaveBeenCalledTimes(calls);
    expect(h.jobs).not.toHaveBeenCalled();
  });

  it('requires both file preview and invoice read permissions and never accepts ambiguous input', async () => {
    const h = await setup();
    expect((await h.post(original, h.key('invoices:send'))).statusCode).toBe(403);
    expect((await h.post(original, h.key('invoices:read'))).statusCode).toBe(403);
    expect((await h.post(original, h.key('invoice_submissions:read'))).statusCode).toBe(403);
    await h.join(h.company, 'reviewer', 'viewer');
    expect((await h.post(original, h.staff('reviewer'))).statusCode).toBe(403);
    expect(h.worker).not.toHaveBeenCalled();
    const authorized = h.key('invoices:read', 'invoice_submissions:read');
    expect((await h.compare(original, authorized)).matches).toBe(true);
    for (const request of [{}, { ...original, xml_base64: encoded(source) }, { xml_base64: '!' }, { ...original, send: true }]) {
      expect((await h.post(request)).statusCode).toBe(422);
    }
  });
});

it('compares a supplied number with the ERP register without taking it or changing its designated writer', async () => {
  const h = await setup();
  const result = await h.call({ method: 'POST', url: '/v1/numbering_series', headers: h.staff('owner'), payload: {
    code: 'B', year: 2026, next_invoice_number: 7, numbering_authority: 'erp', confirm_external_writer: true,
  } });
  expect(result.statusCode, result.body).toBe(201);
  const before = h.kv.snapshot();
  const input = { ...original, series: 'B', xml: source.replace('<Numero>1</Numero>', '<Numero>7/B</Numero>') };
  const reviewed = await h.compare(input);
  expect(reviewed).toMatchObject({ matches: true, numbering_authority: 'erp', next_number: '7/B', number_reserved: false });
  const other = await h.compare({ ...input, series: 'FV', expected: { review_sha256: reviewed.review_sha256 } });
  expect(other.numbering_authority).toBe('openfatture');
  expect(other.findings).toEqual(expect.arrayContaining(['number_mismatch', 'review_changed']));
  expect(h.kv.snapshot()).toEqual(before);
  expect(h.jobs).not.toHaveBeenCalled();
});

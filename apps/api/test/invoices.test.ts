import { afterEach, describe, expect, it } from 'vitest';
import type { InjectOptions } from 'fastify';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { TEST_MODE_CAUSALE } from '@openfatture/fatturapa/test-mode';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';
import { harness } from './support/companies.js';

// PR-31 (plan §8.2) drafts: derived on every write with the company's profile of the mode (Path F: a forfettario
// professional with the 4% INPS recharge and the stamp duty charged to the customer), JSON Merge Patch with If-Match,
// the derived lines stripped on write, the line and size limits, the client_reference_id guard, the XCI# index, lists,
// derivation_stale, preview with target_total, and validate through the fatturapa worker.
const apps: Array<ReturnType<typeof harness>> = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(entry => entry.app.close())); });
const ids = createSyntheticIdentifiers(3131);
const VAT = ids.partitaIva();
const ADDRESS = { street: 'Via degli Esempi', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' };
const CUSTOMER = { type: 'it_business', name: 'Cliente Sintetico S.r.l.', vat_number: VAT, address: ADDRESS, delivery: { recipient_code: 'RC00000' } };
const draft = (extra: Record<string, unknown> = {}) => ({ customer: CUSTOMER, lines: [{ description: 'Consulenza di dicembre', unit_price: '1000.00' }], ...extra });
const problem = (response: { statusCode: number; body: string; json: () => any }, code: keyof typeof PROBLEM_CATALOG) => {
  expect({ status: response.statusCode, code: response.json().code }, response.body).toEqual({ status: PROBLEM_CATALOG[code].status, code });
  return response.json();
};

async function setup(owner = 'owner') {
  const entry = harness(undefined, { worker: handle });
  apps.push(entry);
  const company = await entry.create(owner);
  const headers = (mode = 'test', sub = owner, extra: Record<string, string> = {}) => entry.as(sub, { 'openfatture-company': company.id, 'openfatture-mode': mode, ...extra });
  const send = (options: InjectOptions) => entry.call(options);
  const create = (payload: object, mode = 'test', sub = owner) => send({ method: 'POST', url: '/v1/invoices', headers: headers(mode, sub), payload });
  const get = (id: string, mode = 'test') => send({ url: `/v1/invoices/${id}`, headers: headers(mode) });
  const patch = (id: string, payload: object, extra: Record<string, string> = {}, mode = 'test') => send({ method: 'PATCH', url: `/v1/invoices/${id}`, headers: headers(mode, owner, extra), payload });
  return { ...entry, company, headers, send, create, get, patch };
}

describe('drafts: derived with the company profile of the mode', () => {
  it('names each RF19 decision in the chosen language on preview, validation and stored invoices', async () => {
    const { send, headers, create } = await setup();
    const saved = (await create(draft())).json();
    for (const language of ['it', 'en']) {
      const request = { headers: headers('test', 'owner', { 'accept-language': language }) };
      const read = await send({ ...request, url: `/v1/invoices/${saved.id}` });
      const warnings = read.json().warnings as { message: string; uncertainty: string }[];
      expect(new Set(warnings.map(w => w.message)).size).toBe(3);
      for (const warning of warnings) {
        expect(warning.message).toContain(warning.uncertainty);
        expect(warning.message).toContain(language === 'it' ? 'commercialista' : 'accountant');
      }
      for (const operation of ['preview', 'validate']) {
        const result = await send({ ...request, method: 'POST', url: `/v1/invoices/${operation}`, payload: draft() });
        expect(result.json().warnings).toEqual(expect.arrayContaining(warnings));
      }
    }
  });

  it('creates a Path F draft: N2.2 lines, the 4% INPS recharge, the stamp-duty line and the wording', async () => {
    const { create, get } = await setup();
    const created = await create(draft({ client_reference_id: 'ord-1', metadata: { order: '42' } }));
    expect(created.statusCode, created.body).toBe(201);
    const invoice = created.json();
    expect(created.headers.location).toBe(`/v1/invoices/${invoice.id}`);
    expect(created.headers.etag).toBe('"1"');
    expect(invoice).toMatchObject({
      object: 'invoice', livemode: false, status: 'draft', number: null, version: 1, revision: 1, type: 'invoice', document_type: 'TD01', date: '2026-12-07', date_source: 'today', tax_regime: 'RF19',
      totals: { lines: '1000.00', social_security: '40.00', stamp_duty_recharge: '2.00', document_total: '1042.00', revenue_effect: '1042.00' },
      stamp_duty: { applies: true, charged_to_customer: true }, client_reference_id: 'ord-1', metadata: { order: '42' }, derivation_stale: false, artifacts: { canonical: null },
    });
    expect(invoice.lines).toHaveLength(2);
    expect(invoice.lines[0]).toMatchObject({ vat: { rate: '0.00', nature: 'N2.2' }, vat_source: 'regime', derived: false });
    expect(invoice.lines[1]).toMatchObject({ derived: true, derived_by: 'stamp_duty', kind: 'stamp_duty_recharge', amount: '2.00' });
    expect(invoice.social_security).toEqual([expect.objectContaining({ type: 'TC22', rate: '4.00', base: '1000.00', amount: '40.00' })]);
    expect(invoice.notes.map((note: { derived: boolean }) => note.derived)).toEqual([true, true]);
    expect(invoice.defaults_applied).toContainEqual(expect.objectContaining({ pointer: '/lines/0/vat', rule: 'regime.rf19.vat_not_applicable', explanation: expect.any(String) }));
    expect(invoice.customer_details).toMatchObject({ name: 'Cliente Sintetico S.r.l.' });
    const read = await get(invoice.id);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual(invoice);
    expect((await get(invoice.id, 'live')).statusCode).toBe(404);
  });

  it('works in live mode before the live activation: drafts are never gated', async () => {
    const { create } = await setup();
    const created = await create(draft(), 'live');
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json()).toMatchObject({ livemode: true, status: 'draft' });
  });

  it('strips derived lines on write: a full round trip by PATCH changes nothing and duplicates no stamp-duty line', async () => {
    const { create, patch, get } = await setup();
    const invoice = (await create(draft())).json();
    const roundTrip = await patch(invoice.id, invoice, { 'if-match': '"1"' });
    expect(roundTrip.statusCode, roundTrip.body).toBe(200);
    expect(roundTrip.json()).toMatchObject({ version: 1, lines: invoice.lines, totals: invoice.totals });
    expect(roundTrip.json().warnings).toContainEqual(expect.objectContaining({ code: 'line.derived_stripped', pointer: '/lines/1' }));
    // The same representation POSTed back as a new draft: one stamp-duty line.
    const again = await (await setup()).create(invoice);
    expect(again.statusCode, again.body).toBe(201);
    expect(again.json().lines.filter((line: { derived: boolean }) => line.derived)).toHaveLength(1);
    // The request's own warnings are not kept on the invoice; the [U] defaults are.
    expect((await get(invoice.id)).json().warnings.map((warning: { code: string }) => warning.code)).toEqual(['fiscal.uncertain_default', 'fiscal.uncertain_default', 'fiscal.uncertain_default']);
  });

  it('applies a JSON Merge Patch to the canonical input, with If-Match on the version', async () => {
    const { create, patch, get } = await setup();
    const invoice = (await create(draft())).json();
    const changed = await patch(invoice.id, { lines: [{ description: 'Consulenza', unit_price: '50.00' }], date: '2026-12-01' }, { 'if-match': '"1"' });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.headers.etag).toBe('"2"');
    // 50 + 2 (rivalsa): under the 77.47 threshold, so no stamp duty.
    expect(changed.json()).toMatchObject({ version: 2, date: '2026-12-01', date_source: 'input', totals: { document_total: '52.00' }, stamp_duty: { applies: false } });
    problem(await patch(invoice.id, { notes: ['x'] }, { 'if-match': '"1"' }), 'precondition_failed');
    expect((await patch(invoice.id, { notes: ['Grazie'] }, { 'if-match': '"9", "2"' })).json()).toMatchObject({ version: 3 });
    // `null` removes: the date floats again (today).
    expect((await patch(invoice.id, { date: null })).json()).toMatchObject({ date: '2026-12-07', date_source: 'today', version: 4 });
    // Read-only members are ignored.
    expect((await patch(invoice.id, { status: 'finalized', number: '9', id: 'inv_x' })).json()).toMatchObject({ status: 'draft', number: null, version: 4, id: invoice.id });
    expect((await get(invoice.id)).json().notes.at(-1)).toMatchObject({ text: 'Grazie', derived: false });
  });

  it('refuses what blocks the derivation (422 with pointers): limits, future dates, VAT for a forfettario, credit notes', async () => {
    const { create, patch } = await setup();
    const line = { description: 'Riga', unit_price: '1.00' };
    expect(problem(await create(draft({ lines: Array.from({ length: 501 }, () => line) })), 'validation_failed').errors[0]).toMatchObject({ pointer: '/lines', code: 'invoice_too_large' });
    expect((await create(draft({ lines: Array.from({ length: 500 }, () => line) }))).statusCode).toBe(201);
    expect(problem(await create(draft({ date: '2026-12-08' })), 'validation_failed').errors).toContainEqual(expect.objectContaining({ pointer: '/date', code: 'date.in_future', sdi_code: '00403' }));
    expect(problem(await create(draft({ lines: [{ description: 'Riga', unit_price: '10.00', vat: { rate: '22.00' } }] })), 'validation_failed').errors).toContainEqual(expect.objectContaining({ pointer: '/lines/0/vat/rate', code: 'regime.rf19.vat_forbidden' }));
    expect(problem(await create(draft({ expected_total: '1000.00' })), 'validation_failed').errors).toContainEqual(expect.objectContaining({ pointer: '/expected_total', code: 'total_mismatch' }));
    expect(problem(await create(draft({ type: 'credit_note', related_document: { number: '1', date: '2026-12-01' } })), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/type', code: 'document_type.not_available' })]);
    expect(problem(await create(draft({ series: 'ZZ' })), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/series', code: 'series_not_found' })]);
    expect((await create(draft({ series: 'FV' }))).statusCode).toBe(201);
    expect(problem(await create(draft({ customer: 'cus_01JF9B6Z3V8Q4W2N7R5T0YXKCE' })), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/customer', code: 'customer.unresolved' })]);
    const invoice = (await create(draft())).json();
    expect(problem(await patch(invoice.id, { lines: [] }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/lines' });
  });

  it('keeps client_reference_id unique per company and mode, and finds the invoice by it', async () => {
    const { create, patch, send, headers } = await setup();
    const first = (await create(draft({ client_reference_id: 'ord-7' }))).json();
    expect(problem(await create(draft({ client_reference_id: 'ord-7' })), 'duplicate_client_reference').errors).toEqual([expect.objectContaining({ pointer: '/client_reference_id' })]);
    expect((await create(draft({ client_reference_id: 'ord-7' }), 'live')).statusCode).toBe(201);
    const found = await send({ url: '/v1/invoices?client_reference_id=ord-7', headers: headers() });
    expect(found.json().data.map((row: { id: string }) => row.id)).toEqual([first.id]);
    // Released by a change: another draft may take it.
    await patch(first.id, { client_reference_id: 'ord-8' });
    expect((await create(draft({ client_reference_id: 'ord-7' }))).statusCode).toBe(201);
  });

  it('lists by date and number, newest first, with filters, a saved customer\'s invoices (XCI#) and cursors', async () => {
    const { create, send, headers } = await setup();
    const customer = (await send({ method: 'POST', url: '/v1/customers', headers: headers(), payload: CUSTOMER })).json();
    const ids: string[] = [];
    for (const date of ['2026-12-01', '2026-12-03', '2026-12-02']) ids.push((await create(draft({ date }))).json().id);
    const saved = (await create(draft({ customer: customer.id, date: '2026-11-30' }))).json();
    expect(saved).toMatchObject({ customer: customer.id, customer_details: { name: CUSTOMER.name } });
    const page = await send({ url: '/v1/invoices?limit=2', headers: headers() });
    expect(page.json()).toMatchObject({ object: 'list', has_more: true });
    expect(page.json().data.map((row: { date: string }) => row.date)).toEqual(['2026-12-03', '2026-12-02']);
    expect(page.json().data[0]).toMatchObject({ object: 'invoice', status: 'draft', customer: null, customer_name: CUSTOMER.name, totals: { document_total: '1042.00' } });
    expect(page.json().data[0]).not.toHaveProperty('lines');
    expect(page.headers.link).toContain('rel="next"');
    const next = await send({ url: `/v1/invoices?limit=2&cursor=${encodeURIComponent(page.json().next_cursor)}`, headers: headers() });
    expect(next.json().data.map((row: { date: string }) => row.date)).toEqual(['2026-12-01', '2026-11-30']);
    expect((await send({ url: `/v1/invoices?limit=2&status=finalized&cursor=${encodeURIComponent(page.json().next_cursor)}`, headers: headers() })).json().code).toBe('invalid_cursor');
    const byCustomer = await send({ url: `/v1/invoices?customer=${customer.id}`, headers: headers() });
    expect(byCustomer.json().data.map((row: { id: string }) => row.id)).toEqual([saved.id]);
    const range = await send({ url: '/v1/invoices?date_from=2026-12-02&date_to=2026-12-03', headers: headers() });
    expect(range.json().data.map((row: { id: string }) => row.id)).toEqual([ids[1], ids[2]]);
    expect((await send({ url: '/v1/invoices?status=finalized', headers: headers() })).json().data).toEqual([]);
    expect((await send({ url: '/v1/invoices', headers: headers('live') })).json().data).toEqual([]);
  });

  it('reports derivation_stale when the profile changed since the last write, and derives again on the next', async () => {
    const { create, get, patch, send, headers } = await setup();
    const invoice = (await create(draft())).json();
    const profile = await send({ method: 'PATCH', url: '/v1/company/profile', headers: headers(), payload: { forfettario: { inps_recharge: { enabled: false } } } });
    expect(profile.statusCode, profile.body).toBe(200);
    expect((await get(invoice.id)).json().derivation_stale).toBe(true);
    const derived = (await patch(invoice.id, {})).json();
    expect(derived).toMatchObject({ derivation_stale: false, version: 2, social_security: [], totals: { document_total: '1002.00' } });
  });

  it('deletes drafts (members their own only) and releases the reference', async () => {
    const { create, send, headers, join, company, key } = await setup();
    await join(company, 'member-1', 'member');
    await join(company, 'member-2', 'member');
    await join(company, 'viewer-1', 'viewer');
    const own = (await create(draft({ client_reference_id: 'r-1' }), 'test', 'member-1')).json();
    problem(await send({ method: 'DELETE', url: `/v1/invoices/${own.id}`, headers: headers('test', 'member-2') }), 'permission_denied');
    // Refused before the read: an unknown ID answers like an existing one.
    for (const id of [own.id, 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCF']) {
      problem(await send({ method: 'DELETE', url: `/v1/invoices/${id}`, headers: headers('test', 'viewer-1') }), 'permission_denied');
      problem(await send({ method: 'DELETE', url: `/v1/invoices/${id}`, headers: headers('test', key({ account: company.account, company: company.id }, 'test', ['customers:read'])) }), 'permission_denied');
    }
    problem(await send({ method: 'DELETE', url: `/v1/invoices/${own.id}`, headers: headers('test', 'member-1', { 'if-match': 'W/"1"' }) }), 'precondition_failed');
    const deleted = await send({ method: 'DELETE', url: `/v1/invoices/${own.id}`, headers: headers('test', 'member-1', { 'if-match': '"1"' }) });
    expect(deleted.json()).toEqual({ object: 'invoice', id: own.id, livemode: false, deleted: true });
    expect((await create(draft({ client_reference_id: 'r-1' }))).statusCode).toBe(201);
    problem(await send({ method: 'DELETE', url: `/v1/invoices/${own.id}`, headers: headers() }), 'resource_not_found');
  });

  it('refuses bad list parameters and bodies that are not objects as client errors', async () => {
    const { send, headers } = await setup();
    for (const query of ['customer=foo', 'customer=cus_01JF9B6Z3V8Q4W2N7R5T0YXKC!', 'date_from=2026-12-05&date_to=2026-12-01']) {
      problem(await send({ url: `/v1/invoices?${query}`, headers: headers() }), 'invalid_request');
    }
    for (const url of ['/v1/invoices', '/v1/invoices/preview', '/v1/invoices/validate']) for (const payload of [[], 'x', 1]) {
      const response = await send({ method: 'POST', url, headers: { ...headers(), 'content-type': 'application/json' }, payload: JSON.stringify(payload) });
      expect(problem(response, 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '', code: 'invalid_type' })]);
    }
    // The shared /v1 body check (PR-28) runs before the raw-body routes too.
    for (const url of ['/v1/invoices', '/v1/invoices/preview', '/v1/invoices/validate']) {
      const surrogate = await send({ method: 'POST', url, headers: { ...headers(), 'content-type': 'application/json' }, payload: JSON.stringify(draft({ notes: ['x'] })).replace('"x"', '"\\ud800"') });
      expect(problem(surrogate, 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/notes/0', code: 'invalid_unicode' })]);
      const deep = await send({ method: 'POST', url, headers: { ...headers(), 'content-type': 'application/json' }, payload: `${'['.repeat(70)}${']'.repeat(70)}` });
      expect(problem(deep, 'validation_failed').errors).toEqual([expect.objectContaining({ code: 'nesting_too_deep' })]);
    }
  });

  it('lists at most 20 errors, in a problem and in a validation result', async () => {
    const { create, send, headers } = await setup();
    const lines = Array.from({ length: 30 }, () => ({ description: 'Riga', unit_price: '10.00', vat: { rate: '22.00' } }));
    const refused = problem(await create(draft({ lines })), 'validation_failed');
    expect(refused.errors).toHaveLength(20);
    expect(refused.errors[0]).toMatchObject({ pointer: '/lines/0/vat/rate', code: 'regime.rf19.vat_forbidden' });
    const result = (await send({ method: 'POST', url: '/v1/invoices/validate', headers: headers(), payload: draft({ lines }) })).json();
    expect(result).toMatchObject({ valid: false, errors_truncated: true });
    expect(result.errors).toHaveLength(20);
  });

  it('stores a 500-line draft of about 256 KB of input, its regime defaults grouped by rule', async () => {
    const { create, get, send, headers } = await setup();
    const description = `Consulenza ${'x'.repeat(420)}`;
    const lines = Array.from({ length: 500 }, (_, at) => ({ description: `${at} ${description}`, unit_price: '1.00' }));
    expect(JSON.stringify(draft({ lines })).length).toBeGreaterThan(220_000);
    const created = await create(draft({ lines }));
    expect(created.statusCode, created.body.slice(0, 500)).toBe(201);
    const invoice = (await get(created.json().id)).json();
    expect(invoice.lines).toHaveLength(501);
    expect(invoice.defaults_applied.filter((entry: { rule: string }) => entry.rule === 'regime.rf19.vat_not_applicable')).toHaveLength(500);
    // 500 analytic reimbursements without traceable_payment: one advisory per line, stored once with 500 places.
    const reimbursements = Array.from({ length: 500 }, (_, at) => ({ description: `${at} Rimborso ${'x'.repeat(400)}`, unit_price: '1.00', kind: 'expense_reimbursement_analytic' }));
    const many = await create(draft({ lines: reimbursements }));
    expect(many.statusCode, many.body.slice(0, 500)).toBe(201);
    const stored = (await get(many.json().id)).json();
    // The stored draft keeps the derivation's order, as preview shows it.
    const preview = (await send({ method: 'POST', url: '/v1/invoices/preview', headers: headers(), payload: draft({ lines: reimbursements.slice(0, 3) }) })).json();
    const small = (await get((await create(draft({ lines: reimbursements.slice(0, 3) }))).json().id)).json();
    const order = (entries: Array<{ rule?: string; code?: string; pointer: string }>) => entries.map(entry => `${entry.rule ?? entry.code}@${entry.pointer}`);
    expect(order(small.defaults_applied)).toEqual(order(preview.defaults_applied));
    expect(order(small.warnings)).toEqual(order(preview.warnings.filter((warning: { code: string }) => warning.code !== 'line.derived_stripped')));
    expect(stored.warnings.length).toBeGreaterThanOrEqual(500);
  });
});

describe('preview and validate: nothing stored', () => {
  it('accept an Invoice sent back, and refuse what create refuses (other types, unknown series)', async () => {
    const { create, send, headers } = await setup();
    const invoice = (await create(draft())).json();
    for (const url of ['/v1/invoices/preview', '/v1/invoices/validate']) {
      const back = await send({ method: 'POST', url, headers: headers(), payload: invoice });
      expect(back.statusCode, back.body.slice(0, 400)).toBe(200);
    }
    const back = await send({ method: 'POST', url: '/v1/invoices/preview', headers: headers(), payload: invoice });
    expect(back.json().lines.filter((line: { derived: boolean }) => line.derived)).toHaveLength(1);
    const note = draft({ type: 'credit_note', related_document: { number: '1', date: '2026-12-01' } });
    expect((await send({ method: 'POST', url: '/v1/invoices/preview', headers: headers(), payload: note })).json()).toMatchObject({ type: 'credit_note', document_type: 'TD04' });
    expect((await send({ method: 'POST', url: '/v1/invoices/validate', headers: headers(), payload: note })).json()).toMatchObject({ valid: true });
    expect((await send({ method: 'POST', url: '/v1/invoices/validate', headers: headers(), payload: draft({ series: 'ZZ' }) })).json()).toMatchObject({ valid: false, errors: [expect.objectContaining({ pointer: '/series', code: 'series_not_found' })] });
  });
  it('previews with target_total, solving the unit price for an exact total', async () => {
    const { send, headers } = await setup();
    const preview = await send({ method: 'POST', url: '/v1/invoices/preview', headers: headers(), payload: { ...draft(), target_total: '1042.00' } });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject({ object: 'invoice_preview', livemode: false, totals: { document_total: '1042.00' }, target_total: { target: '1042.00', unit_price: '1000.00' } });
    const unreachable = await send({ method: 'POST', url: '/v1/invoices/preview', headers: headers(), payload: { ...draft({ lines: [{ description: 'a', unit_price: '1.00' }, { description: 'b', unit_price: '1.00' }] }), target_total: '100.00' } });
    expect(problem(unreachable, 'validation_failed').errors[0]).toMatchObject({ code: 'target_total_single_line' });
    expect((await send({ url: '/v1/invoices', headers: headers() })).json().data).toEqual([]);
  });

  it('validates through the worker: the test file carries the test marker; an invalid draft is 200 with its errors', async () => {
    const { send, headers } = await setup();
    const valid = await send({ method: 'POST', url: '/v1/invoices/validate', headers: headers(), payload: draft() });
    expect(valid.statusCode, valid.body).toBe(200);
    expect(valid.json()).toMatchObject({ object: 'invoice_validation', valid: true, errors: [], xsd_version: '1.2.3', rule_set: 'sdi-1.8.4' });
    expect(valid.json().xml).toContain(TEST_MODE_CAUSALE);
    const live = await send({ method: 'POST', url: '/v1/invoices/validate', headers: headers('live'), payload: draft() });
    expect(live.json()).toMatchObject({ valid: true, livemode: true });
    expect(live.json()).not.toHaveProperty('xml');
    const invalid = await send({ method: 'POST', url: '/v1/invoices/validate', headers: headers(), payload: draft({ date: '2027-01-02' }) });
    expect(invalid.json()).toMatchObject({ valid: false, errors: [expect.objectContaining({ pointer: '/date', code: 'date.in_future' })] });
  });
});

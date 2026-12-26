import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { InjectOptions } from 'fastify';
import { MemoryKV, type Key } from '@openfatture/storage';
import { createPresetProfile, createSyntheticIdentifiers } from '@openfatture/domain';
import { sdiErrorCode } from '@openfatture/fatturapa/sdi-codes';
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { MemoryArtifacts } from '../src/artifacts.js';
import { lastLineFailures, ProviderWorker } from '../src/handlers/provider-worker.js';
import { bundleProviderWorker } from '../src/handlers/provider-worker-bundle.js';
import { memoryWorkerArtifacts } from '../src/provider-artifacts.js';
import { JobStore, keys, tenantScope, type Mode } from '../src/repo/index.js';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';
import { harness, NOW, pathF } from './support/companies.js';

// PR-35 acceptance (plan §8.2): send → job → provider worker with the sandbox → derived status. RC00000 delivered,
// NS 00423 rejected with SdI's description, MC00000 not delivered and issued, TF00000 transmission failed and a resend
// as attempt 2; the last-line invariant (SEC-03) fails closed; at-least-once runs change nothing twice (SEC-06).
const apps: Array<{ app: { close(): Promise<unknown> } }> = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(entry => entry.app.close())); });
const ids = createSyntheticIdentifiers(3535);
const ADDRESS = { street: 'Via degli Esempi', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' };
const customer = (recipient_code: string) => ({ type: 'it_business', name: 'Cliente Sintetico S.r.l.', vat_number: ids.partitaIva(), address: ADDRESS, delivery: { recipient_code } });
const problem = (response: { statusCode: number; body: string; json: () => any }, code: keyof typeof PROBLEM_CATALOG) => {
  expect({ status: response.statusCode, code: response.json().code }, response.body).toEqual({ status: PROBLEM_CATALOG[code].status, code });
  return response.json();
};

async function setup(options: { company?: object; worker?: FatturapaWorker; providerWorker?: typeof ProviderWorker; jobStore?: typeof JobStore; workerArtifacts?: typeof memoryWorkerArtifacts } = {}) {
  let clock = NOW.getTime();
  const now = () => new Date(clock);
  const kv = new MemoryKV({ clock: () => clock });
  const artifacts = new MemoryArtifacts();
  const dispatched: Key[] = [];
  const requeued: Array<{ key: Key; delaySeconds: number }> = [];
  const entry = harness(kv, { worker: options.worker ?? handle, artifacts, now, dispatchJob: key => { dispatched.push(key); } });
  apps.push(entry);
  const Worker = options.providerWorker ?? ProviderWorker;
  const worker = new Worker({ jobs: new (options.jobStore ?? JobStore)(kv, { clock: () => clock }), artifacts: (options.workerArtifacts ?? memoryWorkerArtifacts)(artifacts), now, requeue: async (key, delaySeconds) => { requeued.push({ key, delaySeconds }); }, log: () => {} });
  const company = await entry.create('owner', options.company ?? pathF());
  const headers = (mode: Mode = 'test', extra: Record<string, string> = {}) => entry.as('owner', { 'openfatture-company': company.id, 'openfatture-mode': mode, ...extra });
  let calls = 0;
  // Each call a millisecond later (event IDs sort by time) and from its own address (the per-IP limiter).
  const call = (request: InjectOptions) => { calls++; clock++; return entry.call({ remoteAddress: `10.9.${calls >> 8 & 255}.${calls & 255}`, ...request }); };
  const draft = async (recipient = 'RC00000', mode: Mode = 'test') => {
    const response = await call({ method: 'POST', url: '/v1/invoices', headers: headers(mode), payload: { customer: customer(recipient), lines: [{ description: 'Consulenza di dicembre', unit_price: '1000.00' }] } });
    expect(response.statusCode, response.body).toBe(201);
    return response.json().id as string;
  };
  const finalized = async (recipient = 'RC00000') => {
    const id = await draft(recipient);
    const response = await call({ method: 'POST', url: `/v1/invoices/${id}/finalize`, headers: headers() });
    expect(response.statusCode, response.body).toBe(200);
    return id;
  };
  const send = (id: string, payload: object = {}, mode: Mode = 'test', extra: Record<string, string> = {}) => call({ method: 'POST', url: `/v1/invoices/${id}/send`, headers: headers(mode, extra), payload });
  /** Runs every dispatched job (and those they requeue, once due) as the Outbox would. */
  const drain = async () => {
    const results: string[] = [];
    while (dispatched.length) { clock++; results.push(await worker.run(dispatched.shift()!)); }
    return results;
  };
  const get = async (id: string) => (await call({ method: 'GET', url: `/v1/invoices/${id}`, headers: headers() })).json();
  const transmissions = async (id: string) => (await call({ method: 'GET', url: `/v1/invoices/${id}/transmissions`, headers: headers() })).json();
  const scope = tenantScope({ account: company.account, company: company.id, mode: 'test' });
  const events = (invoice: string) => kv.snapshot().filter(item => item.sk.startsWith('EVT#') && JSON.stringify(item).includes(invoice)).sort((a, b) => (a.sk < b.sk ? -1 : 1)).map(item => String(item.type));
  const advance = (ms: number) => { clock += ms; };
  return { ...entry, kv, company, headers, call, draft, finalized, send, drain, get, transmissions, scope, events, advance, dispatched, requeued, worker, artifacts };
}

describe('POST /v1/invoices/{id}/send in test mode (sandbox)', () => {
  it('RC00000: queued, then delivered and issued, with one attempt and its RC receipt', async () => {
    const t = await setup();
    const id = await t.finalized('RC00000');
    const sent = await t.send(id);
    expect(sent.statusCode, sent.body).toBe(200);
    // The answer names the invoice and the new attempt, nothing of the invoice's content (invoices:send reads nothing).
    expect(sent.json()).toEqual({ object: 'invoice_send', invoice: id, livemode: false, status: 'submitting', transmission: { number: 1, state: 'queued' } });
    expect(sent.headers.etag).toBeUndefined();
    expect(await t.get(id)).toMatchObject({ status: 'submitting', fiscal_issuance: 'pending', sdi: { phase: 'queued', best_attempt: 1, attempts: 1, adapter: 'sandbox', sdi_id: null, operator_alarm: false } });
    expect(t.dispatched).toHaveLength(1);
    expect(await t.drain()).toEqual(['done']);
    const invoice = await t.get(id);
    expect(invoice).toMatchObject({ status: 'delivered', fiscal_issuance: 'issued', sdi: { phase: null, best_attempt: 1, errors: [], operator_alarm: false } });
    expect(invoice.sdi.sdi_id).toMatch(/^\d+$/);
    expect(invoice.sdi.file_name).toMatch(/^IT\w+_\w{5}\.xml$/);
    expect(invoice.sdi.delivered_at).toBeTruthy();
    const list = await t.transmissions(id);
    expect(list.data).toHaveLength(1);
    expect(list.data[0]).toMatchObject({ object: 'transmission', number: 1, state: 'delivered', adapter: 'sandbox', livemode: false, notifications: [{ type: 'RC' }], hash_mismatch: false });
    expect(t.events(id)).toEqual(['invoice.created', 'invoice.finalized', 'invoice.submitting', 'invoice.queued', 'invoice.submitted', 'sdi_notification.received', 'invoice.delivered']);
    // Issued: never sent again.
    problem(await t.send(id), 'invoice_already_issued');
    // The year's summary counts it (a sent invoice keeps its number).
    const summary = (await t.call({ method: 'GET', url: '/v1/invoices/summary?year=2026', headers: t.headers() })).json();
    expect(summary).toMatchObject({ count: 1, document_total: invoice.totals.document_total });
    expect(summary.by_status.find((entry: { status: string }) => entry.status === 'delivered')).toMatchObject({ count: 1 });
    // The list shows the outcome too.
    const listed = (await t.call({ method: 'GET', url: '/v1/invoices', headers: t.headers() })).json();
    expect(listed.data.find((item: { id: string }) => item.id === id)).toMatchObject({ status: 'delivered', fiscal_issuance: 'issued', sdi: { best_attempt: 1, phase: null } });
  });

  it('NS (test_scenario 00423): rejected with SdI\'s description, not issued, and a resend is attempt 2', async () => {
    const t = await setup();
    const id = await t.finalized('RC00000');
    expect((await t.send(id, { test_scenario: { outcome: 'NS', errors: ['00423'] } })).statusCode).toBe(200);
    await t.drain();
    const rejected = await t.get(id);
    expect(rejected).toMatchObject({ status: 'rejected', fiscal_issuance: 'not_issued', sdi: { best_attempt: 1, errors: [{ code: '00423', origin: 'test_scenario', description: sdiErrorCode('00423').description }] } });
    expect(rejected.sdi.errors[0].source_url).toMatch(/^https:/);
    const resent = await t.send(id);
    expect(resent.statusCode, resent.body).toBe(200);
    expect(resent.json()).toMatchObject({ status: 'submitting', transmission: { number: 2, state: 'queued' } });
    expect(await t.get(id)).toMatchObject({ status: 'submitting', sdi: { best_attempt: 2, attempts: 2, phase: 'queued' } });
    await t.drain();
    expect(await t.get(id)).toMatchObject({ status: 'delivered', fiscal_issuance: 'issued', sdi: { best_attempt: 2, attempts: 2 } });
    expect((await t.transmissions(id)).data.map((attempt: { number: number; state: string }) => [attempt.number, attempt.state])).toEqual([[1, 'rejected'], [2, 'delivered']]);
  });

  it('a rejected invoice reopens under its number and date, is corrected and sent again as attempt 2 (Circ. 13/E/2018 §1.6)', async () => {
    const t = await setup();
    const id = await t.finalized('RC00000');
    const finalized = await t.get(id);
    await t.send(id, { test_scenario: { outcome: 'NS', errors: ['00423'] } });
    await t.drain();
    const reopened = await t.call({ method: 'POST', url: `/v1/invoices/${id}/reopen`, headers: t.headers() });
    expect(reopened.statusCode, reopened.body).toBe(200);
    expect(reopened.json()).toMatchObject({ status: 'draft', number: finalized.number, date: finalized.date, fiscal_issuance: 'not_issued', sdi: { best_attempt: 1 } });
    // Its date stays (Circ. 13/E/2018 §1.6): a new date, or none, is refused.
    for (const date of ['2026-12-01', null]) {
      expect(problem(await t.call({ method: 'PATCH', url: `/v1/invoices/${id}`, headers: t.headers('test', { 'if-match': reopened.headers.etag as string }), payload: { date } }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/date', code: 'numbering.date_held' });
    }
    // Sent once: never voided.
    problem(await t.call({ method: 'POST', url: `/v1/invoices/${id}/void`, headers: t.headers() }), 'invoice_sent');
    const patched = await t.call({ method: 'PATCH', url: `/v1/invoices/${id}`, headers: t.headers('test', { 'if-match': reopened.headers.etag as string }), payload: { lines: [{ description: 'Consulenza di dicembre (corretta)', unit_price: '900.00' }] } });
    expect(patched.statusCode, patched.body).toBe(200);
    const sent = await t.send(id, { finalize: true });
    expect(sent.statusCode, sent.body).toBe(200);
    expect(sent.json()).toMatchObject({ status: 'submitting', transmission: { number: 2, state: 'queued' } });
    expect(await t.get(id)).toMatchObject({ number: finalized.number, date: finalized.date, sdi: { attempts: 2, best_attempt: 2 } });
    await t.drain();
    expect(await t.get(id)).toMatchObject({ status: 'delivered', number: finalized.number, sdi: { best_attempt: 2 } });
    // Delivered: no reopen.
    problem(await t.call({ method: 'POST', url: `/v1/invoices/${id}/reopen`, headers: t.headers() }), 'invoice_not_finalized');
  });

  it('MC00000: not delivered, yet issued (B2B: in the customer\'s reserved area)', async () => {
    const t = await setup();
    const id = await t.finalized('MC00000');
    await t.send(id);
    await t.drain();
    const invoice = await t.get(id);
    expect(invoice).toMatchObject({ status: 'not_delivered', fiscal_issuance: 'issued', sdi: { best_attempt: 1 } });
    expect(invoice.sdi.available_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(t.events(id).slice(-1)).toEqual(['invoice.not_delivered']);
    problem(await t.send(id), 'invoice_already_issued');
    // Test mode may rehearse a resubmission of an issued invoice with a test_scenario.
    const rehearsal = await t.send(id, { test_scenario: { outcome: 'RC' } });
    expect(rehearsal.statusCode, rehearsal.body).toBe(200);
    expect(rehearsal.json()).toMatchObject({ status: 'not_delivered', transmission: { number: 2, state: 'queued' } });
    expect(await t.get(id)).toMatchObject({ status: 'not_delivered', fiscal_issuance: 'issued', sdi: { best_attempt: 1, attempts: 2 } });
    await t.drain();
    // The simulated SdI holds the invoice already: 00404 (duplicate), and the invoice stays issued.
    expect((await t.transmissions(id)).data[1]).toMatchObject({ number: 2, state: 'rejected', errors: [{ code: '00404' }] });
    expect(await t.get(id)).toMatchObject({ status: 'not_delivered', fiscal_issuance: 'issued' });
    expect(t.events(id).slice(-3)).toEqual(['invoice.updated', 'sdi_notification.received', 'invoice.updated']);
  });

  it('TF00000: transmission failed (never reached SdI), and a resend creates attempt 2', async () => {
    const t = await setup();
    const id = await t.finalized('TF00000');
    await t.send(id);
    await t.drain();
    const failed = await t.get(id);
    expect(failed).toMatchObject({ status: 'transmission_failed', fiscal_issuance: 'not_issued', sdi: { best_attempt: 1, sdi_id: null } });
    expect(failed.sdi.issues[0].code).toBe('sandbox_transmission_failure');
    expect((await t.send(id, { test_scenario: { outcome: 'RC' } })).statusCode).toBe(200);
    await t.drain();
    expect(await t.get(id)).toMatchObject({ status: 'delivered', sdi: { best_attempt: 2, attempts: 2 } });
  });

  it('finalize: true sends a draft; a draft without it, a voided invoice and a bad body are refused', async () => {
    const t = await setup();
    const id = await t.draft();
    problem(await t.send(id), 'invoice_not_finalized');
    const sent = await t.send(id, { finalize: true });
    expect(sent.statusCode, sent.body).toBe(200);
    expect(sent.json()).toMatchObject({ status: 'submitting', transmission: { number: 1 } });
    expect(await t.get(id)).toMatchObject({ status: 'submitting', number: expect.any(String) });
    expect(problem(await t.send(id, { surprise: 1 }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/surprise' });
    expect(problem(await t.send(id, { test_scenario: { outcome: 'NS' } }), 'validation_failed').errors[0].pointer).toMatch(/^\/test_scenario/);
    const other = await t.finalized();
    expect(problem(await t.send(other, { expected_total: '1.00' }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/expected_total', code: 'total_mismatch' });
    // A wrong total refuses before finalize takes a number.
    const third = await t.draft();
    problem(await t.send(third, { finalize: true, expected_total: '1.00' }), 'validation_failed');
    expect(await t.get(third)).toMatchObject({ status: 'draft', number: null });
    // A malformed expected_total is refused with finalize's codes, before anything is read or numbered.
    for (const [value, code] of [['1.5', 'invalid_format'], ['', 'invalid_format'], [12, 'invalid_type'], [null, 'invalid_type']] as const) {
      expect(problem(await t.send(third, { finalize: true, expected_total: value }), 'validation_failed').errors, String(value)).toEqual([expect.objectContaining({ pointer: '/expected_total', code })]);
      expect(problem(await t.call({ method: 'POST', url: `/v1/invoices/${third}/finalize`, headers: t.headers(), payload: { expected_total: value } }), 'validation_failed').errors, String(value)).toEqual([expect.objectContaining({ pointer: '/expected_total', code })]);
    }
    expect(await t.get(third)).toMatchObject({ status: 'draft', number: null });
    // At most 20 items, each pointer escaped (RFC 6901).
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`x/${index}~`, 1]));
    const refused = problem(await t.send(other, many), 'validation_failed');
    expect(refused.errors).toHaveLength(20);
    expect(refused.errors[0].pointer).toBe('/x~10~0');
  });

  it('finalize: true with expected_total checks the total as finalize derives it today: a stale draft is refused before any number is read', async () => {
    const t = await setup();
    let counterReads = 0;
    const get = t.kv.get.bind(t.kv);
    t.kv.get = async key => { if (key.sk.startsWith('SERCTR#')) counterReads++; return get(key); };
    const id = await t.draft();
    expect((await t.get(id)).totals.document_total).toBe('1042.00');
    // The profile changes after the draft's last write: finalize derives 1002.00 (no INPS recharge).
    const profile = await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: t.headers(), payload: { forfettario: { inps_recharge: { enabled: false } } } });
    expect(profile.statusCode, profile.body).toBe(200);
    const refused = problem(await t.send(id, { finalize: true, expected_total: '1042.00' }), 'validation_failed');
    expect(refused.errors).toEqual([expect.objectContaining({ pointer: '/expected_total', code: 'total_mismatch' })]);
    expect(refused.errors[0].detail).toMatch(/Computed: 1002\.00 = lines 1000\.00 \+ recharge 0\.00 \+ stamp duty 2\.00 \+ VAT 0\.00\.$/);
    // Nothing numbered, nothing queued, no attempt: the counter was never read.
    expect(counterReads).toBe(0);
    expect(await t.get(id)).toMatchObject({ status: 'draft', number: null, sdi: null });
    expect(t.dispatched).toHaveLength(0);
    expect((await t.transmissions(id)).data).toHaveLength(0);
    const sent = await t.send(id, { finalize: true, expected_total: '1002.00' });
    expect(sent.statusCode, sent.body).toBe(200);
    expect(counterReads).toBeGreaterThan(0); // the spy sees the counter read of a finalize that numbers
    const numbered = await t.get(id);
    expect(numbered).toMatchObject({ status: 'submitting', number: expect.stringMatching(/^\d+$/), totals: { document_total: '1002.00' } });
    // No number was spent by the refusal: the next invoice takes the next one.
    expect(Number(await t.get(await t.finalized()).then(invoice => invoice.number))).toBe(Number(numbered.number) + 1);
  });

  it('the check holds on every attempt of the retry loop: a profile change and a number taken during attempt 1 refuse attempt 2 unnumbered (send and finalize)', async () => {
    const t = await setup();
    let recharge = true;
    const flip = async () => {
      recharge = !recharge;
      const r = await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: t.headers(), payload: { forfettario: { inps_recharge: { enabled: recharge } } } });
      expect(r.statusCode, r.body).toBe(200);
    };
    // After the first counter read: the profile changes and another draft takes the number, so attempt 1 loses its
    // number guard and attempt 2 derives the draft again, with the new total.
    let hook: (() => Promise<void>) | undefined;
    let counterReads = 0;
    const get = t.kv.get.bind(t.kv);
    t.kv.get = async key => {
      if (!key.sk.startsWith('SERCTR#')) return get(key);
      counterReads++;
      const value = await get(key);
      const run = hook; hook = undefined;
      if (run) await run();
      return value;
    };
    for (const route of ['send', 'finalize'] as const) {
      const [id, other] = [await t.draft(), await t.draft()];
      const expected = (await t.get(id)).totals.document_total;
      hook = async () => {
        await flip();
        const r = await t.call({ method: 'POST', url: `/v1/invoices/${other}/finalize`, headers: t.headers() });
        expect(r.statusCode, r.body).toBe(200);
      };
      const before = counterReads;
      const answer = route === 'send'
        ? await t.send(id, { finalize: true, expected_total: expected })
        : await t.call({ method: 'POST', url: `/v1/invoices/${id}/finalize`, headers: t.headers(), payload: { expected_total: expected } });
      expect(problem(answer, 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/expected_total', code: 'total_mismatch' })]);
      // Two reads: attempt 1's and the racing finalize's. Attempt 2 was refused in its derivation, before reading it.
      expect(counterReads - before, route).toBe(2);
      expect(await t.get(id), route).toMatchObject({ status: 'draft', number: null });
      await flip(); // back to the profile the drafts were written with
    }
    expect(t.dispatched).toHaveLength(0);
  });

  it('one open attempt at a time: a second send while submitting is 409, and nothing is queued twice', async () => {
    const t = await setup();
    const id = await t.finalized();
    const [first, second] = await Promise.all([t.send(id), t.send(id)]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);
    expect(t.dispatched).toHaveLength(1);
    problem(await t.send(id), 'transmission_in_progress');
    expect((await t.transmissions(id)).data).toHaveLength(1);
  });

  it('If-Match guards the send like every write', async () => {
    const t = await setup();
    const id = await t.finalized();
    problem(await t.send(id, {}, 'test', { 'if-match': '"stale"' }), 'precondition_failed');
  });

  it('live mode: refused before activation, and live sending is not available yet', async () => {
    const t = await setup();
    const id = await t.finalized();
    problem(await t.send(id, {}, 'live'), 'live_mode_not_activated');
    // Activated (as PR-34 will do): a live draft is refused before anything is written, finalize: true included.
    const live = tenantScope({ account: t.company.account, company: t.company.id, mode: 'live' });
    const unit = t.repository.unitOfWork(live, { type: 'system', name: 'test-activation' }, { administer: 'company' });
    unit.update(keys.company(live), { set: { live_status: 'active' } });
    await unit.commit({ event: { type: 'company.updated', object: { object: 'company', id: t.company.id } }, audit: { action: 'live.activate', target: t.company.id } });
    const liveDraft = await t.draft('RC00000', 'live');
    problem(await t.send(liveDraft, { finalize: true }, 'live'), 'live_transmission_unavailable');
    expect((await t.call({ method: 'GET', url: `/v1/invoices/${liveDraft}`, headers: t.headers('live') })).json()).toMatchObject({ status: 'draft', number: null });
    expect(t.dispatched).toHaveLength(0);
    problem(await t.call({ method: 'POST', url: `/v1/test_helpers/invoices/${id}/sdi_notifications`, headers: t.headers('live'), payload: { type: 'RC' } }), 'route_not_found');
  });

  it('tenant scope and permissions: another company\'s user sees 404; a key without invoices:send, 403; an agent key needs approval', async () => {
    const t = await setup();
    const id = await t.finalized();
    const stranger = await t.create('stranger', pathF());
    const history = `/v1/invoices/${id}/transmissions`;
    problem(await t.call({ method: 'GET', url: history, headers: t.as('stranger', { 'openfatture-company': stranger.id, 'openfatture-mode': 'test' }) }), 'resource_not_found');
    problem(await t.call({ method: 'GET', url: history, headers: t.headers('live') }), 'resource_not_found');
    const sendOnly = t.key({ account: t.company.account, company: t.company.id }, 'test', ['invoices:send']);
    problem(await t.call({ method: 'GET', url: history, headers: { ...t.as(sendOnly), 'openfatture-company': t.company.id } }), 'permission_denied');
    problem(await t.call({ method: 'POST', url: `/v1/invoices/${id}/send`, headers: t.as('stranger', { 'openfatture-company': stranger.id, 'openfatture-mode': 'test' }), payload: {} }), 'resource_not_found');
    const reader = t.key({ account: t.company.account, company: t.company.id }, 'test', ['invoices:read']);
    problem(await t.call({ method: 'POST', url: `/v1/invoices/${id}/send`, headers: { ...t.as(reader), 'openfatture-company': t.company.id }, payload: {} }), 'permission_denied');
    const agent = t.key({ account: t.company.account, company: t.company.id }, 'test', ['invoices:send', 'invoices:read'], true);
    problem(await t.call({ method: 'POST', url: `/v1/invoices/${id}/send`, headers: { ...t.as(agent), 'openfatture-company': t.company.id }, payload: {} }), 'approval_required');
    // finalize: true is a finalize too (§5.2): a send-only key may not number a draft.
    const draft = await t.draft();
    problem(await t.call({ method: 'POST', url: `/v1/invoices/${draft}/send`, headers: { ...t.as(sendOnly), 'openfatture-company': t.company.id }, payload: { finalize: true } }), 'permission_denied');
    // Test helpers do not exist in live, whoever asks.
    await t.join(t.company, 'viewer-1', 'viewer');
    problem(await t.call({ method: 'POST', url: `/v1/test_helpers/invoices/${id}/sdi_notifications`, headers: t.as('viewer-1', { 'openfatture-company': t.company.id, 'openfatture-mode': 'live' }), payload: { type: 'RC' } }), 'route_not_found');
    const sender = t.key({ account: t.company.account, company: t.company.id }, 'test', ['invoices:send']);
    const sent = await t.call({ method: 'POST', url: `/v1/invoices/${id}/send`, headers: { ...t.as(sender), 'openfatture-company': t.company.id }, payload: {} });
    expect(sent.statusCode, sent.body).toBe(200);
    // Least privilege: a send-only key learns the status and its attempt, never the invoice's content.
    expect(Object.keys(sent.json()).sort()).toEqual(['invoice', 'livemode', 'object', 'status', 'transmission']);
    expect(sent.body).not.toMatch(/Cliente Sintetico|customer|lines|totals|document_total/);
    problem(await t.call({ method: 'GET', url: `/v1/invoices/${id}`, headers: { ...t.as(sender), 'openfatture-company': t.company.id } }), 'permission_denied');
    // …nor through expected_total: a mismatch names no amount (an owner's names the breakdown).
    const other = await t.finalized();
    const mismatch = problem(await t.call({ method: 'POST', url: `/v1/invoices/${other}/send`, headers: { ...t.as(sender), 'openfatture-company': t.company.id }, payload: { expected_total: '0.00' } }), 'validation_failed');
    expect(mismatch.errors).toEqual([expect.objectContaining({ pointer: '/expected_total', code: 'total_mismatch', fatturapa_path: '/FatturaElettronica/FatturaElettronicaBody[1]/DatiGenerali/DatiGeneraliDocumento/ImportoTotaleDocumento' })]);
    expect(JSON.stringify(mismatch)).not.toMatch(/\d+\.\d{2}/);
    expect(problem(await t.send(other, { expected_total: '0.00' }), 'validation_failed').errors[0].detail).toMatch(/Computed: \d+\.\d{2} = lines \d+\.\d{2} \+ recharge/);
  });
});

describe('the provider worker', () => {
  it('runs a job once: a duplicate message, a concurrent run and a replay change nothing', async () => {
    const t = await setup();
    const id = await t.finalized();
    await t.send(id);
    const key = t.dispatched[0]!;
    const results = await Promise.all([t.worker.run(key), t.worker.run(key)]);
    expect(results.sort()).toEqual(['done', 'leased']);
    const events = t.events(id);
    expect(await t.worker.run(key)).toBe('done');
    expect(t.events(id)).toEqual(events);
    expect((await t.transmissions(id)).data).toHaveLength(1);
  });

  it('a job not due yet goes back to the Outbox with its delay; a delayed outcome waits on the sandbox clock', async () => {
    const t = await setup();
    const id = await t.finalized();
    await t.send(id, { test_scenario: { outcome: 'RC', delay: 'PT10M' } });
    expect(await t.drain()).toEqual(['waiting']);
    expect(await t.get(id)).toMatchObject({ status: 'submitted', fiscal_issuance: 'pending' });
    expect(t.requeued).toEqual([{ key: expect.anything(), delaySeconds: 600 }]);
    expect(await t.worker.run(t.requeued[0]!.key)).toBe('not_due');
    t.advance(600_000);
    expect(await t.worker.run(t.requeued[0]!.key)).toBe('done');
    expect(await t.get(id)).toMatchObject({ status: 'delivered' });
  });

  it('test helper: fires NS for an attempt awaiting SdI; refuses one with no open attempt', async () => {
    const t = await setup();
    const id = await t.finalized('SL00000');
    const helper = (payload: object) => t.call({ method: 'POST', url: `/v1/test_helpers/invoices/${id}/sdi_notifications`, headers: t.headers(), payload });
    problem(await helper({ type: 'RC' }), 'transmission_not_open');
    await t.send(id);
    await t.drain();
    expect(await t.get(id)).toMatchObject({ status: 'submitted' });
    expect(problem(await helper({ type: 'NS' }), 'validation_failed').errors[0].pointer).toBe('/errors');
    const fired = await helper({ type: 'NS', errors: ['00404'] });
    expect(fired.statusCode, fired.body).toBe(202);
    expect(fired.json()).toEqual({ object: 'sdi_notification_request', invoice: id, livemode: false, status: 'submitted', transmission: { number: 1, state: 'submitted' } });
    expect(await t.drain()).toEqual(['done']);
    expect(await t.get(id)).toMatchObject({ status: 'rejected', sdi: { errors: [{ code: '00404', origin: 'test_scenario' }] } });
    problem(await helper({ type: 'RC' }), 'transmission_not_open');
    // SdI keeps no rejected file: the resend is not a duplicate.
    await t.send(id, { test_scenario: { outcome: 'RC' } });
    await t.drain();
    expect(await t.get(id)).toMatchObject({ status: 'delivered', sdi: { best_attempt: 2 } });
  });

  it('last-line invariant (SEC-03): a profile that no longer matches the file fails closed, with an alarm, and nothing reaches the sandbox', async () => {
    const t = await setup();
    const id = await t.finalized();
    await t.send(id);
    // The issuer's P.IVA changes between finalize and the worker's run.
    const profileKey = keys.profile(t.scope);
    const item = await t.kv.get(profileKey);
    const profile = item!.profile as { identity: Record<string, unknown> };
    await t.kv.put({ ...item!, profile: { ...profile, identity: { ...profile.identity, vat_number: ids.partitaIva() } } } as never);
    await t.drain();
    const invoice = await t.get(id);
    expect(invoice).toMatchObject({ status: 'transmission_failed', sdi: { operator_alarm: true, issues: [{ code: 'last_line_invariant' }] } });
    expect(t.kv.snapshot().filter(entry => entry.sk.startsWith('SBX#'))).toHaveLength(0);
    // Fail closed: no resend and no reopen until an operator decides.
    problem(await t.send(id, { test_scenario: { outcome: 'RC' } }), 'transmission_awaiting_operator');
    problem(await t.call({ method: 'POST', url: `/v1/invoices/${id}/reopen`, headers: t.headers() }), 'invoice_not_finalized');
  });

  it('delivers an opted-in travel operation in the sandbox and preserves the explicit duty decision', async () => {
    const srl = createPresetProfile('srl');
    const t = await setup({ company: { profile: { ...srl, ordinario: { ...srl.ordinario, additional_tax_regimes: ['RF11'] } } } });
    const payload = {
      customer: customer('RC00000'), operation_regime: 'RF11', overrides: { stamp_duty: { applies: true, charge_customer: false } },
      lines: [{ description: 'Viaggio', unit_price: '100.00', vat: { rate: '0.00', nature: 'N3.6', legal_reference: 'Riferimento di prova' } }],
    };
    const draft = await t.call({ method: 'POST', url: '/v1/invoices', headers: t.headers(), payload });
    expect(draft.statusCode, draft.body).toBe(201);
    const id = draft.json().id;
    const queued = await t.send(id, { finalize: true, expected_total: '100.00' });
    expect(queued.statusCode, queued.body).toBe(200);
    await t.drain();
    expect(await t.get(id)).toMatchObject({ tax_regime: 'RF11', operation_regime: 'RF11', status: 'delivered',
      overrides: payload.overrides, stamp_duty: { applies: true, charged_to_customer: false }, totals: { document_total: '100.00' } });
  });

  it('lastLineFailures refuses what it cannot read exactly: another encoding, a processing instruction, another root', async () => {
    const t = await setup();
    const id = await t.finalized();
    await t.send(id);
    await t.drain();
    const attempt = (await t.transmissions(id)).data[0];
    const profile = (await t.kv.get(keys.profile(t.scope)))!.profile as never;
    const xml = '<?xml version="1.0" encoding="UTF-8"?><p:FatturaElettronica xmlns:p="x"><FatturaElettronicaHeader/></p:FatturaElettronica>';
    const check = async (text: string | Uint8Array) => {
      const bytes = typeof text === 'string' ? new TextEncoder().encode(text) : text;
      const sha256 = Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
      return lastLineFailures(bytes, { sha256, profile, invoice: { tax_regime: 'RF19', document_type: 'TD01', customer_tax_ids: {} }, number: '1', date: '2026-12-07', mode: 'test' });
    };
    expect(await check(Buffer.from(xml, 'utf16le'))).toEqual(['encoding']);
    expect(await check(xml.replace('<FatturaElettronicaHeader/>', '<?hide?><FatturaElettronicaHeader/>'))).toEqual(['processing_instruction']);
    expect(await check(xml.replace(/FatturaElettronica /, 'Altro ').replace('</p:FatturaElettronica>', '</p:Altro>'))).toEqual(['root']);
    expect(await check('<not xml')).toEqual(['unreadable']);
    expect(attempt.prepared.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a batch stops claiming when the invocation is about to end; those messages come back unclaimed', async () => {
    const t = await setup();
    const id = await t.finalized();
    await t.send(id);
    const body = JSON.stringify({ kind: 'job', pk: t.dispatched[0]!.pk, sk: t.dispatched[0]!.sk });
    expect(await t.worker.handle({ Records: [{ messageId: 'm1', body }] } as never, () => 10_000)).toEqual({ batchItemFailures: [{ itemIdentifier: 'm1' }] });
    expect(await t.get(id)).toMatchObject({ status: 'submitting', sdi: { phase: 'queued' } });
    expect(await t.worker.handle({ Records: [{ messageId: 'm1', body }] } as never, () => 50_000)).toEqual({ batchItemFailures: [] });
    expect(await t.get(id)).toMatchObject({ status: 'delivered' });
  });

  it('lastLineFailures names each check', async () => {
    const t = await setup();
    const id = await t.finalized();
    await t.send(id);
    await t.drain();
    const attempt = (await t.transmissions(id)).data[0];
    const bytes = [...t.artifacts.objects.keys()];
    expect(bytes.length).toBeGreaterThan(0);
    expect(attempt.prepared.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await lastLineFailures(new TextEncoder().encode('<x/>'), { sha256: '0'.repeat(64), profile: {} as never, invoice: { tax_regime: 'RF19', document_type: 'TD01', customer_tax_ids: {} }, number: '1', date: '2026-12-07', mode: 'test' })).toEqual(['sha256']);
  });
});

describe('the provider worker\'s Lambda bundle', () => {
  it('loads libxml2 and the embedded schemas, and runs a send to delivered as the source does', async () => {
    const outdir = mkdtempSync(path.join(os.tmpdir(), 'provider-worker-bundle-'));
    try {
      bundleProviderWorker(outdir);
      const bundle = await import(pathToFileURL(path.join(outdir, 'index.mjs')).href) as { handler: unknown; ProviderWorker: typeof ProviderWorker; JobStore: typeof JobStore; memoryWorkerArtifacts: typeof memoryWorkerArtifacts };
      // The Lambda entry builds its DynamoDB and SQS clients (no call yet) and skips a message that names no job.
      Object.assign(process.env, { TABLE_NAME: 'bundle-test', WORKSPACE_BUCKET: 'bundle-test', OUTBOX_QUEUE_URL: 'https://sqs.eu-south-1.amazonaws.com/111111111111/bundle-test', AWS_REGION: 'eu-south-1' });
      try {
        expect(await (bundle.handler as (event: unknown) => Promise<unknown>)({ Records: [{ messageId: 'm1', body: '{"kind":"event"}' }] })).toEqual({ batchItemFailures: [] });
      } finally {
        for (const name of ['TABLE_NAME', 'WORKSPACE_BUCKET', 'OUTBOX_QUEUE_URL']) delete process.env[name];
      }
      const t = await setup({ providerWorker: bundle.ProviderWorker, jobStore: bundle.JobStore, workerArtifacts: bundle.memoryWorkerArtifacts });
      const id = await t.finalized('RC00000');
      await t.send(id);
      expect(await t.drain()).toEqual(['done']);
      expect(await t.get(id)).toMatchObject({ status: 'delivered', fiscal_issuance: 'issued' });
    } finally {
      rmSync(outdir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('transmission follow-up queue', () => {
  const path = '/v1/transmission_exceptions';
  it('keeps acceptance separate from a delayed outcome, even after a teammate takes responsibility', async () => {
    const t = await setup();
    const id = await t.finalized('SL00000');
    await t.send(id);
    const cases = () => t.call({ method: 'GET', url: path + '?invoice=' + id, headers: t.headers() });
    expect((await cases()).json().data).toEqual([]);
    t.advance(30 * 60_000);
    const stalled = (await cases()).json().data[0];
    expect(stalled).toMatchObject({ state: 'open', invoice: id, attempt: 1, reason: 'submission_overdue', sdi_id: null });
    await t.drain();
    expect((await cases()).json().data).toEqual([]);
    expect((await t.get(id)).status).toBe('submitted');
    t.advance(5 * 86_400_000);
    const current = (await cases()).json().data[0];
    expect(current).toMatchObject({ id: stalled.id, attempt_state: 'submitted', state: 'open', reason: 'outcome_overdue', age_seconds: 432000 });
    expect(current.sdi_id).toBeTruthy();
    const detail = path + '/' + current.id;
    const take = (snapshot: typeof current, headers = t.headers()) => t.call({ method: 'POST', url: detail + '/acknowledge',
      headers, payload: { invoice_version: snapshot.invoice_version, attempt_version: snapshot.attempt_version } });
    expect((await take(stalled)).statusCode).toBe(409);
    const before = await t.get(id);
    const states = await Promise.all([take(current), take(current)]);
    for (const result of states) {
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json()).toMatchObject({ state: 'acknowledged', acknowledgment: { owner: { type: 'user', id: 'owner' } } });
    }
    expect(t.events(id).filter(name => name === 'transmission_exception.acknowledged')).toHaveLength(1);
    expect(await t.get(id)).toEqual(before);
    expect(t.dispatched).toEqual([]);
    const outcome = await t.call({ method: 'POST', url: '/v1/test_helpers/invoices/' + id + '/sdi_notifications', headers: t.headers(), payload: { type: 'RC' } });
    expect(outcome.statusCode, outcome.body).toBe(202);
    await t.drain();
    expect((await cases()).json().data).toEqual([]);
    expect((await t.call({ method: 'GET', url: detail, headers: t.headers() })).json()).toMatchObject({
      state: 'clear', invoice_status: 'delivered', reason: null, notifications: [{ type: 'RC' }],
      acknowledgment: { owner: { type: 'user', id: 'owner' } }, receipt_link_available: false,
    });
    expect((await take(current)).statusCode).toBe(409);
    expect(t.events(id).filter(name => name === 'invoice.delivered')).toHaveLength(1);
    expect((await t.transmissions(id)).data).toHaveLength(1);
  });

  it('starts a new review clock for a late rejection, even when both statuses have no phase', async () => {
    const t = await setup();
    const id = await t.finalized('SL00000');
    await t.send(id);
    await t.drain();
    t.advance(6 * 86_400_000);
    const get = async () => (await t.call({ method: 'GET', url: path, headers: t.headers() })).json().data[0];
    const before = await get();
    expect(before.age_seconds).toBe(6 * 86_400);
    const taken = await t.call({ method: 'POST', url: path + '/' + before.id + '/acknowledge', headers: t.headers(),
      payload: { invoice_version: before.invoice_version, attempt_version: before.attempt_version } });
    expect(taken.statusCode).toBe(200);
    const fired = await t.call({ method: 'POST', url: '/v1/test_helpers/invoices/' + id + '/sdi_notifications', headers: t.headers(),
      payload: { type: 'NS', errors: ['00423'] } });
    expect(fired.statusCode, fired.body).toBe(202);
    await t.drain();
    expect(await get()).toMatchObject({ id: before.id, state: 'open', reason: 'rejected', age_seconds: 0,
      acknowledgment: { reason: 'outcome_overdue' } });
  });

  it('separates rejected and refused sends, paginates by tenant, and enforces both independent permissions', async () => {
    const t = await setup();
    const id = await t.finalized();
    await t.send(id, { test_scenario: { outcome: 'NS', errors: ['00423'] } });
    const refused = await t.finalized('TF00000');
    await t.send(refused);
    await t.drain();
    const headers = t.headers();
    const get = (url: string, h = headers) => t.call({ method: 'GET', url, headers: h });
    const first = await get(path + '?limit=1');
    expect(first.headers.link).toContain('rel="next"');
    expect(first.json().data[0]).toMatchObject({ invoice: refused, reason: 'provider_refused' });
    const cursor = first.json().next_cursor;
    const second = await get(path + '?limit=1&cursor=' + cursor);
    const current = second.json().data[0];
    expect(current).toMatchObject({ invoice: id, reason: 'rejected', notifications: [{ type: 'NS' }] });
    expect((await get(path + '?reason=rejected&cursor=' + cursor)).statusCode).toBe(400);
    const detail = path + '/' + current.id;
    const key = (...scopes: string[]) => t.as(t.key({ account: t.company.account, company: t.company.id }, 'test', scopes));
    const ack = (h: typeof headers) => t.call({ method: 'POST', url: detail + '/acknowledge', headers: h,
      payload: { invoice_version: current.invoice_version, attempt_version: current.attempt_version } });
    const reader = key('invoices:read');
    expect((await get(detail, reader)).statusCode).toBe(200);
    expect((await get(detail, key('invoices:send'))).statusCode).toBe(403);
    expect((await ack(reader)).statusCode).toBe(403);
    expect((await ack(key('transmissions:write'))).statusCode).toBe(403);
    expect((await get(detail, t.headers('live'))).statusCode).toBe(404);
    const other = await t.create('other', { sandbox_only: true, preset: 'srl' });
    const outsider = t.as('other', { 'openfatture-company': other.id, 'openfatture-mode': 'test' });
    expect((await get(detail, outsider)).statusCode).toBe(404);
    expect((await get(path + '?cursor=' + cursor, outsider)).statusCode).toBe(400);
    expect((await ack(outsider)).statusCode).toBe(404);
    await t.join(t.company, 'reader', 'accountant');
    const accountant = t.as('reader', { 'openfatture-company': t.company.id, 'openfatture-mode': 'test' });
    expect((await get(detail, accountant)).statusCode).toBe(200);
    expect((await ack(accountant)).statusCode).toBe(403);
    const taken = await ack(key('invoices:read', 'transmissions:write'));
    expect(taken.statusCode, taken.body).toBe(200);
    expect(taken.json().acknowledgment.owner.type).toBe('api_key');
    expect((await ack(headers)).statusCode).toBe(409);
    expect((await t.get(id)).status).toBe('rejected');
  });
});

it('continues a queued sandbox invoice after the app is disconnected and attributes a single first dispatch', async () => {
  const t = await setup();
  const scopes = ['invoices:write', 'invoices:issue', 'invoices:send', 'usage:read'];
  const installed = await t.call({ method: 'POST', url: '/v1/app_installations', headers: t.headers(), payload: {
    name: 'Orders', publisher: 'Example Software', reference: 'orders-1', scopes, expires_at: null,
  } });
  expect(installed.statusCode, installed.body).toBe(201);
  const installation = installed.json().id;
  const auth = await t.call({ method: 'POST', url: '/v1/api_keys', headers: t.headers(), payload: {
    name: 'Sender', installation, scopes, mode: 'test', expires_at: null,
  } });
  expect(auth.statusCode).toBe(201);
  const token = auth.json().secret;
  const draft = await t.call({ method: 'POST', url: '/v1/invoices', headers: t.as(token), payload: {
    customer: customer('RC00000'), lines: [{ description: 'Consulenza', unit_price: '1000.00' }],
  } });
  expect(draft.statusCode, draft.body).toBe(201);
  const id = draft.json().id;
  expect((await t.kv.get(keys.entity(t.scope, 'INV', id)))?.created_by).toMatchObject({ type: 'api_key', installation, key: auth.json().key.id });
  const queue = () => t.call({ method: 'POST', url: '/v1/invoices/' + id + '/send', payload: { finalize: true },
    headers: t.as(token, { 'idempotency-key': 'order-0001' }) });
  expect((await queue()).statusCode).toBe(200);
  expect((await queue()).statusCode).toBe(200);
  expect(t.dispatched).toHaveLength(1);
  expect((await t.call({ method: 'DELETE', url: '/v1/app_installations/' + installation, headers: t.headers() })).statusCode).toBe(204);
  expect((await queue()).statusCode).toBe(401);
  t.advance(3600000);
  await t.drain();
  expect(await t.get(id)).toMatchObject({ status: 'delivered', sdi: { attempts: 1 } });
  expect((await t.send(id, { test_scenario: { outcome: 'NS', errors: ['00423'] } })).statusCode).toBe(200);
  await t.drain();
  const report = await t.call({ url: '/v1/usage?period=2026-12', headers: t.headers() });
  expect(report.json()).toMatchObject({ page_units: 0, data: [{ units: 0, chargeable: false, resource: id, installation, key: auth.json().key.id, kind: 'outbound_queued' }] });
  const monthly = await t.call({ url: '/v1/usage/summary?period=2026-12', headers: t.headers() });
  expect(monthly.json()).toMatchObject({ totals: { records: 1, units: 0, via_installation: 1, outbound_queued: 1 } });
});

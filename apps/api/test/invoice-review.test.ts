import { afterEach, describe, expect, it } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { EXAMPLE_INPUT } from '../src/v1/invoice-schemas.js';
import { harness, NOW } from './support/companies.js';

const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const root = '/v1/invoices';
const business = { ...EXAMPLE_INPUT, date: '2026-12-07', series: 'FV', client_reference_id: 'sales:42' };
const premium = { ...business, operation_regime: 'RF18', altri_dati_gestionali: [{ type: 'NB1' }], lines: [
  { description: 'Premio di prova', unit_price: '88.00', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Art. 10' } },
] };

async function setup(preset: 'srl' | 'forfettario_professional' = 'srl') {
  let clock = NOW;
  const jobs: unknown[] = [];
  const h = harness(undefined, { worker: handle, now: () => clock, dispatchJob: key => jobs.push(key) });
  apps.push(h.app);
  const p = createPresetProfile(preset);
  const company = await h.create('owner', { profile: preset === 'srl' ? { ...p, ordinario: { ...p.ordinario, additional_tax_regimes: ['RF18'] } } : p });
  const call = (method: 'POST' | 'PATCH' | 'GET', url: string, payload?: object, extra: Record<string, string> = {}) => h.call({
    method, url, headers: h.as('owner', { 'openfatture-company': company.id, 'openfatture-mode': 'test', ...extra }), ...(payload ? { payload } : {}),
  });
  const act = (id: string, action: string, payload: object) => call('POST', root + '/' + id + '/' + action, payload);
  const next = async () => (await call('GET', '/v1/numbering_series')).json().data[0].next_number;
  return { call, act, next, jobs, tomorrow: () => { clock = new Date(NOW.getTime() + 86400000); } };
}

describe('reviewing the entire derived document before numbering and transmission', () => {
  it.each(['srl', 'forfettario_professional'] as const)('preserves %s across preview, JSON storage, round-trip PATCH, finalize and send', async preset => {
    const t = await setup(preset);
    const preview = await t.call('POST', root + '/preview', EXAMPLE_INPUT);
    expect(preview.statusCode, preview.body).toBe(200);
    const expected_review_hash = preview.json().review_hash;
    expect(expected_review_hash).toMatch(/^[a-f0-9]{64}$/);
    const draft = (await t.call('POST', root, EXAMPLE_INPUT)).json();
    expect(draft.review_hash).toBe(expected_review_hash);
    const roundTrip = await t.call('PATCH', root + '/' + draft.id, { ...draft, review_hash: 'ignored' });
    expect(roundTrip.statusCode, roundTrip.body).toBe(200);
    expect(roundTrip.json().review_hash).toBe(expected_review_hash);
    const checks = { expected_number: '1', expected_date: draft.date, expected_total: draft.totals.document_total, expected_review_hash };
    const sealed = await t.act(draft.id, 'finalize', checks);
    expect(sealed.statusCode, sealed.body).toBe(200);
    expect(sealed.json().review_hash).toBe(expected_review_hash);
    expect(sealed.json().artifacts.canonical.sha256).not.toBe(expected_review_hash);
    for (const bad of [false, 'A'.repeat(64), '0123', '0'.repeat(64)]) {
      const wrong = await t.act(draft.id, 'send', { expected_review_hash: bad });
      expect(wrong.statusCode, wrong.body).toBe(422);
      expect(wrong.json().errors[0].pointer).toBe('/expected_review_hash');
    }
    expect(t.jobs).toHaveLength(0);
    expect((await t.act(draft.id, 'send', checks)).statusCode).toBe(200);
    expect(t.jobs).toHaveLength(1);
  });

  it('refuses different stamp treatment at the same gross amount without numbering or queueing', async () => {
    const t = await setup();
    const reviewed = (await t.call('POST', root + '/preview', premium)).json();
    const changed = await t.call('POST', root, { ...premium, altri_dati_gestionali: [] });
    expect(changed.statusCode, changed.body).toBe(201);
    const draft = changed.json();
    expect(reviewed.totals.document_total).toBe(draft.totals.document_total);
    expect(reviewed.stamp_duty.applies).toBe(false);
    expect(draft.stamp_duty.applies).toBe(true);
    expect(draft.review_hash).not.toBe(reviewed.review_hash);
    const sent = await t.act(draft.id, 'send', { finalize: true, expected_total: '88.00', expected_review_hash: reviewed.review_hash });
    expect(sent.statusCode, sent.body).toBe(422);
    expect(sent.json().errors[0].code).toBe('invoice.review_changed');
    expect(await t.next()).toBe('1');
    expect(t.jobs).toHaveLength(0);
    const correct = await t.call('PATCH', root + '/' + draft.id, { altri_dati_gestionali: premium.altri_dati_gestionali });
    expect(correct.json().review_hash).toBe(reviewed.review_hash);
    const ok = await t.act(draft.id, 'send', { finalize: true, expected_total: '88.00', expected_review_hash: reviewed.review_hash });
    expect(ok.statusCode, ok.body).toBe(200);
  });

  it('checks a changed saved customer even when neither the draft version nor the price changed', async () => {
    const t = await setup();
    const customer = (await t.call('POST', '/v1/customers', business.customer)).json();
    const draft = (await t.call('POST', root, { ...business, customer: customer.id })).json();
    expect((await t.call('PATCH', '/v1/customers/' + customer.id, { name: 'Altra denominazione S.r.l.' })).statusCode).toBe(200);
    const response = await t.call('POST', root + '/' + draft.id + '/finalize', { expected_total: draft.totals.document_total, expected_review_hash: draft.review_hash }, { 'if-match': '"1"' });
    expect(response.statusCode, response.body).toBe(422);
    expect(response.json().errors[0].code).toBe('invoice.review_changed');
    expect(await t.next()).toBe('1');
  });

  it('separates modes and stops a floating date from moving after review', async () => {
    const t = await setup();
    const draft = (await t.call('POST', root, EXAMPLE_INPUT)).json();
    const live = (await t.call('POST', root + '/preview', EXAMPLE_INPUT, { 'openfatture-mode': 'live' })).json();
    expect(live.review_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(live.review_hash).not.toBe(draft.review_hash);
    t.tomorrow();
    const refused = await t.act(draft.id, 'finalize', { expected_review_hash: draft.review_hash });
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json().errors[0].code).toBe('invoice.review_changed');
    expect(await t.next()).toBe('1');
  });
});

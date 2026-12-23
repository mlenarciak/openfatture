import { expect, it } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createPresetProfile } from '@openfatture/domain';
import { digestOf } from '../src/v1/commercial.js';
import { EXAMPLE_INPUT } from '../src/v1/invoice-schemas.js';
import { open, saleInput, sales } from './support/books.js';
import { NOW } from './support/companies.js';
import { acceptance, date, draft, offers, path } from './support/quotes.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
async function sale(kv?: KeyValueStore) {
  const t = await offers(kv);
  const body = await t.review({ ...saleInput, client_reference_id: 'sale-23' });
  const results = await Promise.all([t.post(path, body), t.post(path, body)]);
  expect(results.map(r => r.statusCode).sort(), results.map(r => r.body).join()).toEqual([200, 201]);
  const created = results.find(r => r.statusCode === 201)!;
  const quote = created.json();
  expect(quote).toEqual(results[0]!.json());
  const url = path + '/' + quote.id;
  expect(created.headers.location).toBe(url);
  const { status, decision, conversion, quote_sha256, ...terms } = quote;
  expect({ status, decision, conversion }).toEqual({ status: 'open', decision: null, conversion: null });
  expect(quote_sha256).toBe(digestOf(terms));
  expect(terms).toMatchObject({ company: t.company.id, livemode: false, customer_version: null, profile_version: 1,
    issuer: { tax_regime: 'RF01' }, offer: { review_hash: body.review_hash, totals: { document_total: '122.00' } } });
  expect(terms.issuer).not.toHaveProperty('contacts');
  expect(terms.issuer).not.toHaveProperty('bank_accounts');
  expect((await t.get(url)).json()).toEqual(quote);
  expect((await t.get(url)).headers['cache-control']).toBe('private, no-store');
  expect((await t.post(url + '/draft', draft(quote_sha256))).statusCode).toBe(409);
  const choose = acceptance(quote_sha256);
  const decisions = await Promise.all([t.post(url + '/decisions', choose), t.post(url + '/decisions', choose)]);
  expect(decisions.map(r => r.statusCode)).toEqual([200, 200]);
  const accepted = decisions[0]!.json();
  expect(accepted).toEqual(decisions[1]!.json());
  expect(accepted.status).toBe('accepted');
  const { decision_sha256, ...evidence } = accepted.decision;
  expect(decision_sha256).toBe(digestOf(evidence));
  expect((await t.get(sales)).json().data).toEqual([]);
  t.advance(1);
  const convert = { ...draft(decision_sha256), date: '2026-12-08' };
  const attempts = await Promise.all([t.post(url + '/draft', convert), t.post(url + '/draft', convert)]);
  expect(attempts.map(r => r.statusCode), attempts.map(r => r.body).join()).toEqual([200, 200]);
  const final = attempts[0]!.json();
  expect(final.status).toBe('converted');
  expect(final).toEqual(attempts[1]!.json());
  expect((await t.post(path, body)).json()).toEqual(final);
  expect((await t.post(url + '/decisions', choose)).json()).toEqual(final);
  const { invoice: id, draft_review_hash } = final.conversion;
  const link = { id: quote.id, quote_sha256, draft_review_hash };
  expect((await t.get(sales)).json().data).toMatchObject([{ id, status: 'draft', number: null, origin_quote: link }]);
  const initial = (await t.get(t.doc(id))).json();
  expect(initial).toMatchObject({ id, number: null, origin_quote: link, status: 'draft', review_hash: draft_review_hash, date: convert.date,
    client_reference_id: 'sale-23', totals: quote.offer.totals, lines: quote.offer.lines, customer_details: quote.offer.customer_details });
  expect((await t.get(open + '?side=receivable')).json().data).toEqual([]);
  expect(t.queue).toHaveLength(0);
  expect((await t.post(url + '/draft', { ...convert, date })).statusCode).toBe(409);
  const updated = await t.call({ method: 'PATCH', url: t.doc(id), headers: t.as(), payload: { notes: ['Changed'], origin_quote: null } });
  expect(updated.statusCode, updated.body).toBe(200);
  expect(updated.json().review_hash).not.toBe(draft_review_hash);
  expect(updated.json().origin_quote).toEqual(link);
  expect((await t.get(url)).json()).toEqual(final);
  const removed = await t.call({ method: 'DELETE', url: t.doc(id), headers: t.as() });
  expect(removed.statusCode).toBe(200);
  expect((await t.post(url + '/draft', convert)).json()).toEqual(final);
  expect((await t.get(t.doc(id))).statusCode).toBe(404);
  expect((await t.get(sales)).json().data).toEqual([]);
}
it('recovers all three concurrent writes without numbering, dispatch or double conversion after deletion', () => sale());
it.runIf(endpoint)('fences the same quote and invoice reference in DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await sale(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('prevents a changed offer or backdated decision and refuses late, conflicting and fabricated evidence', async () => {
  const t = await offers();
  const { body, url, choice } = await t.save(saleInput, 'OFFER-1', date);
  for (const change of [{ valid_until: '2026-12-30' }, { review_hash: 'b'.repeat(64) }, { reference: 'NEW', valid_until: '2026-12-06' },
    { reference: 'NEW', offer: { ...saleInput, lines: [{ ...saleInput.lines[0], unit_price: '111.00' }] } }]) {
    const changed = await t.post(path, { ...body, ...change });
    expect(changed.json().code).toBe('quote_conflict');
  }
  expect((await t.post(path, { ...body, reference: 'bad email@example.invalid' })).statusCode).toBe(422);
  expect((await t.post(path, { ...body, offer: { ...body.offer, origin_quote: { id: 'foreign' } } })).statusCode).toBe(422);
  for (const value of [{ evidence_checked: false }, { evidence_sha256: 'abc' }, { recipient: 'bad' }, { occurred_on: '2026-11-31' }]) {
    expect((await t.post(url + '/decisions', { ...choice, ...value })).statusCode).toBe(422);
  }
  for (const change of [{ quote_sha256: 'd'.repeat(64) }, { occurred_on: '2026-12-06' }, { occurred_on: '2026-12-08' }, { evidence_sha256: choice.quote_sha256 }]) {
    expect((await t.post(url + '/decisions', { ...choice, ...change })).statusCode).toBe(409);
  }
  t.advance(1);
  expect((await t.post(url + '/decisions', choice)).statusCode).toBe(409);
  expect((await t.get(url)).json()).toMatchObject({ status: 'expired', decision: null, conversion: null });
  expect((await t.post(path, body)).json().status).toBe('expired');
  expect((await t.post(path, { ...body, reference: 'NEW' })).statusCode).toBe(409);
  expect((await t.get(path + '?status=expired')).json().data).toHaveLength(1);
  expect((await t.get(sales)).json().data).toEqual([]);
});

it('serializes competing decisions and permanently excludes declined and withdrawn offers', async () => {
  const t = await offers();
  for (const action of ['decline', 'withdraw']) {
    const { url, choice } = await t.save(saleInput, action);
    const decisions = await Promise.all(['email', 'portal'].map(channel => t.post(url + '/decisions', { ...choice, action, channel })));
    expect(decisions.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const decided = (await t.get(url)).json();
    expect(decided.status).toBe(action === 'decline' ? 'declined' : 'withdrawn');
    expect((await t.post(url + '/decisions', choice)).statusCode).toBe(409);
    expect((await t.post(url + '/draft', draft(decided.decision.decision_sha256))).statusCode).toBe(409);
  }
  const empty = await t.get(path + '?status=accepted&limit=1');
  expect(empty.json()).toMatchObject({ data: [], has_more: true });
  expect(empty.headers.link).toContain('rel="next"');
  const cursor = encodeURIComponent(empty.json().next_cursor);
  expect((await t.get(path + '?status=accepted&limit=1&cursor=' + cursor)).json().has_more).toBe(false);
  expect((await t.get(path + '?status=declined&limit=1&cursor=' + cursor)).statusCode).toBe(400);
  expect((await t.get(sales)).json().data).toEqual([]);
});

it('separates preparation, attestation and conversion and isolates firms and modes', async () => {
  const t = await offers();
  const view = t.keyFor('quotes:read');
  const writer = t.keyFor('quotes:write', 'invoices:read');
  const signer = t.keyFor('quotes:decide');
  const convert = t.keyFor('quotes:write', 'invoices:write');
  const body = await t.review();
  const legacy = t.as(t.key({ company: t.company.id, account: t.company.account }, 'test'));
  const agent = t.as(t.key({ company: t.company.id, account: t.company.account }, 'test', ['quotes:read'], true));
  for (const key of [legacy, agent, t.keyFor('invoices:write'), t.keyFor('quotes:write')]) {
    expect((await t.post(path, body, key)).statusCode).toBe(403);
  }
  const result = await t.post(path, body, writer);
  expect(result.statusCode, result.body).toBe(201);
  const quote = result.json();
  expect(quote.actor.type).toBe('api_key');
  const url = path + '/' + quote.id;
  const other = await t.create('owner');
  for (const headers of [t.as('owner', 'test', other.id), t.as('unauthorized'), t.as('owner', 'live')]) {
    expect((await t.get(url, headers)).statusCode).toBe(404);
    expect((await t.post(url + '/decisions', acceptance(quote.quote_sha256), headers)).statusCode).toBe(404);
  }
  await t.join(t.company, 'operator', 'member');
  for (const key of [legacy, agent, t.keyFor('invoices:read')]) expect((await t.get(path, key)).statusCode).toBe(403);
  for (const key of [view, signer, writer, t.as('operator')]) expect((await t.get(url, key)).json()).toEqual(quote);
  for (const key of [view, writer, convert, t.as('operator')]) {
    expect((await t.post(url + '/decisions', acceptance(quote.quote_sha256), key)).statusCode).toBe(403);
  }
  const decided = await t.post(url + '/decisions', acceptance(quote.quote_sha256), signer);
  expect(decided.statusCode, decided.body).toBe(200);
  expect((await t.post(url + '/decisions', acceptance(quote.quote_sha256))).statusCode).toBe(409);
  const data = draft(decided.json().decision.decision_sha256);
  for (const key of [view, writer, signer, t.keyFor('invoices:write')]) expect((await t.post(url + '/draft', data, key)).statusCode).toBe(403);
  for (const patch of [{ decision_sha256: 'c'.repeat(64) }, { expected_total: '122.01' }, { date: '2026-12-08' }, { date: '2026-12-06' }]) {
    expect((await t.post(url + '/draft', { ...data, ...patch }, convert)).statusCode).toBe(409);
  }
  expect((await t.post(url + '/draft', { ...data, finalize: true }, convert)).statusCode).toBe(422);
  const final = await t.post(url + '/draft', data, convert);
  expect(final.statusCode).toBe(200);
  expect((await t.get(url, view)).json().conversion).toEqual(final.json().conversion);
  expect((await t.get(t.doc(final.json().conversion.invoice), view)).statusCode).toBe(403);
  expect((await t.post(url + '/draft', data, t.as())).statusCode).toBe(409);
  expect(t.queue).toHaveLength(0);
});

it('requires access to named customers, prevents stale buyer and issuer use and preserves the original terms', async () => {
  const t = await offers();
  const customer = (await t.post('/v1/customers', saleInput.customer)).json().id;
  expect(customer).toMatch(/^cus_/);
  const offer = { ...saleInput, customer };
  const key = t.keyFor('quotes:write', 'invoices:write');
  expect((await t.post(path, await t.review(offer), key)).statusCode).toBe(403);
  const { url, request, accepted } = await t.accept(offer);
  expect(accepted.customer_version).toBe(1);
  expect((await t.post(url + '/draft', request, key)).statusCode).toBe(403);
  const edit = await t.call({ method: 'PATCH', url: '/v1/customers/' + customer, headers: t.as(), payload: { email: 'changed@example.invalid' } });
  expect(edit.statusCode).toBe(200);
  expect((await t.post(url + '/draft', request)).statusCode).toBe(409);
  expect((await t.get(url)).json()).toEqual(accepted);
  const other = await t.accept(saleInput, 'NEW');
  const profile = await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: { ...t.as(), 'if-match': '"1"' },
    payload: { contacts: { email: 'updated@example.invalid' } } });
  expect(profile.statusCode).toBe(200);
  expect((await t.post(other.url + '/draft', other.request)).statusCode).toBe(409);
  expect((await t.get(sales)).json().data).toEqual([]);
});

it('keeps reference collisions atomic and does not honor a caller-supplied invoice origin', async () => {
  const t = await offers();
  const offer = { ...saleInput, client_reference_id: 'claimed' };
  const { url, request, accepted } = await t.accept(offer);
  const id = await t.draft({ ...offer, origin_quote: { id: accepted.id } });
  expect((await t.get(t.doc(id))).json()).not.toHaveProperty('origin_quote');
  const blocked = await t.post(url + '/draft', request);
  expect(blocked.statusCode).toBe(409);
  expect(blocked.json().code).toBe('duplicate_client_reference');
  expect((await t.get(url)).json()).toEqual(accepted);
  expect((await t.get(sales)).json().data).toHaveLength(1);
});

it('preserves the first offer and link through a later RF19 draft, normal numbering and simulated dispatch', async () => {
  const t = await offers();
  const company = await t.create('owner', { profile: createPresetProfile('forfettario_professional') });
  const headers = t.as('owner', 'test', company.id);
  const input = await t.review(EXAMPLE_INPUT, 'PRO-17', date, headers);
  const created = await t.post(path, input, headers);
  expect(created.statusCode, created.body).toBe(201);
  const initial = created.json();
  const url = path + '/' + initial.id;
  const response = await t.post(url + '/decisions', acceptance(initial.quote_sha256), headers);
  expect(response.statusCode).toBe(200);
  t.advance(2);
  const request = { ...draft(response.json().decision.decision_sha256, initial.offer.totals.document_total), date: '2026-12-09' };
  const result = await t.post(url + '/draft', request, headers);
  expect(result.statusCode, result.body).toBe(200);
  const { draft_review_hash, invoice } = result.json().conversion;
  const saved = (await t.get(t.doc(invoice), headers)).json();
  expect(saved.review_hash).toBe(draft_review_hash);
  expect(saved.totals).toEqual(initial.offer.totals);
  expect(t.queue).toHaveLength(0);
  const sent = await t.post(t.doc(invoice) + '/send', { finalize: true, expected_review_hash: draft_review_hash }, headers);
  expect(sent.statusCode, sent.body).toBe(200);
  await t.drain();
  expect((await t.get(t.doc(invoice), headers)).json()).toMatchObject({ status: 'delivered', origin_quote: saved.origin_quote });
  expect((await t.post(url + '/draft', request, headers)).json()).toEqual(result.json());
});

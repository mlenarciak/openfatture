import { expect, it } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { digestOf } from '../src/v1/commercial.js';
import { sales } from './support/books.js';
import { NOW } from './support/companies.js';
import { approve, date, deliveries, discard, guard, path, product, shipped, url, type Note } from './support/delivery-notes.js';

async function race(kv?: KeyValueStore) {
  const t = await deliveries(kv);
  const input = t.proposal('RUN-1');
  const results = await Promise.all([t.post(path, input), t.post(path, input)]);
  expect(results.map(r => r.statusCode).sort(), results.map(r => r.body).join()).toEqual([200, 201]);
  const first: Note = results[0]!.json();
  const admitted = results.find(r => r.statusCode === 201)!;
  expect(admitted.headers.location).toBe(url(first));
  expect(admitted.headers['cache-control']).toContain('no-store');
  expect(first).toEqual(results[1]!.json());
  const { state_sha256, next_number, ...snapshot } = first;
  expect(state_sha256).toBe(digestOf(snapshot));
  expect(first).toMatchObject({ status: 'draft', company: t.company.id, livemode: false, number: null,
    buyer: { name: 'Cliente Sintetico S.r.l.' }, quantities: [{ quantity: '10.00', committed: '0.00', remaining: '10.00', line: 1 }] });
  expect(next_number).toBe('OF-DDT-2026-000001');
  const second = await t.register('RUN-2');
  const issued = await Promise.all([first, second].map(row => t.post(url(row) + '/issue', approve(row))));
  expect(issued.map(r => r.statusCode).sort(), issued.map(r => r.body).join()).toEqual([200, 409]);
  const winner = issued[0]!.statusCode === 200 ? first : second;
  const other = first.id === winner.id ? second : first;
  const current = await t.current(other);
  expect(current.next_number).toBe('OF-DDT-2026-000002');
  const note = await t.number(winner); // simulate loss of the first reply
  expect(note).toMatchObject({ status: 'issued', number: next_number, version: 2, next_number: null });
  const decided = await Promise.all([t.dispatch(note), t.dispatch(note)]);
  expect(decided[0]).toEqual(decided[1]);
  expect(decided[0]).toMatchObject({ version: 3, status: 'dispatched', dispatch: { evidence_sha256: 'a'.repeat(64) } });
  expect(await t.number(winner)).toEqual(decided[0]);
  const unused = await t.number(current);
  const cancel = { ...shipped(unused), action: 'cancel_unused' };
  const stopped = await t.noteAction(url(unused) + '/dispatch', cancel);
  expect(stopped).toMatchObject({ status: 'cancelled', number: unused.number, cancellation: { evidence_sha256: cancel.evidence_sha256 } });
  expect((await t.post(url(unused) + '/dispatch', shipped(unused))).statusCode).toBe(409);
  expect((await t.post(url(note) + '/dispatch', { ...shipped(note), action: 'cancel_unused' })).statusCode).toBe(409);
  expect((await t.register('RUN-3')).next_number).toBe('OF-DDT-2026-000003');
  expect((await t.get(path + '?available=true')).json().data).toMatchObject([{ id: winner.id, available: true }]);
  expect((await t.get(sales)).json().data).toEqual([]);
  expect(t.queue).toHaveLength(0);
}
it('serializes the annual DDT sequence and dispatches once without creating invoices', () => race());
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(endpoint)('fences annual numbers, same-request replays and incompatible outcomes in DynamoDB', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await race(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('revises the entire unissued snapshot and keeps a cancelled draft reference permanently', async () => {
  const t = await deliveries();
  const note = await t.register('RUN-4');
  const change = { ...guard(note), details: { ...t.details, lines: [product('Libro', '2', '12.30', '4.00')] } };
  const request = url(note) + '/revisions';
  const latest = await t.noteAction(request, change);
  expect(latest).toMatchObject({ id: note.id, version: 2, quantities: [{ line: 1, remaining: '2.00' }] });
  expect(latest.terms_sha256).not.toBe(note.terms_sha256);
  expect((await t.post(request, { ...change, details: t.details })).statusCode).toBe(409);
  expect((await t.post(url(note) + '/issue', approve(note))).statusCode).toBe(409);
  const stopped = await t.noteAction(url(note) + '/cancel', discard(latest));
  expect(stopped).toMatchObject({ status: 'cancelled', number: null, cancellation: { evidence_sha256: null } });
  expect((await t.post(url(note) + '/cancel', discard(note))).statusCode).toBe(409);
  expect(await t.noteAction(path, t.proposal('RUN-4'))).toEqual(stopped);
  expect(await t.noteAction(request, change)).toEqual(stopped);
  expect((await t.post(path, { ...t.proposal('RUN-4'), details: change.details })).statusCode).toBe(409);
  expect((await t.post(request, { ...change, ...guard(stopped) })).statusCode).toBe(409);
  expect((await t.post(url(note) + '/dispatch', shipped(stopped))).statusCode).toBe(409);
});

it('separates issuer, staff, accountant and API grants, and isolates firms and modes', async () => {
  const t = await deliveries();
  const view = t.keyFor('delivery_notes:read');
  const writer = t.keyFor('delivery_notes:write', 'customers:read');
  const issuer = t.keyFor('delivery_notes:issue', 'customers:read');
  const worker = t.keyFor('delivery_notes:issue');
  const legacy = t.as(t.key({ company: t.company.id, account: t.company.account }, 'test'));
  const agent = t.as(t.key({ company: t.company.id, account: t.company.account }, 'test', ['delivery_notes:issue'], true));
  await t.join(t.company, 'operator', 'member');
  await t.join(t.company, 'accountant', 'accountant');
  const data = t.proposal('SEC-1');
  for (const no of [legacy, agent, t.as('operator'), t.keyFor('invoices:issue', 'customers:read')]) {
    expect((await t.get(path, no)).statusCode).toBe(403);
  }
  for (const no of [view, issuer, t.keyFor('delivery_notes:write'), t.as('accountant')]) {
    expect((await t.post(path, data, no)).statusCode).toBe(403);
  }
  const created = await t.post(path, data, writer);
  expect(created.statusCode, created.body).toBe(201);
  const draft: Note = created.json();
  expect(draft.created.actor.type).toBe('api_key');
  const root = url(draft);
  for (const who of [view, issuer, worker, t.as('accountant')]) expect((await t.get(root, who)).json()).toEqual(draft);
  for (const who of [view, worker, writer, t.as('accountant')]) expect((await t.post(root + '/issue', approve(draft), who)).statusCode).toBe(403);
  const other = await t.create('owner');
  for (const wrong of [t.as('owner', 'test', other.id), t.as('owner', 'live'), t.as('different')]) {
    expect((await t.get(root, wrong)).statusCode).toBe(404);
    expect((await t.post(root + '/issue', approve(draft), wrong)).statusCode).toBe(404);
  }
  const issued = await t.post(root + '/issue', approve(draft), issuer);
  expect(issued.statusCode, issued.body).toBe(200);
  expect((await t.post(root + '/dispatch', shipped(issued.json()), writer)).statusCode).toBe(403);
  expect((await t.post(root + '/dispatch', shipped(issued.json()), worker)).statusCode).toBe(200);
  expect((await t.get(sales, issuer)).statusCode).toBe(403);
  expect((await t.get('/v1/customers', worker)).statusCode).toBe(403);
  expect((await t.post(root + '/dispatch', shipped(issued.json()), issuer)).statusCode).toBe(409);
});

it('stops issued changes, late issues, altered buyers, invalid carrier, zero lines, live overrides and unsupported movements', async () => {
  const t = await deliveries();
  const shipping = t.details.shipping;
  const carrier = { name: 'Trasporti prova', vat_number: createSyntheticIdentifiers(595).partitaIva(), address: shipping.destination };
  const problem = async (delta: object) => t.post(path, t.proposal('BAD', delta));
  for (const changes of [{ transport_by: 'carrier' }, { carrier }, { starts_at: '2026-12-07T08:30:00+01:00' },
    { starts_at: '2026-12-07T23:30:00Z' }]) expect((await problem({ shipping: { ...shipping, ...changes } })).statusCode).toBe(422);
  expect((await problem({ date: '2026-12-06' })).statusCode).toBe(422);
  for (const changes of [{ number: 'A/55' }, { issue: true }, { status: 'issued' }, { shipping: { ...shipping, cause: 'return' } },
    { lines: [product('P', '0')] }, { lines: [product('P', '1', '-1.5')] }, { lines: [product('P', '2', '1', '0.00')] },
    { lines: Array(51).fill(product()) }]) expect((await problem(changes)).statusCode).toBe(422);
  const row = await t.register('MOVE-2', { shipping: { ...shipping, carrier, transport_by: 'carrier' } });
  expect((await t.post(url(row) + '/issue', { ...approve(row), before_departure: false })).statusCode).toBe(422);
  expect((await t.post(url(row) + '/issue', { ...approve(row), expected_number: 'OF-DDT-2026-000009' })).statusCode).toBe(409);
  expect((await t.post(url(row) + '/dispatch', shipped(row))).statusCode).toBe(409);
  const revised = await t.call({ method: 'PATCH', url: '/v1/customers/' + t.buyer, headers: { ...t.as(), 'if-match': '"1"' }, payload: { name: 'Nuovo nome' } });
  expect(revised.statusCode, revised.body).toBe(200);
  expect((await t.post(url(row) + '/issue', approve(row))).statusCode).toBe(409);
  const reviewed = await t.noteAction(url(row) + '/revisions', { ...guard(row), details: row.details });
  expect(reviewed.buyer.name).toBe('Nuovo nome');
  const numbered = await t.number(reviewed);
  expect((await t.post(url(row) + '/revisions', { ...guard(numbered), details: t.details })).statusCode).toBe(409);
  expect((await t.post(url(row) + '/cancel', discard(numbered))).statusCode).toBe(409);
  expect((await t.post(url(row) + '/dispatch', { ...shipped(numbered), evidence_sha256: '' })).statusCode).toBe(422);
  const tomorrow = await t.register('MOVE-3', { date: '2026-12-08' });
  expect((await t.post(url(tomorrow) + '/issue', approve(tomorrow))).statusCode).toBe(409);
  const missed = await t.register('MOVE-4');
  t.advance(1);
  expect((await t.post(url(missed) + '/issue', approve(missed))).statusCode).toBe(409);
  expect((await t.number(tomorrow)).number).toBe('OF-DDT-2026-000002');
  expect((await t.dispatch(numbered)).details.date).toBe(date);
  t.advance(24);
  expect((await t.ready('NEXT-YEAR', { date: '2027-01-01' })).number).toBe('OF-DDT-2027-000001');
});

it('guards the planned departure time and pages across the selected company and month', async () => {
  const t = await deliveries();
  const one = await t.number(await t.register('TRK-1', { shipping: { ...t.details.shipping, starts_at: '2026-12-07T13:30:00+01:00' } }));
  expect((await t.post(url(one) + '/dispatch', shipped(one))).statusCode).toBe(409);
  await t.register('TRK-2');
  await t.register('TRK-3');
  t.advance(1);
  await t.dispatch(one);
  const query = path + '?month=2026-12&customer=' + t.buyer + '&limit=1';
  const page = await t.get(query);
  expect(page.json().has_more).toBe(true);
  expect(page.headers.link).toContain('rel="next"');
  const token = '&cursor=' + encodeURIComponent(page.json().next_cursor);
  expect((await t.get(query + token)).statusCode).toBe(200);
  expect((await t.get(query + token + '&status=draft')).statusCode).toBe(400);
  expect((await t.get(path + '?number=' + one.number)).json().data).toMatchObject([{ id: one.id, available: true }]);
  expect((await t.get(path + '?reference=TRK-2')).json().data).toMatchObject([{ reference: 'TRK-2', status: 'draft' }]);
  expect((await t.get(path + '?month=2027-01')).json().data).toEqual([]);
  expect((await t.get(path + '?available=false')).json().data).toHaveLength(2);
});

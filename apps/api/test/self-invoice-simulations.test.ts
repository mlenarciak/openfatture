import { expect, it } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { TEST_MODE_CAUSALE } from '@openfatture/fatturapa/test-mode';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { keys } from '../src/repo/index.js';
import { digestOf } from '../src/v1/commercial.js';
import { sha256 } from '../src/v1/invoice-files.js';
import { NOW } from './support/companies.js';
import { drafts, foreignTeam, purchase, seller } from './support/foreign-purchases.js';
import { scenario, trials, xml } from './support/self-invoice.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
const goods = { kind: 'intra_eu_goods', supplier: seller('DE'),
  original: { ...purchase.original, number: 'G-098', sha256: 'b'.repeat(64) } };

async function exercise(kv?: KeyValueStore) {
  const t = await foreignTeam(kv);
  const a = await t.save();
  const b = await t.save(goods);
  const url = trials(a);
  const before = (await t.get(drafts + '/' + a.self_invoice)).json();
  const empty = await t.get(url);
  expect(empty.statusCode, empty.body).toBe(200);
  expect(empty.json()).toMatchObject({ next_attempt: 1, data: [], self_invoice: a.self_invoice, review_sha256: a.review_sha256 });
  expect((await t.get(xml(a))).statusCode).toBe(404);

  // Two clients submit one logical request. Recover the first response byte for byte.
  const results = await Promise.all([t.post(url, scenario(a)), t.post(url, scenario(a))]);
  expect(results.map(r => r.statusCode).sort(), results.map(r => r.body).join()).toEqual([200, 201]);
  const first = results[0]!.json();
  expect(results[1]!.json()).toEqual(first);
  expect(first).toMatchObject({ self_invoice: a.self_invoice, foreign_purchase: a.id, test_year: 2026,
    simulated: true, livemode: false, test_number: 'TEST-AF/1', outcome: 'NS', attempt: 1,
    xml: { test_marker: true, schemas: ['fatturapa-1.2.3'] } });
  const { simulation_sha256, ...terms } = first;
  expect(simulation_sha256).toBe(digestOf(terms));
  const file = await t.get(xml(a));
  expect(file.statusCode, file.body).toBe(200);
  expect(file.headers['content-type']).toContain('application/xml');
  expect(file.headers['content-disposition']).toContain('attachment; filename="TEST-' + a.self_invoice + '-1.xml"');
  expect(file.headers['cache-control']).toContain('no-store');
  expect(file.body).toContain(TEST_MODE_CAUSALE);
  expect(file.body).toContain('<Numero>TEST-AF/1</Numero>');
  expect(file.body).toContain('<TipoDocumento>TD17</TipoDocumento>');
  expect(sha256(file.rawPayload)).toBe(first.xml.sha256);
  expect(file.rawPayload.length).toBe(first.xml.bytes);

  const attempts = await Promise.all([t.post(url, scenario(a, 2, 'RC')), t.post(trials(b), scenario(b, 1, 'MC'))]);
  for (const result of attempts) expect(result.statusCode, result.body).toBe(201);
  expect(attempts.map(r => r.json().test_number).sort()).toEqual(['TEST-AF/2', 'TEST-AF/3']);
  expect((await t.get(xml(b))).body).toContain('<TipoDocumento>TD18</TipoDocumento>');
  const latest = (await t.get(url)).json();
  expect(latest).toMatchObject({ next_attempt: 3, data: [first, attempts[0]!.json()] });
  expect((await t.post(url, scenario(a))).json()).toEqual(first);
  expect((await t.get(xml(a))).rawPayload).toEqual(file.rawPayload);
  expect((await t.get(drafts + '/' + a.self_invoice)).json()).toEqual(before);
  for (const list of ['/v1/invoices', '/v1/open_items', '/v1/purchases']) expect((await t.get(list)).json().data).toEqual([]);
  expect(t.queue).toHaveLength(0);
}

it('keeps test outcomes, XML and numbering independent of the draft, sales and dispatch', () => exercise());
it.runIf(endpoint)('fences the test number, attempt, history and file together in DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await exercise(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('stops changed outcomes, skipped attempts, tampered digests and another actor at a claimed slot', async () => {
  const t = await foreignTeam();
  const a = await t.save();
  const url = trials(a);
  const options = ['RC', 'NS'].map(outcome => scenario(a, 1, outcome));
  const results = await Promise.all(options.map(body => t.post(url, body)));
  expect(results.map(r => r.statusCode).sort()).toEqual([201, 409]);
  const chosen = options[results.findIndex(r => r.statusCode === 201)]!;
  const different = t.keyFor('self_invoices:write', 'company:read');
  expect((await t.post(url, chosen, different)).statusCode).toBe(409);
  expect((await t.post(url, scenario(a, 3))).statusCode).toBe(409);
  expect((await t.post(url, { ...scenario(a, 2), review_sha256: '0'.repeat(64) })).statusCode).toBe(409);
  for (const change of [{ simulation_only: false }, { attempt: 0 }, { attempt: 21 }, { outcome: 'SDI' },
    { number: 'AF/1' }, { mode: 'live' }]) {
    expect((await t.post(url, { ...scenario(a, 2), ...change })).statusCode).toBe(422);
  }
  expect((await t.get(url)).json()).toMatchObject({ next_attempt: 2, data: [{ outcome: chosen.outcome }] });
});

it('requires both scopes, separates tenants and never exposes a simulation in production', async () => {
  const t = await foreignTeam();
  const a = await t.save();
  const url = trials(a);
  const writer = t.keyFor('self_invoices:write', 'company:read');
  const stored = await t.post(url, scenario(a), writer);
  expect(stored.statusCode, stored.body).toBe(201);
  expect(stored.json().actor.type).toBe('api_key');
  await t.join(t.company, 'studio', 'accountant');
  for (const grant of [t.keyFor('self_invoices:read', 'company:read'), t.as('studio')]) {
    expect((await t.get(url, grant)).statusCode).toBe(200);
    expect((await t.get(xml(a), grant)).statusCode).toBe(200);
    expect((await t.post(url, scenario(a, 2), grant)).statusCode).toBe(403);
  }
  const who = { company: t.company.id, account: t.company.account };
  for (const grant of [t.keyFor('self_invoices:write'), t.keyFor('company:read', 'invoices:send'),
    t.as(t.key(who, 'test')), t.as(t.key(who, 'test', ['self_invoices:write', 'company:read'], true))]) {
    expect((await t.get(url, grant)).statusCode).toBe(403);
    expect((await t.get(xml(a), grant)).statusCode).toBe(403);
    expect((await t.post(url, scenario(a, 2), grant)).statusCode).toBe(403);
  }
  const other = await t.create('owner', { profile: createPresetProfile('srl', { seed: 2 }) });
  for (const grant of [t.as('owner', 'test', other.id), t.as('owner', 'live'), t.as('unknown')]) {
    expect((await t.get(url, grant)).statusCode).toBe(404);
    expect((await t.get(xml(a), grant)).statusCode).toBe(404);
    expect((await t.post(url, scenario(a, 2), grant)).statusCode).toBe(404);
  }
  const independent = t.as('owner', 'test', other.id);
  const b = await t.save({}, independent);
  expect((await t.post(trials(b), scenario(b), independent)).json().test_number).toBe('TEST-AF/1');
});

it('uses the document year for the test counter even after a later year starts', async () => {
  const t = await foreignTeam();
  const a = await t.save();
  t.advance(35);
  const b = await t.save({ ...goods, original: { ...goods.original, received_on: '2027-01-03' } });
  for (const [source, year] of [[a, 2026], [b, 2027]] as const) {
    const response = await t.post(trials(source), scenario(source));
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toMatchObject({ test_year: year, test_number: 'TEST-AF/1' });
  }
});

it('blocks a stale profile before writing and still recovers a previous response', async () => {
  const t = await foreignTeam();
  const a = await t.save();
  const prior = await t.post(trials(a), scenario(a));
  expect(prior.statusCode).toBe(201);
  const patch = await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: { ...t.as(), 'if-match': '"1"' },
    payload: { contacts: { email: 'updated@example.invalid' } } });
  expect(patch.statusCode).toBe(200);
  expect((await t.post(trials(a), scenario(a, 2))).statusCode).toBe(409);
  expect((await t.post(trials(a), scenario(a))).json()).toEqual(prior.json());
  expect((await t.get(trials(a))).json().next_attempt).toBe(2);
});

it('stops a damaged worker reply before spending a number and detects altered history and XML', async () => {
  let changed: 'number' | 'supplier' | null = 'number';
  const t = await foreignTeam(undefined, async input => {
    const result = await handle(input);
    if (!changed || !result.ok || result.op !== 'self_invoice_example' ||
        input.op !== 'self_invoice_example' || !input.test_sequence) return result;
    return { ...result, xml: changed === 'number' ? result.xml.replace('TEST-AF/1', 'TEST-AF/3') :
      result.xml.replace('1234567AA', '1234567AB') };
  });
  const a = await t.save();
  const url = trials(a);
  expect((await t.post(url, scenario(a))).statusCode).toBe(503);
  expect((await t.get(url)).json().data).toEqual([]);
  changed = 'supplier';
  expect((await t.post(url, scenario(a))).statusCode).toBe(503);
  changed = null;
  expect((await t.post(url, scenario(a))).json().test_number).toBe('TEST-AF/1');
  const id = a.self_invoice!;
  const file = (await t.kv.get(keys.selfTrialFile(t.scope, id, 1)))!;
  await t.kv.put({ ...file, xml: 'altered' });
  expect((await t.get(xml(a))).statusCode).toBe(503);
  expect((await t.post(url, scenario(a))).statusCode).toBe(503);
  await t.kv.put(file);
  const counter = (await t.kv.get(keys.selfTrialCounter(t.scope, 2026)))!;
  await t.kv.put({ ...counter, sequence: 25 });
  expect((await t.post(url, scenario(a, 2))).statusCode).toBe(503);
  await t.kv.put(counter);
  const history = (await t.kv.get(keys.selfTrialHistory(t.scope, id)))!;
  await t.kv.put({ ...history, next_attempt: 3 });
  expect((await t.get(url)).statusCode).toBe(503);
  expect((await t.get(xml(a))).statusCode).toBe(503);
});

it('exhausts the bounded history without losing access to any trial or enabling another write', async () => {
  const t = await foreignTeam();
  const a = await t.save();
  for (let attempt = 1; attempt <= 20; attempt++) {
    const response = await t.post(trials(a), scenario(a, attempt));
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().test_number).toBe('TEST-AF/' + attempt);
  }
  const history = (await t.get(trials(a))).json();
  expect(history.data).toHaveLength(20);
  expect(history.next_attempt).toBeNull();
  expect((await t.post(trials(a), scenario(a, 21))).statusCode).toBe(422);
  expect((await t.post(trials(a), scenario(a))).json()).toEqual(history.data[0]);
  expect((await t.get(xml(a, 20))).body).toContain('<Numero>TEST-AF/20</Numero>');
});

it('fences a profile update during rendering and leaves the annual counter empty', async () => {
  let onRender: (() => Promise<void>) | undefined;
  const t = await foreignTeam(undefined, async input => {
    const result = await handle(input);
    if (input.op === 'self_invoice_example' && input.test_sequence) await onRender?.();
    return result;
  });
  const a = await t.save();
  onRender = async () => {
    const patch = await t.call({ method: 'PATCH', url: '/v1/company/profile', headers: { ...t.as(), 'if-match': '"1"' },
      payload: { contacts: { email: 'race@example.invalid' } } });
    expect(patch.statusCode).toBe(200);
  };
  expect((await t.post(trials(a), scenario(a))).statusCode).toBe(409);
  expect((await t.get(trials(a))).json().next_attempt).toBe(1);
  expect(await t.kv.get(keys.selfTrialCounter(t.scope, 2026))).toBeFalsy();
});

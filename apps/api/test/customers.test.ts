import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { InjectOptions } from 'fastify';
import type { KeyValueStore, MemoryKV } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { nameKey } from '../src/repo/index.js';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';
import { harness, NOW } from './support/companies.js';

// PR-28 acceptance (plan §8.2): customers with the §2.1.4 types, a unique client_reference_id (a race on DynamoDB
// Local), non-unique VAT numbers with a warning, and name-ordered lists with correct cursors; customer.* events.
const apps: Array<ReturnType<typeof harness>> = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(entry => entry.app.close())); });
const ids = createSyntheticIdentifiers(2828);
const VAT = ids.partitaIva(), VAT2 = ids.partitaIva(), ENTITY_CF = ids.partitaIva();
const PERSON_CF = ids.codiceFiscale({ sex: 'M', birth_date: '1980-05-01' });
const ADDRESS = { street: 'Via degli Esempi', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI' };
const FOREIGN_ADDRESS = { street: 'Example Street', street_number: '1', city: 'Dublin', country: 'IE' };
/** Phase 1 step 3 of the pilot journey (§7): a synthetic `it_business` with a recipient code. */
const business = (extra: Record<string, unknown> = {}) => ({ type: 'it_business', name: 'Cliente Sintetico S.r.l.', vat_number: VAT, address: ADDRESS, delivery: { recipient_code: 'RC00000' }, ...extra });
const problem = (response: { statusCode: number; json: () => any }, code: keyof typeof PROBLEM_CATALOG) => {
  expect({ status: response.statusCode, code: response.json().code }).toEqual({ status: PROBLEM_CATALOG[code].status, code });
  return response.json();
};

/** A harness with a company owned by `owner`, and requests as a session in a mode. */
async function setup<K extends KeyValueStore = MemoryKV>(store?: K, owner = 'owner') {
  const entry = harness<K>(store);
  apps.push(entry as never);
  const company = await entry.create(owner);
  const headers = (mode = 'test', sub = owner) => entry.as(sub, { 'openfatture-company': company.id, 'openfatture-mode': mode });
  const send = (options: InjectOptions) => entry.call(options);
  const post = (payload: object, mode = 'test', sub = owner) => send({ method: 'POST', url: '/v1/customers', headers: headers(mode, sub), payload });
  return { ...entry, company, headers, post, send };
}

describe('customers: the §2.1.4 types and their defaults', () => {
  it('creates each party type with the domain\'s checks, and shows the flags in effect', async () => {
    const { post } = await setup();
    const created = await post(business({ client_reference_id: 'crm-1' }));
    expect(created.statusCode).toBe(201);
    expect(created.headers.location).toBe(`/v1/customers/${created.json().id}`);
    expect(created.json()).toMatchObject({ object: 'customer', livemode: false, type: 'it_business', vat_number: VAT, delivery: { recipient_code: 'RC00000' }, is_withholding_agent: true, courtesy_copy: false, client_reference_id: 'crm-1', warnings: [] });
    // FISC-03: an entity with an 11-digit codice fiscale and no P.IVA withholds by default; a 16-character one is a person's.
    expect((await post({ type: 'it_entity', name: 'Condominio Via Esempio 7', tax_code: ENTITY_CF, address: ADDRESS })).json()).toMatchObject({ type: 'it_entity', tax_code: ENTITY_CF, delivery: { none: true }, is_withholding_agent: true, courtesy_copy: true });
    expect(problem(await post({ type: 'it_entity', name: 'Associazione', tax_code: PERSON_CF, address: ADDRESS }), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/tax_code', code: 'invalid_tax_code' })]);
    const individual = (await post({ type: 'it_individual', first_name: 'Mario', last_name: 'Rossi', tax_code: PERSON_CF, address: ADDRESS })).json();
    expect(individual).toMatchObject({ type: 'it_individual', courtesy_copy: true, client_reference_id: null });
    expect(individual).not.toHaveProperty('is_withholding_agent');
    // FISC-08: a foreign consumer's tax_id is optional.
    expect((await post({ type: 'foreign_individual', first_name: 'Jane', last_name: 'Example', country: 'IE', address: FOREIGN_ADDRESS })).statusCode).toBe(201);
    const pa = (await post({ type: 'public_administration', name: 'Comune di Esempio', tax_code: ENTITY_CF, office_code: 'UFABCD', address: ADDRESS })).json();
    expect(pa).toMatchObject({ is_withholding_agent: true });
    expect(pa).not.toHaveProperty('courtesy_copy');
    // Editable (a forfettario customer withholds nothing).
    expect((await post(business({ is_withholding_agent: false }))).json().is_withholding_agent).toBe(false);
    expect(problem(await post(business({ vat_number: '12345678901' })), 'validation_failed').errors[0]).toMatchObject({ pointer: '/vat_number', code: 'invalid_vat_number' });
    expect(problem(await post(business({ type: 'it_company' })), 'validation_failed').errors[0]).toMatchObject({ pointer: '/type', code: 'invalid_value' });
    expect(problem(await post(business({ delivery: { pec: 'sdi01@pec.fatturapa.it' } })), 'validation_failed').errors[0]).toMatchObject({ pointer: '/delivery/pec', code: 'invalid_pec' });
    expect(problem(await post(business({ id: 'cus_x' })), 'validation_failed').errors[0]).toMatchObject({ pointer: '/id', code: 'unrecognized_keys' });
  });

  it('warns on a VAT number another customer has, keeps both, and shows what FatturaPA makes of the text', async () => {
    const { post, send, headers } = await setup();
    const first = (await post(business())).json();
    const second = await post(business({ name: 'Cliente Sintetico S.r.l. – sede di Roma', delivery: { recipient_code: 'ABC1234' } }));
    expect(second.statusCode).toBe(201);
    expect(second.json().warnings).toEqual([
      expect.objectContaining({ code: 'duplicate_vat', pointer: '/vat_number', customers: [first.id], message: expect.stringMatching(/^Another customer has this VAT number/) }),
      { code: 'text_sanitized', pointer: '/name', fatturapa_path: '/FatturaElettronica/FatturaElettronicaHeader/CessionarioCommittente/DatiAnagrafici/Anagrafica/Denominazione', message: expect.stringContaining('`changes`') },
    ]);
    // The sanitiser's changes, shaped like /v1/fatturapa/render's; the customer keeps the text as sent.
    expect(second.json().changes).toEqual([expect.objectContaining({ pointer: '/name', fatturapa_path: expect.stringMatching(/Anagrafica\/Denominazione$/), index: 'Cliente Sintetico S.r.l. '.length, original: '–', replacement: '-' })]);
    expect(second.json().name).toBe('Cliente Sintetico S.r.l. – sede di Roma');
    // A foreign business is indexed by its country and tax ID, on its letters and digits; a person never is.
    const foreign = { type: 'foreign_business', name: 'Example Ltd', country: 'IE', tax_id: '1234567T', address: FOREIGN_ADDRESS };
    await post(foreign);
    expect((await post(foreign)).json().warnings.map((warning: { code: string; pointer: string }) => `${warning.code} ${warning.pointer}`)).toEqual(['duplicate_vat /tax_id']);
    const swiss = { type: 'foreign_business', name: 'Esempio SA', country: 'CH', tax_id: 'CHE-123.456.788', address: { ...FOREIGN_ADDRESS, city: 'Lugano', country: 'CH' } };
    await post(swiss);
    expect((await post({ ...swiss, tax_id: 'CHE123456788' })).json().warnings).toEqual([expect.objectContaining({ code: 'duplicate_vat', pointer: '/tax_id' })]);
    const read = (await send({ url: `/v1/customers/${first.id}`, headers: headers() })).json();
    expect(read).not.toHaveProperty('warnings');
    expect(read).not.toHaveProperty('changes');
    // Italian: Accept-Language it.
    const italian = await send({ method: 'POST', url: '/v1/customers', headers: { ...headers(), 'accept-language': 'it' }, payload: business() });
    expect(italian.json().warnings[0].message).toMatch(/^Un altro cliente ha questa partita IVA/);
  });

  it('refuses a lone surrogate anywhere in the body (422 invalid_unicode, never a 500), and any nesting depth', async () => {
    const { post, send, headers, call } = await setup();
    const id = (await post(business())).json().id;
    const malformed = [
      [business({ client_reference_id: 'ref-\ud800' }), '/client_reference_id'], [business({ name: 'Rossi \udc00' }), '/name'],
      [business({ address: { ...ADDRESS, city: 'Mi\ud83d' } }), '/address/city'], [{ ...business(), 'x\ud800': 1 }, '/x\ufffd'],
    ] as const;
    for (const [payload, pointer] of malformed) {
      expect(problem(await post(payload), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer, code: 'invalid_unicode' })]);
    }
    for (const payload of [{ client_reference_id: '\udfff' }, { name: 'A\ud800B' }, { delivery: { pec: '\ud800@pec.example.com' } }]) {
      expect(problem(await send({ method: 'PATCH', url: `/v1/customers/${id}`, headers: headers(), payload }), 'validation_failed').errors[0].code).toBe('invalid_unicode');
    }
    // A valid surrogate pair is well-formed.
    expect((await post(business({ client_reference_id: 'ref-😀' }))).statusCode).toBe(201);
    // At most 20 items, in document order, however many malformed places.
    const many = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`k${index}\ud800`, 1]));
    expect(problem(await post({ ...business(), ...many }), 'validation_failed').errors.map((item: { pointer: string }) => item.pointer)).toEqual(Array.from({ length: 20 }, (_, index) => `/k${index}\ufffd`));
    // Nesting deeper than 64 is one item, never a 500 nor a walk of the whole body: with or without credentials, and
    // on the routes that merge a patch recursively.
    const deep = (depth: number) => '['.repeat(depth) + '"\\ud800"' + ']'.repeat(depth);
    const json = { ...headers(), 'content-type': 'application/json' };
    for (const payload of [deep(20_000), '['.repeat(20_000) + ']'.repeat(20_000), deep(65)]) {
      const nested = await send({ method: 'POST', url: '/v1/customers', headers: json, payload });
      expect(problem(nested, 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '', code: 'nesting_too_deep' })]);
    }
    expect(problem(await send({ method: 'POST', url: '/v1/customers', headers: json, payload: deep(63) }), 'validation_failed').errors[0]).toMatchObject({ code: 'invalid_unicode', pointer: '/0'.repeat(63) });
    const objects = (depth: number) => '{"a":'.repeat(depth) + '1' + '}'.repeat(depth);
    for (const url of [`/v1/customers/${id}`, '/v1/company/profile']) {
      const patched = await send({ method: 'PATCH', url, headers: json, payload: objects(5_000) });
      expect(problem(patched, 'validation_failed').errors[0].code, url).toBe('nesting_too_deep');
    }
    // A pointer is at most 256 characters (an ancestor's, when the place is deeper), so the problem stays small.
    const long = 'n'.repeat(100);
    const far = `{"${long}":`.repeat(10) + '"\\ud800"' + '}'.repeat(10);
    const bounded = problem(await send({ method: 'POST', url: '/v1/customers', headers: json, payload: far }), 'validation_failed').errors[0];
    expect(bounded.pointer).toBe(`/${long}/${long}`);
    // Document order: a nested place before the later members; a malformed name before what its value holds; array
    // items first to last; a pointer whose first level is already too long is the root's.
    const ordered = await send({ method: 'POST', url: '/v1/customers', headers: json, payload: '{"a":{"x":"\\ud800"},"b":"\\ud800","c":[{"y":"\\ud800"}],"d":"\\ud800"}' });
    expect(problem(ordered, 'validation_failed').errors.map((item: { pointer: string }) => item.pointer)).toEqual(['/a/x', '/b', '/c/0/y', '/d']);
    const named = await send({ method: 'POST', url: '/v1/customers', headers: json, payload: '["\\ud800",{"x\\ud800":"\\ud800"},"\\ud800"]' });
    expect(problem(named, 'validation_failed').errors.map((item: { pointer: string }) => item.pointer)).toEqual(['/0', '/1/x\ufffd', '/1/x\ufffd', '/2']);
    const rootOnly = await send({ method: 'POST', url: '/v1/customers', headers: json, payload: `{"${'n'.repeat(300)}":{"b":"\\ud800"}}` });
    expect(problem(rootOnly, 'validation_failed').errors[0].pointer).toBe('');
    const anonymousHeaders = { 'content-type': 'application/json', origin: 'http://localhost:5173', 'openfatture-csrf': '1' };
    // Building the pointers costs little whatever the names: a 400,000-character escaped name over 62 levels, 20 hits.
    const heavy = `{"${'/'.repeat(200_000)}":` + '['.repeat(62) + Array.from({ length: 20 }, () => '"\\ud800"').join(',') + ']'.repeat(62) + '}';
    const started = performance.now();
    const costly = await call({ method: 'POST', url: '/v1/nowhere', headers: anonymousHeaders, payload: heavy });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(costly.statusCode).toBeLessThan(500);
    for (const url of ['/v1/nowhere', '/v1/session/logout']) {
      const anonymous = await call({ method: 'POST', url, headers: anonymousHeaders, payload: deep(20_000) });
      expect(anonymous.statusCode, `${url} ${anonymous.body.slice(0, 200)}`).toBeLessThan(500);
      expect(anonymous.body.length).toBeLessThan(4_096);
    }
  });
});

describe('client_reference_id: unique per company and mode (AP8)', () => {
  it('refuses a second customer with it (409), finds it, frees it on change and delete, and is per mode', async () => {
    const { post, send, headers } = await setup();
    const first = (await post(business({ client_reference_id: 'crm-7' }))).json();
    expect(problem(await post(business({ client_reference_id: 'crm-7', vat_number: VAT2 })), 'duplicate_client_reference').errors).toEqual([
      { pointer: '/client_reference_id', code: 'duplicate_client_reference', detail: expect.stringContaining('client_reference_id') },
    ]);
    expect((await post(business({ client_reference_id: 'crm-7' }), 'live')).statusCode).toBe(201);
    const found = (await send({ url: '/v1/customers?client_reference_id=crm-7', headers: headers() })).json();
    expect(found).toMatchObject({ object: 'list', data: [{ id: first.id }], has_more: false, next_cursor: null });
    expect((await send({ url: '/v1/customers?client_reference_id=nobody', headers: headers() })).json().data).toEqual([]);
    problem(await send({ url: '/v1/customers?client_reference_id=crm-7&q=c', headers: headers() }), 'invalid_request');
    // Renaming the reference releases the old one in the same transaction.
    expect((await send({ method: 'PATCH', url: `/v1/customers/${first.id}`, headers: headers(), payload: { client_reference_id: 'crm-8' } })).json().client_reference_id).toBe('crm-8');
    const reused = (await post(business({ client_reference_id: 'crm-7' }))).json();
    problem(await send({ method: 'PATCH', url: `/v1/customers/${reused.id}`, headers: headers(), payload: { client_reference_id: 'crm-8' } }), 'duplicate_client_reference');
    expect((await send({ method: 'DELETE', url: `/v1/customers/${first.id}`, headers: headers() })).json()).toEqual({ object: 'customer', id: first.id, livemode: false, deleted: true });
    problem(await send({ url: `/v1/customers/${first.id}`, headers: headers() }), 'resource_not_found');
    expect((await post(business({ client_reference_id: 'crm-8' }))).statusCode).toBe(201);
  });

  it('lets exactly one of two concurrent creates with the same reference succeed', async () => {
    const { post } = await setup();
    const results = await Promise.all(Array.from({ length: 4 }, (_, index) => post(business({ client_reference_id: 'race', name: `Gara ${index}` }))));
    expect(results.map(response => response.statusCode).sort()).toEqual([201, 409, 409, 409]);
  });

  it('releases a reference whose guard is already gone (a repair), instead of a 409 for ever', async () => {
    const { post, send, headers, kv } = await setup();
    const kept = (await post(business({ client_reference_id: 'crm-r1' }))).json();
    const gone = (await post(business({ client_reference_id: 'crm-r2', name: 'Altro' }))).json();
    const drop = (reference: string) => {
      const guard = kv.snapshot().find(item => item.sk.startsWith('UNQ#') && item.owner === (reference === 'crm-r1' ? kept.id : gone.id))!;
      return kv.transact([{ delete: { pk: guard.pk, sk: guard.sk } }]);
    };
    await drop('crm-r1');
    expect((await send({ method: 'PATCH', url: `/v1/customers/${kept.id}`, headers: headers(), payload: { client_reference_id: null } })).json().client_reference_id).toBeNull();
    await drop('crm-r2');
    expect((await send({ method: 'DELETE', url: `/v1/customers/${gone.id}`, headers: headers() })).statusCode).toBe(200);
    // A guard another customer took after a repair is left to it: the first customer can still change or delete.
    const first = (await post(business({ client_reference_id: 'crm-r3', name: 'Primo' }))).json();
    const guard = kv.snapshot().find(item => item.sk.startsWith('UNQ#') && item.owner === first.id)!;
    await kv.transact([{ delete: { pk: guard.pk, sk: guard.sk } }]);
    const second = (await post(business({ client_reference_id: 'crm-r3', name: 'Secondo' }))).json();
    expect((await send({ method: 'PATCH', url: `/v1/customers/${first.id}`, headers: headers(), payload: { client_reference_id: 'crm-r4' } })).json().client_reference_id).toBe('crm-r4');
    expect((await send({ url: '/v1/customers?client_reference_id=crm-r3', headers: headers() })).json().data.map((customer: { id: string }) => customer.id)).toEqual([second.id]);
  });

  it('never releases a guard another customer claims between the read and the commit', async () => {
    const { post, send, headers, kv } = await setup();
    const first = (await post(business({ client_reference_id: 'crm-r5', name: 'Primo' }))).json();
    const guardOf = (owner: string) => kv.snapshot().find(item => item.sk.startsWith('UNQ#') && item.owner === owner);
    const lost = guardOf(first.id)!;
    await kv.transact([{ delete: { pk: lost.pk, sk: lost.sk } }]);
    // The first customer reads its guard as gone; before its commit, another customer claims the reference.
    const transact = kv.transact.bind(kv);
    let armed = true;
    let intruder: { id: string } | undefined;
    kv.transact = async ops => {
      if (armed && ops.some(op => 'delete' in op && op.delete.sk === lost.sk)) {
        armed = false;
        intruder = (await post(business({ client_reference_id: 'crm-r5', name: 'Intruso' }))).json();
      }
      return transact(ops);
    };
    // The release holds only for an absent guard or its own: this attempt is a retryable conflict, and the retry reads
    // the intruder's guard and leaves it alone.
    expect(problem(await send({ method: 'PATCH', url: `/v1/customers/${first.id}`, headers: headers(), payload: { client_reference_id: 'crm-r6' } }), 'concurrent_modification').retryable).toBe(true);
    expect(armed).toBe(false);
    const renamed = await send({ method: 'PATCH', url: `/v1/customers/${first.id}`, headers: headers(), payload: { client_reference_id: 'crm-r6' } });
    expect(renamed.json().client_reference_id).toBe('crm-r6');
    expect(guardOf(intruder!.id)).toMatchObject({ sk: lost.sk });
    problem(await post(business({ client_reference_id: 'crm-r5', name: 'Terzo' })), 'duplicate_client_reference');
  });
});

describe('lists by name (AP7, GSI1)', () => {
  it('orders by name (a person by last name), pages with signed cursors and Link, and filters by prefix', async () => {
    const { post, send, headers } = await setup();
    const names = ['Zeta Servizi S.r.l.', 'alfa consulting', 'Àlfa Due S.p.A.', 'Beta & Figli', 'Gamma', 'Delta Studio', '#Hash Lab'];
    for (const name of names) await post(business({ name }));
    await post({ type: 'it_individual', first_name: 'Anna', last_name: 'Rossi', tax_code: PERSON_CF, address: ADDRESS });
    const seen: string[] = [];
    let url: string | undefined = '/v1/customers?limit=3';
    for (let pages = 0; url; pages++) {
      const response = await send({ url, headers: headers() });
      const page = response.json();
      seen.push(...page.data.map((customer: { name?: string; last_name?: string; first_name?: string }) => customer.name ?? `${customer.last_name} ${customer.first_name}`));
      expect(page.has_more).toBe(page.next_cursor !== null);
      url = page.has_more ? /^<([^>]+)>; rel="next"$/.exec(String(response.headers.link))![1] : undefined;
      expect(pages).toBeLessThan(5);
    }
    const expected = [...names, 'Rossi Anna'].sort((a, b) => (nameKey(a) < nameKey(b) ? -1 : nameKey(a) > nameKey(b) ? 1 : 0));
    expect(seen).toEqual(expected);
    expect(seen.slice(0, 3)).toEqual(['alfa consulting', 'Àlfa Due S.p.A.', 'Beta & Figli']);
    // A prefix, regardless of case and accents; a person by last name.
    const prefix = async (q: string) => (await send({ url: `/v1/customers?q=${encodeURIComponent(q)}`, headers: headers() })).json().data.map((customer: { name?: string; last_name?: string }) => customer.name ?? customer.last_name);
    expect(await prefix('ALFA')).toEqual(['alfa consulting', 'Àlfa Due S.p.A.']);
    expect(await prefix('alfa d')).toEqual(['Àlfa Due S.p.A.']);
    expect(await prefix('ross')).toEqual(['Rossi']);
    expect(await prefix('hash')).toEqual(['#Hash Lab']);
    expect(await prefix('nessuno')).toEqual([]);
    // A cursor is bound to its filter, list, company and mode.
    const first = (await send({ url: '/v1/customers?limit=1&q=alfa', headers: headers() })).json();
    problem(await send({ url: `/v1/customers?limit=1&cursor=${first.next_cursor}`, headers: headers() }), 'invalid_cursor');
    problem(await send({ url: `/v1/customers?limit=1&q=alfa&cursor=${first.next_cursor}`, headers: headers('live') }), 'invalid_cursor');
    expect((await send({ url: `/v1/customers?limit=1&q=alfa&cursor=${first.next_cursor}`, headers: headers() })).json().data[0].name).toBe('Àlfa Due S.p.A.');
  });

  it('sorts a name before its longer forms, folds letters NFKD keeps whole, and finds nothing for a q of no letter', async () => {
    const { post, send, headers } = await setup();
    for (const name of ['Rossini S.r.l.', 'Rossi Mario S.r.l.', '---', 'Rossi', 'Ørsted A/S', 'Æble ApS', 'Zeta']) await post(business({ name }));
    const names = async (query = '') => (await send({ url: `/v1/customers${query}`, headers: headers() })).json().data.map((customer: { name: string }) => customer.name);
    // `Rossi` before `Rossi Mario`, before `Rossini`; a name of no letter or digit last.
    expect(await names()).toEqual(['Æble ApS', 'Ørsted A/S', 'Rossi', 'Rossi Mario S.r.l.', 'Rossini S.r.l.', 'Zeta', '---']);
    expect(nameKey('Straße Æble Œuvre Łódź')).toBe('strasse-aeble-oeuvre-lodz');
    expect(await names('?q=orsted')).toEqual(['Ørsted A/S']);
    expect(await names('?q=ROSSI%20')).toEqual(['Rossi', 'Rossi Mario S.r.l.', 'Rossini S.r.l.']);
    expect(await names('?q=rossi%20m')).toEqual(['Rossi Mario S.r.l.']);
    expect(await names('?q=!!!')).toEqual([]);
    // An empty `q` (a cleared search box) is no filter.
    expect(await names('?q=')).toHaveLength(7);
    expect(await names('?q=%20%20')).toHaveLength(7);
    expect(nameKey('Ħal Far Ros\u00adsi O\u02bcBrien \u00b5Tech ㊗')).toBe('hal-far-rossi-o-brien-mtech');
  });

  it('moves a renamed customer in the list (both index attributes rewritten)', async () => {
    const { post, send, headers, kv, company } = await setup();
    const zeta = (await post(business({ name: 'Zeta' }))).json();
    await post(business({ name: 'Mu' }));
    await send({ method: 'PATCH', url: `/v1/customers/${zeta.id}`, headers: headers(), payload: { name: 'Alfa' } });
    expect((await send({ url: '/v1/customers', headers: headers() })).json().data.map((customer: { name: string }) => customer.name)).toEqual(['Alfa', 'Mu']);
    const item = kv.snapshot().find(entry => entry.id === zeta.id)!;
    expect([item.gsi1pk, item.gsi1sk]).toEqual([`CMP#${company.id}#test#CUS`, `alfa#${zeta.id}`]);
  });
});

describe('updates, deletes, events and isolation', () => {
  it('merges a patch, restores defaults with null, accepts the representation back, and changes the type', async () => {
    const { post, send, headers, kv } = await setup();
    const created = (await post(business({ is_withholding_agent: false }))).json();
    const patch = (payload: object) => send({ method: 'PATCH', url: `/v1/customers/${created.id}`, headers: headers(), payload });
    expect((await patch({ is_withholding_agent: null, delivery: { recipient_code: null, pec: 'fatture@pec.example.com' } })).json()).toMatchObject({ is_withholding_agent: true, delivery: { pec: 'fatture@pec.example.com' } });
    // The representation sent back is no change: no new version, no event.
    const current = (await send({ url: `/v1/customers/${created.id}`, headers: headers() })).json();
    const events = () => kv.snapshot().filter(item => item.sk.startsWith('EVT#') && String(item.type).startsWith('customer.')).map(item => item.type);
    const before = events().length;
    expect((await patch(current)).statusCode).toBe(200);
    expect(events()).toHaveLength(before);
    problem(await patch({ vat_number: '1' }), 'validation_failed');
    const changed = await patch({ type: 'it_individual', name: null, vat_number: null, delivery: null, is_withholding_agent: null, first_name: 'Mario', last_name: 'Rossi', tax_code: PERSON_CF, courtesy_copy: null });
    expect(changed.json()).toMatchObject({ type: 'it_individual', first_name: 'Mario', courtesy_copy: true, warnings: [] });
    // The VAT index item went with the P.IVA.
    expect(kv.snapshot().filter(item => item.sk.startsWith('XCV#'))).toEqual([]);
    expect((await send({ method: 'DELETE', url: `/v1/customers/${created.id}`, headers: headers() })).statusCode).toBe(200);
    expect(events().sort()).toEqual(['customer.created', 'customer.deleted', 'customer.updated', 'customer.updated']);
    const event = kv.snapshot().find(item => item.type === 'customer.created')!;
    expect(event.data).toMatchObject({ object: { object: 'customer', id: created.id, type: 'it_business' } });
    expect(kv.snapshot().filter(item => item.sk.startsWith('UNQ#') || item.sk.startsWith('XCV#') || item.sk.startsWith('CUS#'))).toEqual([]);
  });

  it('keeps an explicit courtesy_copy sent with a delivery or type change, and drops only an echoed default', async () => {
    const { post, send, headers } = await setup();
    const patch = (id: string, payload: object) => send({ method: 'PATCH', url: `/v1/customers/${id}`, headers: headers(), payload });
    // A recipient code: no courtesy copy by default. Opting out while removing the channel keeps the opt-out.
    const coded = (await post(business())).json();
    expect((await patch(coded.id, { delivery: { recipient_code: null, none: true }, courtesy_copy: false })).json()).toMatchObject({ delivery: { none: true }, courtesy_copy: false });
    expect((await send({ url: `/v1/customers/${coded.id}`, headers: headers() })).json().courtesy_copy).toBe(false);
    // No channel: a courtesy copy by default. Opting in while adding a recipient code keeps the opt-in.
    const none = (await post(business({ delivery: { none: true } }))).json();
    expect(none.courtesy_copy).toBe(true);
    expect((await patch(none.id, { delivery: { none: null, recipient_code: 'ABC1234' }, courtesy_copy: true })).json()).toMatchObject({ delivery: { recipient_code: 'ABC1234' }, courtesy_copy: true });
    // A type change: the new type's defaults for the flags it does not send.
    const person = (await patch(coded.id, { type: 'it_individual', name: null, vat_number: null, delivery: null, first_name: 'Mario', last_name: 'Rossi', tax_code: PERSON_CF })).json();
    expect(person.courtesy_copy).toBe(true);
    const pa = (await patch(coded.id, { type: 'public_administration', first_name: null, last_name: null, name: 'Comune di Esempio', tax_code: ENTITY_CF, office_code: 'UFABCD' })).json();
    expect(pa).toMatchObject({ type: 'public_administration', is_withholding_agent: true });
    expect((await patch(coded.id, { type: 'it_business', office_code: null, tax_code: null, vat_number: VAT2, delivery: { recipient_code: 'ABC1234' } })).json()).toMatchObject({ is_withholding_agent: true, courtesy_copy: false });
    // The representation sent back keeps a default a default: it still follows the delivery afterwards.
    const echo = (await post(business({ delivery: { none: true }, name: 'Eco' }))).json();
    const shown = (await send({ url: `/v1/customers/${echo.id}`, headers: headers() })).json();
    expect((await patch(echo.id, { ...shown, name: 'Eco Due' })).json()).toMatchObject({ name: 'Eco Due', courtesy_copy: true });
    expect((await patch(echo.id, { delivery: { none: null, recipient_code: 'XYZ7890' } })).json().courtesy_copy).toBe(false);
    // A partial patch pins the default it sends: it stays when the delivery changes.
    const pinned = (await post(business({ delivery: { none: true }, name: 'Fisso' }))).json();
    expect((await patch(pinned.id, { courtesy_copy: true })).json().courtesy_copy).toBe(true);
    expect((await patch(pinned.id, { delivery: { none: null, recipient_code: 'XYZ7890' } })).json().courtesy_copy).toBe(true);
    // `is_withholding_agent` means the same for businesses, entities and PA: a type change among them keeps it.
    const exempt = (await post(business({ name: 'Esente' }))).json();
    expect((await patch(exempt.id, { is_withholding_agent: false })).json().is_withholding_agent).toBe(false);
    expect((await patch(exempt.id, { type: 'public_administration', vat_number: null, delivery: null, tax_code: ENTITY_CF, office_code: 'UFABCD' })).json()).toMatchObject({ type: 'public_administration', is_withholding_agent: false });
    // The representation sent back with a type change pins nothing of the old type: the new type's default applies.
    const single = (await post({ type: 'it_individual', first_name: 'Anna', last_name: 'Bianchi', tax_code: PERSON_CF, address: ADDRESS })).json();
    const back = (await send({ url: `/v1/customers/${single.id}`, headers: headers() })).json();
    expect(back.courtesy_copy).toBe(true);
    const switched = await patch(single.id, { ...back, type: 'it_business', first_name: null, last_name: null, tax_code: null, name: 'Bianchi S.r.l.', vat_number: VAT2, delivery: { none: null, recipient_code: 'ABC1234' } });
    expect(switched.json()).toMatchObject({ type: 'it_business', courtesy_copy: false, is_withholding_agent: true });
  });

  it('keeps customers to their company and mode (404, never 403), and to the §5.2 roles', async () => {
    const h = await setup(undefined, 'ann');
    const other = await h.create('bob');
    const customer = (await h.post(business(), 'live')).json();
    expect(customer.livemode).toBe(true);
    problem(await h.send({ url: `/v1/customers/${customer.id}`, headers: h.headers('test') }), 'resource_not_found');
    problem(await h.send({ url: `/v1/customers/${customer.id}`, headers: h.as('bob', { 'openfatture-company': other.id, 'openfatture-mode': 'live' }) }), 'resource_not_found');
    problem(await h.send({ url: `/v1/customers/${customer.id}`, headers: h.headers('live', 'bob') }), 'resource_not_found');
    problem(await h.send({ url: '/v1/customers/cus_nope', headers: h.headers('live') }), 'resource_not_found');
    for (const [role, write] of [['viewer', false], ['accountant', false], ['member', true]] as const) {
      await h.join(h.company, `as-${role}`, role);
      expect((await h.send({ url: `/v1/customers/${customer.id}`, headers: h.headers('live', `as-${role}`) })).statusCode).toBe(200);
      const created = await h.post(business(), 'live', `as-${role}`);
      if (write) expect(created.statusCode).toBe(201);
      else problem(created, 'permission_denied');
    }
    problem(await h.send({ url: '/v1/customers', headers: h.as('ann', { 'openfatture-company': h.company.id }) }), 'mode_required');
  });

  it('serves a developer sandbox in test mode only', async () => {
    const h = await setup();
    const sandbox = await h.create('owner', { sandbox_only: true, preset: 'forfettario_professional' });
    const headers = (mode: string) => h.as('owner', { 'openfatture-company': sandbox.id, 'openfatture-mode': mode });
    expect((await h.send({ method: 'POST', url: '/v1/customers', headers: headers('test'), payload: business() })).statusCode).toBe(201);
    problem(await h.send({ method: 'POST', url: '/v1/customers', headers: headers('live'), payload: business() }), 'sandbox_only');
  });
});

// The race and the list on DynamoDB Local (always in CI): the guard's condition, the GSI1 query and its cursors.
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(process.env.CI === 'true')('runs on DynamoDB Local in CI', () => expect(endpoint).toBeTruthy());
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
describe.runIf(!!endpoint)('on DynamoDB Local', () => {
  const dynamo = () => setup<KeyValueStore>(new DynamoKV({ table: ledger!.table, client: ledger!.client, clock: () => NOW.getTime() }), `ddb-${Math.random().toString(36).slice(2, 8)}`);

  it('lets exactly one of two concurrent creates with the same client_reference_id succeed', { timeout: 60_000 }, async () => {
    const { post } = await dynamo();
    for (let round = 0; round < 3; round++) {
      const results = await Promise.all([post(business({ client_reference_id: `race-${round}` })), post(business({ client_reference_id: `race-${round}`, name: 'Altro' }))]);
      expect(results.map(response => response.statusCode).sort()).toEqual([201, 409]);
    }
  });

  it('creates two customers with one VAT number (a warning), lists them by name with cursors, and deletes', { timeout: 60_000 }, async () => {
    const { post, send, headers } = await dynamo();
    const b = (await post(business({ name: 'Beta' }))).json();
    const a = await post(business({ name: 'Alfa' }));
    expect(a.json().warnings[0]).toMatchObject({ code: 'duplicate_vat', customers: [b.id] });
    await post(business({ name: 'Gamma', vat_number: VAT2 }));
    // GSI1 is eventually consistent: DynamoDB Local answers at once.
    const one = await send({ url: '/v1/customers?limit=2', headers: headers() });
    const two = await send({ url: `/v1/customers?limit=2&cursor=${one.json().next_cursor}`, headers: headers() });
    expect([...one.json().data, ...two.json().data].map((customer: { name: string }) => customer.name)).toEqual(['Alfa', 'Beta', 'Gamma']);
    expect(two.json()).toMatchObject({ has_more: false, next_cursor: null });
    expect((await send({ url: '/v1/customers?q=gam', headers: headers() })).json().data).toHaveLength(1);
    expect((await send({ method: 'DELETE', url: `/v1/customers/${b.id}`, headers: headers() })).statusCode).toBe(200);
    expect((await post(business({ name: 'Delta' }))).json().warnings[0].customers).toEqual([a.json().id]);
  });
});

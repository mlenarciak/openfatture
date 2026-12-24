import { afterEach, describe, expect, it } from 'vitest';
import { handle } from '@openfatture/fatturapa-worker/handler';
import type { KeyValueStore } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { EXAMPLE_INPUT } from '../src/v1/invoice-schemas.js';
import { harness, NOW } from './support/companies.js';

const apps: { close(): Promise<unknown> }[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const url = '/v1/numbering_series';
const seed = { code: '01', year: 2026, next_invoice_number: 213, last_date: '2026-12-03' };

async function setup(kv?: KeyValueStore, sandbox = true) {
  let clock = NOW;
  const h = harness(kv, { worker: handle, now: () => clock });
  apps.push(h.app);
  const company = await h.create('owner', sandbox ? { sandbox_only: true, preset: 'srl' } : undefined);
  const as = (name = 'owner', mode = 'test', id = company.id) => h.as(name, { 'openfatture-company': id, 'openfatture-mode': mode });
  const create = (payload: object, headers = as()) => h.call({ method: 'POST', url, headers, payload });
  const list = (query = '', headers = as()) => h.call({ url: url + query, headers });
  const draft = (series: string, date?: string) => h.call({ method: 'POST', url: '/v1/invoices', headers: as(), payload: { ...EXAMPLE_INPUT, payment: undefined, series, date } });
  const finalize = async (series: string) => {
    const made = await draft(series);
    expect(made.statusCode, made.body).toBe(201);
    return h.call({ method: 'POST', url: '/v1/invoices/' + made.json().id + '/finalize', headers: as() });
  };
  return { ...h, company, asUser: as, register: create, list, draft, finalize, clock: (value: Date) => { clock = value; } };
}

async function race(kv?: KeyValueStore) {
  const h = await setup(kv);
  const opened = await Promise.all([h.register(seed), h.register(seed)]);
  expect(opened.map(r => r.statusCode).sort()).toEqual([201, 409]);
  expect(opened.find(r => r.statusCode === 409)!.json().code).toBe('numbering_series_exists');
  const docs = await Promise.all([h.finalize('01'), h.finalize('01')]);
  for (const doc of docs) expect(doc.statusCode, doc.body).toBe(200);
  expect(docs.map(doc => doc.json().number).sort()).toEqual(['213/01', '214/01']);
  expect((await h.register({ ...seed, next_invoice_number: 2 })).statusCode).toBe(409);
  expect((await h.list()).json().data).toEqual(expect.arrayContaining([expect.objectContaining({ code: '01', next_number: '215/01' })]));
}

describe('annual registers', () => {
  it('creates a register exactly once and serializes simultaneous finalizations', () => race());
  it('supports independent registers, preserved leading zeros and a fresh calendar year in Rome', async () => {
    const h = await setup();
    expect((await h.register(seed)).json()).toMatchObject({ object: 'numbering_series', code: '01', next_invoice_number: 213, next_number: '213/01', not_before: '2026-12-03', livemode: false });
    expect((await h.register({ ...seed, code: '02', format: '{seq:4}/{code}' })).json()).toMatchObject({ next_number: '0213/02' });
    expect((await h.finalize('02')).json()).toMatchObject({ number: '0213/02' });
    expect((await h.finalize('01')).json()).toMatchObject({ number: '213/01' });
    expect((await h.finalize('FV')).json()).toMatchObject({ number: '1' });
    const first = await h.list('?limit=1');
    expect(first.headers.link).toContain('year=2026');
    const page = first.json();
    expect(page.has_more).toBe(true);
    const cursor = encodeURIComponent(page.next_cursor);
    expect((await h.list('?year=2027&cursor=' + cursor)).statusCode).toBe(400);
    expect((await h.list('?limit=1&cursor=' + cursor)).json().data[0].id).not.toBe(page.data[0].id);
    h.clock(new Date('2026-12-31T23:01:00Z'));
    expect((await h.finalize('01')).json()).toMatchObject({ number: '1/01', date: '2027-01-01' });
    expect((await h.list('?year=2026')).json().data).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: '01', year: 2026, last_date: '2026-12-07', next_number: '214/01' }),
    ]));
  });
  it('checks the exact legacy number and date on finalize, on retry and before queueing', async () => {
    const h = await setup();
    expect((await h.register(seed)).statusCode).toBe(201);
    const first = (await h.draft('01')).json().id;
    const second = (await h.draft('01')).json().id;
    const act = (id: string, action: string, payload: object) => h.call({ method: 'POST', headers: h.asUser(), url: '/v1/invoices/' + id + '/' + action, payload });
    const good = { expected_number: '213/01', expected_date: '2026-12-07' };
    const mismatch = await act(first, 'send', { finalize: true, expected_number: '213/1', expected_date: '2025-12-07' });
    expect(mismatch.statusCode).toBe(422);
    expect(mismatch.json().errors.map((e: { code: string }) => e.code)).toEqual(['numbering.number_mismatch', 'numbering.date_mismatch']);
    for (const bad of [{ expected_number: 213 }, { expected_date: '2026-02-29' }, { expected_number: '' }]) {
      expect((await act(first, 'send', { ...bad, finalize: true })).statusCode).toBe(422);
    }
    const race = await Promise.all([first, second].map(id => act(id, 'finalize', good)));
    expect(race.map(r => r.statusCode).sort()).toEqual([200, 422]);
    const winner = race.find(r => r.statusCode === 200)!.json();
    expect(winner.number).toBe(good.expected_number);
    const wrong = await act(winner.id, 'send', { ...good, expected_number: '214/01' });
    expect(wrong.statusCode).toBe(422);
    expect((await h.call({ url: '/v1/invoices/' + winner.id, headers: h.asUser() })).json()).toMatchObject({ status: 'finalized', sdi: null });
    expect((await act(winner.id, 'send', good)).statusCode).toBe(200);
    expect((await h.list()).json().data).toContainEqual(expect.objectContaining({ code: '01', next_number: '214/01' }));
  });

  it('keeps test, live, company and credential grants separate', async () => {
    const h = await setup(undefined, false);
    const other = await h.create('other');
    await h.join(h.company, 'member', 'member');
    await h.join(h.company, 'admin', 'admin');
    const key = (scope: string) => h.as(h.key({ account: h.company.account, company: h.company.id }, 'test', [scope]));
    expect((await h.register(seed, h.asUser('member'))).statusCode).toBe(403);
    expect((await h.register(seed, key('invoices:issue'))).statusCode).toBe(403);
    expect((await h.list('', key('received_invoices:read'))).statusCode).toBe(403);
    expect((await h.register(seed, h.asUser('admin'))).statusCode).toBe(201);
    expect((await h.list('', key('invoices:read'))).json().data).toHaveLength(2);
    expect((await h.list('', h.asUser('owner', 'live'))).json().data).toHaveLength(1);
    expect((await h.list('', h.asUser('other', 'test', other.id))).json().data).toHaveLength(1);
    expect((await h.register({ ...seed, code: '02' }, key('company:write'))).statusCode).toBe(201);
    expect((await h.register({ ...seed, next_invoice_number: 5 }, h.asUser('owner', 'live'))).json()).toMatchObject({ next_number: '5/01', livemode: true });
    expect((await h.register(seed, h.asUser('other', 'test', other.id))).statusCode).toBe(201);
  });
  it('checks opening dates before issuing, disallows colliding templates and never wraps the counter', async () => {
    const h = await setup();
    for (const bad of [{ code: 'fv' }, { code: 'A/B' }, { code: 'a' }, { code: 'A'.repeat(11) }, { code: 1 }, { next_invoice_number: 0 }, { year: 2025 },
      { year: 2028 }, { year: 2027 }, { format: '{seq}' }, { format: '1/01' }, { format: '{code}/{seq}' }, { format: '{seq:10}/{code}' }, { format: '{seq:1}/{seq}' },
      { default: true }, { last_date: '2026-02-29' }, { last_date: '2026-12-08' }, { not_before: '2026-11-29' }, { next_invoice_number: 1 },
    ]) {
      const result = await h.register({ ...seed, ...bad });
      expect(result.statusCode, JSON.stringify(bad) + result.body).toBe(422);
    }
    expect((await h.register({ ...seed, code: 'FV' })).statusCode).toBe(409);
    expect((await h.register({ ...seed, code: '2027', year: 2027, last_date: undefined, next_invoice_number: 1 })).json().not_before).toBe('2027-01-01');
    expect((await h.draft('2027')).statusCode).toBe(422);
    expect((await h.register({ ...seed, not_before: '2026-12-06' })).statusCode).toBe(201);
    expect((await h.draft('01', '2026-12-05')).json().errors).toContainEqual(expect.objectContaining({ code: 'numbering.before_opening' }));
    expect((await h.register({ ...seed, code: '1234567890', next_invoice_number: 999_999_999 })).json().next_number).toBe('999999999/1234567890');
    expect((await h.finalize('1234567890')).json().number).toBe('999999999/1234567890');
    expect((await h.finalize('1234567890')).json().errors).toContainEqual(expect.objectContaining({ code: 'numbering.exhausted' }));
  });
});

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(endpoint)('fences the register code and counter on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await race(new DynamoKV({ client: local.client, table: local.table })); } finally { await local.drop(); }
}, 30_000);

async function externalRegister(kv?: KeyValueStore) {
  const h = await setup(kv, false);
  await h.join(h.company, 'admin', 'admin');
  const external = { ...seed, numbering_authority: 'erp', confirm_external_writer: true };
  for (const actor of [h.asUser('admin'), h.asUser('owner', 'live'),
    h.as(h.key({ account: h.company.account, company: h.company.id }, 'test', ['company:write']))]) {
    expect((await h.register(external, actor)).statusCode).toBe(403);
  }
  expect((await h.register({ ...seed, numbering_authority: 'erp' })).statusCode).toBe(422);
  expect((await h.register({ ...seed, confirm_external_writer: true })).statusCode).toBe(422);
  const created = await h.register(external);
  expect(created.statusCode, created.body).toBe(201);
  expect(created.json()).toMatchObject({ numbering_authority: 'erp', next_number: '213/01', is_default: false, livemode: false });
  expect((await h.register(seed)).statusCode).toBe(409);
  expect((await h.register({ ...external, code: 'FV' })).statusCode).toBe(409);
  for (const [year, next_number] of [[2026, '213/01'], [2027, '1/01']] as const) {
    expect((await h.list('?year=' + year)).json().data).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: '01', next_number, numbering_authority: 'erp' }),
      expect.objectContaining({ code: 'FV', numbering_authority: 'openfatture' }),
    ]));
  }
  const rejected = await h.draft('01');
  expect(rejected.statusCode, rejected.body).toBe(422);
  expect(rejected.json().errors).toContainEqual(expect.objectContaining({ code: 'numbering.external_writer', pointer: '/series' }));
  const issued = await h.finalize('FV');
  expect(issued.statusCode, issued.body).toBe(200);
  // This hosted professional's opening FV number is 7. A new ERP series cannot move it.
  expect(issued.json().number).toBe('7');
  expect((await h.register(seed, h.asUser('owner', 'live'))).json()).toMatchObject({ numbering_authority: 'openfatture', livemode: true });
  const result = await Promise.all([h.register({ ...seed, code: '02' }), h.register({ ...external, code: '02' })]);
  expect(result.map(r => r.statusCode).sort()).toEqual([201, 409]);
  const writer = result.find(r => r.statusCode === 201)!.json().numbering_authority;
  expect((await h.draft('02')).statusCode).toBe(writer === 'erp' ? 422 : 201);
}

it('limits immutable ERP register declarations to sandbox owners and excludes local numbering', () => externalRegister());
it.runIf(endpoint)('serializes competing authorities for an unused series on DynamoDB Local', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await externalRegister(new DynamoKV({ client: local.client, table: local.table })); } finally { await local.drop(); }
});

import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { InjectOptions } from 'fastify';
import type { Item, Key, KeyValueStore, WriteOp } from '@openfatture/storage';
import { MemoryKV, TransactionConflictError, when } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { createSyntheticIdentifiers, type CompanyFiscalProfile } from '@openfatture/domain';
import { renderInvoice } from '@openfatture/fatturapa/render';
import { TEST_MODE_CAUSALE } from '@openfatture/fatturapa/test-mode';
import type { FatturapaWorker } from '@openfatture/fatturapa-worker/contract';
import { handle } from '@openfatture/fatturapa-worker/handler';
import { artifactsFromEnv, MemoryArtifacts, presignGet, s3Artifacts, type ArtifactStore } from '../src/artifacts.js';
import { documentOf, entityOf, invoiceRecordSchema, keys, partition, stampOf, tenantScope, type Mode } from '../src/repo/index.js';
import { PROBLEM_CATALOG } from '../src/v1/errors/catalog.js';
import { harness, NOW, pathF } from './support/companies.js';
import { business, GOLDEN_CASES } from '../../../packages/fatturapa/test/fixtures/cases.js';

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

/** A hook that runs once, right after the first consistent read of a matching key: a request that interleaves there. */
type Hook = { match: (key: Key) => boolean; run: () => Promise<unknown> };
interface Hooked { hooks: Hook[]; transient: number }
async function afterRead(store: Hooked, key: Key) {
  const index = store.hooks.findIndex(hook => hook.match(key));
  if (index >= 0) await store.hooks.splice(index, 1)[0]!.run();
}
function beforeTransact(store: Hooked) {
  if (store.transient > 0) { store.transient--; throw new TransactionConflictError('A transient cancellation (injected)'); }
}
class HookedMemory extends MemoryKV implements Hooked {
  hooks: Hook[] = [];
  transient = 0;
  override async get(key: Key): Promise<Item | undefined> { const item = await super.get(key); await afterRead(this, key); return item; }
  override async transact(ops: readonly WriteOp[]): Promise<void> { beforeTransact(this); return super.transact(ops); }
}
class HookedDynamo extends DynamoKV implements Hooked {
  hooks: Hook[] = [];
  transient = 0;
  override async get(key: Key): Promise<Item | undefined> { const item = await super.get(key); await afterRead(this, key); return item; }
  override async transact(ops: readonly WriteOp[]): Promise<void> { beforeTransact(this); return super.transact(ops); }
}
const isCounter = (key: Key) => key.sk.startsWith('SERCTR#');

/**
 * The numbering invariant of a mode partition (FISC-09): for every counter, the number guards, the numbers the invoices
 * hold and the range [first, next) are the same set; every guard's owner holds its number; no voided invoice holds one.
 */
async function numberingInvariant(kv: KeyValueStore, pk: string, first = 1) {
  const items: Item[] = [];
  let after: Awaited<ReturnType<KeyValueStore['query']>>['next'];
  do { const page = await kv.query({ pk, limit: 1000, ...(after ? { after } : {}) }); items.push(...page.items); after = page.next; } while (after);
  const problems: string[] = [];
  const invoices = items.filter(item => item.sk.startsWith('INV#')) as Array<Item & { id: string; status: string; numbering?: { series: string; year: number; sequence: number } }>;
  for (const counter of items.filter(item => item.sk.startsWith('SERCTR#'))) {
    const [, series, year] = counter.sk.split('#');
    const guards = items.filter(item => item.sk.startsWith(`NUM#${series}#${year}#`)).map(item => ({ sequence: Number(item.sk.split('#')[3]), owner: item.owner }));
    const held = invoices.filter(item => item.numbering?.series === series && item.numbering.year === Number(year));
    const range = Array.from({ length: Number(counter.next) - first }, (_, index) => first + index);
    const sorted = (list: number[]) => [...list].sort((a, b) => a - b);
    if (JSON.stringify(sorted(guards.map(guard => guard.sequence))) !== JSON.stringify(range)) problems.push(`${year}: guards ${JSON.stringify(sorted(guards.map(guard => guard.sequence)))}, next ${String(counter.next)}`);
    if (JSON.stringify(sorted(held.map(item => item.numbering!.sequence))) !== JSON.stringify(range)) problems.push(`${year}: held ${JSON.stringify(sorted(held.map(item => item.numbering!.sequence)))}, next ${String(counter.next)}`);
    for (const guard of guards) if (!held.some(item => item.id === guard.owner && item.numbering!.sequence === guard.sequence)) problems.push(`guard ${guard.sequence} is held by no ${String(guard.owner)}`);
  }
  for (const item of invoices) if (item.status === 'voided' && item.numbering) problems.push(`voided ${item.id} holds a number`);
  return problems;
}

/** A Path F company whose series start at `next` (1: a business that has not invoiced this year). */
async function setup(options: { store?: KeyValueStore; artifacts?: ArtifactStore; owner?: string; next?: number; profile?: CompanyFiscalProfile } = {}) {
  const owner = options.owner ?? 'owner';
  const { worker, counter } = countingWorker();
  const entry = harness(options.store, { worker, ...(options.artifacts ? { artifacts: options.artifacts } : {}) });
  apps.push(entry);
  const company = await entry.create(owner, options.profile ? { profile: options.profile, next_invoice_number: options.next ?? 1 } : pathF({ next_invoice_number: options.next ?? 1 }));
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

  it('expected_total is checked in the derivation as of today, before a number is taken: a stale draft is refused unnumbered (§3.8)', async () => {
    let counterReads = 0;
    const store = new MemoryKV({ clock: () => NOW.getTime() });
    const get = store.get.bind(store);
    store.get = async key => { if (key.sk.startsWith('SERCTR#')) counterReads++; return get(key); };
    const h = await setup({ store });
    const stale = await h.create(draft());
    const drafted = (await h.send({ url: `/v1/invoices/${stale.id}`, headers: h.headers() })).json();
    expect(drafted.totals.document_total).toBe('1042.00');
    // The profile changes after the last write: finalizing derives again (no INPS recharge) and the total becomes 1002.00.
    const profile = await h.send({ method: 'PATCH', url: '/v1/company/profile', headers: h.headers(), payload: { forfettario: { inps_recharge: { enabled: false } } } });
    expect(profile.statusCode, profile.body).toBe(200);
    const refused = problem(await h.send({ method: 'POST', url: `/v1/invoices/${stale.id}/finalize`, headers: h.headers(), payload: { expected_total: drafted.totals.document_total } }), 'validation_failed');
    expect(refused.errors).toEqual([expect.objectContaining({ pointer: '/expected_total', code: 'total_mismatch' })]);
    expect(refused.errors[0].detail).toMatch(/Computed: 1002\.00 = lines 1000\.00 \+ recharge 0\.00 \+ stamp duty 2\.00 \+ VAT 0\.00\.$/);
    // Refused in the first derivation: the series counter was never read.
    expect(counterReads).toBe(0);
    // Nothing was numbered or rendered: still a draft, and the next finalize takes number 1.
    expect((await h.send({ url: `/v1/invoices/${stale.id}`, headers: h.headers() })).json()).toMatchObject({ status: 'draft', number: null, version: 1 });
    expect(h.counter.renders).toBe(0);
    const finalized = await h.send({ method: 'POST', url: `/v1/invoices/${stale.id}/finalize`, headers: h.headers(), payload: { expected_total: '1002.00' } });
    expect(finalized.statusCode, finalized.body).toBe(200);
    expect(finalized.json()).toMatchObject({ status: 'finalized', number: '1', totals: { document_total: '1002.00' } });
    expect(finalized.json()).not.toHaveProperty('expected_total');
    expect(counterReads).toBeGreaterThan(0); // the spy sees the counter read of a finalize that numbers
    // The check is never stored; a malformed amount or an unknown member is refused; no body is fine.
    expect((await h.stored(stale.id)).document).not.toHaveProperty('expected_total');
    const other = await h.create(draft());
    expect(problem(await h.send({ method: 'POST', url: `/v1/invoices/${other.id}/finalize`, headers: h.headers(), payload: { expected_total: '1.5' } }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/expected_total' });
    expect(problem(await h.send({ method: 'POST', url: `/v1/invoices/${other.id}/finalize`, headers: h.headers(), payload: { expected: '1002.00' } }), 'validation_failed').errors[0]).toMatchObject({ pointer: '/expected' });
    expect((await h.finalize(other.id)).number).toBe('2');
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
    expect(await h.finalize(floating.id)).toMatchObject({ number: '3', date: '2026-12-07', date_source: 'input', warnings: expect.not.arrayContaining([expect.objectContaining({ code: 'numbering.date_order' })]) });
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

  it('fixes a floating date at finalize, so an invoice reopened and finalized again on a later day keeps its date', async () => {
    const h = await setup();
    const { id } = await h.create(draft());
    expect(await h.finalize(id)).toMatchObject({ number: '1', date: '2026-12-07', date_source: 'input' });
    const later = harness(h.kv, { worker: handle, now: new Date('2026-12-10T10:00:00.000Z') });
    apps.push(later);
    const tenth = context(later, h.company, 'owner');
    expect((await tenth.act(id, 'reopen')).json()).toMatchObject({ status: 'draft', number: '1', date: '2026-12-07', date_source: 'input' });
    expect((await tenth.send({ url: `/v1/invoices/${id}`, headers: tenth.headers() })).json()).toMatchObject({ date: '2026-12-07', derivation_stale: false });
    expect(await tenth.finalize(id)).toMatchObject({ number: '1', date: '2026-12-07' });
  });

  it('refuses a year before the company was created here, whose numbers were given elsewhere (numbering.year_not_open)', async () => {
    // Created on 2026-12-07 with 40 as its next number: a December invoice finalized in January continues from it.
    const h = await setup({ next: 40 });
    const late = await h.create(draft({ date: '2026-12-05' }));
    const january = harness(h.kv, { worker: handle, now: new Date('2027-01-05T10:00:00.000Z') });
    apps.push(january);
    expect(await context(january, h.company, 'owner').finalize(late.id)).toMatchObject({ number: '40', date: '2026-12-05' });
    // A company created on 2027-01-05: its 2026 numbers are unknown; its 2027 ones start where sign-up said.
    const newcomer = context(january, await january.create('newcomer', pathF({ next_invoice_number: 3 })), 'newcomer');
    const december = await newcomer.create(draft({ date: '2026-12-31' }));
    expect(problem(await newcomer.act(december.id, 'finalize'), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/date', code: 'numbering.year_not_open' })]);
    expect(await newcomer.finalize((await newcomer.create(draft({ date: '2027-01-04' }))).id)).toMatchObject({ number: '3' });
    expect((await newcomer.send({ url: `/v1/invoices/${december.id}`, headers: newcomer.headers() })).json()).toMatchObject({ status: 'draft', number: null });
  });

  it('is refused to roles and keys without invoices.finalize (§5.2)', async () => {
    const h = await setup();
    await h.join(h.company, 'viewer-1', 'viewer');
    await h.join(h.company, 'accountant-1', 'accountant');
    const { id } = await h.create(draft());
    for (const sub of ['viewer-1', 'accountant-1']) problem(await h.send({ method: 'POST', url: `/v1/invoices/${id}/finalize`, headers: h.as(sub, { 'openfatture-company': h.company.id, 'openfatture-mode': 'test' }) }), 'permission_denied');
    const reader = h.key({ account: h.company.account, company: h.company.id }, 'test', ['invoices:read']);
    problem(await h.send({ method: 'POST', url: `/v1/invoices/${id}/finalize`, headers: h.as(reader) }), 'permission_denied');
    const drafts = h.key({ account: h.company.account, company: h.company.id }, 'test', ['invoices:write']);
    problem(await h.send({ method: 'POST', url: `/v1/invoices/${id}/finalize`, headers: h.as(drafts) }), 'permission_denied');
    const writer = h.key({ account: h.company.account, company: h.company.id }, 'test', ['invoices:issue']);
    // Another company's owner, and this company's other mode, find no such invoice.
    const created = await h.send({ method: 'POST', url: '/v1/companies', headers: h.as('stranger'), payload: pathF() });
    expect(created.statusCode, created.body).toBe(201);
    const stranger = created.json() as Company;
    const theirs = (target: string, path: string, method: 'GET' | 'POST' = 'POST') => h.send({ method, url: `/v1/invoices/${target}${path}`, headers: h.as('stranger', { 'openfatture-company': stranger.id, 'openfatture-mode': 'test' }) });
    problem(await theirs(id, '/finalize'), 'resource_not_found');
    expect((await h.send({ method: 'POST', url: `/v1/invoices/${id}/finalize`, headers: h.as(writer) })).statusCode).toBe(200);
    for (const [path, method] of [['/xml', 'GET'], ['/reopen', 'POST'], ['/void', 'POST']] as const) problem(await theirs(id, path, method), 'resource_not_found');
    problem(await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers('live') }), 'resource_not_found');
    problem(await h.send({ method: 'POST', url: `/v1/invoices/${id}/void`, headers: h.headers('live') }), 'resource_not_found');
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
    const url = `/v1/invoices/${other.id}`;
    const moved = await h.send({ method: 'PATCH', url, headers: h.headers(), payload: { series: 'FV' } });
    expect(problem(moved, 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/series', code: 'numbering.series_held' })]);
    const cleared = await h.send({ method: 'PATCH', url, headers: h.headers(), payload: { series: null } });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(cleared.json()).toMatchObject({ number: 'B001/2026', series: 'B', review_hash: expect.any(String) });
    const final = await h.send({ method: 'POST', url: url + '/finalize', headers: h.headers(), payload: { expected_review_hash: cleared.json().review_hash } });
    expect(final.statusCode, final.body).toBe(200);
    expect(final.json()).toMatchObject({ number: 'B001/2026', series: 'B', review_hash: cleared.json().review_hash });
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

  it('counts a live number as issued once its XML is downloaded: no reopen and no void after that', async () => {
    const h = await setup();
    await h.activate();
    const { id } = await h.create(draft(), 'live');
    const invoice = await h.finalize(id, 'live');
    expect(invoice.artifacts.canonical.downloaded_at).toBeNull();
    expect((await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers('live') })).statusCode).toBe(200);
    const read = async () => (await h.send({ url: `/v1/invoices/${id}`, headers: h.headers('live') })).json();
    expect(invoice.exported_at).toBeNull();
    expect(await read()).toMatchObject({ status: 'finalized', number: '1', version: 3, exported_at: NOW.toISOString(), artifacts: { canonical: { sha256: invoice.artifacts.canonical.sha256, downloaded_at: NOW.toISOString() } } });
    problem(await h.act(id, 'reopen', 'live'), 'invoice_exported');
    problem(await h.act(id, 'void', 'live'), 'invoice_exported');
    // A second download changes nothing; the audit record names the bytes that left.
    expect((await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers('live') })).statusCode).toBe(200);
    expect((await read()).version).toBe(3);
    expect((h.kv as MemoryKV).snapshot().filter(item => item.action === 'invoice.export').map(item => item.details)).toEqual([{ artifact: 'canonical', number: '1', sha256: invoice.artifacts.canonical.sha256 }]);
    // SdI rejected the file sent by hand: it was never issued, so it reopens (with the reason) under its number and date,
    // and is finalized again; it still never voids, and its number is never given again.
    const reopened = await h.send({ method: 'POST', url: `/v1/invoices/${id}/reopen`, headers: h.headers('live'), payload: { reason: 'sdi_rejected' } });
    expect(reopened.statusCode, reopened.body).toBe(200);
    expect(reopened.json()).toMatchObject({ status: 'draft', number: '1', date: invoice.date, revision: 2 });
    problem(await h.act(id, 'void', 'live'), 'invoice_exported');
    expect((h.kv as MemoryKV).snapshot().filter(item => item.action === 'invoice.reopen').map(item => item.details)).toEqual([{ number: '1', revision: 2, reason: 'sdi_rejected', exported_at: NOW.toISOString() }]);
    // Same number, same date: the date is held.
    const patch = (payload: object) => h.send({ method: 'PATCH', url: `/v1/invoices/${id}`, headers: h.headers('live'), payload });
    for (const date of ['2026-12-01', null]) {
      const { errors } = problem(await patch({ date }), 'validation_failed');
      expect(errors).toEqual([expect.objectContaining({ pointer: '/date', code: 'numbering.date_held' })]);
      expect(errors[0].detail).toContain(invoice.date);
      expect(errors[0].detail).not.toContain('{');
    }
    expect((await patch({ notes: ['Corretta dopo lo scarto'] })).statusCode).toBe(200);
    // The corrected file is a new hand-out: gated and audited again.
    const corrected = await h.finalize(id, 'live');
    expect(corrected).toMatchObject({ number: '1', revision: 2, date: invoice.date, exported_at: NOW.toISOString(), artifacts: { canonical: { downloaded_at: null } } });
    expect(corrected.artifacts.canonical.sha256).not.toBe(invoice.artifacts.canonical.sha256);
    // Not handed out yet: it reopens without a reason, still never voids, and finalizes again.
    expect((await h.act(id, 'reopen', 'live')).json()).toMatchObject({ status: 'draft', revision: 3, exported_at: NOW.toISOString() });
    problem(await h.act(id, 'void', 'live'), 'invoice_exported');
    expect((await h.finalize(id, 'live')).artifacts.canonical.sha256).toBe(corrected.artifacts.canonical.sha256);
    await h.join(h.company, 'viewer-2', 'viewer');
    problem(await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.as('viewer-2', { 'openfatture-company': h.company.id, 'openfatture-mode': 'live' }) }), 'permission_denied');
    expect((await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers('live') })).statusCode).toBe(200);
    const exports = (h.kv as MemoryKV).snapshot().filter(item => item.action === 'invoice.export').map(item => item.details!);
    expect(exports).toHaveLength(2);
    expect(exports).toEqual(expect.arrayContaining([{ artifact: 'canonical', number: '1', sha256: invoice.artifacts.canonical.sha256 }, { artifact: 'canonical', number: '1', sha256: corrected.artifacts.canonical.sha256 }]));
    problem(await h.act(id, 'void', 'live'), 'invoice_exported');
    expect(problem(await h.send({ method: 'POST', url: `/v1/invoices/${id}/reopen`, headers: h.headers('live'), payload: { reason: 'other' } }), 'validation_failed').errors).toEqual([expect.objectContaining({ pointer: '/reason', code: 'invalid_value' })]);
    // Test-mode files carry the test marker and are never sent: downloading one changes nothing.
    const test = await h.create(draft());
    await h.finalize(test.id);
    expect((await h.send({ url: `/v1/invoices/${test.id}/xml`, headers: h.headers() })).statusCode).toBe(200);
    expect((await h.act(test.id, 'reopen')).json()).toMatchObject({ status: 'draft', version: 3 });
  });

  it('leaves the first live download, which fixes the number, to those who may finalize; HEAD is not served', async () => {
    const h = await setup();
    await h.activate();
    await h.join(h.company, 'viewer-1', 'viewer');
    await h.join(h.company, 'accountant-1', 'accountant');
    const { id } = await h.create(draft(), 'live');
    await h.finalize(id, 'live');
    const as = (credential: string) => (credential.startsWith('of_') ? h.as(credential) : h.as(credential, { 'openfatture-company': h.company.id, 'openfatture-mode': 'live' }));
    const reader = h.key({ account: h.company.account, company: h.company.id }, 'live', ['invoices:read']);
    const xml = (credential: string) => h.send({ url: `/v1/invoices/${id}/xml`, headers: as(credential) });
    for (const credential of ['viewer-1', 'accountant-1', reader]) problem(await xml(credential), 'permission_denied');
    expect((await h.send({ method: 'HEAD', url: `/v1/invoices/${id}/xml`, headers: h.headers('live') })).statusCode).toBe(404);
    expect((await h.send({ url: `/v1/invoices/${id}`, headers: h.headers('live') })).json()).toMatchObject({ version: 2, artifacts: { canonical: { downloaded_at: null } } });
    // An issuer's key hands it out; from then on every reader downloads it.
    expect((await xml(h.key({ account: h.company.account, company: h.company.id }, 'live', ['invoices:issue']))).statusCode).toBe(200);
    for (const credential of ['viewer-1', 'accountant-1', reader]) expect((await xml(credential)).statusCode).toBe(200);
    // A test credential never sees the live invoice.
    problem(await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers('test') }), 'resource_not_found');
    problem(await h.send({ method: 'POST', url: `/v1/invoices/${id}/reopen`, headers: h.headers('test') }), 'resource_not_found');
  });
});

describe('read-only PDF downloads', () => {
  it('uses the saved revision, refuses stale drafts and never exports XML or consumes a number', async () => {
    const h = await setup();
    await h.activate();
    const { id } = await h.create(draft(), 'live');
    const base = '/v1/invoices/' + id;
    const reader = h.key({ account: h.company.account, company: h.company.id }, 'live', ['invoices:read']);
    const get = (path: string, version: string, extra = {}) => h.send({ url: base + path, headers: h.as(reader, { 'if-match': version, ...extra }) });
    problem(await get('/pdf', '"1"'), 'invoice_not_finalized');
    problem(await get('/proforma.pdf', '"9"'), 'precondition_failed');
    const proforma = await get('/proforma.pdf?redirect=false', '"1"');
    expect(proforma.statusCode).toBe(200);
    expect(proforma.headers).toMatchObject({ 'openfatture-artifact': 'proforma', 'cache-control': 'private, no-store',
      'content-disposition': 'attachment; filename="Pro-forma-' + id.slice(-8) + '.pdf"', 'content-type': 'application/pdf' });
    expect(proforma.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await h.stored(id, 'live')).record).toMatchObject({ status: 'draft', version: 1 });
    const numbered = await h.finalize(id, 'live');
    expect(numbered.number).toBe('1');
    const before = (await h.stored(id, 'live')).record;
    problem(await get('/proforma.pdf', '"2"'), 'invoice_not_draft');
    problem(await get('/pdf', '"1"'), 'precondition_failed');
    const file = await get('/pdf', '"2"', { 'accept-language': 'en' });
    expect(file.statusCode).toBe(200);
    expect(file.headers).toMatchObject({ 'openfatture-artifact': 'pdf', 'cache-control': 'private, no-store',
      'content-language': 'en', 'content-disposition': 'attachment; filename="FV-2026-1.pdf"', 'content-type': 'application/pdf' });
    expect(file.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    expect(file.rawPayload.subarray(-16).toString().trimEnd()).toMatch(/%%EOF$/);
    expect((await h.stored(id, 'live')).record).toEqual(before);
    problem(await get('/xml', '"2"'), 'permission_denied');
    problem(await h.send({ url: base + '/pdf', headers: h.headers('test') }), 'resource_not_found');
    expect((await h.send({ method: 'HEAD', url: base + '/pdf', headers: h.headers('live') })).statusCode).toBe(404);
    expect((await h.act(id, 'void', 'live')).statusCode).toBe(200);
    problem(await get('/pdf', '*'), 'invoice_not_finalized');
  });

  it('keeps the original address after an edit, redirects only to a short-lived PDF and never trusts a corrupted source', async () => {
    const memory = new MemoryArtifacts();
    const saved: Buffer[] = [];
    const artifacts: ArtifactStore = {
      putRender: input => memory.putRender(input), read: key => memory.read(key), exists: key => memory.exists(key),
      putPdf: async ({ company, livemode, bytes }) => {
        saved.push(bytes);
        const digest = createHash('sha256').update(bytes).digest('hex');
        return { key: (livemode ? '' : 'test/') + 'downloads/pdf/' + company + '/' + digest + '.pdf', sha256: digest, bytes: bytes.length };
      },
      downloadUrl: async (key, name, seconds) => 'https://workspace.example.invalid/' + key + '?ttl=' + seconds + '&file=' + name,
    };
    const h = await setup({ artifacts });
    const { id } = await h.create(draft());
    const stale = await h.create(draft());
    const get = (path: string) => h.send({ url: '/v1/invoices/' + path, headers: h.headers() });
    const numbered = await h.finalize(id);
    const link = await get(id + '/pdf?redirect=false');
    expect(link.statusCode).toBe(200);
    const digest = createHash('sha256').update(saved[0]).digest('hex');
    const url = 'https://workspace.example.invalid/test/downloads/pdf/' + h.company.id + '/' + digest + '.pdf?ttl=300&file=TEST-FV-2026-1.pdf';
    expect(link.json()).toEqual({ object: 'artifact_link', artifact: 'pdf', file_name: 'TEST-FV-2026-1.pdf', sha256: digest, url,
      expires_at: new Date(NOW.getTime() + 300_000).toISOString() });
    const proforma = await get(stale.id + '/proforma.pdf?redirect=false');
    expect(proforma.json()).toMatchObject({ artifact: 'proforma', file_name: 'TEST-Pro-forma-' + stale.id.slice(-8) + '.pdf' });
    const draftDownload = await get(stale.id + '/proforma.pdf');
    expect(draftDownload.statusCode).toBe(302);
    expect(draftDownload.headers).toMatchObject({
      location: proforma.json().url, 'openfatture-artifact': 'proforma', 'cache-control': 'private, no-store',
    });
    expect(saved[1].equals(saved[2])).toBe(true);
    const change = await h.send({ method: 'PATCH', url: '/v1/company/profile', headers: h.headers(), payload: { seat: { street_number: '972' } } });
    expect(change.statusCode, change.body).toBe(200);
    expect(problem(await get(stale.id + '/proforma.pdf'), 'validation_failed').errors[0].code).toBe('draft_stale');
    const redirected = await get(id + '/pdf');
    expect(redirected.statusCode).toBe(302);
    expect(redirected.headers).toMatchObject({ location: url, 'openfatture-artifact': 'pdf', 'cache-control': 'private, no-store' });
    expect(saved[0].equals(saved[3])).toBe(true);
    const key = 'test/renders/' + h.company.id + '/' + numbered.artifacts.canonical.sha256 + '.xml';
    memory.objects.set(key, memory.objects.get(key)!.replace('Consulenza', 'xxxxxxxxxx'));
    problem(await get(id + '/pdf'), 'internal_error');
    expect(saved).toHaveLength(4);
  });

  it('does not release an outdated PDF if an edit races the worker', async () => {
    let race = async () => {};
    const entry = harness(undefined, { worker: async request => { if (request.op === 'pdf') await race(); return handle(request); } });
    apps.push(entry);
    const h = context(entry, await entry.create('owner', pathF()), 'owner');
    const { id } = await h.create(draft());
    race = async () => { await h.finalize(id); };
    problem(await h.send({ url: '/v1/invoices/' + id + '/proforma.pdf', headers: h.headers() }), 'precondition_failed');
  });
});

describe('the XML artifact and the summary', () => {
  it('redirects to a short-lived download link where the store has one', async () => {
    const memory = new MemoryArtifacts();
    const links: Array<{ key: string; name: string; seconds: number }> = [];
    const artifacts: ArtifactStore = { putRender: input => memory.putRender(input), read: async () => undefined, exists: key => memory.exists(key), downloadUrl: async (key, name, seconds) => { links.push({ key, name, seconds }); return `https://workspace.example.invalid/${key}?signed`; } };
    const h = await setup({ artifacts });
    const { id } = await h.create(draft());
    const invoice = await h.finalize(id);
    const response = await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers() });
    expect(response.statusCode, response.body).toBe(302);
    expect(response.headers).toMatchObject({ 'openfatture-artifact': 'canonical', location: `https://workspace.example.invalid/test/renders/${h.company.id}/${invoice.artifacts.canonical.sha256}.xml?signed` });
    expect(response.body).toBe('');
    expect(links).toEqual([{ key: `test/renders/${h.company.id}/${invoice.artifacts.canonical.sha256}.xml`, name: 'FV-2026-1.xml', seconds: 300 }]);
    expect(memory.objects.size).toBe(1);
    // The link as JSON, for a browser app: its fetch cannot follow the redirect to the storage host, a navigation can.
    const link = await h.send({ url: `/v1/invoices/${id}/xml?redirect=false`, headers: h.headers() });
    expect(link.statusCode, link.body).toBe(200);
    expect(link.headers).toMatchObject({ 'content-type': 'application/json; charset=utf-8', 'openfatture-artifact': 'canonical' });
    expect(link.json()).toEqual({ object: 'artifact_link', artifact: 'canonical', url: response.headers.location, file_name: 'FV-2026-1.xml', expires_at: new Date(NOW.getTime() + 300_000).toISOString() });
    problem(await h.send({ url: `/v1/invoices/${id}/xml?redirect=no`, headers: h.headers() }), 'invalid_request');
    // A file the bucket's lifecycle expired (test mode: 90 days) is a clear 410, never a dead link; one missing before
    // then is a server error, which alarms.
    memory.objects.clear();
    problem(await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers() }), 'internal_error');
    const later = harness(h.kv, { worker: handle, artifacts, now: new Date(NOW.getTime() + 90 * 86_400_000) });
    apps.push(later);
    problem(await context(later, h.company, 'owner').send({ url: `/v1/invoices/${id}/xml`, headers: h.headers() }), 'artifact_unavailable');
    expect(links).toHaveLength(2);
  });

  it('marks a live file as handed out only once its link is signed: a failed signing hands out and marks nothing', async () => {
    const memory = new MemoryArtifacts();
    let failures = 1;
    const artifacts: ArtifactStore = { putRender: input => memory.putRender(input), read: key => memory.read(key), exists: key => memory.exists(key), downloadUrl: async key => { if (failures-- > 0) throw new Error('No credentials'); return `https://workspace.example.invalid/${key}?signed`; } };
    const h = await setup({ artifacts });
    await h.activate();
    const { id } = await h.create(draft(), 'live');
    await h.finalize(id, 'live');
    problem(await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers('live') }), 'internal_error');
    expect((await h.send({ url: `/v1/invoices/${id}`, headers: h.headers('live') })).json()).toMatchObject({ version: 2, artifacts: { canonical: { downloaded_at: null } } });
    expect((await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers('live') })).statusCode).toBe(302);
    expect((await h.send({ url: `/v1/invoices/${id}`, headers: h.headers('live') })).json()).toMatchObject({ version: 3, artifacts: { canonical: { downloaded_at: NOW.toISOString() } } });
  });

  it('answers 503 when the store cannot say whether the file is kept (S3 throttling or 5xx)', async () => {
    const memory = new MemoryArtifacts();
    const failures = [
      Object.assign(new Error('SlowDown'), { $metadata: { httpStatusCode: 503 } }), Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
      Object.assign(new Error('timed out'), { name: 'TimeoutError' }), Object.assign(new Error('throttled'), { $retryable: { throttling: true } }),
    ];
    const artifacts: ArtifactStore = { putRender: input => memory.putRender(input), read: key => memory.read(key), downloadUrl: async () => undefined, exists: async () => { throw failures.shift()!; } };
    const h = await setup({ artifacts });
    const { id } = await h.create(draft());
    await h.finalize(id);
    for (let index = 0; index < 4; index++) {
      const response = await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers() });
      problem(response, 'service_unavailable');
      expect(response.headers['retry-after']).toBe('1');
    }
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
        // The transmission statuses (PR-35), none sent here.
        ...['submitting', 'submitted', 'delivered', 'not_delivered', 'rejected', 'transmission_failed'].map(status => ({ status, count: 0, document_total: '0.00', revenue_effect: '0.00' })),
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

describe('the golden cases through the API (FISC-05)', () => {
  it('finalizes every golden invoice into XML byte-identical to the library\'s render of the stored invoice', { timeout: 600_000 }, async () => {
    const companies = new Map<string, Awaited<ReturnType<typeof setup>>>();
    const checked: string[] = [];
    for (const golden of GOLDEN_CASES) {
      // A prepared transmission belongs to its sender. A correction must be created on its original.
      if (golden.transmission) continue;
      const profileKey = JSON.stringify(golden.profile);
      const h = companies.get(profileKey) ?? await setup({ profile: golden.profile });
      companies.set(profileKey, h);
      const { date: _date, ...input } = golden.input;
      if (input.type === 'credit_note' || input.document_type === 'TD04') {
        const refused = await h.send({ method: 'POST', url: '/v1/invoices', headers: h.headers(), payload: {
          ...input, customer: business(), date: '2026-12-07', related_document: { number: '1', date: '2026-12-01' },
        } });
        expect(refused.statusCode, golden.name).toBe(422);
        expect(refused.json().errors).toContainEqual(expect.objectContaining({ code: 'document_type.not_available' }));
        continue;
      }
      const { id } = await h.create({ ...input, customer: golden.context?.customer ?? business(), date: '2026-12-01' });
      const invoice = await h.finalize(id);
      const response = await h.send({ url: `/v1/invoices/${id}/xml`, headers: h.headers() });
      expect(response.statusCode, `${golden.name}: ${response.body}`).toBe(200);
      const { document, profile } = await h.stored(id);
      const library = renderInvoice({ invoice: document, issuer: profile, number: invoice.number, mode: 'test' });
      expect(library.ok, golden.name).toBe(true);
      expect(response.body, golden.name).toBe(library.ok ? library.xml : '');
      expect(sha256(response.body), golden.name).toBe(invoice.artifacts.canonical.sha256);
      checked.push(golden.name);
    }
    expect(checked).toEqual(expect.arrayContaining(['srl-22', 'srl-foreign-business', 'forfettario-foreign-consumer', 'professional-cassa-exempt-references',
      'srl-advance', 'srl-travel-margin', 'srl-travel-non-taxable', 'srl-other-exempt']));
    expect(GOLDEN_CASES.filter(entry => !checked.includes(entry.name)).map(entry => entry.name).sort()).toEqual(['credit-note', 'forfettario-aruba', 'srl-travel-credit']);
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
    const client = { send: async (command: { input: unknown }) => {
      sent.push(command.input);
      if (command.constructor.name === 'GetObjectCommand') return { Body: { transformToByteArray: async () => Buffer.from('<a>è</a>') }, ContentLength: 9 };
      return {};
    }, config: { credentials: async () => ({ accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret', sessionToken: 'token/+=' }), region: async () => 'eu-south-1' } };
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
      'response-content-disposition': 'attachment; filename="FV-2026-1_x.xml"', 'response-content-type': 'application/octet-stream', 'response-cache-control': 'private, no-store',
    });
    expect(await store.read(stored.key)).toBe('<a>è</a>');
    const bytes = Buffer.from('%PDF-1.3');
    const pdf = await store.putPdf!({ company, livemode: true, bytes });
    expect(pdf.key).toBe('downloads/pdf/' + company + '/' + sha256('%PDF-1.3') + '.pdf');
    expect(sent.at(-1)).toMatchObject({ Key: pdf.key, ContentDisposition: 'attachment', CacheControl: 'private, no-store',
      Body: bytes, ContentType: 'application/pdf', ChecksumSHA256: Buffer.from(pdf.sha256, 'hex').toString('base64') });
    for (const invalid of [pdf.key, '../' + stored.key, 'sdi/incoming/' + company + '/' + stored.sha256 + '.xml']) {
      await expect(store.read(invalid)).rejects.toThrow(RangeError);
    }
    await expect(store.putRender({ company: 'cmp_../x', livemode: true, xml: 'x' })).rejects.toThrow(RangeError);
  });

  it('tells a kept object from an expired one with a HEAD (403 without s3:ListBucket, 404 with it)', async () => {
    const answers: Array<number | undefined> = [undefined, 404, 403, 500];
    const client = { send: async () => { const status = answers.shift(); if (status === undefined) return {}; throw Object.assign(new Error(`S3 ${status}`), { $metadata: { httpStatusCode: status } }); }, config: {} };
    const store = s3Artifacts('openfatture-workspace', client as never);
    expect(await store.exists('renders/x.xml')).toBe(true);
    expect(await store.exists('renders/x.xml')).toBe(false);
    expect(await store.exists('renders/x.xml')).toBe(false);
    await expect(store.exists('renders/x.xml')).rejects.toThrow('S3 500');
  });

  it('needs WORKSPACE_BUCKET when hosted, and keeps renders in memory locally', () => {
    expect(() => artifactsFromEnv({ AWS_LAMBDA_FUNCTION_NAME: 'api' })).toThrow(/WORKSPACE_BUCKET/);
    expect(() => artifactsFromEnv({ NODE_ENV: 'production' })).toThrow(/WORKSPACE_BUCKET/);
    // A durable ledger with renders in a process's memory would lose the files of records that outlive it.
    expect(() => artifactsFromEnv({ TABLE_NAME: 'Ledger' })).toThrow(/WORKSPACE_BUCKET/);
    expect(artifactsFromEnv({})).toBeInstanceOf(MemoryArtifacts);
    expect(artifactsFromEnv({ WORKSPACE_BUCKET: 'b', AWS_REGION: 'eu-south-1' })).not.toBeInstanceOf(MemoryArtifacts);
  });
});

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
it.runIf(process.env.CI === 'true')('runs on DynamoDB Local in CI', () => expect(endpoint).toBeTruthy());
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());
// The interleavings ARCH-05 and FISC-09 must survive, forced at the consistent read of the counter, on both back ends.
const backends: Array<[string, () => HookedMemory | HookedDynamo]> = [
  ['in memory', () => new HookedMemory({ clock: () => NOW.getTime() })],
  ...(endpoint ? [['on DynamoDB Local', () => new HookedDynamo({ table: ledger!.table, client: ledger!.client, clock: () => NOW.getTime() })] as [string, () => HookedDynamo]] : []),
];
describe.each(backends)('numbering under interleavings, %s', (_name, store) => {
  const company = async () => {
    const kv = store();
    const h = await setup({ store: kv, owner: `race-${Math.random().toString(36).slice(2, 8)}` });
    return { kv, h, invariant: () => numberingInvariant(kv, partition(h.scope('test'))) };
  };

  it('a finalize that read the counter before a void of the highest number takes the freed number: no gap', { timeout: 120_000 }, async () => {
    const { kv, h, invariant } = await company();
    const [a, b, c] = [await h.create(draft()), await h.create(draft()), await h.create(draft())];
    await h.finalize(a.id);
    await h.finalize(b.id);
    let voided = 0;
    kv.hooks.push({ match: isCounter, run: async () => { voided = (await h.act(b.id, 'void')).statusCode; } });
    expect(await h.finalize(c.id)).toMatchObject({ number: '2' });
    expect(voided).toBe(200);
    expect(await invariant()).toEqual([]);
    expect((await h.finalize((await h.create(draft())).id)).number).toBe('3');
  });

  it('a void that read the counter before another finalize took the next number is 409 void_not_highest', { timeout: 120_000 }, async () => {
    const { kv, h, invariant } = await company();
    const [a, b] = [await h.create(draft()), await h.create(draft())];
    await h.finalize(a.id);
    let taken = '';
    kv.hooks.push({ match: isCounter, run: async () => { taken = (await h.finalize(b.id)).number; } });
    problem(await h.act(a.id, 'void'), 'void_not_highest');
    expect(taken).toBe('2');
    expect(await invariant()).toEqual([]);
  });

  it('a finalize that read the counter before a reopened invoice moved its date tries again: the last date never goes back', { timeout: 120_000 }, async () => {
    const { kv, h, invariant } = await company();
    const a = await h.create(draft({ date: '2026-12-01' })), b = await h.create(draft({ date: '2026-12-03' }));
    await h.finalize(a.id);
    await h.finalize(b.id);
    expect((await h.act(a.id, 'reopen')).statusCode).toBe(200);
    expect((await h.send({ method: 'PATCH', url: `/v1/invoices/${a.id}`, headers: h.headers(), payload: { date: '2026-12-06' } })).statusCode).toBe(200);
    const c = await h.create(draft({ date: '2026-12-04' }));
    kv.hooks.push({ match: isCounter, run: async () => expect((await h.act(a.id, 'finalize')).statusCode).toBe(200) });
    const third = await h.finalize(c.id);
    expect(third).toMatchObject({ number: '3', warnings: expect.arrayContaining([expect.objectContaining({ code: 'numbering.date_order' })]) });
    expect(await kv.get(keys.seriesCounter(h.scope('test'), (await h.stored(c.id)).record.numbering!.series, 2026))).toMatchObject({ next: 4, last_date: '2026-12-06' });
    expect(await invariant()).toEqual([]);
  });

  it('a void keeps a later date a reopened invoice set, so a back-dated finalize is still warned', { timeout: 120_000 }, async () => {
    const { h, invariant } = await company();
    const a = await h.create(draft({ date: '2026-12-01' })), b = await h.create(draft({ date: '2026-12-03' }));
    await h.finalize(a.id);
    await h.finalize(b.id);
    expect((await h.act(a.id, 'reopen')).statusCode).toBe(200);
    expect((await h.send({ method: 'PATCH', url: `/v1/invoices/${a.id}`, headers: h.headers(), payload: { date: '2026-12-06' } })).statusCode).toBe(200);
    await h.finalize(a.id);
    expect((await h.act(b.id, 'void')).statusCode).toBe(200);
    const c = await h.finalize((await h.create(draft({ date: '2026-12-02' }))).id);
    expect(c).toMatchObject({ number: '2', warnings: expect.arrayContaining([expect.objectContaining({ code: 'numbering.date_order' })]) });
    // Voiding the highest number whose own date is the latest gives back the date from before it.
    const d = await h.finalize((await h.create(draft({ date: '2026-12-07' }))).id);
    expect(d.number).toBe('3');
    expect((await h.act(d.id, 'void')).statusCode).toBe(200);
    expect(await h.kv.get(keys.seriesCounter(h.scope('test'), (await h.stored(c.id)).record.numbering!.series, 2026))).toMatchObject({ next: 3, last_date: '2026-12-06' });
    expect(await invariant()).toEqual([]);
  });

  it('a void never sets the last date below a reopened lower number finalized again on an earlier date than the last', { timeout: 120_000 }, async () => {
    const { h, invariant } = await company();
    const a = await h.create(draft({ date: '2026-12-01' })), b = await h.create(draft({ date: '2026-12-05' }));
    await h.finalize(a.id);
    await h.finalize(b.id);
    expect((await h.act(a.id, 'reopen')).statusCode).toBe(200);
    expect((await h.send({ method: 'PATCH', url: `/v1/invoices/${a.id}`, headers: h.headers(), payload: { date: '2026-12-04' } })).statusCode).toBe(200);
    await h.finalize(a.id);
    expect((await h.act(b.id, 'void')).statusCode).toBe(200);
    const series = (await h.stored(a.id)).record.numbering!.series;
    expect(await h.kv.get(keys.seriesCounter(h.scope('test'), series, 2026))).toMatchObject({ next: 2, last_date: '2026-12-04', held_last_date: '2026-12-04' });
    expect(await h.finalize((await h.create(draft({ date: '2026-12-02' }))).id)).toMatchObject({ number: '2', warnings: expect.arrayContaining([expect.objectContaining({ code: 'numbering.date_order' })]) });
    expect(await invariant()).toEqual([]);
  });

  it('reopen and void try a transiently cancelled transaction again, and answer 503 when it does not clear', { timeout: 120_000 }, async () => {
    const { kv, h, invariant } = await company();
    const a = await h.create(draft()), b = await h.create(draft());
    await h.finalize(a.id);
    await h.finalize(b.id);
    kv.transient = 2;
    expect((await h.act(b.id, 'void')).statusCode).toBe(200);
    kv.transient = 2;
    expect((await h.act(a.id, 'reopen')).statusCode).toBe(200);
    kv.transient = 99;
    const response = await h.act(a.id, 'void');
    expect(problem(response, 'service_unavailable').retryable).toBe(true);
    expect(response.headers['retry-after']).toBe('1');
    kv.transient = 0;
    expect(await invariant()).toEqual([]);
  });
});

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
    expect(await numberingInvariant(h.kv, partition(h.scope('test')))).toEqual([]);
    console.info(`50 concurrent finalizes: ${requests} requests (${unavailable} answered 503), ${used} renders`);
  });
});

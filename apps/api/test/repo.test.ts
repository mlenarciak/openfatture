import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryKV, TransactionConflictError, TransactionInProgressError, when, type Item, type KeyValueStore, type WriteOp } from '@openfatture/storage';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { createPresetProfile } from '@openfatture/domain/presets';
import {
  accountItem, accountScope, claimGuard, companyItem, CursorCodec, gsi1, gsi2, guards, InvalidCursorError, InvalidKeyError, keys, listPartition, operatorQueue,
  profileItem, releaseGuard, Repository, shardOf, sharedStamp, stampOf, tenantScope, UnitOfWork, type Administration, type Mode, type TenantScope,
} from '../src/repo/index.js';
import { ulid } from '../src/v1/context.js';

// PR-14 acceptance (plan §8.2): tenant, account and mode isolation; signed cursors; unit-of-work atomicity. Each
// suite runs on MemoryKV and, when OPENFATTURE_DYNAMODB_ENDPOINT is set (always in CI), on DynamoDB Local.
const T0 = Date.UTC(2026, 11, 7, 9);
const id = (prefix: string, seed: number) => `${prefix}_${ulid(T0 + seed, new Uint8Array(10).fill(seed % 256))}`;
const scopeOf = (account: number, company: number, mode: Mode) => tenantScope({ account: id('acct', account), company: id('cmp', company), mode });
const timestamps = { created: '2026-12-07T09:00:00.000Z', updated: '2026-12-07T09:00:00.000Z', version: 1 };
const actor = { type: 'user', subject: 'synthetic-user-1' } as const;
const codec = new CursorCodec(Buffer.alloc(32, 7));
const created = { event: { type: 'customer.created' as const, object: { object: 'customer' } }, audit: { action: 'customer.create', target: 'test' } };

/** Creates a company the way PR-25 will (§4.7): account, company metadata and the profile of the scope's mode, in one unit. */
async function createCompany(repository: Repository, scope: TenantScope) {
  const absent = { when: when.itemAbsent };
  await repository.unitOfWork(scope, actor, { administer: 'account' })
    .put(accountItem(scope, { object: 'account', id: scope.account, name: 'Studio Sintetico', kind: 'standard', ...timestamps }), absent)
    .put(companyItem(scope, { object: 'company', id: scope.company, account: scope.account, display_name: 'Sintetica', sandbox_only: false, live_status: 'inactive', vat_verification: { state: 'unverified' }, ...timestamps }), absent)
    .put(profileItem(scope, { object: 'fiscal_profile', company: scope.company, livemode: scope.mode === 'live', profile: createPresetProfile('forfettario_professional'), updated: timestamps.updated, version: 1 }), absent)
    .commit({ event: { type: 'company.created', object: { object: 'company', id: scope.company } }, audit: { action: 'company.create', target: scope.company } });
}

/** A company with draft invoices listed on GSI1 (date, then the padded number). */
async function seed(repository: Repository, scope: TenantScope, invoices: number[]) {
  await createCompany(repository, scope);
  const uow = repository.unitOfWork(scope, actor);
  for (const n of invoices) {
    const invoice = id('inv', n);
    uow.put({ ...keys.entity(scope, 'INV', invoice), ...gsi1(scope, 'INV', ['2026-12-07', n], invoice), tenant: stampOf(scope), object: 'invoice', id: invoice, status: 'draft' });
  }
  await uow.commit({ event: { type: 'invoice.created', object: { object: 'invoice' } }, audit: { action: 'invoice.create', target: 'seed' } });
}

const backends: Array<[string, () => Promise<KeyValueStore>]> = [['MemoryKV', async () => new MemoryKV({ clock: () => T0 })]];
const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
// CI always provides DynamoDB Local: never let these suites fall back to memory alone there.
it.runIf(process.env.CI === 'true')('runs on DynamoDB Local in CI', () => expect(endpoint).toBeTruthy());
let ledger: Awaited<ReturnType<typeof createLocalLedger>> | undefined;
if (endpoint) backends.push(['DynamoKV (DynamoDB Local)', async () => new DynamoKV({ table: ledger!.table, client: ledger!.client, clock: () => T0 })]);
beforeAll(async () => { if (endpoint) ledger = await createLocalLedger(endpoint); });
afterAll(async () => ledger?.drop());

describe.each(backends)('repository on %s', (_name, store) => {
  it('a cross-tenant, cross-account or cross-mode probe is not found, for reads and lists alike', async () => {
    const repository = new Repository(await store(), { clock: () => T0 });
    let seeded = 0;
    // Scopes differ in at least one of account, company and mode; IDs come from the other scope's own data.
    const scopes = fc.tuple(fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 3 }), fc.constantFrom<Mode>('test', 'live'));
    await fc.assert(fc.asyncProperty(scopes, scopes, fc.integer({ min: 1, max: 4 }), async (a, b, count) => {
      fc.pre(a.join() !== b.join());
      const base = 100 * ++seeded;
      const owner = scopeOf(base + a[0], base + a[1], a[2]);
      const prober = scopeOf(base + b[0], base + b[1], b[2]);
      const invoices = Array.from({ length: count }, (_, i) => base + 10 + i);
      await seed(repository, owner, invoices);
      // Only after both seed transactions commit. Each generated company has its own partition.
      // Issue independent reads together and wait for every check before trying the foreign write.
      const binding = { list: 'invoices', scope: prober, filters: {} };
      const [list, events, account, company, profile, pairs] = await Promise.all([
        repository.list(codec, { binding, query: { index: 'gsi1', pk: listPartition(prober, 'INV') }, limit: 10 }),
        repository.list(codec, { binding: { ...binding, list: 'events' }, query: { pk: keys.entity(prober, 'EVT', id('evt', 1)).pk, sk: { prefix: 'EVT#' } }, limit: 10 }),
        repository.account(prober), repository.company(prober), repository.profile(prober),
        Promise.all(invoices.map(n => Promise.all([
          repository.entity(owner, 'INV', id('inv', n)), repository.entity(prober, 'INV', id('inv', n)),
        ]))),
      ]);
      for (const [own, foreign] of pairs) {
        expect(own).toBeDefined();
        expect(foreign).toBeUndefined();
      }
      if (prober.account !== owner.account) expect(account).toBeUndefined();
      else expect(account?.id).toBe(owner.account);
      if (prober.company !== owner.company || prober.account !== owner.account) expect(company).toBeUndefined();
      else expect(company?.id).toBe(owner.company);
      expect(profile).toBeUndefined();
      expect([...list.items, ...events.items]).toEqual([]);
      // Writes: a unit of work for the prober can neither reach the owner's items nor commit on its company.
      const uow = repository.unitOfWork(prober, actor);
      if (prober.company !== owner.company || prober.mode !== owner.mode) {
        expect(() => uow.update(keys.entity(owner, 'INV', id('inv', invoices[0]!)), { set: { status: 'final' } })).toThrow(InvalidKeyError);
      } else {
        uow.update(keys.entity(owner, 'INV', id('inv', invoices[0]!)), { set: { status: 'final' } });
        await expect(uow.commit(created)).rejects.toMatchObject({ name: 'UnitOfWorkConflict', labels: ['company'] });
        expect((await repository.entity(owner, 'INV', id('inv', invoices[0]!)))!.status).toBe('draft');
      }
    }), { numRuns: endpoint ? 25 : 60 });
  });

  it('a simulated condition failure rolls back every item of the unit of work', async () => {
    const kv = await store();
    const repository = new Repository(kv, { clock: () => T0 });
    const scope = scopeOf(900, 900, 'test');
    await createCompany(repository, scope);
    const taken = id('cus', 901);
    await kv.put((claimGuard(keys.uniqueReference(scope, 'CUS', 'REF-1'), taken, scope) as { put: Item }).put);
    const customer = id('cus', 902);
    const uow = repository.unitOfWork(scope, actor)
      .put({ ...keys.entity(scope, 'CUS', customer), tenant: stampOf(scope), object: 'customer', id: customer }, { label: 'customer' })
      .include(guards.uniqueReference(scope, 'CUS', 'REF-1', customer), 'client_reference_id');
    await expect(uow.commit(created)).rejects.toMatchObject({ name: 'UnitOfWorkConflict', labels: ['client_reference_id'] });
    expect(await repository.entity(scope, 'CUS', customer)).toBeUndefined();
    const partition = await kv.query({ pk: keys.entity(scope, 'CUS', customer).pk, sk: { prefix: 'C' } });
    expect(partition.items.map(item => item.sk)).toEqual([]);
    expect((await kv.query({ pk: keys.entity(scope, 'CUS', customer).pk, sk: { prefix: 'EVT#' } })).items).toHaveLength(1);
  });

  it('a committed unit of work writes the entity, its event (TTL 30 days), its audit record and the idempotency record', async () => {
    const kv = await store();
    const repository = new Repository(kv, { clock: () => T0 });
    const scope = scopeOf(800, 800, 'live');
    await createCompany(repository, scope);
    const customer = id('cus', 801);
    const idempotency = { put: { ...keys.idempotency(scope, 'POST', '/v1/customers', 'key-1'), state: 'done', status: 201, resource_id: customer, ttl: Math.floor(T0 / 1000) + 72 * 3600 } };
    const written = await repository.unitOfWork(scope, { type: 'api_key', key: id('key', 802), agent: true })
      .put({ ...keys.entity(scope, 'CUS', customer), tenant: stampOf(scope), object: 'customer', id: customer })
      .commit({ event: { type: 'customer.created', object: { object: 'customer', id: customer } }, audit: { action: 'customer.create', target: customer }, idempotency });
    const items = (await kv.query({ pk: keys.entity(scope, 'CUS', customer).pk })).items.filter(item => item.sk.includes(written.event) || item.sk.includes(written.audit) || item.sk.includes(customer));
    expect(items.map(item => item.sk)).toEqual([`AUD#${written.audit}`, `CUS#${customer}`, `EVT#${written.event}`]);
    expect(items[2]).toMatchObject({ type: 'customer.created', livemode: true, tenant: stampOf(scope), created: '2026-12-07T09:00:00.000Z', ttl: Math.floor(T0 / 1000) + 30 * 86_400, data: { object: { id: customer } } });
    expect(items[0]).toMatchObject({ action: 'customer.create', actor: { type: 'api_key', agent: true }, at: '2026-12-07T09:00:00.000Z' });
    expect(await kv.get(keys.idempotency(scope, 'POST', '/v1/customers', 'key-1'))).toMatchObject({ resource_id: customer });
  });

  it('pages a list with opaque signed cursors; a tampered filter, list, scope or signature is invalid_cursor', async () => {
    const repository = new Repository(await store(), { clock: () => T0 });
    const scope = scopeOf(700, 700, 'test');
    await seed(repository, scope, [701, 702, 703, 704, 705, 710]);
    const binding = { list: 'invoices', scope, filters: { status: 'draft', sort: 'date_desc' } };
    const query = { index: 'gsi1' as const, pk: listPartition(scope, 'INV'), order: 'desc' as const };
    const list = (extra: { limit: number; cursor?: string; keep?: (item: Item) => boolean }, over = {}) => repository.list(codec, { binding, query, ...extra, ...over });
    // GSI1 projects the list view (§4.5): the ID is the sort key's, not an attribute. Number 710 sorts after 705 (padded).
    const ids = (page: { items: Item[] }) => page.items.map(item => item.sk.slice('INV#'.length));
    const first = await list({ limit: 2 });
    expect(ids(first)).toEqual([id('inv', 710), id('inv', 705)]);
    expect(first).toMatchObject({ has_more: true });
    const payload = Buffer.from(first.next_cursor!.split('.')[0]!, 'base64url').toString('latin1');
    for (const plain of ['CMP#', 'INV#', 'gsi1', scope.company, '2026-12-07']) expect(payload).not.toContain(plain);
    const rest = await list({ limit: 5, cursor: first.next_cursor! });
    expect(rest).toMatchObject({ has_more: false, next_cursor: null });
    expect(ids(rest)).toEqual([704, 703, 702, 701].map(n => id('inv', n)));
    const filtered = await list({ limit: 2, cursor: first.next_cursor!, keep: item => item.sk !== `INV#${id('inv', 703)}` });
    expect(ids(filtered)).toEqual([id('inv', 704), id('inv', 702)]);
    expect(filtered.has_more).toBe(true);
    const none = await list({ limit: 1, keep: () => false });
    expect(none).toEqual({ items: [], has_more: false, next_cursor: null });
    const cursor = first.next_cursor!;
    const tampered = [
      () => list({ limit: 2, cursor }, { binding: { ...binding, filters: { status: 'final', sort: 'date_desc' } } }),
      () => list({ limit: 2, cursor }, { binding: { ...binding, list: 'self_invoices' } }),
      () => list({ limit: 2, cursor }, { binding: { ...binding, scope: scopeOf(700, 700, 'live') }, query: { ...query, pk: listPartition(scopeOf(700, 700, 'live'), 'INV') } }),
      () => repository.list(new CursorCodec(Buffer.alloc(32, 8)), { binding, query, limit: 2, cursor }),
      () => list({ limit: 2, cursor: `${Buffer.from(JSON.stringify({ sk: 'x', gsi1sk: 'y' })).toString('base64url')}.${cursor.split('.')[1]}` }),
      // The same list and filters, another query: the other order, or the table instead of the index.
      () => list({ limit: 2, cursor }, { query: { ...query, order: 'asc' } }),
      () => list({ limit: 2, cursor }, { query: { pk: keys.entity(scope, 'INV', id('inv', 701)).pk, sk: { prefix: 'INV#' } } }),
      ...['', 'garbage', `${cursor}.x`, cursor.replace('.', '.A'), 'a'.repeat(5000)].map(token => () => list({ limit: 2, cursor: token })),
    ];
    for (const attempt of tampered) await expect(attempt()).rejects.toBeInstanceOf(InvalidCursorError);
  });
});

describe.each(backends)('lists outside the mode partition, on %s', (_name, store) => {
  it('pages the account partition for an account scope, and the company partition for a tenant', async () => {
    const repository = new Repository(await store(), { clock: () => T0 });
    const scope = scopeOf(650, 650, 'live');
    await createCompany(repository, scope);
    const uow = repository.unitOfWork(scope, actor, { administer: 'account' });
    for (const n of [651, 652, 653]) uow.put({ ...keys.accountCompany(scope, id('cmp', n)), tenant: { account: scope.account }, company: id('cmp', n) });
    await uow.commit(created);
    const owner = accountScope(scope.account);
    const binding = { list: 'companies', scope: owner, filters: {} };
    const query = { pk: keys.account(owner).pk, sk: { prefix: 'CMP#' } };
    const first = await repository.list(codec, { binding, query, limit: 2 });
    const rest = await repository.list(codec, { binding, query, limit: 2, cursor: first.next_cursor! });
    expect([...first.items, ...rest.items].map(item => item.company)).toEqual([651, 652, 653].map(n => id('cmp', n)));
    expect(rest).toMatchObject({ has_more: false, next_cursor: null });
    const company = await repository.list(codec, { binding: { list: 'company', scope, filters: {} }, query: { pk: keys.company(scope).pk }, limit: 10 });
    expect(company.items.map(item => item.sk)).toEqual(['META', 'PROFILE#live']);
    await expect(repository.list(codec, { binding, query: { pk: keys.company(scope).pk }, limit: 10 })).rejects.toThrow(/partitions/);
  });
});

describe('the unit of work keeps writes inside the scope (§5.1, §5.2)', () => {
  const scope = scopeOf(600, 600, 'test');
  const other = scopeOf(601, 601, 'live');
  const live = tenantScope({ account: scope.account, company: scope.company, mode: 'live' });
  const uow = (administer?: Administration, on: TenantScope = scope) => new UnitOfWork(new MemoryKV(), on, actor, { administer });
  const absent = { when: when.itemAbsent };
  const apiKey = { type: 'api_key', key: id('key', 7), agent: false } as const;

  it('refuses another tenant, key lookups, and items without exactly the stamp of their zone', () => {
    for (const key of [keys.entity(other, 'CUS', id('cus', 1)), keys.company(other), keys.apiKeyLookup('a'.repeat(64)), keys.inviteCode('b'.repeat(64)), keys.membership('sub-1', other)]) {
      expect(() => uow('account').delete(key), `${key.pk} ${key.sk}`).toThrow(InvalidKeyError);
    }
    const customer = keys.entity(scope, 'CUS', id('cus', 2));
    for (const tenant of [undefined, stampOf(other), sharedStamp(scope), stampOf(live), { account: scope.account }, { ...stampOf(scope), extra: 1 }, { ...stampOf(scope), toString: 'x' }]) {
      expect(() => uow().put({ ...customer, ...(tenant ? { tenant } : {}) }), JSON.stringify(tenant)).toThrow(/stamp of its zone/);
      if (tenant) expect(() => uow().update(customer, { set: { tenant } }), JSON.stringify(tenant)).toThrow(/stamp of its zone/);
    }
    expect(() => uow().update(customer, { remove: ['tenant'] })).toThrow(/keeps the tenant stamp/);
    expect(() => uow('company', live).update(keys.company(live), { set: { account: other.account } })).toThrow(/company's account/);
    expect(() => uow('company', live).put({ ...keys.company(live), tenant: stampOf(live), account: live.account })).toThrow(/stamp of its zone/);
    expect(() => uow('company', live).put({ ...keys.binding(live, 'aruba', 'prod'), tenant: { account: live.account } })).toThrow(/stamp of its zone/);
    // Refused when added, under its label.
    expect(() => uow().update(customer, { set: { name: 'x' } }, { when: when.and(...Array.from({ length: 50 }, (_, i) => when.ne('a', i))), label: 'customer' })).toThrow(/^customer: .*at most 50 terms/);
    uow().put({ ...customer, tenant: { mode: scope.mode, company: scope.company, account: scope.account } }).put({ ...keys.idempotency(scope, 'POST', '/v1/customers', 'k'), state: 'done' });
  });

  it('keeps index attributes and stamps out of reach of other scopes\' lists and queues', () => {
    const customer = keys.entity(scope, 'CUS', id('cus', 3));
    const forged = { tenant: stampOf(other), gsi1pk: listPartition(other, 'INV'), gsi1sk: 'x' };
    expect(() => uow().put({ ...keys.idempotency(scope, 'POST', '/v1/x', 'k'), ...forged })).toThrow(/no tenant stamp and no index attribute/);
    expect(() => uow('company', live).put({ ...keys.membership('sub-9', live), account: live.account, company: live.company, gsi1pk: 'x' })).toThrow(/no tenant stamp and no index attribute/);
    expect(() => uow('company', live).put({ ...keys.membership('sub-9', live), account: other.account, company: live.company })).toThrow(/scope's account and company/);
    expect(() => uow().put({ ...customer, tenant: stampOf(scope), gsi1pk: listPartition(other, 'INV'), gsi1sk: 'x' })).toThrow(/gsi1pk/);
    expect(() => uow().update(keys.job(scope, 'send', id('job', 1)), { set: { gsi2pk: 'DUE#0', gsi2sk: `2026#${keys.entity(other, 'INV', id('inv', 1)).pk}#INV` } })).toThrow(/gsi2sk/);
    // Each work queue holds its own items only (PR-35): jobs and deliveries are due, invoices open.
    expect(() => uow().update(customer, { set: { gsi2pk: 'DUE#0', gsi2sk: `2026#${customer.pk}#${customer.sk}` } })).toThrow(/gsi2pk/);
    expect(() => uow().update(keys.job(scope, 'send', id('job', 1)), { set: { gsi2pk: 'OPEN#0', gsi2sk: `2026#${customer.pk}#JOB` } })).toThrow(/gsi2pk/);
    for (const gsi2pk of ['OPSQ#vat_verification', `${listPartition(other, 'INV')}`, 'DUE#4', 'DUE']) {
      expect(() => uow().update(customer, { set: { gsi2pk } }), gsi2pk).toThrow(/gsi2pk/);
    }
    const verification = keys.verification(live, id('req', 1));
    expect(() => uow('company').put({ ...keys.verification(scope, id('req', 1)), tenant: stampOf(scope), gsi2pk: 'OPSQ#vat_verification' }, absent)).toThrow(/gsi2pk/);
    expect(() => uow('company', live).put({ ...verification, tenant: stampOf(live), ...operatorQueue('reconciling', '2026-12-07', verification) })).toThrow(/gsi2pk/);
    uow('company', live).put({ ...verification, tenant: stampOf(live), ...operatorQueue('verification', '2026-12-07', verification) }, absent);
    // A key, binding or verification keeps its mode: a put only creates it, an update never restamps it.
    expect(() => uow('company', live).put({ ...verification, tenant: stampOf(live) })).toThrow(/keeps its mode/);
    expect(() => uow('company', live).update(keys.companyKey(live, id('key', 4)), { set: { tenant: stampOf(live), revoked: true } })).toThrow(/keeps its mode/);
    uow('company', live).update(keys.companyKey(live, id('key', 4)), { set: { revoked: true } });
    uow().put({ ...customer, tenant: stampOf(scope), ...gsi1(scope, 'CUS', ['Rossi'], id('cus', 3)) });
    const job = keys.job(scope, 'send', id('job', 2));
    uow().put({ ...job, tenant: stampOf(scope), ...gsi2('DUE', shardOf(job), '2026-12-07', job) });
  });

  it('lists an object in GSI1 only with both attributes, in its own type\'s list, its sort key ending with its ID (ADR-0006 seam, PR-28)', () => {
    const cus = id('cus', 3);
    const customer = keys.entity(scope, 'CUS', cus);
    const listed = gsi1(scope, 'CUS', ['rossi'], cus);
    const stamped = { ...customer, tenant: stampOf(scope) };
    for (const attributes of [{ gsi1pk: listed.gsi1pk }, { gsi1sk: listed.gsi1sk }, { gsi1pk: listed.gsi1pk, gsi1sk: undefined }]) {
      expect(() => uow().put({ ...stamped, ...attributes }), JSON.stringify(attributes)).toThrow(/set together or removed together/);
    }
    for (const changes of [{ set: { gsi1sk: 'alfa#x' } }, { remove: ['gsi1pk'] }, { set: { gsi1pk: listed.gsi1pk }, remove: ['gsi1sk'] }] as const) {
      expect(() => uow().update(customer, changes as never), JSON.stringify(changes)).toThrow(/set together or removed together/);
    }
    expect(() => uow().update(customer, { add: { gsi1pk: 1, gsi1sk: 1 } })).toThrow(/gsi1pk/);
    // Another object's ID, or none, at the end of the sort key; another type's list; an item that is no listed object.
    expect(() => uow().put({ ...stamped, ...listed, gsi1sk: `rossi#${id('cus', 4)}` })).toThrow(/ends with the object ID/);
    expect(() => uow().put({ ...stamped, ...listed, gsi1sk: cus })).toThrow(/ends with the object ID/);
    expect(() => uow().put({ ...stamped, gsi1pk: listPartition(scope, 'INV'), gsi1sk: listed.gsi1sk })).toThrow(/gsi1pk/);
    expect(() => uow().put({ ...stamped, ...listed, gsi1pk: `${listed.gsi1pk}X` })).toThrow(/gsi1pk/);
    for (const key of [keys.entity(scope, 'SER', id('ser', 1)), keys.customerVat(scope, 'IT', '12345678903', cus), keys.uniqueReference(scope, 'CUS', 'x')]) {
      expect(() => uow().put({ ...key, tenant: stampOf(scope), gsi1pk: `${key.pk}#CUS`, gsi1sk: `x#${cus}` }), key.sk).toThrow(/gsi1pk/);
    }
    uow().put({ ...stamped, ...listed }).update(customer, { set: gsi1(scope, 'CUS', ['bianchi'], cus) }).update(customer, { remove: ['gsi1pk', 'gsi1sk'] });
  });

  it('never lets a test-mode unit change what live reads; beyond its own it only creates, and seeds live only with the company', () => {
    const liveVisible = [keys.company(scope), keys.binding(scope, 'aruba', 'prod'), keys.companyMember(scope, 'sub-1'), keys.membership('sub-1', scope), keys.account(scope), keys.accountCompany(scope, scope.company), keys.profile(live), keys.entity(live, 'SER', id('ser', 1))];
    for (const key of liveVisible) {
      expect(() => uow().delete(key), `${key.pk} ${key.sk}`).toThrow(/administration capability/);
      expect(() => uow('account').delete(key), `${key.pk} ${key.sk}`).toThrow(/never changes what live reads/);
      expect(() => uow('account').update(key, { set: { name: 'x' } }), `${key.pk} ${key.sk}`).toThrow(/never changes what live reads/);
    }
    expect(() => uow('account').put({ ...keys.profile(live), tenant: stampOf(live) })).toThrow(/never changes what live reads/);
    for (const key of [keys.entity(live, 'EVT', id('evt', 1)), keys.entity(live, 'INV', id('inv', 1)), keys.numberGuard(live, id('ser', 1), 2026, 1), keys.purchaseCounter(live, 2026)]) {
      expect(() => uow('account').put({ ...key, tenant: stampOf(live) }, absent), key.sk).toThrow(/only the default series|never write EVT#/);
    }
    uow('account').put({ ...keys.profile(live), tenant: stampOf(live) }, absent).put({ ...keys.entity(live, 'SER', id('ser', 1)), tenant: stampOf(live) }, absent);
    // Live: the company capability for company items and both profiles; the account one for the account.
    expect(() => uow(undefined, live).put({ ...keys.profile(live), tenant: stampOf(live) })).toThrow(/company administration/);
    for (const key of [keys.account(live), keys.membership('sub-1', accountScope(live.account)), keys.entity(scope, 'CUS', id('cus', 9))]) expect(() => uow('company', live).delete(key)).toThrow(/account administration/);
    uow('company', live).delete(keys.binding(live, 'aruba', 'prod')).put({ ...keys.profile(scope), tenant: stampOf(scope) }).put({ ...keys.profile(live), tenant: stampOf(live) });
    uow('account', live).delete(keys.account(live)).put({ ...keys.entity(scope, 'CUS', id('cus', 9)), tenant: stampOf(scope) });
  });

  it('never does with an API key what §5.2 reserves to people', () => {
    const unit = (on: TenantScope = live) => new UnitOfWork(new MemoryKV(), on, apiKey, { administer: 'account' });
    for (const [name, build] of Object.entries({
      companyMember: () => unit().put({ ...keys.companyMember(live, 'sub-1'), tenant: sharedStamp(live) }, absent),
      accountMember: () => unit().put({ ...keys.accountMember(live, 'sub-1'), tenant: { account: live.account }, role: 'account_owner' }, absent),
      accountMemberRole: () => unit().update(keys.accountMember(live, 'sub-1'), { set: { role: 'account_admin' } }),
      testAccountMember: () => unit(scope).put({ ...keys.accountMember(scope, 'sub-2'), tenant: { account: scope.account } }, absent),
      invitation: () => unit().put({ ...keys.invitation(live, 'fittizio@example.invalid'), tenant: sharedStamp(live) }, absent),
      binding: () => unit().put({ ...keys.binding(live, 'aruba', 'prod'), tenant: stampOf(live) }),
      verification: () => unit().put({ ...keys.verification(live, id('req', 2)), tenant: stampOf(live) }),
      membership: () => unit().put({ ...keys.membership('sub-1', live), account: live.account, company: live.company }),
      deleteCompany: () => unit().delete(keys.company(live)),
      closeAccount: () => unit().delete(keys.account(live)),
      rewriteAccount: () => unit().put({ ...keys.account(live), tenant: { account: live.account } }),
      activate: () => unit().update(keys.company(live), { set: { live_status: 'active' } }),
      adapter: () => unit().update(keys.company(live), { set: { live_adapter: 'aruba' } }),
      rewriteCompany: () => unit().put({ ...keys.company(live), tenant: sharedStamp(live), account: live.account }),
    })) expect(build, name).toThrow(/never done with an API key/);
    expect(() => new UnitOfWork(new MemoryKV(), live, apiKey, { administer: 'company' }).include(guards.vatClaim(live, '01234567897'))).toThrow(/verification worker/);
    unit().update(keys.company(live), { set: { display_name: 'Nuova' } }).delete(keys.accountKey(live, id('key', 8))).delete(keys.companyKey(live, id('key', 9)));
    const fresh = scopeOf(620, 620, 'live');
    const company = companyItem(fresh, { object: 'company', id: fresh.company, account: fresh.account, display_name: 'Chiave', sandbox_only: false, live_status: 'inactive', vat_verification: { state: 'unverified' }, ...timestamps });
    unit(fresh).put(company, absent);
    // Live starts inactive and unverified, whoever creates the company.
    for (const change of [{ live_status: 'active' }, { vat_verification: { state: 'verified', method: 'operator_kyc' } }, { live_adapter: 'aruba' }]) {
      expect(() => uow('account', fresh).put({ ...company, ...change }, absent), JSON.stringify(change)).toThrow(/starts inactive/);
    }
  });

  it('closes the side doors: operations of two kinds, ttl on items that never expire, scope copies, live fields by add', async () => {
    const customer = keys.entity(live, 'CUS', id('cus', 11));
    expect(() => uow('account', live).include({ check: keys.company(live), when: when.itemPresent, delete: keys.company(live) } as never)).toThrow(/exactly one of/);
    for (const [key, op] of [[keys.company(live), 'set'], [keys.account(live), 'add'], [customer, 'set']] as const) {
      expect(() => uow('account', live).update(key, { [op]: { ttl: 1 } }), key.sk).toThrow(/carry a ttl/);
    }
    expect(() => uow(undefined, live).include(guards.fileName(live, 'IT01234567897', 'A1b2C', id('inv', 12))).put({ ...keys.numberGuard(live, id('ser', 1), 2026, 1), owner: 'x', tenant: stampOf(live), ttl: 1 })).toThrow(/carry a ttl/);
    expect(() => uow('account', live).put({ ...keys.fileName('IT01234567897', 'Zz9Q1'), owner: 'x', company: live.company, ttl: 1 }, absent)).toThrow(/carry a ttl/);
    uow('company', live).put({ ...keys.invitation(live, 'fittizio@example.invalid'), tenant: sharedStamp(live), ttl: 1 }, absent).put({ ...keys.idempotency(live, 'POST', '/v1/x', 'k'), ttl: 1 });
    expect(() => new UnitOfWork(new MemoryKV(), live, apiKey, { administer: 'company' }).update(keys.company(live), { add: { live_adapter: 1 } })).toThrow(/never done with an API key/);
    expect(() => new UnitOfWork(new MemoryKV(), live, apiKey, { administer: 'account' }).delete(keys.accountCompany(live, live.company))).toThrow(/never done with an API key/);
    expect(() => uow('company', live).put({ ...keys.companyKey(live, id('key', 13)), tenant: stampOf(live), gsi2pk: 'OPSQ#verification', gsi2sk: `x#${keys.companyKey(live, id('key', 13)).pk}#${keys.companyKey(live, id('key', 13)).sk}` })).toThrow(/gsi2pk/);
    for (const name of [new String('account'), ['tenant']]) {
      expect(() => uow('account', live).update(keys.company(live), { remove: [name as never] }), String(name)).toThrow(/Invalid attribute name/);
    }
    for (const key of [keys.entity(live, 'EVT', id('evt', 15)), keys.entity(live, 'AUD', id('aud', 15))]) {
      expect(() => uow('account', live).put({ ...key, tenant: stampOf(live) }), key.sk).toThrow(/never write EVT# or AUD#/);
      expect(() => uow('account', live).delete(key), key.sk).toThrow(/never write EVT# or AUD#/);
    }
    // Nor anywhere else: the company and account partitions hold only their own items, and those name themselves.
    for (const key of [{ pk: keys.company(live).pk, sk: `AUD#${id('aud', 18)}` }, { pk: keys.company(live).pk, sk: `JOB#send#${id('job', 18)}` }, { pk: keys.account(live).pk, sk: `EVT#${id('evt', 18)}` }]) {
      expect(() => uow('account', live).put({ ...key, tenant: sharedStamp(live) }), key.sk).toThrow(/§4.5 items/);
    }
    const fresh = scopeOf(621, 621, 'live');
    const company = companyItem(fresh, { object: 'company', id: fresh.company, account: fresh.account, display_name: 'X', sandbox_only: false, live_status: 'inactive', vat_verification: { state: 'unverified' }, ...timestamps });
    uow('account', fresh).put(company, absent);
    expect(() => uow('account', fresh).put({ ...company, id: other.company }, absent)).toThrow(/own ID/);
    expect(() => uow('company', live).update(keys.company(live), { set: { id: other.company } })).toThrow(/own ID/);
    expect(() => uow('account', live).put({ ...keys.membership('sub-2', accountScope(live.account)), account: live.account, company: other.company })).toThrow(/scope's account and company/);
    expect(() => uow('account', live).update(keys.membership('sub-2', accountScope(live.account)), { add: { company: 7 } })).toThrow(/keeps its account and company/);
    expect(() => uow('account', live).update(keys.account(live), { add: { id: 1 } })).toThrow(/own ID/);
    // The company or account item is born only by a put: an update, even a stamped one, needs the item; so does a put
    // of the account item that does not create it.
    await expect(uow('account', fresh).update(keys.account(fresh), { set: { tenant: { account: fresh.account }, name: 'Forged' } }).commit(created)).rejects.toMatchObject({ name: 'UnitOfWorkConflict', labels: expect.arrayContaining(['operation 0']) });
    await expect(uow('account', fresh).put({ ...keys.account(fresh), tenant: { account: fresh.account }, id: fresh.account, name: 'Forged' }).commit(created)).rejects.toMatchObject({ name: 'UnitOfWorkConflict', labels: expect.arrayContaining(['operation 0']) });
    // Events and audit records are typed plain data.
    for (const request of [{ ...created, event: { ...created.event, type: { forged: true } } }, { ...created, audit: { ...created.audit, action: 42 } }, { ...created, event: { type: 'x.y' } }, { ...created, event: { type: 'x.y', object: { n: 1n } } }]) {
      await expect(uow('account', live).put({ ...customer, tenant: stampOf(live) }).commit(request as never)).rejects.toThrow(/plain data|has a type and an object/);
    }
    // A list of operations is added all or none, and the unit itself cannot be changed.
    const atomic = uow('account', live);
    expect(() => atomic.include([{ put: { ...keys.entity(live, 'CUS', id('cus', 19)), tenant: stampOf(live) } }, { delete: keys.fileName('IT01234567897', 'A1b2C') }], 'finalize')).toThrow(/^finalize: /);
    await expect(atomic.commit(created)).rejects.toThrow(/at least one business operation/);
    expect(Object.isFrozen(atomic)).toBe(true);
    expect(() => new UnitOfWork(new MemoryKV(), live, { type: 'user', subject: 'x', role: 'owner' } as never)).toThrow(/actor/);
    expect(() => uow(undefined, live).put({ ...keys.entity(live, 'CUS', id('cus', 16)), tenant: stampOf(live), ttl: 1 })).toThrow(/carry a ttl/);
    expect(() => uow('company', live).put({ ...keys.companyKey(live, id('key', 17)), tenant: stampOf(live), ttl: 1 })).toThrow(/carry a ttl/);
    // The unit's scope, actor and capability are fixed when it is built.
    const fixed = uow(undefined, live);
    expect(() => Object.assign(fixed, { scope: other, administer: 'account' })).toThrow();
    expect(() => fixed.delete(keys.account(live))).toThrow(/account administration/);
    expect(() => new UnitOfWork(new MemoryKV(), live, { type: 'API_KEY' } as never)).toThrow(/actor/);
    const copy = { ...live } as TenantScope;
    expect(() => uow(undefined, copy)).toThrow(/tenantScope\(\) or accountScope\(\)/);
    await expect(new Repository(new MemoryKV()).read(copy, keys.company(live))).rejects.toThrow(/tenantScope/);
  });

  it('checks only what the scope may read, without a capability', () => {
    const present = when.itemPresent;
    new UnitOfWork(new MemoryKV(), live, apiKey).check(keys.company(live), when.eq('live_status', 'active')).check(keys.profile(live), when.eq('version', 1)).check(keys.companyMember(live, 'sub-1'), present).check(keys.account(live), present);
    uow().check(keys.company(scope), present).check(keys.profile(scope), present);
    for (const key of [keys.profile(live), keys.entity(live, 'INV', id('inv', 1)), keys.binding(scope, 'aruba', 'prod'), keys.accountMember(live, 'sub-1'), keys.membership('sub-1', live), keys.fileName('IT01234567897', 'A1b2C')]) {
      expect(() => uow('account').check(key, present), key.sk).toThrow(/check reads only/);
    }
    // A test-stamped company item is not the live scope's to read, so not to check either.
    expect(() => uow('account', live).check(keys.companyKey(live, id('key', 14)), present)).toThrow(/check reads only/);
  });

  it('commits once even when called twice at the same time, retries a TransactionConflict, and closes on an unknown outcome', async () => {
    const kv = new MemoryKV();
    const repository = new Repository(kv, { clock: () => T0 });
    await createCompany(repository, scope);
    const counter = keys.seriesCounter(scope, id('ser', 7), 2026);
    const unit = repository.unitOfWork(scope, actor).update(counter, { add: { next: 1 }, set: { tenant: stampOf(scope) } });
    const results = await Promise.allSettled([unit.commit(created), unit.commit(created)]);
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { message: expect.stringMatching(/committing/) } });
    expect((await kv.get(counter))!.next).toBe(1);
    let conflicts = 2;
    const flaky: KeyValueStore = Object.assign(Object.create(kv), { transact: async (ops: readonly WriteOp[]) => { if (conflicts-- > 0) throw new TransactionConflictError('busy'); return kv.transact(ops); } });
    await new UnitOfWork(flaky, scope, actor, { clock: () => T0, backoff: async () => {} }).update(counter, { add: { next: 1 } }).commit(created);
    expect((await kv.get(counter))!.next).toBe(2);
    conflicts = 3;
    await expect(new UnitOfWork(flaky, scope, actor, { clock: () => T0, backoff: async () => {} }).update(counter, { add: { next: 1 } }).commit(created)).rejects.toBeInstanceOf(TransactionConflictError);
    // TransactionInProgress (or a timeout) may still commit: the unit cannot be committed again.
    const pending: KeyValueStore = Object.assign(Object.create(kv), { transact: async (ops: readonly WriteOp[]) => { await kv.transact(ops); throw new TransactionInProgressError('still running'); } });
    const once = new UnitOfWork(pending, scope, actor, { clock: () => T0 }).update(counter, { add: { next: 1 } });
    await expect(once.commit(created)).rejects.toBeInstanceOf(TransactionInProgressError);
    await expect(once.commit(created)).rejects.toThrow(/unknown outcome/);
    expect((await kv.get(counter))!.next).toBe(3);
  });
});

describe.each(backends)('units of work on %s', (_name, store) => {
  const absent = { when: when.itemAbsent };
  const worker = { type: 'system', name: 'vat-verification' } as const;
  const liveOf = (scope: TenantScope) => tenantScope({ ...scope, mode: 'live' });

  it('commits the whole of company creation (§4.7) in one test-mode unit', async () => {
    const repository = new Repository(await store(), { clock: () => T0 });
    const creator = scopeOf(610, 610, 'test');
    const both = [creator, liveOf(creator)];
    const unit = repository.unitOfWork(creator, actor, { administer: 'account' })
      .put(accountItem(creator, { object: 'account', id: creator.account, name: 'Studio Sintetico', kind: 'standard', ...timestamps }), absent)
      .put({ ...keys.accountCompany(creator, creator.company), tenant: { account: creator.account } }, absent)
      .put({ ...keys.accountMember(creator, 'sub-1'), tenant: { account: creator.account }, role: 'account_owner' }, absent)
      .put({ ...keys.membership('sub-1', accountScope(creator.account)), account: creator.account, role: 'account_owner' }, absent)
      .put({ ...keys.companyMember(creator, 'sub-1'), tenant: sharedStamp(creator), role: 'owner' }, absent)
      .put({ ...keys.membership('sub-1', creator), account: creator.account, company: creator.company, role: 'owner' }, absent);
    for (const mode of both) {
      unit.put(profileItem(mode, { object: 'fiscal_profile', company: creator.company, livemode: mode.mode === 'live', profile: createPresetProfile('forfettario_professional'), updated: timestamps.updated, version: 1 }), absent)
        .put({ ...keys.entity(mode, 'SER', id('ser', 611)), tenant: stampOf(mode), object: 'series', prefix: 'FPR' }, absent)
        .put({ ...keys.seriesCounter(mode, id('ser', 611), 2026), tenant: stampOf(mode), next: 1 }, absent);
    }
    unit.put({ ...keys.sandboxClock(creator), tenant: stampOf(creator), offset_ms: 0 }, absent);
    // The company comes last: the seeds wait for it until the commit.
    unit.put(companyItem(creator, { object: 'company', id: creator.company, account: creator.account, display_name: 'Sintetica', sandbox_only: false, live_status: 'inactive', vat_verification: { state: 'unverified' }, ...timestamps }), absent);
    await unit.commit({ event: { type: 'company.created', object: { object: 'company', id: creator.company } }, audit: { action: 'company.create', target: creator.company } });
    for (const mode of both) {
      expect(await repository.profile(mode)).toMatchObject({ livemode: mode.mode === 'live' });
      expect(await repository.entity(mode, 'SER', id('ser', 611))).toMatchObject({ prefix: 'FPR' });
    }
    expect((await repository.company(both[1]!))!.display_name).toBe('Sintetica');
  });

  it('refuses a test-mode unit\'s writes to what live reads in an existing company', async () => {
    const repository = new Repository(await store(), { clock: () => T0 });
    const test = scopeOf(630, 630, 'test');
    await createCompany(repository, test);
    const keyUnit = () => repository.unitOfWork(test, { type: 'api_key', key: id('key', 631), agent: false }, { administer: 'account' });
    const userUnit = () => repository.unitOfWork(test, actor, { administer: 'account' });
    const seeds = [
      () => keyUnit().put({ ...keys.seriesCounter(liveOf(test), id('ser', 632), 2026), tenant: stampOf(liveOf(test)), next: 1000 }, absent),
      () => keyUnit().put(profileItem(liveOf(test), { object: 'fiscal_profile', company: test.company, livemode: true, profile: createPresetProfile('forfettario_professional'), updated: timestamps.updated, version: 1 }), absent),
      () => userUnit().put({ ...keys.companyMember(test, 'sub-evil'), tenant: sharedStamp(test), role: 'owner' }, absent),
      () => userUnit().put({ ...keys.accountMember(test, 'sub-evil'), tenant: { account: test.account }, role: 'account_owner' }, absent),
    ];
    for (const seed of seeds) await expect(seed().commit(created)).rejects.toThrow(/only while it creates the company/);
    // Bindings, keys and verifications belong to one mode: never the shared stamp both modes read.
    expect(() => userUnit().put({ ...keys.binding(test, 'aruba', 'prod'), tenant: sharedStamp(test) }, absent)).toThrow(/exactly the stamp of its zone/);
    expect(await repository.profile(liveOf(test))).toBeUndefined();
    // A company item of the unit's own mode is its own.
    await userUnit().put({ ...keys.companyKey(test, id('key', 633)), tenant: stampOf(test), object: 'api_key' }, absent).commit(created);
    expect(await repository.read(test, keys.companyKey(test, id('key', 633)))).toMatchObject({ object: 'api_key' });
    expect(await repository.read(liveOf(test), keys.companyKey(test, id('key', 633)))).toBeUndefined();
    // A live unit revokes it with an unstamped update, and it stays a test key; a put from live cannot restamp it.
    const liveUnit = () => repository.unitOfWork(liveOf(test), actor, { administer: 'company' });
    await liveUnit().update(keys.companyKey(test, id('key', 633)), { set: { revoked: true } }).commit(created);
    expect(await repository.read(test, keys.companyKey(test, id('key', 633)))).toMatchObject({ revoked: true, tenant: { mode: 'test' } });
    expect(await repository.read(liveOf(test), keys.companyKey(test, id('key', 633)))).toBeUndefined();
    expect(() => liveUnit().put({ ...keys.companyKey(test, id('key', 633)), tenant: stampOf(liveOf(test)), object: 'api_key' })).toThrow(/keeps its mode/);
  });

  it('commits what was checked: the unit keeps its own copy, and the idempotency operation writes the IDEMP# record only', async () => {
    const repository = new Repository(await store(), { clock: () => T0 });
    const test = scopeOf(680, 680, 'test'), live = liveOf(test);
    await createCompany(repository, test);
    const item = { ...keys.entity(test, 'CUS', id('cus', 681)), tenant: stampOf(test), name: 'Rossi' };
    const unit = repository.unitOfWork(test, actor).put(item);
    Object.assign(item, { pk: keys.entity(scopeOf(682, 682, 'test'), 'CUS', id('cus', 681)).pk, name: 'Iniettato' });
    await unit.commit(created);
    expect(await repository.entity(test, 'CUS', id('cus', 681))).toMatchObject({ name: 'Rossi' });
    const counter = { put: { ...keys.seriesCounter(live, id('ser', 683), 2027), tenant: stampOf(live), next: 1000 }, when: when.itemAbsent };
    for (const idempotency of [counter, { put: { ...keys.entity(test, 'CUS', id('cus', 684)), tenant: stampOf(test) } }, { check: keys.idempotency(test, 'POST', '/v1/x', 'k'), when: when.itemAbsent }] as WriteOp[]) {
      await expect(repository.unitOfWork(test, actor, { administer: 'account' }).put({ ...keys.entity(test, 'CUS', id('cus', 685)), tenant: stampOf(test) }).commit({ ...created, idempotency })).rejects.toThrow(/IDEMP# record/);
    }
    await repository.unitOfWork(test, actor).put({ ...keys.entity(test, 'CUS', id('cus', 685)), tenant: stampOf(test) }).commit({ ...created, idempotency: { put: { ...keys.idempotency(test, 'POST', '/v1/customers', 'k'), state: 'done' }, when: when.itemAbsent } });
    expect(await repository.idempotencyRecord(test, 'POST', '/v1/customers', 'k')).toMatchObject({ state: 'done' });
    // A test unit cannot squat a live binding with its own stamp: only its API keys stand without the company.
    await expect(repository.unitOfWork(test, actor, { administer: 'company' }).put({ ...keys.binding(test, 'aruba', 'prod'), tenant: stampOf(test) }, absent).commit(created)).rejects.toThrow(/only while it creates the company/);
    // A put that is not a creation rewrites an existing company of the account: it never creates an active one.
    const fresh = scopeOf(686, 686, 'live');
    const active = companyItem(fresh, { object: 'company', id: fresh.company, account: fresh.account, display_name: 'Attiva', sandbox_only: false, live_status: 'active', vat_verification: { state: 'verified', method: 'operator_kyc' }, ...timestamps });
    await expect(repository.unitOfWork(fresh, actor, { administer: 'account' }).put(active, { label: 'meta' }).commit(created)).rejects.toMatchObject({ labels: ['meta'] });
    expect(await repository.company(fresh)).toBeUndefined();
  });

  it('claims FNAME# for ever, and VATCLAIM# by the verification worker for its company, in live mode', async () => {
    const kv = await store();
    const repository = new Repository(kv, { clock: () => T0 });
    const live = scopeOf(640, 640, 'live'), other = scopeOf(641, 641, 'live');
    for (const company of [live, other]) await createCompany(repository, company);
    const unit = (on: TenantScope, administer?: Administration, who: typeof actor | typeof worker = worker) => repository.unitOfWork(on, who, { administer });
    expect(() => unit(tenantScope({ ...live, mode: 'test' }), 'company').include(guards.vatClaim(tenantScope({ ...live, mode: 'test' }), '01234567897'))).toThrow(/live mode/);
    expect(() => unit(live).include(guards.vatClaim(live, '01234567897'))).toThrow(/company administration/);
    expect(() => unit(live, 'company', actor).include(guards.vatClaim(live, '01234567897'))).toThrow(/verification worker/);
    expect(() => unit(live, 'company').put({ ...keys.vatClaim('01234567897'), owner: other.company, company: live.company }, absent)).toThrow(/global guard/);
    for (const op of [{ update: keys.fileName('IT01234567897', 'A1b2C'), changes: { set: { owner: 'x' } } }, { put: { ...keys.fileName('IT01234567897', 'A1b2C'), owner: 'x', company: live.company } }, { delete: keys.fileName('IT01234567897', 'A1b2C') }] as WriteOp[]) {
      expect(() => unit(live, 'company', actor).include(op)).toThrow(/global guard/);
    }
    await unit(live, 'company').include([guards.vatClaim(live, '01234567897'), guards.fileName(live, 'IT01234567897', 'A1b2C', id('inv', 3))]).commit(created);
    await expect(unit(other, 'company').delete(keys.vatClaim('01234567897')).commit(created)).rejects.toMatchObject({ labels: ['operation 0'] });
    await expect(unit(other, undefined, actor).include(guards.fileName(other, 'IT01234567897', 'A1b2C', id('inv', 4))).commit(created)).rejects.toMatchObject({ labels: ['operation 0'] });
    await unit(live, 'company').include(releaseGuard(keys.vatClaim('01234567897'), live.company)).commit(created);
    expect(await kv.get(keys.vatClaim('01234567897'))).toBeUndefined();
  });

  it('applies an unstamped update to an existing item only, and keeps the company with its account', async () => {
    const kv = await store();
    const repository = new Repository(kv, { clock: () => T0 });
    const live = scopeOf(660, 660, 'live');
    await createCompany(repository, live);
    const missing = keys.entity(live, 'CUS', id('cus', 4));
    await expect(repository.unitOfWork(live, actor).update(missing, { set: { name: 'x' } }).commit(created)).rejects.toMatchObject({ labels: ['operation 0'] });
    expect(await kv.get(missing)).toBeUndefined();
    await expect(repository.unitOfWork(live, actor, { administer: 'company' }).update(keys.membership('sub-ghost', live), { set: { role: 'owner' } }).commit(created)).rejects.toMatchObject({ labels: ['operation 0'] });
    expect(await kv.get(keys.membership('sub-ghost', live))).toBeUndefined();
    const counter = keys.seriesCounter(live, id('ser', 5), 2026);
    await repository.unitOfWork(live, actor).update(counter, { add: { next: 1 }, set: { tenant: stampOf(live) } }).commit(created);
    expect(await repository.read(live, counter)).toMatchObject({ next: 1 });
    const stranger = tenantScope({ account: id('acct', 666), company: live.company, mode: 'live' });
    await expect(repository.unitOfWork(stranger, actor).put({ ...keys.entity(stranger, 'CUS', id('cus', 6)), tenant: stampOf(stranger) }).commit(created))
      .rejects.toMatchObject({ labels: ['company'] });
    await expect(repository.unitOfWork(stranger, actor, { administer: 'company' }).update(keys.company(stranger), { set: { display_name: 'Presa' } }).commit(created))
      .rejects.toMatchObject({ labels: ['operation 0'] });
    const current = (await repository.company(live))!;
    await expect(repository.unitOfWork(stranger, actor, { administer: 'account' }).put(companyItem(stranger, { ...current, account: stranger.account, display_name: 'Presa' })).commit(created))
      .rejects.toMatchObject({ labels: ['operation 0'] });
    expect((await repository.company(live))!.display_name).toBe('Sintetica');
    await repository.unitOfWork(live, actor, { administer: 'company' }).put(companyItem(live, { ...current, display_name: 'Sintetica 2' }), { when: when.eq('version', 1) }).commit(created);
    expect((await repository.company(tenantScope({ ...live, mode: 'test' })))!.display_name).toBe('Sintetica 2');
    // A check of the company item asserts it is the scope's: a member's finalize can rely on live_status.
    await expect(repository.unitOfWork(live, actor).check(keys.company(live), when.eq('live_status', 'active'), 'live').commit(created)).rejects.toMatchObject({ labels: ['live'] });
    // A capability is per unit, never a repository default.
    const lax = new Repository(kv, { administer: 'account' } as never);
    expect(() => lax.unitOfWork(live, actor).delete(keys.account(live))).toThrow(/account administration/);
  });

  it('reads only what the scope may read, whatever an item\'s stamp says, and lists only its own partition\'s items', async () => {
    const kv = await store();
    const repository = new Repository(kv);
    const scope = scopeOf(670, 670, 'test'), live = liveOf(scope);
    const key = keys.entity(scope, 'CUS', id('cus', 8));
    await kv.put({ ...key, tenant: sharedStamp(scope) });
    expect(await repository.read(scope, key)).toBeDefined();
    expect(await repository.read(live, key)).toBeUndefined();
    expect(await repository.read(accountScope(scope.account), key)).toBeUndefined();
    await kv.put({ ...keys.account(scope), tenant: { account: scope.account } });
    await kv.put({ ...keys.accountKey(scope, id('key', 9)), tenant: { account: scope.account } });
    expect(await repository.read(scope, keys.account(scope))).toBeDefined();
    expect(await repository.read(scope, keys.accountKey(scope, id('key', 9)))).toBeUndefined();
    await expect(repository.list(codec, { binding: { list: 'keys', scope, filters: {} }, query: { pk: keys.account(scope).pk }, limit: 5 })).rejects.toThrow(/partitions/);
    // An item of another partition that names the scope's list (written around the repository) is not listed.
    await kv.put({ pk: 'USER#sub-1', sk: 'FORGED', tenant: stampOf(scope), gsi1pk: listPartition(scope, 'INV'), gsi1sk: '2026-12-07#x' });
    expect((await repository.list(codec, { binding: { list: 'invoices', scope, filters: {} }, query: { index: 'gsi1', pk: listPartition(scope, 'INV') }, limit: 5 })).items).toEqual([]);
  });
});

it('a tenant scope accepts only prefixed ULIDs and a known mode; an account scope only an account ID', () => {
  expect(() => tenantScope({ account: id('acct', 1), company: id('cmp', 1), mode: 'staging' as Mode })).toThrow();
  expect(() => tenantScope({ account: id('cmp', 1), company: id('cmp', 1), mode: 'test' })).toThrow();
  expect(() => tenantScope({ account: id('acct', 1), company: 'cmp_x#live', mode: 'test' })).toThrow();
  expect(() => accountScope(`${id('acct', 1)}#x`)).toThrow();
  expect(Object.isFrozen(scopeOf(1, 1, 'test'))).toBe(true);
});

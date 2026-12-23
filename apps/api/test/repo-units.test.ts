import { describe, expect, it } from 'vitest';
import { MemoryKV, type WriteOp } from '@openfatture/storage';
import { createPresetProfile } from '@openfatture/domain/presets';
import Fastify from 'fastify';
import {
  absentOrExpired, accountItem, companyItem, entityOf, fiscalProfileRecordSchema, accountSchema, companySchema, gsi1, gsi2, guards, InvalidCursorError, InvalidKeyError,
  creditBalanceKey, seriesCodeKey, CursorCodec, keys, listPartition, listQuerySchema, MAX_BUSINESS_OPERATIONS, MAX_CURSOR_LENGTH, moveCustomerInvoice, operatorQueue, profileItem, releaseGuard, Repository, RESERVED_ATTRIBUTES, shardOf, stampOf, storageFromEnv, takeOver, tenantScope, ttlFor, accountScope, UnitOfWork,
} from '../src/repo/index.js';
import { MemoryConsents } from '../src/repo/consents.js';
import { ulid } from '../src/v1/context.js';
import { v1Routes } from '../src/v1/index.js';

const id = (prefix: string, n: number) => `${prefix}_${ulid(Date.UTC(2026, 11, 7) + n, new Uint8Array(10).fill(n))}`;
const A = id('acct', 1), C = id('cmp', 2), INV = id('inv', 3), CUS = id('cus', 4), SER = id('ser', 5);
const test = tenantScope({ account: A, company: C, mode: 'test' });
const live = tenantScope({ account: A, company: C, mode: 'live' });

describe('key builders (plan §4.5)', () => {
  it('isolates series and credit guards by company and mode and keeps the ledger keys stable', () => {
    const guard = 'UNQ#SER#938db8c9f82c8cb58d3f3ef4fd250036a48d26a712753d2fde5abd03a85cabf4';
    expect(seriesCodeKey(test, '01')).toEqual({ pk: 'CMP#' + C + '#test', sk: guard });
    expect(seriesCodeKey(live, '01')).toEqual({ pk: 'CMP#' + C + '#live', sk: guard });
    expect(seriesCodeKey(test, '1').sk).not.toBe(guard);
    expect(creditBalanceKey(live, INV)).toEqual({ pk: 'CMP#' + C + '#live', sk: 'CREDIT#' + INV });
    expect(creditBalanceKey(test, INV).pk).not.toBe(creditBalanceKey(live, INV).pk);
    const other = tenantScope({ account: A, company: id('cmp', 9), mode: 'live' });
    expect(creditBalanceKey(other, INV).pk).not.toBe(creditBalanceKey(live, INV).pk);
    expect(() => seriesCodeKey(test, '01#1')).toThrow(InvalidKeyError);
    expect(() => creditBalanceKey(test, SER)).toThrow(InvalidKeyError);
  });

  it('build every item key of the access-pattern table', () => {
    expect([
      keys.account(accountScope(A)), keys.accountMember(test, 'sub-1'), keys.accountCompany(test, C), keys.accountKey(test, id('key', 5)),
      keys.company(test), keys.profile(live), keys.profile(test), keys.companyMember(test, 'sub-1'), keys.binding(test, 'aruba', 'demo'), keys.companyKey(test, id('key', 5)),
      keys.membership('sub-1', test), keys.membership('sub-1', accountScope(A)),
      keys.entity(test, 'INV', INV), keys.seriesCounter(test, SER, 2026), keys.purchaseCounter(live, 2026), keys.sandboxClock(test),
      keys.numberGuard(live, SER, 2026, 12), keys.customerInvoice(test, CUS, '2026-12-07', INV), keys.customerVat(test, 'IT', '01234567897', CUS),
      keys.vatClaim('01234567897'), keys.fileName('IT01234567897', 'A1b2C'), keys.rateBucket('key:abc'), keys.pointer('ROUTE', 'aruba', 'prod', 'IT01234567897'),
      keys.consent('sub-1', 'onerous_clauses', '2026-12-07'),
    ].map(key => `${key.pk} ${key.sk}`)).toEqual([
      `ACC#${A} PROFILE`, `ACC#${A} MEMBER#sub-1`, `ACC#${A} CMP#${C}`, `ACC#${A} KEY#${id('key', 5)}`,
      `CMP#${C} META`, `CMP#${C} PROFILE#live`, `CMP#${C} PROFILE#test`, `CMP#${C} MEMBER#sub-1`, `CMP#${C} BINDING#aruba#demo`, `CMP#${C} KEY#${id('key', 5)}`,
      `USER#sub-1 MEMBERSHIP#CMP#${C}`, `USER#sub-1 MEMBERSHIP#ACC#${A}`,
      `CMP#${C}#test INV#${INV}`, `CMP#${C}#test SERCTR#${SER}#2026`, `CMP#${C}#live RINCTR#2026`, `CMP#${C}#test CLOCK`,
      `CMP#${C}#live NUM#${SER}#2026#12`, `CMP#${C}#test XCI#${CUS}#2026-12-07#${INV}`, `CMP#${C}#test XCV#IT01234567897#${CUS}`,
      'VATCLAIM#IT01234567897 CLAIM', 'FNAME#IT01234567897#A1b2C USED', 'RATE#key:abc STATE', 'ROUTE#aruba#prod#IT01234567897 PTR',
      'CONSENT#sub-1 onerous_clauses#2026-12-07',
    ]);
    expect(keys.uniqueReference(test, 'CUS', 'ref').sk).toMatch(/^UNQ#CUSREF#[0-9a-f]{64}$/);
    expect(keys.idempotency(test, 'POST', '/v1/invoices', 'k').pk).toMatch(new RegExp(`^IDEMP#${C}#test#[0-9a-f]{64}$`));
    expect(keys.idempotency(test, 'POST', '/v1/invoices', 'k')).not.toEqual(keys.idempotency(live, 'POST', '/v1/invoices', 'k'));
    expect(keys.invitation(test, ' Mario@Example.invalid ')).toEqual(keys.invitation(test, 'mario@example.invalid'));
  });

  it('refuse a separator, a control character, a lone surrogate or a malformed ID, so no input reaches another key', () => {
    for (const build of [
      () => keys.entity(test, 'INV', `${INV}#x`), () => keys.entity(test, 'INV', 'inv_short'), () => keys.seriesCounter(test, 'A#B', 2026),
      () => keys.membership('sub#1', test), () => keys.vatClaim(''), () => keys.apiKeyLookup('ABC'), () => keys.rateBucket('a\uD800'),
      () => keys.sandboxClock(live), () => gsi1(test, 'INV', ['2026-12-07', 'a#b'], INV), () => gsi2('DUE', 4, 'x', keys.company(test)),
      () => keys.pointer('ROUTE', 'Aruba', 'prod', 'x'), () => keys.job(test, 'export#1', id('job', 6)),
      () => keys.consent('sub#1', 'terms', '2026-12-07'), () => keys.consent('sub-1', 'terms#x', '2026-12-07'), () => keys.consent('sub-1', 'terms', '2026-12-7'),
    ]) expect(build).toThrow(InvalidKeyError);
  });

  it('write each guard and index key one way only, so a uniqueness guard cannot be claimed twice', () => {
    for (const build of [
      () => keys.vatClaim('IT01234567897'), () => keys.vatClaim(' 01234567897'), () => keys.vatClaim('0123456789'),
      () => keys.numberGuard(test, SER, 2026, 0), () => keys.numberGuard(test, SER, 2026, 1.5), () => keys.numberGuard(test, SER, 2026, Number.MAX_SAFE_INTEGER + 1),
      () => keys.numberGuard(test, SER, 2026, '001' as never), () => keys.numberGuard(test, SER, 26, 1), () => keys.numberGuard(test, 'FPR', 2026, 1),
      () => keys.customerVat(test, 'it', '01234567897', CUS), () => keys.customerVat(test, 'IT', 'it01234567897', CUS), () => keys.customerVat(test, 'I', 'T01234567897', CUS),
      () => keys.customerInvoice(test, CUS, '2026-12-7', INV), () => keys.customerInvoice(test, CUS, '2026-13-01', INV), () => keys.customerInvoice(test, CUS, '2026-12-07T00:00', INV),
      () => keys.fileName('it01234567897', 'A1b2C'), () => keys.fileName('IT01234567897', 'A1b2'), () => keys.transmission(test, INV, 10_000),
    ]) expect(build).toThrow(InvalidKeyError);
    expect(keys.numberGuard(test, SER, 2026, 7).sk).toBe(`NUM#${SER}#2026#7`);
    expect(keys.transmission(test, INV, 3).sk).toBe(`TX#${INV}#0003`);
    expect(keys.delivery(test, id('we', 7), id('evt', 8)).sk).toBe(`DLV#${id('we', 7)}#${id('evt', 8)}`);
  });

  it('reserve the index attributes: GSI1 per company, mode and type; GSI2 sharded work queues and operator queues', () => {
    expect(gsi1(live, 'INV', ['2026-12-07', 12], INV)).toEqual({ gsi1pk: `CMP#${C}#live#INV`, gsi1sk: `2026-12-07#000000000012#${INV}` });
    const job = keys.job(test, 'export', id('job', 6));
    expect(gsi2('DUE', shardOf(job), '2026-12-07T09:00:00.000Z', job)).toEqual({ gsi2pk: `DUE#${shardOf(job)}`, gsi2sk: `2026-12-07T09:00:00.000Z#${job.pk}#${job.sk}` });
    expect(shardOf(job)).toBe(shardOf({ ...job }));
    expect(operatorQueue('verification', '2026-12-07T09:00:00.000Z', job)).toEqual({ gsi2pk: 'OPSQ#verification', gsi2sk: `2026-12-07T09:00:00.000Z#${job.pk}#${job.sk}` });
  });
});

describe('guards, materialised indexes and TTL helpers', () => {
  it('a guard is held by one owner and released only by it', async () => {
    const kv = new MemoryKV();
    await kv.transact([guards.number(live, SER, 2026, 1, INV)]);
    await expect(kv.transact([guards.number(live, SER, 2026, 1, id('inv', 9))])).rejects.toMatchObject({ failed: [0] });
    await expect(kv.transact([releaseGuard(keys.numberGuard(live, SER, 2026, 1), id('inv', 9))])).rejects.toMatchObject({ failed: [0] });
    await kv.transact([releaseGuard(keys.numberGuard(live, SER, 2026, 1), INV)]);
    await kv.transact([guards.vatClaim(live, '01234567897'), guards.fileName(live, 'IT01234567897', 'A1b2C', INV)]);
    expect((await kv.get(keys.vatClaim('01234567897')))!.tenant).toBeUndefined();
    expect(kv.snapshot()).toHaveLength(2);
  });

  it('moves the customer-invoice index only when the date or customer changes', () => {
    const before = { customer: CUS, date: '2026-12-07', invoice: INV };
    expect(moveCustomerInvoice(test, before, before)).toEqual([]);
    expect(moveCustomerInvoice(test, undefined, before)).toEqual([{ put: { ...keys.customerInvoice(test, CUS, '2026-12-07', INV), tenant: { account: A, company: C, mode: 'test' }, ...before } }]);
    expect(moveCustomerInvoice(test, before, { ...before, date: '2026-12-08' })).toEqual([
      { delete: keys.customerInvoice(test, CUS, '2026-12-07', INV) },
      { put: { ...keys.customerInvoice(test, CUS, '2026-12-08', INV), tenant: { account: A, company: C, mode: 'test' }, ...before, date: '2026-12-08' } },
    ]);
  });

  it('sets TTLs from §4.4–4.5 and lets a writer take a key whose record expired', async () => {
    const now = Date.UTC(2026, 11, 7);
    expect(ttlFor('idempotency', now).ttl - now / 1000).toBe(72 * 3600);
    expect(ttlFor('event', now).ttl - now / 1000).toBe(30 * 86_400);
    expect(ttlFor('invitation', now).ttl - now / 1000).toBe(7 * 86_400);
    let clock = now;
    const kv = new MemoryKV({ clock: () => clock });
    const key = keys.idempotency(test, 'POST', '/v1/customers', 'k');
    await kv.put({ ...key, state: 'done', ...ttlFor('idempotency', now) }, absentOrExpired(now));
    await expect(kv.put({ ...key, state: 'again' }, absentOrExpired(clock))).rejects.toMatchObject({ failed: [0] });
    clock += 72 * 3600 * 1000;
    await kv.transact([takeOver({ ...key, state: 'again', ...ttlFor('idempotency', clock) }, clock)]);
    expect(await kv.get(key)).toEqual({ ...key, state: 'again', ...ttlFor('idempotency', clock) });
  });
});

const timestamps = { created: '2026-12-07T09:00:00.000Z', updated: '2026-12-07T09:00:00.000Z', version: 1 };
const company = { object: 'company' as const, id: C, account: A, display_name: 'Sintetica', sandbox_only: true, live_status: 'inactive' as const, vat_verification: { state: 'unverified' as const }, ...timestamps };

describe('unit of work limits', () => {
  it('needs a business operation, fits the 100-item transaction, keeps events snapshot-lite and commits once', async () => {
    const kv = new MemoryKV();
    const commit = (uow: UnitOfWork, object: Record<string, string> = { id: CUS }, idempotency?: WriteOp) => uow.commit({ event: { type: 'customer.updated', object }, audit: { action: 'customer.update', target: CUS }, idempotency });
    await expect(commit(new UnitOfWork(kv, test, { type: 'system', name: 'test' }))).rejects.toThrow(/at least one/);
    await kv.put(companyItem(test, company));
    const full = new UnitOfWork(kv, test, { type: 'system', name: 'test' });
    for (let n = 0; n < MAX_BUSINESS_OPERATIONS; n++) full.put({ ...keys.entity(test, 'CUS', id('cus', 100 + n)), tenant: stampOf(test) });
    expect(() => full.put({ ...keys.entity(test, 'CUS', id('cus', 99)), tenant: stampOf(test) })).toThrow(/at most 96/);
    const big = new UnitOfWork(kv, test, { type: 'system', name: 'test' }).put({ ...keys.entity(test, 'CUS', CUS), tenant: stampOf(test) });
    await expect(commit(big, { lines: 'x'.repeat(17_000) })).rejects.toThrow(/event object/);
    // 96 business operations, the event, the audit record, an idempotency record and the company check: 100 items.
    await commit(full, { id: CUS }, { put: { ...keys.idempotency(test, 'POST', '/v1/customers', 'k'), state: 'done' } });
    expect(kv.snapshot()).toHaveLength(1 + MAX_BUSINESS_OPERATIONS + 3);
    await expect(commit(full)).rejects.toThrow(/already committed/);
    expect(() => full.delete(keys.entity(test, 'CUS', CUS))).toThrow(/already committed/);
  });
});

describe('entity schemas (account, company, fiscal profiles)', () => {

  it('round-trips through items stamped with their tenant, and never uses a reserved attribute', () => {
    for (const schema of [accountSchema, companySchema, fiscalProfileRecordSchema]) for (const name of RESERVED_ATTRIBUTES) expect(Object.keys(schema.shape)).not.toContain(name);
    const item = companyItem(test, company);
    expect(item).toMatchObject({ pk: `CMP#${C}`, sk: 'META', tenant: { account: A, company: C, mode: 'shared' } });
    expect(entityOf(companySchema, item)).toEqual(company);
    const account = accountItem(test, { object: 'account', id: A, name: 'Studio Sintetico', kind: 'developer', ...timestamps });
    expect(account.tenant).toEqual({ account: A });
    const profile = profileItem(live, { object: 'fiscal_profile', company: C, livemode: true, profile: createPresetProfile('forfettario_professional'), updated: timestamps.updated, version: 1 });
    expect(profile).toMatchObject({ sk: 'PROFILE#live', tenant: { account: A, company: C, mode: 'live' } });
    expect(entityOf(fiscalProfileRecordSchema, profile).profile.tax_regime).toBe('RF19');
  });

  it('refuses an entity that does not belong to the scope, or a profile of the other mode (SEC-02)', () => {
    expect(() => companyItem(test, { ...company, account: id('acct', 7) })).toThrow(/does not belong/);
    expect(() => companyItem(tenantScope({ account: A, company: id('cmp', 8), mode: 'test' }), company)).toThrow(/does not belong/);
    expect(() => profileItem(test, { object: 'fiscal_profile', company: C, livemode: true, profile: createPresetProfile('srl'), updated: timestamps.updated, version: 1 })).toThrow(/does not belong/);
    expect(() => companyItem(test, { ...company, live_status: 'live' as never })).toThrow();
  });
});

describe('storage from the environment', () => {
  it('uses memory locally with a per-process cursor key, and DynamoDB plus the cursor secret in production', async () => {
    const local = storageFromEnv({});
    expect(local.repository).toBeInstanceOf(Repository);
    expect(await local.cursors()).toBe(await local.cursors());
    expect(() => storageFromEnv({ NODE_ENV: 'production' })).toThrow(/TABLE_NAME/);
    let reads = 0;
    const deployed = storageFromEnv({ AWS_LAMBDA_FUNCTION_NAME: 'api', TABLE_NAME: 'Ledger', CURSOR_HMAC_SECRET_ARN: 'arn:secret' }, async () => { reads++; if (reads === 1) throw new Error('throttled'); return 'x'.repeat(64); });
    await expect(deployed.cursors()).rejects.toThrow('throttled');
    await deployed.cursors(); await deployed.cursors();
    expect(reads).toBe(2);
    await expect(storageFromEnv({ AWS_LAMBDA_FUNCTION_NAME: 'api', TABLE_NAME: 'Ledger' }).cursors()).rejects.toThrow(/CURSOR_HMAC_SECRET_ARN/);
    await expect(storageFromEnv({}, async () => 'short').cursors()).resolves.toBeDefined();
    await expect(storageFromEnv({ CURSOR_HMAC_SECRET_ARN: 'arn:secret' }, async () => 'short').cursors()).rejects.toThrow(/32 bytes/);
  });

  it('round-trips the longest start keys the builders make, and refuses one that no longer fits', () => {
    const codec = new CursorCodec(Buffer.alloc(32, 1));
    const binding = { list: 'customers', scope: test, filters: { sort: 'name_asc' } };
    const query = { index: 'gsi1' as const, pk: listPartition(test, 'CUS') };
    for (const sort of [['株'.repeat(200), 'é'.repeat(200)], Array.from({ length: 4 }, () => '"\\'.repeat(100))]) {
      const after = { ...keys.entity(test, 'CUS', CUS), ...gsi1(test, 'CUS', sort, CUS) };
      const cursor = codec.encode(binding, after, query);
      expect(cursor.length).toBeLessThanOrEqual(MAX_CURSOR_LENGTH);
      expect(codec.decode(cursor, binding, query)).toEqual(after);
    }
    expect(() => codec.encode(binding, { pk: 'P', sk: 'x'.repeat(MAX_CURSOR_LENGTH) }, { pk: 'P' })).toThrow(/too long/);
    expect(() => codec.encode(binding, { pk: 'P', sk: 'x' }, query)).toThrow(/does not match/);
    // An empty or over-long cursor passes the schema and is refused as invalid_cursor, like any other bad one.
    expect(listQuerySchema.parse({ cursor: '' })).toEqual({ limit: 25, cursor: '' });
    expect(() => codec.decode('', binding, query)).toThrow(InvalidCursorError);
  });

  it('answers an invalid cursor with the 400 invalid_cursor problem, in both languages', async () => {
    const app = Fastify();
    await app.register(async v1 => {
      await v1Routes(v1, { verifySession: async () => { throw new Error('unused'); }, consents: { consents: new MemoryConsents(), ipHash: async () => 'unused', now: () => new Date() }, storage: storageFromEnv({}) });
      v1.get('/probe', { config: { public: true } }, async () => { throw new InvalidCursorError(); });
    }, { prefix: '/v1' });
    for (const [language, title] of [['en', 'Invalid cursor'], ['it', 'Cursore non valido']]) {
      const response = await app.inject({ url: '/v1/probe?cursor=x', headers: { 'accept-language': language } });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: 'invalid_cursor', title, retryable: false, errors: [{ parameter: 'cursor', code: 'invalid' }] });
    }
  });
});

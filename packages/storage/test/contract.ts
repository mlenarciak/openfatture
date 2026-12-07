/**
 * The one contract every KeyValueStore implementation passes (ARCH-06): MemoryKV always, DynamoKV on DynamoDB Local
 * (a CI service container), and the SQLite store when PR-52 adds it. A behaviour that is not pinned here may drift.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { ConditionFailedError, InvalidRequestError, itemSize, MAX_ITEM_BYTES, when, type Item, type KeyValueStore } from '../src/index.js';

export interface ContractClock { now: number }
/** Returns a store whose TTL clock reads `clock.now`; partitions are unique per test, so a store may be shared. */
export type StoreFactory = (clock: ContractClock) => KeyValueStore | Promise<KeyValueStore>;

const T0 = Date.UTC(2026, 11, 7, 9, 0, 0);
const seconds = (ms: number) => Math.floor(ms / 1000);

export function kvContract(name: string, factory: StoreFactory) {
  describe(`KeyValueStore contract: ${name}`, () => {
    let kv: KeyValueStore;
    let clock: ContractClock;
    let p: (name: string) => string;
    beforeEach(async () => {
      clock = { now: T0 };
      kv = await factory(clock);
      const run = randomUUID();
      p = partition => `T#${run}#${partition}`;
    });
    const sks = (items: readonly Item[]) => items.map(item => item.sk);

    it('stores and returns every value type unchanged, dropping undefined map entries', async () => {
      const item = { pk: p('a'), sk: 'ONE', s: 'testo', empty: '', n: 42, neg: -7, yes: true, no: false, nil: null, list: ['x', 1, [true]], map: { a: { b: 'c' }, gone: undefined }, skip: undefined };
      await kv.put(item);
      expect(await kv.get({ pk: p('a'), sk: 'ONE' })).toEqual({ pk: p('a'), sk: 'ONE', s: 'testo', empty: '', n: 42, neg: -7, yes: true, no: false, nil: null, list: ['x', 1, [true]], map: { a: { b: 'c' } } });
      expect(await kv.get({ pk: p('a'), sk: 'TWO' })).toBeUndefined();
    });

    it('refuses what DynamoDB would refuse, before writing anything', async () => {
      const bad: Item[] = [
        { pk: '', sk: 'x' }, { pk: p('v'), sk: '' }, { pk: p('v'), sk: 'x', n: 1.5 }, { pk: p('v'), sk: 'x', n: Number.NaN },
        { pk: p('v'), sk: 'x', gsi1pk: '' }, { pk: p('v'), sk: 'x', gsi1pk: 5 as never }, { pk: p('v'), sk: 'x', ttl: 'soon' },
        { pk: p('v'), sk: 'x', 'bad name': 1 }, { pk: p('v'), sk: 'x', big: 'x'.repeat(410_000) }, { pk: p('v'), sk: 'x', when: new Date() as never },
        { pk: p('v'), sk: 'x', deep: JSON.parse(`${'{"a":'.repeat(33)}1${'}'.repeat(33)}`) }, { pk: p('v'), sk: 'x', m: { '': 1 } },
        { pk: p('v'), sk: 'A\uD800' }, { pk: p('v'), sk: 'x', s: 'lone \uDC00 surrogate' },
        { pk: p('v'), sk: 'x', gsi1pk: p('L'), gsi1sk: 'y'.repeat(1025) }, { pk: p('v'), sk: 'x', gsi1pk: 'y'.repeat(2049), gsi1sk: 'y' },
        { pk: p('v'), sk: 'x', meta: JSON.parse('{"__proto__":{"admin":true},"a":1}') }, JSON.parse(`{"pk":"${p('v')}","sk":"x","__proto__":1}`),
      ];
      for (const item of bad) await expect(kv.put(item), JSON.stringify(item).slice(0, 60)).rejects.toBeInstanceOf(InvalidRequestError);
      await kv.put({ pk: p('v'), sk: 'deep', deep: JSON.parse(`${'{"a":'.repeat(31)}1${'}'.repeat(31)}`), m: { 'chiave con spazi': 'é \u{1F600}' } });
      await expect(kv.update({ pk: p('v'), sk: 'x' }, { set: { pk: 'other' } })).rejects.toBeInstanceOf(InvalidRequestError);
      await expect(kv.update({ pk: p('v'), sk: 'x' }, { set: { a: 1 }, remove: ['a'] })).rejects.toBeInstanceOf(InvalidRequestError);
      await expect(kv.update({ pk: p('v'), sk: 'x' }, {})).rejects.toBeInstanceOf(InvalidRequestError);
      // Expression limits: both back ends refuse what would exceed DynamoDB's 4 KB expressions.
      const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`a${i}`, i]));
      await expect(kv.update({ pk: p('v'), sk: 'x' }, { set: many(101) })).rejects.toBeInstanceOf(InvalidRequestError);
      await expect(kv.put({ pk: p('v'), sk: 'x' }, when.or(...Array.from({ length: 51 }, (_, i) => when.eq('a', i))))).rejects.toBeInstanceOf(InvalidRequestError);
      const large = 'x'.repeat(390_000);
      await expect(kv.transact(Array.from({ length: 11 }, (_, i) => ({ update: { pk: p('v'), sk: `U#${i}` }, changes: { set: { large } } })))).rejects.toBeInstanceOf(InvalidRequestError);
      await kv.update({ pk: p('v'), sk: 'x' }, { set: many(100) }, when.or(...Array.from({ length: 50 }, (_, i) => when.ne('a', i))));
      // add brings guard terms of its own, which do not count against the caller's 50; at most 25 adds per update.
      await expect(kv.update({ pk: p('v'), sk: 'x' }, { add: many(26) })).rejects.toBeInstanceOf(InvalidRequestError);
      await kv.update({ pk: p('v'), sk: 'x' }, { add: many(25), set: { b: 1 } }, when.or(...Array.from({ length: 50 }, (_, i) => when.ne('a', i + 1000))));
      await expect(kv.update({ pk: p('v'), sk: 'x' }, { set: { gsi2pk: p('Q'), gsi2sk: 'y'.repeat(1025) } })).rejects.toBeInstanceOf(InvalidRequestError);
      await kv.put({ pk: p('v'), sk: 'idx', gsi1pk: 'y'.repeat(2048), gsi1sk: 'y'.repeat(1024), zero: -0 });
      expect(Object.is((await kv.get({ pk: p('v'), sk: 'idx' }))!.zero, 0)).toBe(true);
      expect(sks((await kv.query({ pk: p('v') })).items)).toEqual(['deep', 'idx', 'x']);
      // The rendered expressions must fit DynamoDB's 300 operators and 4 KB, whatever the term count.
      const notted = when.and(...Array.from({ length: 50 }, (_, i) => when.not(when.not(when.not(when.not(when.not(when.eq(`a${i}`, i))))))));
      await expect(kv.put({ pk: p('v'), sk: 'ops' }, notted)).rejects.toBeInstanceOf(InvalidRequestError);
      await expect(kv.query({ pk: p('v'), filter: notted })).rejects.toBeInstanceOf(InvalidRequestError);
      const wide = when.or(...Array.from({ length: 50 }, (_, i) => when.ne('a', i + 1000)));
      await expect(kv.update({ pk: p('v'), sk: 'x' }, { add: many(25), set: many(25) }, wide)).rejects.toBeInstanceOf(InvalidRequestError);
      await kv.update({ pk: p('v'), sk: 'x' }, { add: many(10) }, wide);
    });

    it('refuses an operation of two kinds, and attribute names that are not strings', async () => {
      const key = { pk: p('kinds'), sk: 'x' };
      await kv.put({ ...key, a: 1 });
      await expect(kv.transact([{ check: key, when: when.itemPresent, delete: key } as never])).rejects.toBeInstanceOf(InvalidRequestError);
      for (const name of [new String('a'), ['a']]) {
        await expect(kv.update(key, { remove: [name as never] })).rejects.toBeInstanceOf(InvalidRequestError);
        await expect(kv.put({ ...key, a: 2 }, { op: 'exists', attr: name as never })).rejects.toBeInstanceOf(InvalidRequestError);
      }
      expect(Object.isFrozen(when) && Object.isFrozen(when.itemAbsent)).toBe(true);
      // Arrays with holes: memory would keep them, DynamoDB would drop them, so both refuse them.
      for (const list of [[, 1], new Array(3), new Array(1e8)]) await expect(kv.put({ ...key, list })).rejects.toBeInstanceOf(InvalidRequestError);
      await expect(kv.put({ ...key, a: 3 }, { op: 'and', all: [, when.itemPresent] as never })).rejects.toBeInstanceOf(InvalidRequestError);
      expect(await kv.get(key)).toMatchObject({ a: 1 });
    });

    it('reads only an item\'s own attributes, never inherited ones', async () => {
      await kv.put({ pk: p('proto'), sk: 'x', a: 1 });
      const key = { pk: p('proto'), sk: 'x' };
      await expect(kv.put({ ...key, a: 2 }, when.exists('constructor'))).rejects.toBeInstanceOf(ConditionFailedError);
      await kv.put({ ...key, a: 3 }, when.notExists('toString'));
      expect((await kv.update(key, { add: { valueOf: 1 } })).valueOf).toBe(1);
      expect((await kv.update({ pk: p('proto'), sk: 'y' }, { add: { hasOwnProperty: 3 } })).hasOwnProperty).toBe(3);
      expect(sks((await kv.query({ pk: p('proto'), filter: when.exists('constructor') })).items)).toEqual([]);
    });

    it('sizes numbers as DynamoDB does: an item of exactly 400 KB is stored, one byte more is refused', async () => {
      const numbers = Array.from({ length: 12_000 }, (_, i) => [-(123_456_789 + i), 120, 123_456_790 + 10 * i, 7, -1000]).flat();
      const base = { pk: p('size'), sk: 'N', numbers, pad: '' };
      const pad = 'x'.repeat(MAX_ITEM_BYTES - itemSize(base));
      await kv.put({ ...base, pad });
      expect((await kv.get({ pk: p('size'), sk: 'N' }))!.numbers).toEqual(numbers);
      await expect(kv.put({ ...base, sk: 'M', pad: `${pad}x` })).rejects.toBeInstanceOf(InvalidRequestError);
    });

    it('evaluates conditions with DynamoDB semantics: missing attributes, mixed types, and/or/not', async () => {
      await kv.put({ pk: p('c'), sk: 'X', s: 'abc', n: 5, b: true });
      const holds = async (condition: Parameters<typeof when.not>[0]) => kv.update({ pk: p('c'), sk: 'X' }, { add: { hits: 1 } }, condition).then(() => true, error => {
        if (error instanceof ConditionFailedError) return false;
        throw error;
      });
      expect(await holds(when.ne('missing', 'x'))).toBe(true);
      expect(await holds(when.ne('n', '5'))).toBe(true);
      expect(await holds(when.eq('n', '5'))).toBe(false);
      expect(await holds(when.eq('n', 5))).toBe(true);
      expect(await holds(when.eq('b', true))).toBe(true);
      expect(await holds(when.lt('s', 10))).toBe(false);
      expect(await holds(when.lt('missing', 10))).toBe(false);
      expect(await holds(when.not(when.eq('missing', 'x')))).toBe(true);
      expect(await holds(when.beginsWith('n', '5'))).toBe(false);
      expect(await holds(when.beginsWith('s', 'ab'))).toBe(true);
      expect(await holds(when.and(when.gt('n', 4), when.le('s', 'abc')))).toBe(true);
      expect(await holds(when.or(when.gt('n', 5), when.exists('missing')))).toBe(false);
      expect(await holds(when.itemPresent)).toBe(true);
      await expect(holds(when.lt('b', true as never))).rejects.toBeInstanceOf(InvalidRequestError);
      expect((await kv.get({ pk: p('c'), sk: 'X' }))!.hits).toBe(8);
    });

    it('conditional put and delete change nothing when the condition fails', async () => {
      await kv.put({ pk: p('g'), sk: 'GUARD', owner: 'a' }, when.itemAbsent);
      await expect(kv.put({ pk: p('g'), sk: 'GUARD', owner: 'b' }, when.itemAbsent)).rejects.toMatchObject({ name: 'ConditionFailedError', failed: [0] });
      await expect(kv.delete({ pk: p('g'), sk: 'GUARD' }, when.eq('owner', 'b'))).rejects.toBeInstanceOf(ConditionFailedError);
      expect((await kv.get({ pk: p('g'), sk: 'GUARD' }))!.owner).toBe('a');
      await kv.delete({ pk: p('g'), sk: 'GUARD' }, when.eq('owner', 'a'));
      await kv.delete({ pk: p('g'), sk: 'GUARD' });
      expect(await kv.get({ pk: p('g'), sk: 'GUARD' })).toBeUndefined();
    });

    it('updates create absent items, add counts from zero, remove drops attributes, and the result is returned', async () => {
      const key = { pk: p('u'), sk: 'COUNTER' };
      expect(await kv.update(key, { add: { next: 1 }, set: { label: 'serie' } })).toEqual({ ...key, next: 1, label: 'serie' });
      expect(await kv.update(key, { add: { next: 2 }, remove: ['label'] }, when.eq('next', 1))).toEqual({ ...key, next: 3 });
      await expect(kv.update(key, { add: { next: 1 } }, when.eq('next', 1))).rejects.toBeInstanceOf(ConditionFailedError);
      await expect(kv.update({ pk: p('u'), sk: 'NEW' }, { set: { a: 1 } }, when.itemPresent)).rejects.toBeInstanceOf(ConditionFailedError);
      expect(await kv.get({ pk: p('u'), sk: 'NEW' })).toBeUndefined();
      // add applies only to a missing or numeric attribute that stays a safe integer: otherwise its condition fails.
      await kv.put({ ...key, next: Number.MAX_SAFE_INTEGER - 1, text: 'x' });
      expect((await kv.update(key, { add: { next: 1 } })).next).toBe(Number.MAX_SAFE_INTEGER);
      await expect(kv.update(key, { add: { next: 1 } })).rejects.toMatchObject({ name: 'ConditionFailedError', failed: [0] });
      await expect(kv.update(key, { add: { text: 1 } })).rejects.toBeInstanceOf(ConditionFailedError);
      await expect(kv.transact([{ put: { pk: p('u'), sk: 'OTHER' } }, { update: key, changes: { add: { next: 2 } } }])).rejects.toMatchObject({ failed: [1] });
      expect(await kv.get({ pk: p('u'), sk: 'OTHER' })).toBeUndefined();
      expect((await kv.update(key, { add: { next: -Number.MAX_SAFE_INTEGER } })).next).toBe(0);
    });

    it('queries a partition by prefix and range, in UTF-8 byte order, both directions', async () => {
      const keys = ['INV#b', 'INV#a', 'CUS#1', 'INV#\u{E000}', 'INV#\u{1F600}', 'INV#é', 'INVX'];
      for (const sk of keys) await kv.put({ pk: p('q'), sk });
      await kv.put({ pk: p('q2'), sk: 'INV#a' });
      expect(sks((await kv.query({ pk: p('q'), sk: { prefix: 'INV#' } })).items)).toEqual(['INV#a', 'INV#b', 'INV#é', 'INV#\u{E000}', 'INV#\u{1F600}']);
      expect(sks((await kv.query({ pk: p('q'), sk: { prefix: 'INV#' }, order: 'desc' })).items)).toEqual(['INV#\u{1F600}', 'INV#\u{E000}', 'INV#é', 'INV#b', 'INV#a']);
      expect(sks((await kv.query({ pk: p('q'), sk: { between: ['INV#a', 'INV#é'] } })).items)).toEqual(['INV#a', 'INV#b', 'INV#é']);
      expect(sks((await kv.query({ pk: p('q'), sk: { gt: 'INV#é' } })).items)).toEqual(['INV#\u{E000}', 'INV#\u{1F600}', 'INVX']);
      expect(sks((await kv.query({ pk: p('q'), sk: { le: 'CUS#1' } })).items)).toEqual(['CUS#1']);
      expect(sks((await kv.query({ pk: p('q'), sk: { eq: 'INV#b' } })).items)).toEqual(['INV#b']);
      await expect(kv.query({ pk: p('q'), sk: { between: ['z', 'a'] } })).rejects.toBeInstanceOf(InvalidRequestError);
      await expect(kv.query({ pk: p('q'), sk: { prefix: '' } })).rejects.toBeInstanceOf(InvalidRequestError);
      // A start key must satisfy the sort-key condition.
      await expect(kv.query({ pk: p('q'), sk: { prefix: 'INV#' }, after: { pk: p('q'), sk: 'CUS#1' } })).rejects.toBeInstanceOf(InvalidRequestError);
      await expect(kv.query({ pk: p('q'), sk: { between: ['INV#a', 'INV#b'] }, after: { pk: p('q'), sk: 'Z' } })).rejects.toBeInstanceOf(InvalidRequestError);
      expect(sks((await kv.query({ pk: p('q'), sk: { prefix: 'INV#' }, after: { pk: p('q'), sk: 'INV#b' } })).items)).toEqual(['INV#é', 'INV#\u{E000}', 'INV#\u{1F600}']);
      // Key bounds follow the key sizes: DynamoDB refuses longer ones rather than finding nothing.
      for (const sk of [{ eq: 'x'.repeat(1025) }, { prefix: 'x'.repeat(1025) }, { between: ['a', 'x'.repeat(1025)] as const }]) {
        await expect(kv.query({ pk: p('q'), sk }), JSON.stringify(sk).slice(0, 30)).rejects.toBeInstanceOf(InvalidRequestError);
      }
      expect((await kv.query({ pk: p('q'), sk: { prefix: 'x'.repeat(1024) } })).items).toEqual([]);
    });

    it('pages by limit: next is set whenever a page stops at the limit, and resumes after it', async () => {
      for (let i = 0; i < 5; i++) await kv.put({ pk: p('page'), sk: `K#${i}` });
      const first = await kv.query({ pk: p('page'), limit: 2 });
      expect(sks(first.items)).toEqual(['K#0', 'K#1']);
      expect(first.next).toEqual({ pk: p('page'), sk: 'K#1' });
      const second = await kv.query({ pk: p('page'), limit: 3, after: first.next });
      expect(sks(second.items)).toEqual(['K#2', 'K#3', 'K#4']);
      expect(second.next).toEqual({ pk: p('page'), sk: 'K#4' });
      expect(await kv.query({ pk: p('page'), limit: 3, after: second.next })).toEqual({ items: [] });
      expect((await kv.query({ pk: p('page'), limit: 6 })).next).toBeUndefined();
      expect(sks((await kv.query({ pk: p('page'), order: 'desc', after: { pk: p('page'), sk: 'K#2x' } })).items)).toEqual(['K#2', 'K#1', 'K#0']);
      await expect(kv.query({ pk: p('page'), after: { pk: p('other'), sk: 'K#1' } })).rejects.toBeInstanceOf(InvalidRequestError);
    });

    it('filters after the limit, so a filtered page may be short while next stays correct', async () => {
      for (let i = 0; i < 4; i++) await kv.put({ pk: p('f'), sk: `K#${i}`, status: i % 2 ? 'draft' : 'final' });
      const page = await kv.query({ pk: p('f'), limit: 3, filter: when.eq('status', 'final') });
      expect(sks(page.items)).toEqual(['K#0', 'K#2']);
      expect(page.next).toEqual({ pk: p('f'), sk: 'K#2' });
    });

    it('index queries are sparse, return only projected attributes (GSI1 all of them), and refuse consistent reads and unprojected filters', async () => {
      await kv.put({ pk: p('i'), sk: 'INV#1', gsi1pk: p('LIST'), gsi1sk: '2026-01-02#1', status: 'final', tenant: { company: 'c' }, secret: 'x' });
      await kv.put({ pk: p('i'), sk: 'INV#2', gsi1pk: p('LIST'), gsi1sk: '2026-01-01#2', status: 'draft' });
      await kv.put({ pk: p('i'), sk: 'INV#3', status: 'final' });
      await kv.put({ pk: p('i'), sk: 'JOB#1', gsi2pk: p('DUE'), gsi2sk: '2026-01-01', status: 'x' });
      const list = await kv.query({ index: 'gsi1', pk: p('LIST'), order: 'desc' });
      expect(list.items).toEqual([
        { pk: p('i'), sk: 'INV#1', gsi1pk: p('LIST'), gsi1sk: '2026-01-02#1', status: 'final', tenant: { company: 'c' }, secret: 'x' },
        { pk: p('i'), sk: 'INV#2', gsi1pk: p('LIST'), gsi1sk: '2026-01-01#2', status: 'draft' },
      ]);
      const first = await kv.query({ index: 'gsi1', pk: p('LIST'), limit: 1 });
      expect(first.next).toEqual({ pk: p('i'), sk: 'INV#2', gsi1pk: p('LIST'), gsi1sk: '2026-01-01#2' });
      expect(sks((await kv.query({ index: 'gsi1', pk: p('LIST'), after: first.next })).items)).toEqual(['INV#1']);
      expect(sks((await kv.query({ index: 'gsi1', pk: p('LIST'), filter: when.eq('status', 'final') })).items)).toEqual(['INV#1']);
      expect((await kv.query({ index: 'gsi2', pk: p('DUE') })).items).toEqual([{ pk: p('i'), sk: 'JOB#1', gsi2pk: p('DUE'), gsi2sk: '2026-01-01' }]);
      await expect(kv.query({ index: 'gsi1', pk: p('LIST'), consistent: true })).rejects.toBeInstanceOf(InvalidRequestError);
      expect(sks((await kv.query({ index: 'gsi1', pk: p('LIST'), filter: when.eq('secret', 'x') })).items)).toEqual(['INV#1']);
      await expect(kv.query({ index: 'gsi2', pk: p('DUE'), filter: when.eq('status', 'x') })).rejects.toBeInstanceOf(InvalidRequestError);
      // No filter on the key attributes of the table or index queried; the other's keys are fine.
      for (const query of [{ pk: p('i'), filter: when.beginsWith('sk', 'INV#') }, { pk: p('i'), filter: when.exists('pk') }, { index: 'gsi1' as const, pk: p('LIST'), filter: when.beginsWith('gsi1sk', '2026') }, { index: 'gsi1' as const, pk: p('LIST'), filter: when.exists('gsi1pk') }]) {
        await expect(kv.query(query), JSON.stringify(query.filter)).rejects.toBeInstanceOf(InvalidRequestError);
      }
      expect(sks((await kv.query({ pk: p('i'), filter: when.exists('gsi1sk') })).items)).toEqual(['INV#1', 'INV#2']);
      expect(sks((await kv.query({ index: 'gsi1', pk: p('LIST'), filter: when.beginsWith('sk', 'INV#1') })).items)).toEqual(['INV#1']);
    });

    it('hides expired items from reads while they still hold their key for conditions', async () => {
      const now = seconds(clock.now);
      await kv.put({ pk: p('ttl'), sk: 'IDEMP', ttl: now + 60, gsi1pk: p('TTL'), gsi1sk: 'a' });
      await kv.put({ pk: p('ttl'), sk: 'KEEP', ttl: now + 3600 });
      await kv.put({ pk: p('ttl'), sk: 'NONE' });
      clock.now += 60_000;
      expect(await kv.get({ pk: p('ttl'), sk: 'IDEMP' })).toBeUndefined();
      expect(sks((await kv.query({ pk: p('ttl') })).items)).toEqual(['KEEP', 'NONE']);
      expect((await kv.query({ index: 'gsi1', pk: p('TTL') })).items).toEqual([]);
      await expect(kv.put({ pk: p('ttl'), sk: 'IDEMP' }, when.itemAbsent)).rejects.toBeInstanceOf(ConditionFailedError);
      await kv.put({ pk: p('ttl'), sk: 'IDEMP', state: 'new' }, when.expiredOr(when.itemAbsent, seconds(clock.now)));
      await expect(kv.put({ pk: p('ttl'), sk: 'KEEP' }, when.expiredOr(when.itemAbsent, seconds(clock.now)))).rejects.toBeInstanceOf(ConditionFailedError);
      expect((await kv.get({ pk: p('ttl'), sk: 'IDEMP' }))!.state).toBe('new');
    });

    it('commits a transaction all or nothing and reports every failed condition', async () => {
      await kv.put({ pk: p('tx'), sk: 'UNQ#1', owner: 'x' });
      await kv.put({ pk: p('tx'), sk: 'UNQ#2', owner: 'y' });
      const attempt = kv.transact([
        { put: { pk: p('tx'), sk: 'INV#new', total: '10.00' }, when: when.itemAbsent },
        { update: { pk: p('tx'), sk: 'CTR' }, changes: { add: { next: 1 } } },
        { put: { pk: p('tx'), sk: 'UNQ#1', owner: 'z' }, when: when.itemAbsent },
        { delete: { pk: p('tx'), sk: 'UNQ#2' } },
        { check: { pk: p('tx'), sk: 'MISSING' }, when: when.itemPresent },
      ]);
      await expect(attempt).rejects.toMatchObject({ name: 'ConditionFailedError', failed: [2, 4] });
      expect(sks((await kv.query({ pk: p('tx') })).items)).toEqual(['UNQ#1', 'UNQ#2']);
      expect((await kv.get({ pk: p('tx'), sk: 'UNQ#1' }))!.owner).toBe('x');
      await kv.transact([
        { put: { pk: p('tx'), sk: 'INV#new', total: '10.00' }, when: when.itemAbsent },
        { update: { pk: p('tx'), sk: 'CTR' }, changes: { add: { next: 1 } } },
        { delete: { pk: p('tx'), sk: 'UNQ#2' }, when: when.eq('owner', 'y') },
        { check: { pk: p('tx'), sk: 'UNQ#1' }, when: when.eq('owner', 'x') },
      ]);
      expect(sks((await kv.query({ pk: p('tx') })).items)).toEqual(['CTR', 'INV#new', 'UNQ#1']);
    });

    it('refuses empty, oversized and self-overlapping transactions', async () => {
      await expect(kv.transact([])).rejects.toBeInstanceOf(InvalidRequestError);
      await expect(kv.transact(Array.from({ length: 101 }, (_, i) => ({ put: { pk: p('big'), sk: `K#${i}` } })))).rejects.toBeInstanceOf(InvalidRequestError);
      await expect(kv.transact([{ put: { pk: p('dup'), sk: 'A' } }, { delete: { pk: p('dup'), sk: 'A' } }])).rejects.toBeInstanceOf(InvalidRequestError);
      await expect(kv.transact([{ check: { pk: p('dup'), sk: 'A' } } as never])).rejects.toBeInstanceOf(InvalidRequestError);
      await kv.transact(Array.from({ length: 100 }, (_, i) => ({ put: { pk: p('big'), sk: `K#${String(i).padStart(3, '0')}` } })));
      expect((await kv.query({ pk: p('big'), limit: 1000 })).items).toHaveLength(100);
    });

    it('scans page by page, returning only what the filter selects and hiding expired items (the PR-21 sweep fallback)', async () => {
      // The table may hold other tests' items: the filter selects this run's by a unique value.
      const run = p('scan');
      const live = Array.from({ length: 5 }, (_, i) => ({ pk: p(`s${i}`), sk: `EVT#${i}`, run, queue: 'UNDISP#0' }));
      for (const item of live) await kv.put(item);
      await kv.put({ pk: p('s5'), sk: 'EVT#5', run, queue: 'DUE#0' });
      await kv.put({ pk: p('s6'), sk: 'EVT#6', run, queue: 'UNDISP#1', ttl: seconds(T0) - 1 });
      const filter = when.and(when.eq('run', run), when.beginsWith('queue', 'UNDISP#'));
      const seen: Item[] = [];
      let pages = 0;
      for (let after: Record<string, string> | undefined; ;) {
        const page = await kv.scan({ filter, limit: 3, ...(after ? { after } : {}) });
        pages++;
        seen.push(...page.items);
        expect(page.items.length).toBeLessThanOrEqual(3);
        if (!page.next) break;
        expect(Object.keys(page.next).sort()).toEqual(['pk', 'sk']);
        after = page.next;
      }
      expect(pages).toBeGreaterThan(1);
      expect(seen.map(item => item.sk).sort()).toEqual(['EVT#0', 'EVT#1', 'EVT#2', 'EVT#3', 'EVT#4']);
      expect(seen.find(item => item.sk === 'EVT#0')).toEqual(live[0]);
      for (const bad of [{}, { filter: when.eq('run', run), limit: 0 }, { filter: when.eq('run', run), limit: 1001 }, { filter: when.eq('pk', run) }, { filter: when.eq('run', run), after: { pk: run } }]) {
        await expect(kv.scan(bad as never), JSON.stringify(bad)).rejects.toBeInstanceOf(InvalidRequestError);
      }
    });
  });
}

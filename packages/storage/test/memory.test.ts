import { expect, it } from 'vitest';
import { InvalidRequestError, LEDGER_INDEXES, MemoryKV, when } from '../src/index.js';
import { kvContract } from './contract.js';

kvContract('MemoryKV', clock => new MemoryKV({ clock: () => clock.now }));

it('MemoryKV keeps expired items until swept, as the DynamoDB TTL process does eventually', async () => {
  let now = Date.UTC(2026, 11, 7);
  const kv = new MemoryKV({ clock: () => now });
  await kv.put({ pk: 'P', sk: 'OLD', ttl: now / 1000 + 1 });
  await kv.put({ pk: 'P', sk: 'NEW' });
  now += 2000;
  expect(kv.snapshot().map(item => item.sk)).toEqual(['NEW', 'OLD']);
  expect(kv.sweepExpired()).toBe(1);
  expect(kv.snapshot().map(item => item.sk)).toEqual(['NEW']);
});

it('MemoryKV hands out copies: mutating a result never changes the store', async () => {
  const kv = new MemoryKV();
  await kv.put({ pk: 'P', sk: 'S', list: [1] });
  const item = await kv.get({ pk: 'P', sk: 'S' });
  (item!.list as number[]).push(2);
  expect((await kv.get({ pk: 'P', sk: 'S' }))!.list).toEqual([1]);
});

it('MemoryKV with an INCLUDE projection (D-06 before PR-18 chose ALL) returns and filters only the listed attributes', async () => {
  let now = Date.UTC(2026, 11, 7);
  const kv = new MemoryKV({ clock: () => now, indexes: { ...LEDGER_INDEXES, gsi1: { ...LEDGER_INDEXES.gsi1, projection: ['status', 'tenant', 'ttl'] } } });
  await kv.put({ pk: 'P', sk: 'INV#1', gsi1pk: 'LIST', gsi1sk: 'a', status: 'final', tenant: { company: 'c' }, secret: 'x' });
  await kv.put({ pk: 'P', sk: 'INV#2', gsi1pk: 'LIST', gsi1sk: 'b', status: 'draft', ttl: now / 1000 + 1 });
  expect((await kv.query({ index: 'gsi1', pk: 'LIST' })).items).toEqual([
    { pk: 'P', sk: 'INV#1', gsi1pk: 'LIST', gsi1sk: 'a', status: 'final', tenant: { company: 'c' } },
    { pk: 'P', sk: 'INV#2', gsi1pk: 'LIST', gsi1sk: 'b', status: 'draft', ttl: now / 1000 + 1 },
  ]);
  expect((await kv.query({ index: 'gsi1', pk: 'LIST', filter: when.eq('status', 'final') })).items.map(item => item.sk)).toEqual(['INV#1']);
  await expect(kv.query({ index: 'gsi1', pk: 'LIST', filter: when.eq('secret', 'x') })).rejects.toBeInstanceOf(InvalidRequestError);
  now += 2000;
  expect((await kv.query({ index: 'gsi1', pk: 'LIST' })).items.map(item => item.sk)).toEqual(['INV#1']);
});

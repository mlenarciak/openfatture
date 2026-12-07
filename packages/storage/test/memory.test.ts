import { expect, it } from 'vitest';
import { MemoryKV } from '../src/index.js';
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

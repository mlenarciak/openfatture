import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { afterEach, expect, it, vi } from 'vitest';
import { DynamoStore, LocalStore } from '../src/store.js';
const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
it('persists mutations across API restarts and rejects competing stale local writes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'openfatture-test-')); temporary.push(directory);
  const path = join(directory, 'state.json'); const store = new LocalStore(path);
  const first = (await store.get('company_demo'))!; const stale = structuredClone(first);
  await store.put('company_demo', { ...first, sequence: 51 }, first.version);
  await expect(store.put('company_demo', { ...stale, sequence: 52 }, stale.version)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  expect((await new LocalStore(path).get('company_demo'))?.sequence).toBe(51);
  expect((await new LocalStore(path).get('company_demo'))?.version).toBe(1);
});

it('lists only legacy memberships, never the /v1 account and company memberships (plan §4.5)', async () => {
  const user = 'USER#synthetic-user-1';
  const send = vi.spyOn(DynamoDBDocumentClient.prototype, 'send').mockResolvedValue({ Items: [
    { pk: user, sk: 'MEMBERSHIP#company_demo', role: 'admin' },
    { pk: user, sk: 'MEMBERSHIP#CMP#cmp_01JF0000000000000000000000', role: 'admin', account: 'acct_01JF0000000000000000000000' },
    { pk: user, sk: 'MEMBERSHIP#ACC#acct_01JF0000000000000000000000', role: 'admin' },
  ] } as never);
  try {
    expect(await new DynamoStore('openfatture-unit-test').memberships('synthetic-user-1')).toEqual([{ tenantId: 'company_demo', role: 'admin' }]);
  } finally { send.mockRestore(); }
});

import { expect, it, vi } from 'vitest';
import type { KeyValueStore } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { keys, stampOf, tenantScope, type TenantScope } from '../src/repo/index.js';
import { canonical } from '../src/v1/canonical.js';
import { ulid } from '../src/v1/context.js';
import { sha256 } from '../src/v1/invoice-files.js';
import { limits } from '../src/v1/period-sources.js';
import { books } from './support/books.js';
import { NOW } from './support/companies.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
const path = '/v1/usage/summary?period=2026-12';
const list = '/v1/usage?period=2026-12';
function entry(scope: TenantScope, index: number, resource = 'inv_' + ulid()) {
  const created = new Date(Date.parse('2026-12-01T22:59:00Z') + index * 1000).toISOString();
  const livemode = scope.mode === 'live';
  return { ...keys.usage(scope, '2026-12', created, resource), tenant: stampOf(scope),
    object: 'usage_record', company: scope.company, period: '2026-12', livemode, created, kind: 'outbound_queued',
    resource, key: null, installation: null, units: livemode ? 1 : 0, chargeable: false };
}
async function pages(store?: KeyValueStore) {
  const t = await books(store);
  const scope = tenantScope({ account: t.company.account, company: t.company.id, mode: 'live' });
  for (let i = 0; i < 107; i += 16) {
    await Promise.all(Array.from({ length: Math.min(16, 107 - i) }, (_, n) => t.kv.put(entry(scope, i + n))));
  }
  await t.join(t.company, 'bookkeeper', 'accountant');
  const headers = t.as('bookkeeper', 'live');
  const result = await t.get(path, headers);
  expect(result.statusCode).toBe(200);
  expect(result.json()).toMatchObject({
    object: 'usage_summary', company: t.company.id, period: '2026-12', livemode: true, chargeable: false,
    totals: { records: 107, units: 107, outbound_queued: 107, inbound_received: 0, direct: 107, via_installation: 0 },
    days: [{ date: '2026-12-01', records: 60, units: 60 }, { date: '2026-12-02', records: 47, units: 47 }],
  });
  const first = (await t.get(list + '&limit=100', headers)).json();
  const second = (await t.get(list + '&limit=100&cursor=' + encodeURIComponent(first.next_cursor), headers)).json();
  const records = [...first.data, ...second.data];
  expect(records).toHaveLength(107);
  expect(result.json().records_sha256).toBe(sha256(canonical({
    period: '2026-12', company: t.company.id, livemode: true, installation: null, records,
  })));
  expect(result.body).not.toContain('inv_');
  expect((await t.get(path, t.as('bookkeeper'))).json()).toMatchObject({ days: [], totals: { records: 0, units: 0 } });
  await t.join(t.company, 'reader', 'viewer');
  expect((await t.get(path, t.as('reader', 'live'))).statusCode).toBe(403);
  expect((await t.get(path, t.keyFor('invoices:read'))).statusCode).toBe(403);
  expect((await t.get(path, t.keyFor('usage:read'))).statusCode).toBe(200);
}

it('checks all usage pages, statement digest, Rome calendar days and effective permissions in memory', async () => pages());
it.skipIf(!endpoint)('checks the complete month through DynamoDB Local pagination', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await pages(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('refuses partial results if the month changes or crosses a read bound, leaving dispatch available', async () => {
  const t = await books();
  await t.kv.put(entry(t.scope, 0));
  const read = t.repository.list.bind(t.repository);
  let passes = 0;
  const spy = vi.spyOn(t.repository, 'list').mockImplementation(async (codec, input) => {
    if (input.binding.list === 'period_source' && ++passes === 2) await t.kv.put(entry(t.scope, 1));
    return read(codec, input);
  });
  const change = await t.get(path);
  expect(change.statusCode).toBe(409);
  expect(change.json().code).toBe('usage_changed');
  expect(change.json()).not.toHaveProperty('totals');
  spy.mockRestore();
  const saved = { ...limits };
  try {
    for (const field of ['rows', 'readBytes']) {
      Object.assign(limits, saved, { [field]: 1 });
      expect((await t.get(path)).json().code).toBe('period_too_large');
    }
    expect((await t.issue()).status).toBe('delivered');
    expect((await t.incoming('66557', 'generate', false)).livemode).toBe(false);
  } finally { Object.assign(limits, saved); }
  expect((await t.get(path)).json().totals).toMatchObject({ records: 4, units: 0, inbound_received: 1 });
});

it('declines impossible daily totals and duplicate resource rows', async () => {
  const t = await books();
  const row = entry(t.scope, 0);
  for (const fields of [{ chargeable: true }, { units: 1 }, { kind: 'inbound_received' },
    { created: '2026-11-30T12:00:00.000Z' }, { installation: 'ins_' + ulid() }]) {
    await t.kv.put({ ...row, ...fields });
    expect((await t.get(path)).statusCode).toBe(503);
    expect((await t.get(list)).statusCode).toBe(503);
  }
  await t.kv.put(row);
  await t.kv.put(entry(t.scope, 1, row.resource));
  expect((await t.get(path)).statusCode).toBe(503);
});

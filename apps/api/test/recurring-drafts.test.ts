import { expect, it, vi } from 'vitest';
import { MemoryKV, opKey, type KeyValueStore, type WriteOp } from '@openfatture/storage';
import { createLocalLedger, DYNAMODB_ENDPOINT_ENV } from '@openfatture/storage/dynamo-local';
import { DynamoKV } from '@openfatture/storage/dynamo';
import { handler, recurringRunner } from '../src/handlers/recurring-drafts.js';
import { keys } from '../src/repo/index.js';
import { scheduleIndex } from '../src/repo/recurring-queue.js';
import type { RecordData } from '../src/v1/recurring-schema.js';
import { sales } from './support/books.js';
import { NOW } from './support/companies.js';
import { cadence, change, draft, guard, scheduleTeam, where } from './support/recurring.js';

const endpoint = process.env[DYNAMODB_ENDPOINT_ENV];
const today = new Date('2026-12-08T03:00:00Z');
const enabled = (row: RecordData, state = true) => ({ ...guard(row), review_sha256: row.review_sha256, enabled: state, confirmed: true });

async function setup(kv?: KeyValueStore, hosted = true, cycles = 2, nextYear = false) {
  const t = await scheduleTeam(kv, hosted);
  if (nextYear) t.advance(45);
  const initial = await t.schedule({ release_policy: 'draft_only', cadence: { ...cadence, cycles,
    ...(nextYear && { start_date: '2027-01-22' }) } });
  const url = where(initial.id);
  const auto = url + '/automation';
  const key = keys.entity(t.scope, 'RCR', initial.id);
  const read = async () => (await t.get(url)).json<RecordData>();
  const run = (now = nextYear ? new Date('2027-01-22T03:00:00Z') : today) => recurringRunner(t.kv, () => now);
  const activate = async (before = initial) => {
    const response = await t.post(auto, enabled(before));
    expect(response.statusCode, response.body).toBe(200);
    return response.json<RecordData>();
  };
  return { ...t, initial, url, auto, key, read, run, activate };
}

async function compete(kv?: KeyValueStore) {
  const t = await setup(kv, true, 2, true);
  const ready = await t.get(t.auto);
  expect(ready.statusCode, ready.body).toBe(200);
  expect(ready.json()).toMatchObject({ ...guard(t.initial), available: true, reason: null });
  const active = await t.activate();
  expect(active).toMatchObject({ version: 2, automation: { owner: 'owner', status: 'enabled', reason: null } });
  expect(await t.kv.get(t.key)).toMatchObject(scheduleIndex(t.scope, active.id, '2027-01-22'));
  expect(await t.activate()).toEqual(active);
  expect(await t.run(NOW).process(t.key)).toBe('stale');
  expect(await t.run(NOW).sweep()).toMatchObject({ drafted: 0, failed: 0 });
  t.advance(1);
  // A scheduler which already owns the slot cannot be silently bypassed with another execution type.
  expect((await t.post(t.url + '/drafts', draft(active))).statusCode).toBe(409);
  expect((await t.post(t.url + '/actions', change(active, 'skip'))).statusCode).toBe(409);
  const twins = await Promise.all([t.run().process(t.key), t.run().process(t.key)]);
  expect(twins.sort()).toEqual(['drafted', 'stale']);
  const next = await t.read();
  expect(next.automation).toEqual(active.automation);
  expect(next.next).toMatchObject({ cycle: 2, draft_on: '2027-02-22' });
  expect(next.history).toMatchObject([{ cycle: 1, outcome: 'drafted', actor: { type: 'system', id: 'recurring-drafts' } }]);
  const first = next.history[0]!;
  const invoice = await t.get(t.doc(first.invoice!));
  expect(invoice.json()).toMatchObject({ status: 'draft', number: null, sdi: null, date: first.date, review_hash: first.draft_review_hash,
    origin_recurrence: { id: next.id, cycle: 1, occurrence_key: first.occurrence_key, source: t.invoice.id } });
  expect(await t.kv.get(t.key)).toMatchObject(scheduleIndex(t.scope, active.id, '2027-02-22'));
  const last = t.run(new Date('2027-02-22T03:00:00Z'));
  expect(await last.process(t.key)).toBe('drafted');
  expect(await last.process(t.key)).toBe('stale');
  const current = await t.read();
  expect(current).toMatchObject({ status: 'completed', next: null });
  expect(current.history).toHaveLength(2);
  const closed = keys.recurrenceSource(t.scope, t.invoice.id);
  expect(await t.kv.get(closed)).toMatchObject({ closed: true, id: current.id });
  const replacement = await t.schedule({ reference: 'RIN-after', cadence: { ...cadence, start_date: '2027-03-22' } });
  expect(await t.kv.get(closed)).toMatchObject({ id: replacement.id });
  expect(await t.kv.get(closed)).not.toHaveProperty('closed');
  expect(current).not.toHaveProperty('automation');
  expect(await t.kv.get(t.key)).not.toHaveProperty('gsi2pk');
  expect((await t.get(sales)).json().data).toHaveLength(3);
  expect(t.queue).toHaveLength(0);
}

it('checks an owner grant on each due slot, creates a single draft and retires the last index key', () => compete());
it.runIf(endpoint)('fences the owner, buyer, source, calendar and draft against competing DynamoDB workers', async () => {
  const local = await createLocalLedger(endpoint!);
  try { await compete(new DynamoKV({ table: local.table, client: local.client, clock: () => NOW.getTime() })); }
  finally { await local.drop(); }
});

it('requires a current direct owner, configured deployment, approved automatic policy and exact schedule', async () => {
  const paused = await setup(undefined, false);
  expect((await paused.get(paused.auto)).json()).toMatchObject({ available: false, reason: 'not_configured' });
  expect((await paused.post(paused.auto, enabled(paused.initial))).statusCode).toBe(409);
  const t = await setup();
  await t.join(t.company, 'operator', 'admin');
  for (const actor of [t.as('operator'), { ...t.as(), ...t.keyFor('recurring_invoices:write', 'customers:read', 'invoices:write') }]) {
    expect((await t.get(t.auto, actor)).statusCode).toBe(403);
    expect((await t.post(t.auto, enabled(t.initial), actor)).statusCode).toBe(403);
  }
  expect((await t.get(t.auto, t.as('owner', 'live'))).statusCode).toBe(404);
  expect((await t.post(t.auto, { ...enabled(t.initial), review_sha256: '0'.repeat(64) })).statusCode).toBe(409);
  expect((await t.post(t.auto, { ...enabled(t.initial), confirmed: false })).statusCode).toBeGreaterThanOrEqual(400);
  const active = await t.activate();
  const off = await t.post(t.auto, enabled(active, false));
  expect(off.statusCode, off.body).toBe(200);
  expect(off.json()).not.toHaveProperty('automation');
  expect(await t.run().process(t.key)).toBe('stale');
  expect((await t.post(t.auto, enabled(t.initial))).json()).toEqual(off.json());
  const reactivated = await t.activate(off.json());
  const stopped = await t.apply(reactivated, 'pause');
  expect(stopped).not.toHaveProperty('automation');
  const manual = await t.apply(stopped, 'resume');
  expect(manual).not.toHaveProperty('automation');
  expect(await t.run().process(t.key)).toBe('stale');
  await t.apply(manual, 'cancel');
  const reviewed = await t.schedule({ reference: 'manual' });
  const other = where(reviewed.id) + '/automation';
  expect((await t.get(other)).json()).toMatchObject({ available: false, reason: 'requires_draft_only' });
  expect((await t.post(other, enabled(reviewed))).statusCode).toBe(409);
});

it('sweeps the isolated queue, rediscovers missing ticks and stops without backdating or touching other jobs', async () => {
  const t = await setup();
  await t.activate();
  expect(await t.run().sweep(() => true)).toMatchObject({ stopped: true, drafted: 0 });
  const late = t.run(new Date('2026-12-08T23:30:00Z'));
  expect(await late.sweep()).toMatchObject({ held: 1, failed: 0, drafted: 0 });
  expect(await t.read()).toMatchObject({ status: 'paused', automation: { status: 'held', reason: 'missed_date' },
    next: { cycle: 1 }, history: [] });
  expect(await late.sweep()).toMatchObject({ held: 0, failed: 0, drafted: 0 });
  expect(await t.kv.get(t.key)).not.toHaveProperty('gsi2pk');
  expect((await t.get(sales)).json().data).toHaveLength(1);
  await expect(late.process(keys.entity(t.scope, 'INV', t.invoice.id))).rejects.toThrow('Invalid recurring');
});

it('pauses at a rule year transition instead of silently adopting a new contract', async () => {
  const t = await setup();
  await t.activate();
  expect(await t.run().process(t.key)).toBe('drafted');
  expect(await t.run(new Date('2027-01-08T03:00:00Z')).process(t.key)).toBe('held');
  const current = await t.read();
  expect(current).toMatchObject({ status: 'paused', automation: { reason: 'terms_changed', status: 'held' },
    next: { cycle: 2, draft_on: '2027-01-08' } });
  expect(current.history).toHaveLength(1);
});

for (const target of ['member', 'customer', 'profile', 'company'] as const) it('checks current ' + target + ' on a due sweep and lifts no hold automatically', async () => {
  const t = await setup();
  await t.activate();
  if (target === 'member') await t.kv.update(keys.companyMember(t.scope, 'owner'), { set: { role: 'admin' } });
  if (target === 'customer') await t.kv.update(keys.entity(t.scope, 'CUS', t.customer), { add: { version: 1 } });
  if (target === 'company') await t.kv.update(keys.company(t.scope), { add: { version: 1 } });
  if (target === 'profile') await t.kv.update(keys.profile(t.scope), { add: { version: 1 } });
  expect(await t.run().sweep()).toEqual({ drafted: 0, held: 1, failed: 0, stale: 0, stopped: false });
  expect(await t.read()).toMatchObject({ status: 'paused', automation: { reason: target === 'member' ? 'owner_changed' : target === 'company' ? 'company_changed' : 'terms_changed', status: 'held' } });
  expect(await t.run().process(t.key)).toBe('stale');
  expect((await t.get(sales)).json().data).toHaveLength(1);
});

class Interrupted extends MemoryKV {
  beforeWrite?: () => Promise<void>;
  override async transact(ops: readonly WriteOp[]) {
    if (this.beforeWrite && ops.some(op => 'put' in op && op.put.object === 'invoice')) {
      const change = this.beforeWrite;
      this.beforeWrite = undefined;
      await change();
    }
    await super.transact(ops);
  }
}

it('fences the owner between the last check and commit and retries a transient failure without holding', async () => {
  const kv = new Interrupted();
  const t = await setup(kv);
  const grant = await t.activate();
  kv.beforeWrite = async () => { throw new Error('test outage'); };
  expect(await t.run().sweep()).toMatchObject({ failed: 1, drafted: 0, held: 0 });
  expect(await t.read()).toEqual(grant);
  kv.beforeWrite = async () => { await kv.update(keys.companyMember(t.scope, 'owner'), { set: { role: 'admin' } }); };
  expect(await t.run().sweep()).toMatchObject({ failed: 1, drafted: 0, held: 0 });
  expect(await t.run().sweep()).toMatchObject({ failed: 0, drafted: 0, held: 1 });
  expect(await t.read()).toMatchObject({ status: 'paused', automation: { reason: 'owner_changed' } });
  expect((await t.get(sales)).json().data).toHaveLength(1);
});

it('stops cleanly when cancellation wins immediately before a worker commit', async () => {
  const kv = new Interrupted();
  const t = await setup(kv);
  const grant = await t.activate();
  kv.beforeWrite = async () => { await t.apply(grant, 'cancel'); };
  expect(await t.run().sweep()).toEqual({ stale: 1, failed: 0, held: 0, drafted: 0, stopped: false });
  expect(await t.read()).toMatchObject({ status: 'cancelled', next: null, history: [] });
  expect((await t.get(sales)).json().data).toHaveLength(1);
  expect(t.queue).toHaveLength(0);
});

it('requires a configured scheduler tick and refuses events that select the company or supply a payload', async () => {
  const input = { scheduled: today.toISOString() };
  const ctx = { getRemainingTimeInMillis: () => 1 };
  try {
    vi.stubEnv('RECURRING_DRAFTS_ENABLED', 'false');
    vi.stubEnv('TABLE_NAME', 'synthetic-table');
    await expect(handler(input, ctx)).rejects.toThrow('disabled');
    vi.stubEnv('RECURRING_DRAFTS_ENABLED', 'true');
    for (const bad of [null, {}, { scheduled: 'old' }, { ...input, company: 'test' }, { ...input, data: {} }]) {
      await expect(handler(bad, ctx)).rejects.toThrow('scheduled tick');
    }
    vi.stubEnv('TABLE_NAME', '');
    await expect(handler(input, ctx)).rejects.toThrow('disabled');
  } finally { vi.unstubAllEnvs(); }
});

it('prepares an explicitly selected series without the public API cursor secret or number allocation', async () => {
  const kv = new MemoryKV();
  const t = await scheduleTeam(kv, true, 'FV');
  const initial = await t.schedule({ release_policy: 'draft_only', cadence: { ...cadence, cycles: 1 } });
  expect(initial.template.series).toBe('FV');
  const url = where(initial.id);
  const response = await t.post(url + '/automation', enabled(initial));
  expect(response.statusCode, response.body).toBe(200);
  const reads = vi.spyOn(kv, 'get');
  const pages = vi.spyOn(kv, 'query');
  const writes = vi.spyOn(kv, 'transact');
  expect(await recurringRunner(t.kv, () => today).sweep()).toMatchObject({ drafted: 1, failed: 0 });
  // Keep the worker's actual ledger traffic inside the separately tested IAM policy.
  const root = keys.company(t.scope).pk;
  const mode = root + '#test';
  expect(new Set(reads.mock.calls.map(([key]) => key.pk))).toEqual(new Set([root, mode]));
  expect(new Set(pages.mock.calls.map(([query]) => query.index ? query.index + ':' + query.pk : query.pk)))
    .toEqual(new Set([mode, 'gsi2:RECUR#0', 'gsi2:RECUR#1', 'gsi2:RECUR#2', 'gsi2:RECUR#3']));
  expect(writes).toHaveBeenCalledOnce();
  for (const op of writes.mock.calls[0]![0]) {
    expect('put' in op || 'check' in op).toBe(true);
    expect('check' in op ? [root, mode] : [mode]).toContain(opKey(op).pk);
  }
  const result = (await t.get(url)).json<RecordData>();
  expect(result.status).toBe('completed');
  expect(await kv.get(keys.recurrenceSource(t.scope, t.invoice.id))).toMatchObject({ closed: true, id: result.id });
  const row = (await t.get(sales + '/' + result.history[0]!.invoice)).json();
  expect(row).toMatchObject({ status: 'draft', series: 'FV' });
  expect(row.number).toBeNull();
  expect(t.queue).toHaveLength(0);
});

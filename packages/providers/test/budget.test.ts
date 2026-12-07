import { rulePackFor } from '@openfatture/domain';
import { describe, expect, it } from 'vitest';
import {
  ARUBA_TIER_0, arubaBuckets, compareQueueItems, drainAt, estimateSend, fullBucket, planDrain, refill, sendQueueItem, stopBucket, take, type BucketSpec, type QueueItem,
} from '../src/index.js';

const T0 = Date.parse('2026-12-01T09:00:00Z');
const MIN = 60_000;
const spec = (name: string) => arubaBuckets().find(bucket => bucket.name === name)!;

describe('token buckets (plan §4.2.5)', () => {
  it('declares the Aruba buckets of D-07, Tier 0 by default and 30 uploads a minute untiered', () => {
    expect(arubaBuckets().map(bucket => [bucket.name, bucket.limit])).toEqual([['auth', 1], ['upload', 60], ['search-out', 12], ['search-in', 12], ['notif-out', 12], ['notif-in', 12], ['download', 100], ['download-bytes', 52_428_800], ['annual', 10_000]]);
    expect(arubaBuckets(null).find(bucket => bucket.name === 'upload')).toEqual({ name: 'upload', kind: 'rolling', limit: 30, window_ms: MIN });
    expect(ARUBA_TIER_0).toEqual({ hourly: 60, annual: 10_000 });
  });

  it('takes, refills continuously and says when to retry', () => {
    const auth = spec('auth');
    const first = take(auth, fullBucket(auth, T0), T0);
    expect(first.ok).toBe(true);
    const second = take(auth, first.state, T0 + 30_000);
    expect(second).toMatchObject({ ok: false, retry_at: T0 + MIN });
    expect(take(auth, second.state, T0 + MIN).ok).toBe(true);
  });

  it('stops for a whole window after a provider 429, whatever the refill says', () => {
    const upload = spec('upload');
    const stopped = stopBucket(upload, fullBucket(upload, T0), T0);
    expect(take(upload, stopped, T0 + 59 * MIN)).toMatchObject({ ok: false, retry_at: T0 + 60 * MIN });
    const after = take(upload, stopped, T0 + 60 * MIN);
    expect(after.ok).toBe(true);
    expect(after.state.stopped_until).toBeUndefined();
  });

  it('starts calendar buckets over at midnight Europe/Rome, not UTC', () => {
    const download = spec('download');
    const used = { ...fullBucket(download, T0), tokens: 0 };
    // 2026-12-01 23:30 UTC is already 2 December in Rome.
    expect(refill(download, used, Date.parse('2026-12-01T22:59:00Z')).tokens).toBe(0);
    expect(refill(download, used, Date.parse('2026-12-01T23:00:00Z')).tokens).toBe(100);
    expect(take(download, used, T0)).toMatchObject({ ok: false, retry_at: Date.parse('2026-12-01T23:00:00Z') });
    const annual = spec('annual');
    expect(drainAt(annual, { ...fullBucket(annual, T0), tokens: 0 }, 1)).toBe(Date.parse('2026-12-31T23:00:00Z'));
  });
});

const rules = rulePackFor('2026-12-01');
const item = (id: string, company: string, extra: Partial<QueueItem> = {}): QueueItem => ({ id, company, priority: 'user_send', enqueued_at: T0, ...extra });

describe('the send queue (API-06)', () => {
  it('drains by priority, then legal deadline (TD24 by the 15th, TD01 in 12 days), then the oldest Data', () => {
    const td01 = sendQueueItem({ id: 'a', company: 'c1', document_type: 'TD01', date: '2026-11-25', enqueued_at: T0, rules });
    const td24 = sendQueueItem({ id: 'b', company: 'c1', document_type: 'TD24', date: '2026-11-30', enqueued_at: T0 - 1, rules });
    const credit = sendQueueItem({ id: 'c', company: 'c1', document_type: 'TD04', date: '2026-11-01', enqueued_at: T0, rules });
    expect([td01.deadline, td24.deadline, credit.deadline]).toEqual(['2026-12-07', '2026-12-15', undefined]);
    const sweep = item('d', 'c2', { priority: 'status_reconciliation', deadline: '2026-12-02' });
    expect([credit, sweep, td24, td01].sort(compareQueueItems).map(entry => entry.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('caps a company at 20% of the hour while others wait, unless its item is due', () => {
    const queue = [...Array.from({ length: 30 }, (_, index) => item(`big-${index}`, 'big', { deadline: '2026-12-10' })), item('small-1', 'small', { deadline: '2026-12-12' })];
    const plan = planDrain(queue, { available: 60, hourly_limit: 60 });
    expect(plan.filter(entry => entry.company === 'big')).toHaveLength(12);
    expect(plan.map(entry => entry.id)).toContain('small-1');
    // Nobody else waits once small is served... but the cap holds while small-1 is still in the queue.
    expect(planDrain([...queue.slice(0, 30)], { available: 60, hourly_limit: 60 })).toHaveLength(30);
    expect(planDrain(queue, { available: 60, hourly_limit: 60, due_by: '2026-12-10' }).filter(entry => entry.company === 'big')).toHaveLength(30);
    expect(planDrain(queue, { available: 5, hourly_limit: 60, served_last_hour: { big: 12 } }).map(entry => entry.id)).toEqual(['small-1']);
  });

  it('estimates scheduled_for from the queue position and the budget, and flags a breach of the 12-day term', () => {
    const upload = spec('upload');
    const queue = Array.from({ length: 150 }, (_, index) => item(`q-${index}`, 'c', { deadline: '2026-12-07', date: '2026-11-20', enqueued_at: T0 + index }));
    const late = sendQueueItem({ id: 'mine', company: 'me', document_type: 'TD01', date: '2026-11-25', enqueued_at: T0 + 1_000, rules });
    const empty = { spec: upload, state: { ...fullBucket(upload, T0), tokens: 0 } };
    const first = estimateSend({ item: late, queue: [late], buckets: [empty], now: T0, allowance_days: 2 });
    expect(first).toEqual({ scheduled_for: '2026-12-01T09:01:00.000Z', deadline: '2026-12-07', at_risk: false });
    // 151st in line at 60 an hour: about 2.5 hours, still fine with Aruba's 2 days.
    expect(estimateSend({ item: late, queue: [...queue, late], buckets: [empty], now: T0, allowance_days: 2 })).toMatchObject({ scheduled_for: '2026-12-01T11:31:00.000Z', at_risk: false });
    const annual = { spec: spec('annual') as BucketSpec, state: { ...fullBucket(spec('annual'), T0), tokens: 0 } };
    expect(estimateSend({ item: late, queue: [late], buckets: [empty, annual], now: T0, allowance_days: 2 })).toMatchObject({ scheduled_for: '2026-12-31T23:00:00.000Z', at_risk: true });
  });
});

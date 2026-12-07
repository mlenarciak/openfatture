import { rulePackFor } from '@openfatture/domain';
import { describe, expect, it } from 'vitest';
import {
  ARUBA_TIER_0, arubaBuckets, drainAt, estimateSend, fullBucket, NS_RESEND_GRACE, planDrain, queueOrder, refill, sendQueueItem, stopBucket, take, type BucketSpec, type QueueItem,
} from '../src/index.js';

const T0 = Date.parse('2026-12-01T09:00:00Z');
const TODAY = '2026-12-01' as const;
const MIN = 60_000;
const spec = (name: string) => arubaBuckets().find(bucket => bucket.name === name)!;

describe('token buckets (plan §4.2.5)', () => {
  it('declares the Aruba buckets of D-07, Tier 0 by default and 30 uploads a minute untiered', () => {
    expect(arubaBuckets().map(bucket => [bucket.name, bucket.limit])).toEqual([['auth', 1], ['upload', 60], ['search-out', 12], ['search-in', 12], ['notif-out', 12], ['notif-in', 12], ['download', 100], ['download-bytes', 50_000_000], ['annual', 10_000]]);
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
    expect(drainAt(annual, { ...fullBucket(annual, T0), tokens: 0 }, 25_000)).toBe(Date.parse('2028-12-31T23:00:00Z'));
  });

  it('survives bad input: no bucket that cannot refill, no frozen bucket, no period moved back', () => {
    expect(() => take({ name: 'upload', kind: 'rolling', limit: 0, window_ms: MIN }, { tokens: 0, updated_at: T0 }, T0)).toThrow(RangeError);
    expect(() => drainAt({ name: 'annual', kind: 'calendar', limit: 0, period: 'year' }, { tokens: 0, updated_at: T0, period: '2026' }, 1)).toThrow(RangeError);
    const upload = spec('upload');
    // A worker whose clock ran a year ahead wrote the state: the bucket still refills from now on.
    const ahead = refill(upload, { tokens: 0, updated_at: T0 + 365 * 24 * 60 * MIN }, T0);
    expect(refill(upload, ahead, T0 + 30 * MIN).tokens).toBe(30);
    // A clock behind the stored period never hands out a new year's tokens.
    const annual = spec('annual');
    const nextYear = { tokens: 3, updated_at: Date.parse('2027-01-01T08:00:00Z'), period: '2027' };
    expect(refill(annual, nextYear, T0).tokens).toBe(3);
    expect(() => drainAt(annual, { tokens: 0, updated_at: T0, period: '0999x' }, 1)).toThrow(RangeError);
  });
});

const rules = rulePackFor('2026-12-01');
const item = (id: string, company: string, extra: Partial<QueueItem> = {}): QueueItem => ({ id, company, priority: 'user_send', enqueued_at: T0, ...extra });

describe('the send queue (API-06)', () => {
  it('drains by priority, then deadlines still ahead (TD24 by the 15th, TD01 in 12 days), then passed ones, then none', () => {
    const td01 = sendQueueItem({ id: 'a', company: 'c1', document_type: 'TD01', date: '2026-11-25', enqueued_at: T0, rules });
    const td24 = sendQueueItem({ id: 'b', company: 'c1', document_type: 'TD24', date: '2026-11-30', enqueued_at: T0 - 1, rules });
    const credit = sendQueueItem({ id: 'c', company: 'c1', document_type: 'TD04', date: '2026-11-01', enqueued_at: T0, rules });
    const late = sendQueueItem({ id: 'l', company: 'c1', document_type: 'TD01', date: '2024-01-10', enqueued_at: T0, rules });
    expect([td01.deadline, td24.deadline, credit.deadline, late.deadline]).toEqual(['2026-12-07', '2026-12-15', undefined, '2024-01-22']);
    const sweep = item('d', 'c2', { priority: 'status_reconciliation', deadline: '2026-12-02' });
    expect([credit, sweep, late, td24, td01].sort(queueOrder(TODAY)).map(entry => entry.id)).toEqual(['a', 'b', 'l', 'c', 'd']);
    // A corrupt priority drains last instead of stopping the drain for everyone.
    expect([item('x', 'c', { priority: 'urgent' as never }), td01].sort(queueOrder(TODAY)).map(entry => entry.id)).toEqual(['a', 'x']);
    // The adapter allowance (Aruba's 2 days) is for the warnings: what is due tomorrow still goes before what is due later.
    const tomorrow = item('t', 'c', { deadline: '2026-12-02' });
    const dayAfter = item('u', 'c', { deadline: '2026-12-03' });
    expect([dayAfter, credit, tomorrow].sort(queueOrder(TODAY)).map(entry => entry.id)).toEqual(['t', 'u', 'c']);
  });

  it('gives a resend after an NS of a file sent on time 5 days from the rejection (circ. 13/E/2018)', () => {
    const resend = sendQueueItem({ id: 'r', company: 'c', document_type: 'TD01', date: '2026-11-18', enqueued_at: T0, rules, rejected: { sent_on: '2026-11-29', rejected_on: '2026-11-29' } });
    expect(resend.deadline).toBe('2026-12-04');
    expect(NS_RESEND_GRACE.days).toBe(5);
    expect(sendQueueItem({ id: 'r', company: 'c', document_type: 'TD01', date: '2026-11-25', enqueued_at: T0, rules, rejected: { sent_on: '2026-11-26', rejected_on: '2026-11-26' } }).deadline).toBe('2026-12-07');
    // The rejected file was itself late: no grace.
    expect(sendQueueItem({ id: 'r', company: 'c', document_type: 'TD01', date: '2026-11-01', enqueued_at: T0, rules, rejected: { sent_on: '2026-11-20', rejected_on: '2026-11-20' } }).deadline).toBe('2026-11-13');
  });

  it('caps a company at 20% of the hour while others wait, and leaves no budget idle', () => {
    const queue = [...Array.from({ length: 30 }, (_, index) => item(`big-${index}`, 'big', { deadline: '2026-12-10' })), item('small-1', 'small', { deadline: '2026-12-12' })];
    const capped = planDrain(queue, { today: TODAY, available: 13, hourly_limit: 60 });
    expect(capped.filter(entry => entry.company === 'big')).toHaveLength(12);
    expect(capped.map(entry => entry.id)).toContain('small-1');
    expect(planDrain(queue, { today: TODAY, available: 60, hourly_limit: 60 })).toHaveLength(31);
    expect(planDrain(queue, { today: TODAY, available: 5, hourly_limit: 60, served_last_hour: { big: 12 } }).map(entry => entry.id)).toEqual(['small-1', 'big-0', 'big-1', 'big-10', 'big-11']);
    expect(planDrain(queue, { today: TODAY, available: Number.NaN, hourly_limit: 60 })).toEqual([]);
  });

  it('applies the cap within a priority class only: a capped user send goes before another company\'s backfill', () => {
    const queue = [item('a-send', 'a'), item('c-backfill', 'c', { priority: 'backfill' })];
    expect(planDrain(queue, { today: TODAY, available: 1, hourly_limit: 60, served_last_hour: { a: 40 } }).map(entry => entry.id)).toEqual(['a-send']);
  });

  it('serves due items first, one company at a time in turn, and passed deadlines never jump the line', () => {
    const flood = Array.from({ length: 500 }, (_, index) => item(`old-${index}`, 'flooder', { deadline: '2024-01-22', date: '2024-01-10' }));
    const due = Array.from({ length: 20 }, (_, index) => item(`due-${index}`, `victim-${index}`, { deadline: '2026-12-02' }));
    const plan = planDrain([...flood, ...due], { today: TODAY, available: 60, hourly_limit: 60, served_last_hour: { flooder: 400 }, due_by: '2026-12-02' });
    expect(plan.slice(0, 20).every(entry => entry.id.startsWith('due-'))).toBe(true);
    const greedy = [...Array.from({ length: 10 }, (_, index) => item(`a-${index}`, 'a', { deadline: '2026-12-02' })), item('b-0', 'b', { deadline: '2026-12-02', enqueued_at: T0 + 1 })];
    expect(planDrain(greedy, { today: TODAY, available: 2, hourly_limit: 60, due_by: '2026-12-02' }).map(entry => entry.id)).toEqual(['a-0', 'b-0']);
    // Day by day: what is due today never waits for what is due later; the company served least goes first.
    const days = [...['a-0', 'a-1', 'a-2'].map(id => item(id, 'a', { deadline: '2026-12-01' })), ...['b-0', 'b-1', 'b-2'].map(id => item(id, 'b', { deadline: '2026-12-03' }))];
    expect(planDrain(days, { today: TODAY, available: 3, hourly_limit: 60, due_by: '2026-12-03' }).map(entry => entry.id)).toEqual(['a-0', 'a-1', 'a-2']);
    expect(planDrain(greedy, { today: TODAY, available: 1, hourly_limit: 60, due_by: '2026-12-02', served_last_hour: { a: 3 } }).map(entry => entry.id)).toEqual(['b-0']);
    // Under a backlog, invoices due today and tomorrow go before those due later; a passed deadline does not jump the line.
    const backlog = [...Array.from({ length: 20 }, (_, index) => item(`later-${index}`, 'z', { deadline: '2026-12-06' })), item('today', 'x', { deadline: '2026-12-01' }), item('tomorrow', 'y', { deadline: '2026-12-02' }), item('passed', 'w', { deadline: '2026-11-30' })];
    expect(planDrain(backlog, { today: TODAY, available: 3, hourly_limit: 60, due_by: '2026-12-06' }).map(entry => entry.id)).toEqual(['today', 'tomorrow', 'later-0']);
  });

  it('lets a class use what is left by its capped companies before the next class', () => {
    const queue = [item('a-send', 'a'), item('c-send', 'c'), item('b-backfill', 'b', { priority: 'backfill' })];
    expect(planDrain(queue, { today: TODAY, available: 2, hourly_limit: 60, served_last_hour: { a: 40 } }).map(entry => entry.id)).toEqual(['c-send', 'a-send']);
    expect(planDrain(queue, { today: TODAY, available: 3, hourly_limit: 60, served_last_hour: { a: 40 } }).map(entry => entry.id)).toEqual(['c-send', 'a-send', 'b-backfill']);
  });

  it('places a send as the drain would: a flood from one company does not put another company\'s send at risk', () => {
    const upload = spec('upload');
    const empty = { spec: upload, state: { ...fullBucket(upload, T0), tokens: 0 } };
    const flood = Array.from({ length: 10_000 }, (_, index) => item(`f-${index}`, 'flooder', { deadline: '2026-12-04', date: '2026-11-22', enqueued_at: T0 + index }));
    const mine = item('mine', 'victim', { deadline: '2026-12-04', date: '2026-11-22', enqueued_at: T0 + 20_000 });
    expect(estimateSend({ item: mine, queue: [...flood, mine], buckets: [empty], now: T0, allowance_days: 2 })).toMatchObject({ at_risk: true });
    expect(estimateSend({ item: mine, queue: [...flood, mine], buckets: [empty], now: T0, allowance_days: 2, drain: { hourly_limit: 60, due_by: '2026-12-04' } })).toMatchObject({ scheduled_for: '2026-12-01T09:02:00.000Z', at_risk: false });
  });

  it('estimates scheduled_for through every bucket together, and refuses only a send the queue would make late', () => {
    const upload = spec('upload');
    const queue = Array.from({ length: 150 }, (_, index) => item(`q-${index}`, 'c', { deadline: '2026-12-07', date: '2026-11-20', enqueued_at: T0 + index }));
    const mine = sendQueueItem({ id: 'mine', company: 'me', document_type: 'TD01', date: '2026-11-25', enqueued_at: T0 + 1_000, rules });
    const empty = { spec: upload, state: { ...fullBucket(upload, T0), tokens: 0 } };
    expect(estimateSend({ item: mine, queue: [mine], buckets: [empty], now: T0, allowance_days: 2 })).toEqual({ scheduled_for: '2026-12-01T09:01:00.000Z', expected_by: '2026-12-03', deadline: '2026-12-07', at_risk: false, late: false });
    // 151st in line at 60 an hour: about 2.5 hours, still fine with Aruba's 2 days.
    expect(estimateSend({ item: mine, queue: [...queue, mine], buckets: [empty], now: T0, allowance_days: 2 })).toMatchObject({ scheduled_for: '2026-12-01T11:31:00.000Z', at_risk: false });
    // The annual quota is spent: nothing goes before the new year, then 60 at once and one a minute.
    const annual = { spec: spec('annual') as BucketSpec, state: { ...fullBucket(spec('annual'), T0), tokens: 0 } };
    expect(estimateSend({ item: mine, queue: [mine], buckets: [empty, annual], now: T0, allowance_days: 2 })).toMatchObject({ scheduled_for: '2026-12-31T23:00:00.000Z', at_risk: true, late: false });
    expect(estimateSend({ item: mine, queue: [...queue, mine], buckets: [empty, annual], now: T0, allowance_days: 2 })).toMatchObject({ scheduled_for: '2027-01-01T00:31:00.000Z' });
    // Already late: accepted, queueing cannot make it worse.
    const late = sendQueueItem({ id: 'late', company: 'me', document_type: 'TD01', date: '2026-11-18', enqueued_at: T0, rules });
    expect(estimateSend({ item: late, queue: [late], buckets: [empty, annual], now: T0, allowance_days: 2 })).toMatchObject({ at_risk: false, late: true });
  });
});

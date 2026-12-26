import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, todayInRome } from '../src/civil-date.js';
import { calendar, occurrence, type Cadence } from '../src/recurrence.js';

const base: Cadence = { start_date: '2027-01-31', interval: 'monthly', short_month: 'last_day', weekend: 'keep', cycles: 4 };

describe('recurring invoice civil calendar', () => {
  it('uses the original day after clipping and never substitutes another cycle for a missing one', () => {
    expect(calendar(base).map(slot => slot.draft_on)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
    const skip = calendar({ ...base, short_month: 'skip' });
    expect(skip.map(slot => slot.draft_on)).toEqual(['2027-01-31', null, '2027-03-31', null]);
    expect(skip[1]).toEqual({ cycle: 2, month: '2027-02', scheduled_on: null, draft_on: null, adjustment: 'missing_day' });
    expect(skip[2]!.cycle).toBe(3);
  });
  it('preserves leap day across anniversaries and the turn of a century', () => {
    const annual = { ...base, start_date: '2096-02-29', cycles: 9, interval: 'yearly' } as const;
    expect(calendar(annual).map(slot => slot.draft_on?.slice(-2))).toEqual(['29', ...Array(7).fill('28'), '29']);
    expect(calendar({ ...annual, short_month: 'skip' }).filter(row => row.draft_on).map(row => row.cycle)).toEqual([1, 9]);
  });
  it('applies weekend adjustments after the short-month policy, including when dates cross a year', () => {
    const forward = calendar({ ...base, weekend: 'next_monday' });
    expect(forward[1]).toMatchObject({ month: '2027-02', draft_on: '2027-03-01', scheduled_on: '2027-02-28', adjustment: 'short_month_and_weekend' });
    expect(forward[2]!.draft_on).toBe('2027-03-31');
    const before = calendar({ ...base, start_date: '2028-01-01', interval: 'quarterly', weekend: 'previous_friday' });
    expect(before[0]).toMatchObject({ draft_on: '2027-12-31', month: '2028-01' });
    expect(before[1]!.scheduled_on).toBe('2028-04-01');
    expect(calendar({ ...base, weekend: 'next_monday', short_month: 'skip' })[1]!.draft_on).toBeNull();
  });
  it('uses Rome dates across midnight and both clock changes, independent of server timezone', () => {
    for (const [iso, day] of [['2027-03-27T23:00:00Z', '2027-03-28'], ['2027-03-28T22:00:00Z', '2027-03-29'],
      ['2027-10-30T22:00:00Z', '2027-10-31'], ['2027-10-31T23:00:00Z', '2027-11-01']] as const) {
      expect(todayInRome(new Date(iso))).toBe(day);
      expect(daysBetween(day, addDays(day, 30))).toBe(30);
    }
  });
  it('keeps strict chronological order for all supported periods and policy pairs', () => {
    for (const interval of ['monthly', 'quarterly', 'yearly'] as const) for (const weekend of ['keep', 'next_monday', 'previous_friday'] as const)
      for (const short_month of ['last_day', 'skip'] as const) {
        const dates = calendar({ ...base, cycles: 120, interval, weekend, short_month }).flatMap(s => s.draft_on ?? []);
        expect(dates).toEqual([...new Set(dates)].sort());
        if (weekend !== 'keep') expect(dates.every(day => new Date(day).getUTCDay() % 6 !== 0)).toBe(true);
      }
  });
  it('rejects invalid anchors, missing policies, open-ended requests and out-of-range cycle numbers', () => {
    for (const patch of [{ cycles: 0 }, { cycles: 121 }, { cycles: 2.5 }, { weekend: undefined }, { interval: 'daily' },
      { start_date: '2027-02-29' }, { start_date: '9800-01-01' }, { auto_send: true }]) expect(() => calendar({ ...base, ...patch } as Cadence)).toThrow();
    for (const invalid of [-1, 0, 0.1, 5, NaN, Infinity]) expect(() => occurrence(base, invalid)).toThrow();
  });
});

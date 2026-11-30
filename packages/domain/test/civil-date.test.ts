import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, addMonths, civilDateInTimeZone, civilDateSchema, compareCivilDates, daysBetween, isCivilDate, todayInRome, type CivilDate } from '../src/index.js';

const at = (iso: string) => new Date(iso);

/** Independent oracle: the EU summer-time rule (last Sunday of March and of October, 01:00 UTC). */
function romeDateByEuRule(instant: Date): string {
  const year = instant.getUTCFullYear();
  const lastSunday = (month: number) => { const last = new Date(Date.UTC(year, month + 1, 0)); return Date.UTC(year, month, last.getUTCDate() - last.getUTCDay(), 1); };
  const summer = instant.getTime() >= lastSunday(2) && instant.getTime() < lastSunday(9);
  return new Date(instant.getTime() + (summer ? 2 : 1) * 3_600_000).toISOString().slice(0, 10);
}

describe('todayInRome', () => {
  it('is correct at 23:30 UTC across both DST boundaries and the year end', () => {
    expect(todayInRome(at('2026-03-28T23:30:00Z'))).toBe('2026-03-29'); // CET, 00:30 on Saturday night
    expect(todayInRome(at('2026-03-29T23:30:00Z'))).toBe('2026-03-30'); // CEST after the switch, 01:30
    expect(todayInRome(at('2026-10-24T23:30:00Z'))).toBe('2026-10-25'); // CEST, 01:30
    expect(todayInRome(at('2026-10-25T23:30:00Z'))).toBe('2026-10-26'); // CET after the switch, 00:30
    expect(todayInRome(at('2026-12-31T23:30:00Z'))).toBe('2027-01-01'); // a new fiscal year in Italy
  });

  it('changes date exactly at Italian midnight, not UTC midnight', () => {
    expect(todayInRome(at('2026-01-15T22:59:59Z'))).toBe('2026-01-15');
    expect(todayInRome(at('2026-01-15T23:00:00Z'))).toBe('2026-01-16');
    expect(todayInRome(at('2026-07-15T21:59:59Z'))).toBe('2026-07-15');
    expect(todayInRome(at('2026-07-15T22:00:00Z'))).toBe('2026-07-16');
    // The old UTC computation was wrong for this whole hour every night.
    expect(at('2026-01-15T23:30:00Z').toISOString().slice(0, 10)).toBe('2026-01-15');
  });

  it('property: matches the EU summer-time rule for 2000–2037 and is never behind the UTC date', () => {
    fc.assert(fc.property(fc.date({ min: at('2000-01-01T00:00:00Z'), max: at('2037-12-31T21:00:00Z'), noInvalidDate: true }), instant => {
      const rome = todayInRome(instant);
      expect(rome).toBe(romeDateByEuRule(instant));
      const utc = instant.toISOString().slice(0, 10) as CivilDate;
      expect([utc, addDays(utc, 1)]).toContain(rome);
    }), { numRuns: 2000 });
  });

  it('supports other zones and refuses invalid instants', () => {
    expect(civilDateInTimeZone(at('2026-06-01T03:00:00Z'), 'America/New_York')).toBe('2026-05-31');
    expect(() => todayInRome(new Date(Number.NaN))).toThrow(RangeError);
  });
});

describe('civil date arithmetic', () => {
  it('validates real calendar days only', () => {
    for (const good of ['2026-02-28', '2028-02-29', '2000-02-29', '2026-12-31']) expect(isCivilDate(good)).toBe(true);
    for (const bad of ['2026-02-29', '2100-02-29', '2026-13-01', '2026-00-10', '2026-1-01', '2026-04-31', '20260101', 20260101, null]) expect(isCivilDate(bad)).toBe(false);
    expect(civilDateSchema.safeParse('2026-02-30').success).toBe(false);
    expect(civilDateSchema.parse('2026-12-01')).toBe('2026-12-01');
  });

  it('adds days and months on the calendar', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
    expect(addDays('2027-02-28', 2)).toBe('2027-03-02');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-11-15', 2)).toBe('2027-01-15');
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-15');
    expect(daysBetween('2026-01-01', '2027-01-01')).toBe(365);
    expect(compareCivilDates('2026-01-02', '2026-01-10')).toBe(-1);
  });

  it('property: addDays and daysBetween are inverse', () => {
    const dates = fc.date({ min: at('1970-01-01T00:00:00Z'), max: at('2099-12-31T00:00:00Z'), noInvalidDate: true }).map(d => d.toISOString().slice(0, 10) as CivilDate);
    fc.assert(fc.property(dates, fc.integer({ min: -40_000, max: 40_000 }), (date, days) => {
      const shifted = addDays(date, days);
      expect(isCivilDate(shifted)).toBe(true);
      expect(daysBetween(date, shifted)).toBe(days);
      expect(addDays(shifted, -days)).toBe(date);
    }));
  });
});

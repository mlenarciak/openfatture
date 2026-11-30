/**
 * Civil (calendar) dates in Europe/Rome.
 *
 * Fiscal dates are `YYYY-MM-DD` in Italian civil time (plan §2.2 "IDs and objects"). "Today"
 * must be computed in Europe/Rome, never as `new Date().toISOString().slice(0, 10)`: that is
 * the UTC date, which is still "yesterday" between 00:00 and 01:00 (02:00 in summer) Italian
 * time [R:repo-map P1.15]. Date arithmetic here is calendar arithmetic on the three numbers,
 * so it never depends on the host time zone.
 */
import { z } from 'zod';

export type CivilDate = `${number}-${number}-${number}`;
export const ROME_TIME_ZONE = 'Europe/Rome';
export const CIVIL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const isLeapYear = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
export function daysInMonth(year: number, month: number): number {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
}

/** True for a real calendar date in `YYYY-MM-DD` form (years 0001–9999). */
export function isCivilDate(value: unknown): value is CivilDate {
  if (typeof value !== 'string' || !CIVIL_DATE_PATTERN.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

export function parseCivilDate(value: unknown): { year: number; month: number; day: number } {
  if (!isCivilDate(value)) throw new RangeError(`Not a civil date: ${String(value)}`);
  return { year: Number(value.slice(0, 4)), month: Number(value.slice(5, 7)), day: Number(value.slice(8, 10)) };
}

export function formatCivilDate(year: number, month: number, day: number): CivilDate {
  const text = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (!isCivilDate(text)) throw new RangeError(`Not a civil date: ${text}`);
  return text as CivilDate;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The civil date of `instant` in `timeZone` (an IANA name). */
export function civilDateInTimeZone(instant: Date, timeZone: string): CivilDate {
  if (Number.isNaN(instant.getTime())) throw new RangeError('Invalid instant');
  const parts = formatterFor(timeZone).formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(part => part.type === type)?.value);
  return formatCivilDate(get('year'), get('month'), get('day'));
}

/** Today in Italy: the Europe/Rome civil date of `now` (default: the current instant). */
export function todayInRome(now: Date = new Date()): CivilDate {
  return civilDateInTimeZone(now, ROME_TIME_ZONE);
}

/** Milliseconds of UTC midnight of a civil date (UTC has no DST, so day arithmetic is exact). */
function utcMidnight(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day); // unlike Date.UTC, years 0–99 are not mapped to 19xx
  return date.getTime();
}

/** Calendar arithmetic: `addDays('2026-12-31', 1)` is `'2027-01-01'`. */
export function addDays(date: CivilDate, days: number): CivilDate {
  if (!Number.isInteger(days)) throw new RangeError('days must be an integer');
  const { year, month, day } = parseCivilDate(date);
  const shifted = new Date(utcMidnight(year, month, day) + days * 86_400_000);
  return formatCivilDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

/** Adds calendar months, clamping the day to the end of the target month (`01-31` + 1 → `02-28`). */
export function addMonths(date: CivilDate, months: number): CivilDate {
  if (!Number.isInteger(months)) throw new RangeError('months must be an integer');
  const { year, month, day } = parseCivilDate(date);
  const index = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(index / 12);
  const targetMonth = (index % 12) + 1;
  return formatCivilDate(targetYear, targetMonth, Math.min(day, daysInMonth(targetYear, targetMonth)));
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: CivilDate, to: CivilDate): number {
  const a = parseCivilDate(from);
  const b = parseCivilDate(to);
  return Math.round((utcMidnight(b.year, b.month, b.day) - utcMidnight(a.year, a.month, a.day)) / 86_400_000);
}

/** ISO dates compare correctly as strings; this validates both operands first. */
export function compareCivilDates(a: CivilDate, b: CivilDate): -1 | 0 | 1 {
  parseCivilDate(a);
  parseCivilDate(b);
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Zod schema for a fiscal date (`YYYY-MM-DD`, a real calendar day). */
export const civilDateSchema = z.string({ error: 'invalid_date' })
  .refine(isCivilDate, { error: 'invalid_date' })
  .meta({ description: 'Calendar date YYYY-MM-DD in Europe/Rome.', examples: ['2026-12-01'], format: 'date' }) as unknown as z.ZodType<CivilDate, string>;

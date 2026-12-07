/**
 * Locale-aware formatting with `Intl` (plan §8.2 PR-16, ux-benchmark §7.11 "Numbers and dates").
 *
 * - Money is euro only (FatturaPA `Divisa` is EUR in v1). Amounts arrive as integer cents from the legacy `/api`.
 * - A civil date (`YYYY-MM-DD`, a fiscal date) is a calendar day, not an instant: it is formatted as that day,
 *   whatever the browser's time zone (`new Date('2026-11-12')` is UTC midnight, which is 11 November in New York).
 * - An instant (an ISO timestamp such as `createdAt`) is shown in Italian civil time, Europe/Rome.
 */
import type { Locale } from './locales';

export const ROME_TIME_ZONE = 'Europe/Rome';
/** BCP 47 tags for `Intl`. English uses en-GB: day-month order, as in Italian, and `€1,500.00`. */
export const INTL_LOCALE: Record<Locale, string> = { it: 'it-IT', en: 'en-GB' };

const CIVIL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const CIVIL_MONTH = /^(\d{4})-(\d{2})$/;

/** A civil date or month as UTC midnight, to be formatted with `timeZone: 'UTC'`; undefined for anything else. */
function civilInstant(value: string): Date | undefined {
  const day = CIVIL_DATE.exec(value);
  const month = day ? undefined : CIVIL_MONTH.exec(value);
  const parts = day ?? month;
  if (!parts) return undefined;
  const date = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, day ? Number(parts[3]) : 1));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export type DateStyle =
  /** `12 nov` / `12 Nov` */
  | 'dayMonth'
  /** `12 novembre 2026` / `12 November 2026` */
  | 'long'
  /** `nov` / `Nov` */
  | 'month'
  /** `novembre 2026` / `November 2026` (a month read out in full, as in the chart's accessible name) */
  | 'monthYear'
  /** `nov 2026` / `Nov 2026` */
  | 'monthYearShort'
  /** `12/11/2026` */
  | 'numeric';

const DATE_STYLES: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  dayMonth: { day: '2-digit', month: 'short' },
  long: { day: 'numeric', month: 'long', year: 'numeric' },
  month: { month: 'short' },
  monthYear: { month: 'long', year: 'numeric' },
  monthYearShort: { month: 'short', year: 'numeric' },
  numeric: { day: '2-digit', month: '2-digit', year: 'numeric' },
};

export interface Formatters {
  /**
   * Integer euro cents: `24.850,00 €` and `1.464,00 €` (it) / `€24,850.00` (en). Italian CLDR data groups only from
   * five digits (`1464,00 €`); amounts always group here, as Italian invoices and the UX mock do (ux-benchmark §7.9).
   * A browser without `useGrouping: 'always'` (before Intl.NumberFormat v3) reads it as `true`: the CLDR grouping.
   */
  money(cents: number): string;
  /** Compact euros for chart axes: `2,5K €` (it) / `€2.5k` (en). */
  compactMoney(euros: number): string;
  /** A plain number with the locale's grouping and decimal separators. */
  number(value: number): string;
  /**
   * A civil date (`YYYY-MM-DD`) or month (`YYYY-MM`) as that calendar day, or an ISO instant in `timeZone`
   * (Europe/Rome unless given). Returns the input unchanged when it is not a date.
   */
  date(value: string | Date, style?: DateStyle, timeZone?: string): string;
  /** The day of the month of a civil date, as a number (`2026-11-05` → `5`). */
  day(value: string): string;
}

export function createFormatters(locale: Locale): Formatters {
  const tag = INTL_LOCALE[locale];
  const money = new Intl.NumberFormat(tag, { style: 'currency', currency: 'EUR', useGrouping: 'always' });
  const compact = new Intl.NumberFormat(tag, { style: 'currency', currency: 'EUR', notation: 'compact' });
  const plain = new Intl.NumberFormat(tag, { useGrouping: 'always' });
  const cache = new Map<string, Intl.DateTimeFormat>();
  const dateFormat = (style: DateStyle, timeZone: string) => {
    const key = `${style}|${timeZone}`;
    let format = cache.get(key);
    if (!format) { format = new Intl.DateTimeFormat(tag, { ...DATE_STYLES[style], timeZone }); cache.set(key, format); }
    return format;
  };
  return {
    money: cents => money.format(cents / 100),
    compactMoney: euros => compact.format(euros),
    number: value => plain.format(value),
    date(value, style = 'dayMonth', timeZone = ROME_TIME_ZONE) {
      if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : dateFormat(style, timeZone).format(value);
      const civil = civilInstant(value);
      if (civil) return dateFormat(style, 'UTC').format(civil);
      const instant = new Date(value);
      return Number.isNaN(instant.getTime()) ? value : dateFormat(style, timeZone).format(instant);
    },
    day(value) {
      const civil = CIVIL_DATE.exec(value);
      return civil ? String(Number(civil[3])) : value;
    },
  };
}

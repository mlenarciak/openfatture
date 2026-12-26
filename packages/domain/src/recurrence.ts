import { z } from 'zod';
import { addDays, addMonths, civilDateSchema, type CivilDate } from './civil-date.js';

/** Each slot is based on the original Rome calendar day. A short month can clamp or skip the
 * day but never moves the next anchor. Weekends are civil weekdays only, not public holidays. */
export const frequency = z.enum(['monthly', 'quarterly', 'yearly']);
export const shortMonth = z.enum(['last_day', 'skip']);
export const weekend = z.enum(['keep', 'next_monday', 'previous_friday']);
export const cadence = z.strictObject({
  start_date: civilDateSchema.refine(day => day >= '2000-01-01' && day < '9800-01-01'),
  interval: frequency, short_month: shortMonth, weekend,
  cycles: z.number().int().min(1).max(120),
});
export type Cadence = z.output<typeof cadence>;

export type Slot = {
  cycle: number;
  month: string;
  scheduled_on: CivilDate | null;
  draft_on: CivilDate | null;
  adjustment: 'none' | 'short_month' | 'weekend' | 'short_month_and_weekend' | 'missing_day';
};

const months = { monthly: 1, quarterly: 3, yearly: 12 } as const;

export function occurrence(input: Cadence, cycle: number): Slot {
  if (!Number.isSafeInteger(cycle) || cycle < 1 || cycle > input.cycles) throw new RangeError('Cycle outside schedule');
  const scheduled_on = addMonths(input.start_date, (cycle - 1) * months[input.interval]);
  const month = scheduled_on.slice(0, 7);
  const clipped = scheduled_on.slice(-2) !== input.start_date.slice(-2);
  if (clipped && input.short_month === 'skip') return { cycle, month, scheduled_on: null, draft_on: null, adjustment: 'missing_day' };
  const dow = new Date(scheduled_on + 'T12:00:00Z').getUTCDay();
  const shift = input.weekend === 'next_monday' ? (dow === 6 ? 2 : dow === 0 ? 1 : 0)
    : input.weekend === 'previous_friday' ? (dow === 6 ? -1 : dow === 0 ? -2 : 0) : 0;
  return { cycle, month, scheduled_on, draft_on: addDays(scheduled_on, shift),
    adjustment: clipped ? (shift ? 'short_month_and_weekend' : 'short_month') : (shift ? 'weekend' : 'none') };
}

export function calendar(input: Cadence): Slot[] {
  const values = cadence.parse(input);
  return Array.from({ length: values.cycles }, (_, index) => occurrence(values, index + 1));
}

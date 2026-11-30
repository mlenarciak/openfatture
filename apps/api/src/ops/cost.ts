/**
 * The monthly cost budget (plan §4.9, PR-04). CloudFormation has no AWS::Budgets::Budget in eu-south-1, so the ops
 * Lambda reads Cost Explorer once a day for the costs tagged Application=openfatture and emits two metrics; the
 * CostMonthToDate and CostForecast alarms (infra/src/operations.ts) compare them with the budget and notify the
 * alarms topic. Cost Explorer only sees the tag after it is activated as a cost allocation tag (infra/README.md).
 */
export interface CostDeps {
  /** Unblended cost in USD for [start, end), dates as YYYY-MM-DD (UTC). */
  costBetween(start: string, end: string): Promise<number>;
  /** Forecast unblended cost in USD for [start, end); undefined when Cost Explorer has too little history. */
  forecastBetween(start: string, end: string): Promise<number | undefined>;
}
export interface CostReport { monthStart: string; monthToDateUsd: number; forecastUsd?: number; budgetUsd: number; note?: string }

const date = (value: Date) => value.toISOString().slice(0, 10);

/** The current UTC month: its first day, today and the first day of the next month. */
export function monthWindow(now: Date) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start: date(start), today: date(now), next: date(next) };
}

const cents = (value: number) => Math.round(value * 100) / 100;

export async function checkCost(now: Date, deps: CostDeps, budgetUsd: number): Promise<CostReport> {
  const { start, today, next } = monthWindow(now);
  // Cost Explorer end dates are exclusive: on the 1st nothing of this month is billed yet.
  const monthToDate = today === start ? 0 : await deps.costBetween(start, today);
  let remaining: number | undefined;
  let note: string | undefined;
  try { remaining = await deps.forecastBetween(today, next); } catch (error) { note = `forecast unavailable (${(error as Error).name || 'Error'})`; }
  if (remaining === undefined && !note) note = 'forecast unavailable (not enough cost history)';
  return { monthStart: start, monthToDateUsd: cents(monthToDate), ...(remaining === undefined ? {} : { forecastUsd: cents(monthToDate + remaining) }), budgetUsd, ...(note ? { note } : {}) };
}

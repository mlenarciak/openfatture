import type { Expression } from '@aws-sdk/client-cost-explorer';

/**
 * The monthly cost budget (plan §4.9, PR-04). CloudFormation has no AWS::Budgets::Budget in eu-south-1, so the ops
 * Lambda reads Cost Explorer once a day for this stage's costs in this account and emits two metrics; the
 * CostMonthToDate and CostForecast alarms (infra/src/operations.ts) compare them with the budget and notify the
 * alarms topic. Cost Explorer only sees the tags after they are activated as cost allocation tags (infra/README.md).
 */
export interface CostDeps {
  /** Unblended cost in USD for [start, end), dates as YYYY-MM-DD (UTC), restricted by the filter. */
  costBetween(start: string, end: string, filter: Expression): Promise<number>;
  /** Forecast unblended cost in USD for [start, end); undefined when Cost Explorer has too little history. */
  forecastBetween(start: string, end: string, filter: Expression): Promise<number | undefined>;
  /** The requested cost allocation tag keys that are not active (Cost Explorer reports 0 for them). */
  inactiveCostTags(keys: string[]): Promise<string[]>;
}
export interface CostReport { monthStart: string; monthToDateUsd: number; forecastUsd?: number; budgetUsd: number; note?: string }

/** What the budget counts: resources of one stage, tagged by CDK (infra/src/build-app.ts), in one account. */
export interface CostScope { tagKey: string; tagValue: string; stageTagKey: string; stage: string; accountId: string }

/**
 * Both tags and the linked account: in an Organizations management account an Application tag alone would also count
 * member accounts, and a dev stack in the same account would report the prod total under its own Stage.
 */
export function costFilter(scope: CostScope): Expression {
  return {
    And: [
      { Tags: { Key: scope.tagKey, Values: [scope.tagValue], MatchOptions: ['EQUALS'] } },
      { Tags: { Key: scope.stageTagKey, Values: [scope.stage], MatchOptions: ['EQUALS'] } },
      { Dimensions: { Key: 'LINKED_ACCOUNT', Values: [scope.accountId], MatchOptions: ['EQUALS'] } },
    ],
  };
}

/** A configuration problem of the ops Lambda itself; its message is safe to log. */
export class OpsConfigError extends Error {
  constructor(message: string) { super(message); this.name = 'OpsConfigError'; }
}

/** Reads the scope from the Lambda environment set by infra/src/operations.ts; a missing value is a configuration error. */
export function costScope(env: Record<string, string | undefined>): CostScope {
  const names = { tagKey: 'COST_TAG_KEY', tagValue: 'COST_TAG_VALUE', stageTagKey: 'COST_STAGE_TAG_KEY', stage: 'STAGE', accountId: 'COST_ACCOUNT_ID' } as const;
  const scope = Object.fromEntries(Object.entries(names).map(([field, name]) => [field, env[name]]));
  const missing = Object.entries(names).filter(([field]) => !scope[field]).map(([, name]) => name);
  if (missing.length) throw new OpsConfigError(`cost scope incomplete: ${missing.join(', ')}`);
  if (!/^\d{12}$/.test(scope.accountId!)) throw new OpsConfigError('COST_ACCOUNT_ID must be a 12-digit account ID');
  return scope as unknown as CostScope;
}

const date = (value: Date) => value.toISOString().slice(0, 10);

/** The current UTC month: its first day, today and the first day of the next month. */
export function monthWindow(now: Date) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start: date(start), today: date(now), next: date(next) };
}

const cents = (value: number) => Math.round(value * 100) / 100;
const errorName = (error: unknown) => (error as Error)?.name || 'Error';

/**
 * Month-to-date cost, the forecast and the tag activation check. A month-to-date failure throws (no metric is
 * emitted). A forecast failure other than "not enough history" and an inactive tag are errors, so the run fails
 * and OpsErrors fires: a budget check that cannot be read never passes silently.
 */
export async function checkCost(now: Date, deps: CostDeps, budgetUsd: number, scope: CostScope): Promise<{ report: CostReport; errors: string[] }> {
  const { start, today, next } = monthWindow(now);
  const filter = costFilter(scope);
  const errors: string[] = [];
  // Cost Explorer end dates are exclusive: on the 1st nothing of this month is billed yet.
  const monthToDate = today === start ? 0 : await deps.costBetween(start, today, filter);
  let remaining: number | undefined;
  let note: string | undefined;
  try {
    remaining = await deps.forecastBetween(today, next, filter);
    if (remaining === undefined) note = 'forecast unavailable (not enough cost history)';
  } catch (error) {
    errors.push(`Cost Explorer forecast: ${errorName(error)}`);
  }
  try {
    const inactive = await deps.inactiveCostTags([scope.tagKey, scope.stageTagKey]);
    if (inactive.length) errors.push(`Cost Explorer: cost allocation tag(s) not active, costs read as 0: ${inactive.join(', ')}`);
  } catch (error) {
    errors.push(`Cost Explorer tags: ${errorName(error)}`);
  }
  const report: CostReport = { monthStart: start, monthToDateUsd: cents(monthToDate), ...(remaining === undefined ? {} : { forecastUsd: cents(monthToDate + remaining) }), budgetUsd, ...(note ? { note } : {}) };
  return { report, errors };
}

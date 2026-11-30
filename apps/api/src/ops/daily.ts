import { checkCost, type CostDeps, type CostReport } from './cost.js';
import { checkExpiry, expiryChecksSchema, type ExpiryDeps, type ExpiryItem } from './expiry.js';

/** Configuration set by infra/src/operations.ts. */
export interface OpsEnv {
  STAGE?: string;
  EXPIRY_CHECKS?: string;
  COST_BUDGET_USD?: string;
  METRIC_NAMESPACE?: string;
  [key: string]: string | undefined;
}
/** The schedule sends `{}`; an operator may invoke `{"dryRun": true}`, optionally with `"now"`, to see the report without side effects. */
export interface OpsEvent { dryRun?: boolean; now?: string }
export interface OpsClients extends ExpiryDeps, CostDeps {
  publish(subject: string, message: string): Promise<void>;
  /** Writes one raw log line (CloudWatch embedded metric format). */
  emit(line: string): void;
}
export interface OpsReport { stage: string; dryRun: boolean; now: string; expiry: ExpiryItem[]; cost?: CostReport; published: boolean; errors: string[] }

export class OpsCheckError extends Error {
  constructor(readonly report: OpsReport) { super(`ops checks failed: ${report.errors.join('; ')}`); this.name = 'OpsCheckError'; }
}

const LEVEL_LABEL: Record<ExpiryItem['level'], string> = { ok: 'OK', warning: 'AVVISO/WARNING', critical: 'CRITICO/CRITICAL', expired: 'SCADUTO/EXPIRED' };

/** SNS subjects are ASCII, single-line and under 100 characters. */
export function noticeSubject(stage: string, due: ExpiryItem[]): string {
  const soonest = Math.min(...due.map(item => item.daysLeft));
  return `[OpenFatture ${stage}] Scadenza/Expiry: ${due.length} item(s), ${soonest < 0 ? 'expired' : `${soonest} day(s) left`}`.slice(0, 99);
}

export function noticeMessage(stage: string, due: ExpiryItem[]): string {
  const lines = due.map(item => {
    const when = item.daysLeft < 0 ? `scaduto da ${-item.daysLeft} giorni / expired ${-item.daysLeft} day(s) ago` : `tra ${item.daysLeft} giorni / in ${item.daysLeft} day(s)`;
    return `- [${LEVEL_LABEL[item.level]}] ${item.label}: ${item.notAfter} (${when})\n  ${item.id}${item.detail ? `\n  ${item.detail}` : ''}`;
  });
  return [
    `OpenFatture ${stage}: certificati e pin in scadenza / expiring certificates and pins`,
    '',
    ...lines,
    '',
    'Cosa fare: rinnova o ruota prima della scadenza (infra/README.md, sezione "Alarms and expiry monitor").',
    'What to do: renew or rotate before expiry (infra/README.md, "Alarms and expiry monitor").',
  ].join('\n');
}

/** One EMF record: CostMonthToDateUsd and, when available, CostForecastUsd, with the Stage dimension. */
export function costMetrics(namespace: string, stage: string, cost: CostReport, now: Date): string {
  const values: Record<string, number> = { CostMonthToDateUsd: cost.monthToDateUsd, ...(cost.forecastUsd === undefined ? {} : { CostForecastUsd: cost.forecastUsd }) };
  return JSON.stringify({
    _aws: { Timestamp: now.getTime(), CloudWatchMetrics: [{ Namespace: namespace, Dimensions: [['Stage']], Metrics: Object.keys(values).map(Name => ({ Name, Unit: 'None' })) }] },
    Stage: stage, ...values,
  });
}

/**
 * The daily ops run: expiry checks (publishing the due notices to the alarms topic) and the cost metrics. Every check
 * runs even when another fails; any failure then throws, so the OpsErrors alarm fires. A dry run only reports.
 */
export async function runDailyChecks(event: OpsEvent, env: OpsEnv, clients: OpsClients, clock: () => Date = () => new Date()): Promise<OpsReport> {
  const dryRun = event?.dryRun === true;
  const now = dryRun && event.now !== undefined ? new Date(event.now) : clock();
  if (Number.isNaN(now.getTime())) throw new Error('now must be an ISO-8601 timestamp');
  const stage = env.STAGE ?? 'dev';
  const checks = expiryChecksSchema.parse(JSON.parse(env.EXPIRY_CHECKS ?? '{"certificates":[],"pins":[]}'));
  const budgetUsd = Number(env.COST_BUDGET_USD ?? '0');
  const { items, errors } = await checkExpiry(checks, now, clients);
  let cost: CostReport | undefined;
  try { cost = await checkCost(now, clients, budgetUsd); } catch (error) { errors.push(`Cost Explorer: ${(error as Error).name || 'Error'}`); }
  const due = items.filter(item => item.notify);
  let published = false;
  if (!dryRun) {
    if (due.length) { await clients.publish(noticeSubject(stage, due), noticeMessage(stage, due)); published = true; }
    if (cost) clients.emit(costMetrics(env.METRIC_NAMESPACE ?? 'OpenFatture', stage, cost, now));
  }
  const report: OpsReport = { stage, dryRun, now: now.toISOString(), expiry: items, ...(cost ? { cost } : {}), published, errors };
  if (errors.length && !dryRun) throw new OpsCheckError(report);
  return report;
}

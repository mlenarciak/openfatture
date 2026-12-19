import { z } from 'zod';
import { checkCost, costScope, type CostDeps, type CostReport } from './cost.js';
import { checkExpiry, parseExpiryChecks, type ExpiryDeps, type ExpiryItem } from './expiry.js';

/** Configuration set by infra/src/operations.ts. */
export interface OpsEnv {
  STAGE?: string;
  EXPIRY_CHECKS?: string;
  COST_BUDGET_USD?: string;
  METRIC_NAMESPACE?: string;
  ALARM_TOPIC_ARN?: string;
  /** Exact queue subscribed by this stack, if enabled. */
  ALARM_INBOX_ARN?: string;
  /** "true" when the stage has an alarms e-mail: a run without a confirmed subscription then fails. */
  ALARM_SUBSCRIPTION_EXPECTED?: string;
  [key: string]: string | undefined;
}
export interface AlarmSubscriptions {
  confirmed: number;
  pending: number;
  confirmedEmail: number;
  pendingEmail: number;
  inboxConfirmed: boolean;
}
export interface OpsClients extends ExpiryDeps, CostDeps {
  publish(subject: string, message: string): Promise<void>;
  /** Counts the alarms topic subscriptions; never returns their endpoints. */
  alarmSubscriptions(): Promise<AlarmSubscriptions>;
  /** Writes one raw log line (CloudWatch embedded metric format). */
  emit(line: string): void;
}
export type OpsInvocationMode = 'scheduled' | 'dry-run' | 'manual';
export interface OpsReport {
  stage: string; mode: OpsInvocationMode; dryRun: boolean; now: string; expiry: ExpiryItem[]; cost?: CostReport;
  alarmSubscriptions?: AlarmSubscriptions; published: boolean; errors: string[];
}

export class OpsCheckError extends Error {
  constructor(readonly report: OpsReport) { super(`ops checks failed: ${report.errors.join('; ')}`); this.name = 'OpsCheckError'; }
}
/** An invocation the Lambda does not recognise: nothing is checked, published or emitted. */
export class OpsEventError extends Error {
  constructor(detail: string) {
    super(`${detail}. Send {"dryRun":true}, optionally with "now":"2026-12-05T06:00:00Z", for a report without side effects, or {"run":true} for a real run. Nothing was checked, published or emitted.`);
    this.name = 'OpsEventError';
  }
}

/**
 * The only three invocations. Anything else (a mistyped dry run such as {"dryRun":"true"} or {"DryRun":true}, or a
 * "now" without dryRun) is rejected instead of running for real, so a dry run can never publish by accident.
 */
const scheduledEvent = z.looseObject({ source: z.literal('aws.events'), 'detail-type': z.literal('Scheduled Event'), time: z.iso.datetime() });
const dryRunEvent = z.strictObject({ dryRun: z.literal(true), now: z.iso.datetime().optional() });
const manualRunEvent = z.strictObject({ run: z.literal(true) });
export interface OpsInvocation { mode: OpsInvocationMode; now?: Date }

export function parseOpsEvent(event: unknown): OpsInvocation {
  const scheduled = scheduledEvent.safeParse(event);
  // The rule's scheduled minute, not the delivery time: a delayed or retried delivery counts the same day.
  if (scheduled.success) return { mode: 'scheduled', now: new Date(scheduled.data.time) };
  const dry = dryRunEvent.safeParse(event);
  if (dry.success) return { mode: 'dry-run', ...(dry.data.now ? { now: new Date(dry.data.now) } : {}) };
  if (manualRunEvent.safeParse(event).success) return { mode: 'manual' };
  const record = event && typeof event === 'object' ? event as Record<string, unknown> : {};
  throw new OpsEventError(record.dryRun === true && 'now' in record ? '"now" must be an ISO-8601 UTC timestamp such as 2026-12-05T06:00:00Z' : 'unrecognised ops event');
}

const LEVEL_LABEL: Record<ExpiryItem['level'], string> = { ok: 'OK', warning: 'AVVISO/WARNING', critical: 'CRITICO/CRITICAL', expired: 'SCADUTO/EXPIRED' };
const giorni = (count: number) => `${count} ${count === 1 ? 'giorno' : 'giorni'}`;
const days = (count: number) => `${count} ${count === 1 ? 'day' : 'days'}`;
const dayOf = (iso: string) => iso.slice(0, 10);
const timeOf = (iso: string) => iso.slice(11, 16);
const isUrgent = (item: ExpiryItem) => item.level === 'expired' || Boolean(item.problem);

/** When the item expires, in Italian and English: on the day of expiry, the hour; after it, the date it expired. */
export function expiryWhen(item: ExpiryItem): string {
  const day = dayOf(item.notAfter);
  const time = timeOf(item.notAfter);
  if (item.level === 'expired') return `scaduto il ${day} alle ${time} UTC / expired on ${day} at ${time} UTC`;
  if (item.daysLeft === 0) return `scade oggi alle ${time} UTC / expires today at ${time} UTC`;
  if (item.daysLeft === 1) return `scade domani, ${day} alle ${time} UTC / expires tomorrow, ${day} at ${time} UTC`;
  return `scade tra ${giorni(item.daysLeft)}, il ${day} / expires in ${days(item.daysLeft)}, on ${day}`;
}

/** SNS subjects are ASCII, single-line and under 100 characters. */
export function noticeSubject(stage: string, due: ExpiryItem[]): string {
  const count = due.length === 1 ? '1 elemento/item' : `${due.length} elementi/items`;
  const problem = due.find(item => item.problem && item.level !== 'expired')?.problem?.replace(/[^A-Z_]/g, '');
  const soonest = Math.min(...due.map(item => item.daysLeft));
  const state = due.some(item => item.level === 'expired') ? 'SCADUTO/EXPIRED'
    : problem ? `STATO/STATUS ${problem}`
    : soonest === 0 ? 'scade oggi/expires today'
    : soonest === 1 ? '1 giorno/day' : `${soonest} giorni/days`;
  return `[OpenFatture ${stage}] Scadenza/Expiry: ${count}, ${state}`.slice(0, 99);
}

export function noticeMessage(stage: string, due: ExpiryItem[]): string {
  const expired = due.some(item => item.level === 'expired');
  const lines = due.map(item => [
    `- [${LEVEL_LABEL[item.level]}] ${item.label}: ${expiryWhen(item)}`,
    `  notAfter ${item.notAfter}, ${item.id}`,
    ...(item.problem ? [`  stato ACM ${item.problem}: certificato inutilizzabile / ACM status ${item.problem}: the certificate is unusable`] : []),
    ...(item.detail ? [`  ${item.detail}`] : []),
  ].join('\n'));
  const action = due.some(isUrgent)
    ? [
        'Cosa fare subito: ruota o sostituisci ora gli elementi scaduti o inutilizzabili; un certificato scaduto viene rifiutato (dal gateway SdI TEST per il pin, dai browser per CloudFront). Procedura: infra/README.md, sezione "Alarms and expiry monitor".',
        'What to do now: rotate or replace the expired or unusable items; an expired certificate is rejected (by the SdI TEST gateway for the pin, by browsers for CloudFront). Procedure: infra/README.md, "Alarms and expiry monitor".',
      ]
    : [
        'Cosa fare: rinnova o ruota prima della scadenza (infra/README.md, sezione "Alarms and expiry monitor").',
        'What to do: renew or rotate before expiry (infra/README.md, "Alarms and expiry monitor").',
      ];
  return [
    `OpenFatture ${stage}: certificati e pin ${expired ? 'scaduti o in scadenza' : 'in scadenza'} / ${expired ? 'expired or expiring' : 'expiring'} certificates and pins`,
    '',
    ...lines,
    '',
    ...action,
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

/** Error class names only, except for this module's own configuration messages: SDK messages can carry account details. */
const describe = (error: unknown) => (error instanceof Error && error.name === 'OpsConfigError' ? error.message : (error as Error)?.name || 'Error');

/**
 * The daily ops run: expiry checks (publishing the due notices to the alarms topic), the alarms subscription check
 * and the cost metrics. Every check runs even when another fails; any failure then throws, so the OpsErrors alarm
 * fires. A dry run only reports.
 */
export async function runDailyChecks(event: unknown, env: OpsEnv, clients: OpsClients, clock: () => Date = () => new Date()): Promise<OpsReport> {
  const invocation = parseOpsEvent(event);
  const dryRun = invocation.mode === 'dry-run';
  const now = invocation.now ?? clock();
  const stage = env.STAGE ?? 'dev';
  const { checks, errors } = parseExpiryChecks(env.EXPIRY_CHECKS);
  const expiry = await checkExpiry(checks, now, clients);
  errors.push(...expiry.errors);
  const budgetUsd = Number(env.COST_BUDGET_USD ?? 'NaN');
  if (!(budgetUsd > 0)) errors.push('COST_BUDGET_USD must be a positive number');
  let cost: CostReport | undefined;
  try {
    const result = await checkCost(now, clients, budgetUsd, costScope(env));
    cost = result.report;
    errors.push(...result.errors);
  } catch (error) {
    errors.push(`Cost Explorer: ${describe(error)}`);
  }
  let alarmSubscriptions: AlarmSubscriptions | undefined;
  try {
    alarmSubscriptions = await clients.alarmSubscriptions();
    if (env.ALARM_SUBSCRIPTION_EXPECTED === 'true' && !alarmSubscriptions.confirmedEmail) {
      errors.push(`Alarms topic: no confirmed email subscription (${alarmSubscriptions.pendingEmail} pending confirmation)`);
    }
    if (env.ALARM_INBOX_ARN && !alarmSubscriptions.inboxConfirmed) errors.push('Alarms topic: the configured inbox queue has no confirmed subscription');
  } catch (error) {
    errors.push(`Alarms topic: ListSubscriptionsByTopic failed (${describe(error)})`);
  }
  const due = expiry.items.filter(item => item.notify);
  let published = false;
  if (!dryRun) {
    if (due.length) { await clients.publish(noticeSubject(stage, due), noticeMessage(stage, due)); published = true; }
    if (cost) clients.emit(costMetrics(env.METRIC_NAMESPACE ?? 'OpenFatture', stage, cost, now));
  }
  const report: OpsReport = {
    stage, mode: invocation.mode, dryRun, now: now.toISOString(), expiry: expiry.items, ...(cost ? { cost } : {}),
    ...(alarmSubscriptions ? { alarmSubscriptions } : {}), published, errors,
  };
  if (errors.length && !dryRun) throw new OpsCheckError(report);
  return report;
}

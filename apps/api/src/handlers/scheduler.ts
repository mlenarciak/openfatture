/**
 * The scheduler (plan §4.4, §4.9, ADR-0028): one Lambda that EventBridge Scheduler invokes every minute with
 * `{"scheduled": "<scheduled time>"}`. In PR-21 it does two things; PR-35 adds the `DUE#` re-enqueue and the stuck sweep.
 * - **The reconciliation sweep**, on the minutes divisible by 5: every outbox item (event or audit record) still in
 *   `UNDISP#` more than 2 minutes after it was written is dispatched as the router would have, so nothing is lost when
 *   a record never reached the router (StreamFailures, the stream's 24-hour window). Until PR-35 moves it to GSI2 (PR-26
 *   adds the index) it finds them with a filtered scan of the table (`UNDISPATCHED_SOURCE=scan`).
 * - **The audit archive**, every minute: each UTC day whose buffer is closed (10 minutes after midnight, beyond the
 *   router's and the scheduler's timeouts) is written once to `FiscalArchive/audit/<yyyy>/<mm>/<yyyy-mm-dd>.jsonl`
 *   with a governance-mode retention of 11 years (SEC-10), and a cursor records the last archived day.
 * A failure in either fails the run (SchedulerErrors) after both have run; the next run resumes.
 */
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { outboxFromEnv, outboxItem, utcDay, type Outbox, type UndispatchedSource } from '../repo/outbox.js';
import { productionSweep } from '../repo/webhook-queue.js';
import { TTL_SECONDS } from '../repo/ttl.js';

export const SWEEP_EVERY_MINUTES = 5;
/** An item younger than this is left to the router (plan §4.4: "events older than 2 minutes"). */
export const SWEEP_MIN_AGE_MS = 2 * 60_000;
/** A day's buffer is archived this long after it ends: more than the router's and the scheduler's 60-second timeouts. */
export const ARCHIVE_GRACE_MS = 10 * 60_000;
/** Audit records are kept 11 years in FiscalArchive (plan §4.4, §4.9, SEC-10). */
export const AUDIT_RETENTION_YEARS = 11;
/** Days archived per run at most, so a run that catches up after an outage stays within its timeout. */
export const MAX_ARCHIVE_DAYS_PER_RUN = 31;
/** The sweep stops this long before the Lambda timeout; the next sweep resumes where it stopped. */
const STOP_BEFORE_TIMEOUT_MS = 10_000;
const DAY_MS = 86_400_000;
const jsonLog = (entry: Record<string, unknown>) => console.log(JSON.stringify(entry));

export interface ArchiveObject { key: string; body: string; retainUntil: Date }
export interface SchedulerDeps {
  outbox: Outbox;
  archive: (object: ArchiveObject) => Promise<void>;
  source: UndispatchedSource;
  deliveries?: (now: number, stop: () => boolean) => Promise<number>;
  clock?: () => number;
  /** Milliseconds left before the Lambda timeout. */
  remaining?: () => number;
  log?: (entry: Record<string, unknown>) => void;
}
export interface SweepReport { seen: number; dispatched: number; already: number; skipped: number; failed: number; truncated: boolean }
export interface ArchiveReport { days: Array<{ day: string; lines: number; object?: string }> }
export interface TickReport { scheduled: string; deliveries?: number; sweep?: SweepReport; archive?: ArchiveReport }

/** The only payload: `{"scheduled": "<ISO instant>"}` (EventBridge Scheduler's `<aws.scheduler.scheduled-time>`). */
export function scheduledTime(payload: unknown): number {
  const scheduled = payload && typeof payload === 'object' && !Array.isArray(payload) && Object.keys(payload).join() === 'scheduled' ? (payload as { scheduled: unknown }).scheduled : undefined;
  const time = typeof scheduled === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(scheduled) ? Date.parse(scheduled) : Number.NaN;
  if (Number.isNaN(time)) throw new TypeError('The scheduler takes {"scheduled": "<ISO instant in UTC>"} only');
  return time;
}

/** The latest UTC day whose buffer no router or sweep can still write to. */
export const lastClosedDay = (now: number) => utcDay(now - ARCHIVE_GRACE_MS - DAY_MS);
const nextDay = (day: string) => utcDay(Date.parse(`${day}T00:00:00.000Z`) + DAY_MS);
export const archiveKey = (day: string) => `audit/${day.slice(0, 4)}/${day.slice(5, 7)}/${day}.jsonl`;
export function retainUntil(now: number): Date {
  const date = new Date(now);
  date.setUTCFullYear(date.getUTCFullYear() + AUDIT_RETENTION_YEARS);
  return date;
}

/** Dispatches every outbox item that waited in `UNDISP#` longer than 2 minutes; failures are counted, not thrown. */
export async function sweep(deps: SchedulerDeps, now: number): Promise<SweepReport> {
  const log = deps.log ?? jsonLog;
  const report: SweepReport = { seen: 0, dispatched: 0, already: 0, skipped: 0, failed: 0, truncated: false };
  const stop = () => (deps.remaining?.() ?? Infinity) < STOP_BEFORE_TIMEOUT_MS;
  for await (const item of deps.outbox.undispatched(new Date(now - SWEEP_MIN_AGE_MS).toISOString(), deps.source, { stop })) {
    if (stop()) break;
    report.seen++;
    const at = { key: [item.pk, item.sk] };
    try {
      const outbox = outboxItem(item);
      // Only the unit of work queues items in UNDISP#, and only its events and audit records: anything else is skipped.
      if (!outbox || (outbox.kind !== 'event' && outbox.kind !== 'audit')) { report.skipped++; log({ level: 'warn', msg: 'sweep.skipped', ...at }); continue; }
      report[await deps.outbox.dispatch(outbox)]++;
    } catch (error) {
      report.failed++;
      log({ level: 'error', msg: 'sweep.failed', error: error instanceof Error ? error.name : 'Error', detail: error instanceof Error ? error.message.slice(0, 300) : undefined, ...at });
    }
  }
  // The rest waits for the next sweep, five minutes later, which resumes here.
  report.truncated = stop();
  return report;
}

/** Archives every closed day after the cursor, oldest first, at most 31 per run. */
export async function archiveAudit(deps: SchedulerDeps, now: number): Promise<ArchiveReport> {
  const last = lastClosedDay(now);
  let cursor = await deps.outbox.archivedThrough();
  // Without a cursor (the first run, or a cursor deleted by hand) it starts with the oldest buffer that is still
  // complete, the day after the one the TTL has begun to expire: empty days cost one query and leave no object.
  let day = cursor === undefined ? nextDay(utcDay(now - TTL_SECONDS.auditBuffer * 1000)) : nextDay(cursor);
  const report: ArchiveReport = { days: [] };
  while (day <= last && report.days.length < MAX_ARCHIVE_DAYS_PER_RUN) {
    const lines = await deps.outbox.auditLines(day);
    // A day without records leaves no object; the cursor still moves past it.
    const key = lines.length ? archiveKey(day) : undefined;
    if (key) await deps.archive({ key, body: `${lines.join('\n')}\n`, retainUntil: retainUntil(now) });
    await deps.outbox.markArchived(cursor, day, key);
    report.days.push({ day, lines: lines.length, ...(key ? { object: key } : {}) });
    cursor = day;
    day = nextDay(day);
  }
  return report;
}

export async function tick(deps: SchedulerDeps, payload: unknown): Promise<TickReport> {
  const scheduled = scheduledTime(payload);
  // Days close by the real clock, never by the payload: a scheduled time in the future cannot archive an open day.
  const now = (deps.clock ?? Date.now)();
  const log = deps.log ?? jsonLog;
  const report: TickReport = { scheduled: new Date(scheduled).toISOString() };
  const errors: unknown[] = [];
  if (new Date(scheduled).getUTCMinutes() % SWEEP_EVERY_MINUTES === 0) {
    try { report.sweep = await sweep(deps, now); } catch (error) { errors.push(error); }
    if (report.sweep?.failed) errors.push(new Error(`${report.sweep.failed} outbox items could not be dispatched (see sweep.failed)`));
  }
  try { report.archive = await archiveAudit(deps, now); } catch (error) { errors.push(error); }
  if (deps.deliveries) {
    try { report.deliveries = await deps.deliveries(now, () => (deps.remaining?.() ?? Infinity) < STOP_BEFORE_TIMEOUT_MS); }
    catch (error) { errors.push(error); }
  }
  log({ level: errors.length ? 'error' : 'info', msg: 'scheduler.tick', ...report, errors: errors.map(error => error instanceof Error ? `${error.name}: ${error.message.slice(0, 300)}` : String(error)) });
  if (errors.length) throw new AggregateError(errors, 'The scheduler run failed');
  return report;
}

/** PutObject in governance mode with its retention date, as the FiscalArchive bucket policy requires (ADR-0021). */
export function s3Archive(s3: Pick<S3Client, 'send'>, bucket: string): SchedulerDeps['archive'] {
  return async ({ key, body, retainUntil: until }) => {
    await s3.send(new PutObjectCommand({
      Bucket: bucket, Key: key, Body: body, ContentType: 'application/x-ndjson; charset=utf-8', ChecksumAlgorithm: 'SHA256',
      ObjectLockMode: 'GOVERNANCE', ObjectLockRetainUntilDate: until,
    }));
  };
}

export function undispatchedSource(value: string | undefined): UndispatchedSource {
  if (value === undefined || value === 'scan') return 'scan';
  if (value === 'gsi2') return 'gsi2';
  throw new Error('UNDISPATCHED_SOURCE is scan (until GSI2 is ACTIVE) or gsi2');
}

let deps: Omit<SchedulerDeps, 'remaining'> | undefined;
export const handler = async (payload: unknown, context?: { getRemainingTimeInMillis?: () => number }): Promise<TickReport> => {
  if (!process.env.FISCAL_ARCHIVE_BUCKET) throw new Error('FISCAL_ARCHIVE_BUCKET is required');
  deps ??= { outbox: outboxFromEnv(process.env), deliveries: productionSweep(process.env), archive: s3Archive(new S3Client({}), process.env.FISCAL_ARCHIVE_BUCKET), source: undispatchedSource(process.env.UNDISPATCHED_SOURCE) };
  return tick({ ...deps, remaining: () => context?.getRemainingTimeInMillis?.() ?? Infinity }, payload);
};

import { z } from 'zod';

/**
 * Certificate and pin expiry monitor (plan §4.9, PR-04). The checks are fixed at synth time from the deploy context
 * (infra/src/ops-context.ts validates them with this schema) and reach the ops Lambda as the EXPIRY_CHECKS JSON
 * environment variable.
 */
const ACM_ARN = /^arn:aws:acm:([a-z]{2}-[a-z]+-\d):\d{12}:certificate\/[0-9a-f-]{36}$/;
const certificateSchema = z.object({ arn: z.string().regex(ACM_ARN), label: z.string().min(1).max(120) }).strict();
const pinSchema = z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/), notAfter: z.iso.datetime(), label: z.string().min(1).max(120) }).strict();
export const expiryChecksSchema = z.object({ certificates: z.array(certificateSchema).max(10), pins: z.array(pinSchema).max(10) }).strict();
export type ExpiryChecks = z.infer<typeof expiryChecksSchema>;

/**
 * Reads EXPIRY_CHECKS entry by entry: a malformed entry is reported as an error, and every valid entry is still
 * checked, so one bad certificate cannot suppress the pin notice.
 */
export function parseExpiryChecks(raw: string | undefined): { checks: ExpiryChecks; errors: string[] } {
  const checks: ExpiryChecks = { certificates: [], pins: [] };
  const errors: string[] = [];
  let value: unknown;
  try { value = JSON.parse(raw ?? '{"certificates":[],"pins":[]}'); } catch { return { checks, errors: ['EXPIRY_CHECKS is not JSON'] }; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { checks, errors: ['EXPIRY_CHECKS is not an object'] };
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) if (key !== 'certificates' && key !== 'pins') errors.push(`EXPIRY_CHECKS has an unknown key "${key.slice(0, 40)}"`);
  const entries = <T>(name: 'certificates' | 'pins', schema: z.ZodType<T>, into: T[]) => {
    const list = record[name] ?? [];
    if (!Array.isArray(list)) { errors.push(`EXPIRY_CHECKS ${name} is not a list`); return; }
    list.slice(0, 10).forEach((entry, index) => {
      const parsed = schema.safeParse(entry);
      if (parsed.success) into.push(parsed.data);
      else errors.push(`EXPIRY_CHECKS ${name}[${index}] is invalid (${parsed.error.issues.map(issue => issue.path.join('.') || 'entry').join(', ')})`);
    });
    if (list.length > 10) errors.push(`EXPIRY_CHECKS ${name} has more than 10 entries`);
  };
  entries('certificates', certificateSchema, checks.certificates);
  entries('pins', pinSchema, checks.pins);
  return { checks, errors };
}

export const WARNING_DAYS = 30;
export const CRITICAL_DAYS = 7;
const DAY = 86_400_000;

export type ExpiryLevel = 'ok' | 'warning' | 'critical' | 'expired';
export interface ExpiryItem {
  kind: 'acm-certificate' | 'sdi-test-peer-pin' | 'sdi-production-pin';
  label: string;
  /** Certificate ARN or pin SHA-256. */
  id: string;
  notAfter: string;
  /** UTC calendar days from the run's date to notAfter's date: 0 means it expires today, negative means an earlier day. */
  daysLeft: number;
  level: ExpiryLevel;
  /** Whether today's run publishes a notice for this item. */
  notify: boolean;
  /** The ACM status when it is not ISSUED: the certificate is unusable whatever its date. */
  problem?: string;
  detail?: string;
}

/** Only the fields the monitor reads from ACM DescribeCertificate. */
export interface CertificateFacts { notAfter?: Date; status?: string; type?: string; renewalEligibility?: string; renewalStatus?: string }
export interface ExpiryDeps { describeCertificate(arn: string, region: string): Promise<CertificateFacts> }

const utcDay = (value: Date) => Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate());
/**
 * Days are counted on UTC calendar dates, not on elapsed time: a run that starts a few seconds or hours later than
 * the day before still sees every day value once, so the 30-day notice cannot be skipped.
 */
export const daysLeft = (notAfter: Date, now: Date) => Math.round((utcDay(notAfter) - utcDay(now)) / DAY);

export function expiryLevel(days: number): ExpiryLevel {
  if (days < 0) return 'expired';
  if (days <= CRITICAL_DAYS) return 'critical';
  return days <= WARNING_DAYS ? 'warning' : 'ok';
}

/**
 * The run is daily, so a stateless rule decides the notices: one at 30 days and a weekly reminder after it
 * (30, 23, 16, 9 days), then every day from 7 days on and after expiry, until the item is renewed or removed.
 * A run that does not happen at all fires the OpsMissedRun alarm instead.
 */
export function shouldNotify(days: number): boolean {
  return days <= CRITICAL_DAYS || (days <= WARNING_DAYS && (WARNING_DAYS - days) % 7 === 0);
}

const PIN_DETAIL = 'IT: pin in SDI_TEST_PEER_SHA256, ruotalo seguendo infra/SDI-TEST-GATEWAY.md ("Verification and rotation") e aggiorna sdiTestPeerNotAfter. EN: pinned in SDI_TEST_PEER_SHA256; rotate it per infra/SDI-TEST-GATEWAY.md ("Verification and rotation") and update sdiTestPeerNotAfter.';

function item(kind: ExpiryItem['kind'], label: string, id: string, notAfter: Date, now: Date, detail?: string, problem?: string): ExpiryItem {
  const days = daysLeft(notAfter, now);
  const expired = notAfter.getTime() <= now.getTime();
  // An item whose notAfter has passed earlier today (daysLeft 0) is already expired.
  const level = expired ? 'expired' : problem ? 'critical' : expiryLevel(days);
  return {
    kind, label, id, notAfter: notAfter.toISOString().replace(/\.000Z$/, 'Z'), daysLeft: days, level,
    notify: Boolean(problem) || expired || shouldNotify(days), ...(problem ? { problem } : {}), ...(detail ? { detail } : {}),
  };
}

/** Runs every configured check. A certificate that cannot be read is an error, never a silent pass. */
export async function checkExpiry(checks: ExpiryChecks, now: Date, deps: ExpiryDeps): Promise<{ items: ExpiryItem[]; errors: string[] }> {
  const items: ExpiryItem[] = [];
  const errors: string[] = [];
  for (const pin of checks.pins) {
    const prod = pin.label.startsWith('SdI production ');
    items.push(item(prod ? 'sdi-production-pin' : 'sdi-test-peer-pin', pin.label, pin.sha256, new Date(pin.notAfter), now,
      prod ? 'IT: ruota il certificato SdI di produzione e aggiorna il profilo. EN: rotate the production SdI certificate and update the reviewed profile.' : PIN_DETAIL));
  }
  for (const certificate of checks.certificates) {
    const region = ACM_ARN.exec(certificate.arn)![1];
    try {
      const facts = await deps.describeCertificate(certificate.arn, region);
      if (!facts.notAfter) { errors.push(`${certificate.label}: ACM returned no NotAfter (status ${facts.status ?? 'unknown'})`); continue; }
      const detail = [facts.type && `tipo/type ${facts.type}`, facts.status && `stato/status ${facts.status}`, facts.renewalEligibility && `rinnovo/renewal ${facts.renewalEligibility}`, facts.renewalStatus && `stato rinnovo/renewal status ${facts.renewalStatus}`].filter(Boolean).join(', ');
      // A revoked, failed or otherwise unusable certificate is critical whatever its date.
      items.push(item('acm-certificate', certificate.label, certificate.arn, facts.notAfter, now, detail, facts.status && facts.status !== 'ISSUED' ? facts.status : undefined));
    } catch (error) {
      errors.push(`${certificate.label}: DescribeCertificate in ${region} failed (${(error as Error).name || 'Error'})`);
    }
  }
  return { items, errors };
}

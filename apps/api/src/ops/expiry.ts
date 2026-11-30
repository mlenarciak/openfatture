import { z } from 'zod';

/**
 * Certificate and pin expiry monitor (plan §4.9, PR-04). The checks are fixed at synth time from the deploy context
 * (infra/src/operations.ts) and reach the ops Lambda as the EXPIRY_CHECKS JSON environment variable.
 */
const ACM_ARN = /^arn:aws:acm:([a-z]{2}-[a-z]+-\d):\d{12}:certificate\/[0-9a-f-]{36}$/;
export const expiryChecksSchema = z.object({
  certificates: z.array(z.object({ arn: z.string().regex(ACM_ARN), label: z.string().min(1).max(120) }).strict()).max(10),
  pins: z.array(z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/), notAfter: z.iso.datetime(), label: z.string().min(1).max(120) }).strict()).max(10),
}).strict();
export type ExpiryChecks = z.infer<typeof expiryChecksSchema>;

export const WARNING_DAYS = 30;
export const CRITICAL_DAYS = 7;
const DAY = 86_400_000;

export type ExpiryLevel = 'ok' | 'warning' | 'critical' | 'expired';
export interface ExpiryItem {
  kind: 'acm-certificate' | 'sdi-test-peer-pin';
  label: string;
  /** Certificate ARN or pin SHA-256. */
  id: string;
  notAfter: string;
  /** Whole days left (floor); 0 means it expires within 24 hours, negative means expired. */
  daysLeft: number;
  level: ExpiryLevel;
  /** Whether today's run publishes a notice for this item. */
  notify: boolean;
  detail?: string;
}

/** Only the fields the monitor reads from ACM DescribeCertificate. */
export interface CertificateFacts { notAfter?: Date; status?: string; type?: string; renewalEligibility?: string; renewalStatus?: string }
export interface ExpiryDeps { describeCertificate(arn: string, region: string): Promise<CertificateFacts> }

export const daysLeft = (notAfter: Date, now: Date) => Math.floor((notAfter.getTime() - now.getTime()) / DAY);

export function expiryLevel(days: number): ExpiryLevel {
  if (days < 0) return 'expired';
  if (days <= CRITICAL_DAYS) return 'critical';
  return days <= WARNING_DAYS ? 'warning' : 'ok';
}

/**
 * The run is daily, so a stateless rule decides the notices: one at 30 days and a weekly reminder after it
 * (30, 23, 16, 9 days), then every day from 7 days on and after expiry, until the item is renewed or removed.
 */
export function shouldNotify(days: number): boolean {
  return days <= CRITICAL_DAYS || (days <= WARNING_DAYS && (WARNING_DAYS - days) % 7 === 0);
}

function item(kind: ExpiryItem['kind'], label: string, id: string, notAfter: Date, now: Date, detail?: string, forced?: ExpiryLevel): ExpiryItem {
  const days = daysLeft(notAfter, now);
  const level = forced ?? expiryLevel(days);
  return { kind, label, id, notAfter: notAfter.toISOString().replace(/\.000Z$/, 'Z'), daysLeft: days, level, notify: forced ? true : shouldNotify(days), ...(detail ? { detail } : {}) };
}

/** Runs every configured check. A certificate that cannot be read is an error, never a silent pass. */
export async function checkExpiry(checks: ExpiryChecks, now: Date, deps: ExpiryDeps): Promise<{ items: ExpiryItem[]; errors: string[] }> {
  const items: ExpiryItem[] = [];
  const errors: string[] = [];
  for (const pin of checks.pins) items.push(item('sdi-test-peer-pin', pin.label, pin.sha256, new Date(pin.notAfter), now, 'pinned in SDI_TEST_PEER_SHA256; rotate per infra/SDI-TEST-GATEWAY.md'));
  for (const certificate of checks.certificates) {
    const region = ACM_ARN.exec(certificate.arn)![1];
    try {
      const facts = await deps.describeCertificate(certificate.arn, region);
      if (!facts.notAfter) { errors.push(`${certificate.label}: ACM returned no NotAfter (status ${facts.status ?? 'unknown'})`); continue; }
      const detail = [facts.type && `type ${facts.type}`, facts.status && `status ${facts.status}`, facts.renewalEligibility && `renewal ${facts.renewalEligibility}`, facts.renewalStatus && `renewal status ${facts.renewalStatus}`].filter(Boolean).join(', ');
      // A revoked, failed or otherwise unusable certificate is critical whatever its date.
      items.push(item('acm-certificate', certificate.label, certificate.arn, facts.notAfter, now, detail, facts.status && facts.status !== 'ISSUED' && facts.notAfter > now ? 'critical' : undefined));
    } catch (error) {
      errors.push(`${certificate.label}: DescribeCertificate in ${region} failed (${(error as Error).name || 'Error'})`);
    }
  }
  return { items, errors };
}

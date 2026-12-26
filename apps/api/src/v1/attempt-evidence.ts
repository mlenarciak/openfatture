import { z } from 'zod';
import type { TransmissionAttempt } from '@openfatture/providers/attempts';

const sha = /^[a-f0-9]{64}$/;
const proof = z.object({
  artifact: z.enum(['fiscal_original', 'rejected', 'receipt']),
  file_name: z.string(), bytes: z.int().positive(), sha256: z.string().regex(sha),
});
const instant = z.iso.datetime({ offset: true }).nullable();
export const evidenceSchema = z.object({
  dispatch_started_at: instant.describe('Direct handoff started. This does not claim that SdI accepted a submission.'),
  provider_accepted_at: instant.describe('Provider accepted the file, if observed.'),
  sdi_acknowledged_at: instant.describe('Submission acknowledgment observed by the channel, if recorded. Never inferred from a later receipt.'),
  outcome_observed_at: instant.describe('When the channel observed the matching RC, MC or NS. Delivery and availability dates are separate.'),
  files: z.object({ invoice: proof, receipt: proof }).nullable()
    .describe('Eligible direct archive files. Fetch a fresh download link for each kind and verify its name, size and digest. Storage availability is checked on download.'),
});

function outcome(attempt: TransmissionAttempt) {
  const type = attempt.state === 'delivered' ? 'RC' : attempt.state === 'not_delivered' ? 'MC' :
    attempt.state === 'rejected' ? 'NS' : undefined;
  return type && attempt.notifications.find(notice => notice.type === type);
}

/** Refer to one reconciled pair only. Never hand out working XML, a provider-signed variant or a path supplied by a caller. */
export function archivePair(a: TransmissionAttempt) {
  const notice = outcome(a);
  const prepared = a.prepared;
  if (a.adapter !== 'sdi-direct' || !notice || a.notifications.length !== 1 || !a.file_name || !notice.file_name ||
      !a.file_name.endsWith('.xml') || !notice.file_name.startsWith(a.file_name.slice(0, -4) + '_' + notice.type + '_') ||
      !a.sdi_id || a.provider_signs || a.hash_mismatch || a.operator_alarm || !prepared || !sha.test(prepared.sha256) ||
      !sha.test(notice.xml.sha256) || !Number.isSafeInteger(prepared.bytes) || prepared.bytes <= 0 ||
      !Number.isSafeInteger(notice.xml.bytes) || notice.xml.bytes <= 0) return null;
  return {
    invoice: { artifact: a.state === 'rejected' ? 'rejected' as const : 'fiscal_original' as const,
      file_name: a.file_name, bytes: prepared.bytes, sha256: prepared.sha256 },
    receipt: { artifact: 'receipt' as const, file_name: notice.file_name, bytes: notice.xml.bytes, sha256: notice.xml.sha256 },
  };
}

export function evidence(attempt: TransmissionAttempt, live: boolean): z.output<typeof evidenceSchema> {
  const iso = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  return {
    dispatch_started_at: iso(attempt.dispatch_started_at), provider_accepted_at: iso(attempt.provider_accepted_at),
    sdi_acknowledged_at: iso(attempt.sdi_acknowledged_at), outcome_observed_at: iso(outcome(attempt)?.observed_at),
    files: live ? archivePair(attempt) : null,
  };
}

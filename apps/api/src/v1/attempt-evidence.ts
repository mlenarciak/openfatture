import { z } from 'zod';
import type { TransmissionAttempt } from '@openfatture/providers/attempts';
import { archivePair, attemptOutcome } from './attempt-archive.js';

export { archivePair };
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

export function evidence(attempt: TransmissionAttempt, live: boolean): z.output<typeof evidenceSchema> {
  const iso = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  return {
    dispatch_started_at: iso(attempt.dispatch_started_at), provider_accepted_at: iso(attempt.provider_accepted_at),
    sdi_acknowledged_at: iso(attempt.sdi_acknowledged_at), outcome_observed_at: iso(attemptOutcome(attempt)?.observed_at),
    files: live ? archivePair(attempt) : null,
  };
}

import { createHash } from 'node:crypto';
import { consistentReport, type HandoverEvidence } from '@openfatture/domain/numbering-report';
import { canonical } from './canonical.js';

export { auditedSeries, evidence, openingCode, openingDigest, openingId, type HandoverEvidence } from '@openfatture/domain/numbering-report';
export const checksum = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
export const issuerDigest = (id: string, live: boolean, vat: string) => checksum(['IT', id, live, vat]);

export function validReport(data: HandoverEvidence, id: string, live: boolean, vat: string, today: string): boolean {
  const { report_sha256, ...rest } = data;
  if (data.company !== id || data.livemode !== live || data.issuer_sha256 !== issuerDigest(id, live, vat) ||
      checksum(rest) !== report_sha256) return false;
  return consistentReport(data, today);
}

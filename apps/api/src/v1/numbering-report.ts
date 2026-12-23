/** Restricted transfer between the offline Aruba reconciliation and the owner's session.
 * The checksum detects changes to the report. It is not proof of authenticity or an electronic signature.
 * No document IDs, customers, bank data, source paths or XML enter an opening proposal. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { civilDateSchema } from '@openfatture/domain';
import { canonical } from './canonical.js';

export const checksum = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
export const openingDigest = z.string().regex(/^[0-9a-f]{64}$/);
export const openingCode = z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,9}$/);
export const openingId = z.string().regex(/^nop_[0-9A-HJKMNP-TV-Z]{26}$/);
const company = z.string().regex(/^cmp_[0-9A-HJKMNP-TV-Z]{26}$/);
const count = z.int().nonnegative();
export const auditedSeries = z.strictObject({
  code: openingCode, format: z.enum(['{seq}', '{seq}/{code}']),
  year: z.int().min(2000).max(2999), next_invoice_number: z.int().min(2).max(999_999_999),
  last_date: civilDateSchema,
});
export const evidence = z.strictObject({
  object: z.literal('register_handover.v1'), company, livemode: z.boolean(),
  source: z.literal('aruba'), numbering: z.literal('annual'), evidence: z.literal('local_xml'),
  issuer_sha256: openingDigest, manifest_sha256: openingDigest,
  counts: z.strictObject({ register: count, aruba: count, delivered: count, missed_delivery: count,
    received: count, xml_verified: count, blockers: z.literal(0) }),
  numbering_series: z.array(auditedSeries).min(1).max(100),
  report_sha256: openingDigest,
});
export type HandoverEvidence = z.output<typeof evidence>;
export const issuerDigest = (id: string, live: boolean, vat: string) => checksum(['IT', id, live, vat]);

export function validReport(data: HandoverEvidence, id: string, live: boolean, vat: string, today: string): boolean {
  const { report_sha256, ...rest } = data;
  if (data.company !== id || data.livemode !== live || data.issuer_sha256 !== issuerDigest(id, live, vat) ||
      checksum(rest) !== report_sha256) return false;
  const { register, aruba, delivered, missed_delivery, received, xml_verified } = data.counts;
  if (register !== aruba || register !== xml_verified || register !== delivered + missed_delivery + received) return false;
  const seen = new Set<string>();
  let total = 0;
  for (const book of data.numbering_series) {
    if (seen.has(book.code) || /^[12]\d{3}$/.test(book.code) ||
        (book.code === 'FV') !== (book.format === '{seq}') ||
        book.year !== Number(today.slice(0, 4)) || !book.last_date.startsWith(book.year + '-') || book.last_date > today) return false;
    seen.add(book.code);
    total += book.next_invoice_number - 1;
  }
  return total === delivered + missed_delivery;
}

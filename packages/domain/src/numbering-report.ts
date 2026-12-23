/** Restricted transfer between the offline Aruba reconciliation and the owner's session.
 * The checksum detects changes to the report. It is not proof of authenticity or an electronic signature.
 * No document IDs, customers, bank data, source paths or XML enter an opening proposal. */
import { z } from 'zod';
import { civilDateSchema } from './civil-date.js';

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

export function consistentReport(data: HandoverEvidence, today: string): boolean {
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

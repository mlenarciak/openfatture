import { addDays, formatCivilDate, isCivilDate, parseCivilDate } from '@openfatture/domain/civil-date';
import type { components } from '@/api/v1-schema';
import { LocalizedError } from '@/i18n';
import { canonical, checksum } from '@/lib/checksum';

export type Head = components['schemas']['Preservation'];
export type Row = components['schemas']['PreservationRecord'];
export type Item = components['schemas']['PreservationItem'];
export type Terms = components['schemas']['PreservationPolicyRequest'];
export type Proof = components['schemas']['PreservationObservationRequest'];
type Page = components['schemas']['PreservationRecordList'];

export const mismatch = () => new LocalizedError('preservation.changed');
export const validReference = (text: string) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(text);

/** Current AdE terms. A planning aid only, never a statement about a specific agreement or file. */
export function adeDates(joined: string) {
  if (!isCivilDate(joined) || joined < '0003-01-01' || joined === '9999-12-31') return null;
  const { year } = parseCivilDate(joined);
  return { automatic: addDays(joined, 1), earliest: formatCivilDate(year - 2, 1, 1), latest: addDays(joined, -1) };
}

export function agreementReview({ policy, policy_matches_profile }: Pick<Head, 'policy' | 'policy_matches_profile'>, day: string) {
  if (!policy) return 'missing';
  if (!policy_matches_profile) return 'changed';
  if (policy.coverage_through && policy.coverage_through < day) return 'ended';
  if (day < policy.coverage_from) return 'scheduled';
  return policy.direction === 'both' ? 'review' : 'partial';
}

export async function inspectRow(row: Row, head: Head) {
  const { record_sha256, ...entry } = row;
  if (entry.company !== head.company || entry.livemode !== head.livemode || entry.preservation_verified !== false ||
      entry.object !== 'preservation_record' || !Number.isSafeInteger(row.sequence) || row.sequence < 1 ||
      (entry.kind === 'policy' ? !entry.policy || entry.policy.sequence !== entry.sequence || !!entry.observation :
        entry.kind !== 'observation' || !entry.observation || !!entry.policy || entry.observation.policy_sequence >= entry.sequence) ||
      record_sha256 !== await checksum(entry)) throw mismatch();
}

export async function verifiedExport(head: Head, page: (cursor?: string) => Promise<Page>, latest: () => Promise<Head>) {
  const records: Row[] = [];
  let cursor: string | undefined;
  let digest = head.root_sha256;
  let policy: Row['policy'] = null;
  let bytes = 0;
  do {
    const result = await page(cursor);
    if (result.has_more !== !!result.next_cursor || (result.has_more && !result.data.length)) throw mismatch();
    if ((bytes += new TextEncoder().encode(JSON.stringify(result.data)).length) > 24 * 1024 * 1024) {
      throw new LocalizedError('preservation.large');
    }
    for (const row of result.data) {
      if (row.record_sha256 !== digest || row.sequence !== head.sequence - records.length) throw mismatch();
      if (!policy && row.policy) policy = row.policy;
      await inspectRow(row, head);
      digest = row.previous_sha256;
      records.push(row);
    }
    cursor = result.next_cursor ?? undefined;
  } while (cursor);
  if (records.length !== head.sequence || digest !== '0'.repeat(64) || canonical(policy) !== canonical(head.policy) ||
      canonical(await latest()) !== canonical(head)) throw mismatch();
  return new Blob([JSON.stringify({ head, records })], { type: 'application/json' });
}

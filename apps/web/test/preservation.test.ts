import { beforeAll, expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { adeDates, agreementReview, verifiedExport, type Head, type Row } from '../src/features/invoices/preservation-model';
import { useItalian } from './italian';

beforeAll(useItalian);
const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCF';
const scope = { company, livemode: false, preservation_verified: false as const };

it('estimates the day after enrolment and the calendar-year lower bound independently', () => {
  expect(adeDates('2026-12-31')).toEqual({ automatic: '2027-01-01', earliest: '2024-01-01', latest: '2026-12-30' });
  expect(adeDates('2027-01-01')).toEqual({ automatic: '2027-01-02', earliest: '2025-01-01', latest: '2026-12-31' });
  expect(adeDates('2024-03-01')?.latest).toBe('2024-02-29');
  expect(adeDates('2024-02-28')?.automatic).toBe('2024-02-29');
  for (const invalid of ['', '2026-02-29', '0001-01-01', '9999-12-31']) expect(adeDates(invalid)).toBeNull();
});

it('prioritises profile changes, treats both interval ends as inclusive and flags partial declarations', async () => {
  const head = { policy: { ...(await policy(1, '0'.repeat(64))).policy!, coverage_through: '2026-12-31' }, policy_matches_profile: true };
  expect(agreementReview({ ...head, policy: null }, '2026-12-01')).toBe('missing');
  expect(agreementReview({ ...head, policy_matches_profile: false }, '2027-01-01')).toBe('changed');
  expect(agreementReview(head, '2026-11-30')).toBe('scheduled');
  expect(agreementReview(head, '2026-12-01')).toBe('review');
  expect(agreementReview(head, '2026-12-31')).toBe('review');
  expect(agreementReview(head, '2027-01-01')).toBe('ended');
  expect(agreementReview({ ...head, policy: { ...head.policy, direction: 'issued' } }, '2026-12-01')).toBe('partial');
});
async function policy(sequence: number, previous_sha256: string): Promise<Row> {
  const body: Omit<Row, 'record_sha256'> = {
    ...scope, object: 'preservation_record', sequence, kind: 'policy', observation: null,
    previous_sha256, recorded_at: '2026-12-01T10:00:00.000Z', recorded_by: 'owner', policy: {
      sequence, provider: 'external', provider_reference: 'external-' + sequence, direction: 'both',
      agreement_sha256: '1'.repeat(64), issuer_sha256: '2'.repeat(64), responsibility_reviewed: true,
      coverage_from: '2026-12-01', coverage_through: null, backfill_from: '2026-01-01',
    },
  };
  return { ...body, record_sha256: await checksum(body) };
}
async function fixture() {
  const first = await policy(1, '0'.repeat(64));
  const second = await policy(2, first.record_sha256);
  const head: Head = { ...scope, object: 'preservation', sequence: 2, policy: second.policy, policy_matches_profile: true,
    root_sha256: second.record_sha256, policy_token: 'a'.repeat(64) };
  return { first, second, head };
}

it('downloads a paginated, newest-first journal with the reviewed policy and current root', async () => {
  const { first, second, head } = await fixture();
  const result = await verifiedExport(head, async cursor => cursor
    ? { object: 'list', has_more: false, next_cursor: null, data: [first] }
    : { object: 'list', has_more: true, next_cursor: 'more', data: [second] }, async () => head);
  expect(JSON.parse(await result.text())).toEqual({ head, records: [second, first] });
});

it('refuses gaps, copies, altered data, cross-company entries, a bad policy link and changes after the last page', async () => {
  const { first, second, head } = await fixture();
  const unknown = { key: 'preservation.changed' };
  const verify = (data: Row[], current = head, after = current) => verifiedExport(current,
    async () => ({ object: 'list', has_more: false, next_cursor: null, data }), async () => after);
  for (const data of [[second], [second, second], [first, second], [second, { ...first, recorded_by: 'edited' }],
    [second, { ...first, company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKXX' }], [second, { ...first, livemode: true }]]) {
    await expect(verify(data)).rejects.toMatchObject(unknown);
  }
  await expect(verify([second, first], { ...head, policy: first.policy })).rejects.toMatchObject(unknown);
  await expect(verify([second, first], head, { ...head, policy_token: '2'.repeat(64) })).rejects.toMatchObject(unknown);
});

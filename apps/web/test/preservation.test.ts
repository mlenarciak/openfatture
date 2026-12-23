import { beforeAll, expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { verifiedExport, type Head, type Row } from '../src/features/invoices/preservation-model';
import { useItalian } from './italian';

beforeAll(useItalian);
const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCF';
const scope = { company, livemode: false, preservation_verified: false as const };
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

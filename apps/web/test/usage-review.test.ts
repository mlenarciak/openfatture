import { expect, it, vi } from 'vitest';
import type { components } from '../src/api/v1-schema';
import { checksum } from '../src/lib/checksum';
import { reconcile } from '../src/features/developers/usage-review-model';

type Summary = components['schemas']['UsageSummary'];
type Page = components['schemas']['UsageList'];
const suffix = '01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const filter = { period: '2026-12', company: 'cmp_' + suffix, livemode: true, installation: 'ins_' + suffix };
const record = {
  ...filter, object: 'usage_record' as const, chargeable: false as const, key: 'key_' + suffix, units: 1 as const,
  resource: 'inv_' + suffix, kind: 'outbound_queued' as const, created: '2026-12-02T23:10:00.000Z',
};
const totals = { records: 1, units: 1, outbound_queued: 1, inbound_received: 0, direct: 0, via_installation: 1 };
const page: Page = { object: 'list', has_more: false, next_cursor: null, data: [record], page_units: 1 };
async function header(): Promise<Summary> {
  return { ...filter, object: 'usage_summary', observed_at: '2026-12-07T10:00:00Z', chargeable: false,
    totals, days: [{ ...totals, date: '2026-12-03' }], records_sha256: await checksum({ ...filter, records: page.data }) };
}

it('follows empty filtered pages, verifies Rome dates and compares the digest and daily activity', async () => {
  const fetch = vi.fn(async (cursor?: string) => cursor ? page :
    { ...page, data: [], page_units: 0, has_more: true, next_cursor: 'resume' });
  const progress = vi.fn();
  const result = await reconcile(filter, await header(), fetch, progress);
  expect(fetch.mock.calls).toEqual([[undefined], ['resume']]);
  expect(progress.mock.calls).toEqual([[0, 1], [1, 1]]);
  expect(result.records).toEqual([record]);
});

it('refuses other grants and months, missing pages, inconsistent totals and looping cursors', async () => {
  const summary = await header();
  for (const change of [{ installation: null }, { period: '2026-11' }, { company: 'another' }, { livemode: false },
    { days: [] }, { totals: { ...totals, direct: 1 } }, { records_sha256: 'a'.repeat(64) }]) {
    await expect(reconcile(filter, { ...summary, ...change }, async () => page, vi.fn())).rejects.toThrow();
  }
  for (const change of [{ data: [], page_units: 0 }, { page_units: 0 }, { has_more: true },
    { data: [record, record], page_units: 2 }, { has_more: true, data: [], page_units: 0, next_cursor: 'loop' },
    { data: [{ ...record, installation: null }] }, { data: [{ ...record, created: '2026-12-31T23:59:59Z' }] }]) {
    await expect(reconcile(filter, summary, async () => ({ ...page, ...change }), vi.fn())).rejects.toThrow();
  }
});

it('rejects repeated IDs even with an aligned digest and coincidentally correct counts', async () => {
  const twice = { ...totals, via_installation: 2, records: 2, outbound_queued: 2, units: 2 };
  const duplicate = { ...record, created: '2026-12-02T23:15:00Z' };
  const data = [record, duplicate];
  const summary = { ...await header(), totals: twice, days: [{ ...twice, date: '2026-12-03' }],
    records_sha256: await checksum({ ...filter, records: data }) };
  await expect(reconcile(filter, summary, async () => ({ ...page, page_units: 2, data }), vi.fn())).rejects.toThrow();
});

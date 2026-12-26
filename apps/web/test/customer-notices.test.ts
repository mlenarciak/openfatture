import { expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { inspectPage, inspectResult, type History, type Input, type RecordEntry, type Source } from '../src/features/invoices/customer-notices-model';

const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const invoice: Source = { id: 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCB', version: 6, livemode: true,
  sdi: { best_attempt: 2, available_at: '2026-12-03', sdi_id: '18200' } };
const origin = { company, livemode: true, invoice: invoice.id, attempt: 2, invoice_version: 6, attempt_version: 4,
  sdi_id: '18200', available_at: '2026-12-03' };
const actor = { type: 'user' as const, id: 'test-person' };
const created = '2026-12-04T15:00:00.000Z';
const entry = async (input: Input): Promise<RecordEntry> => {
  const row = { ...input, object: 'customer_notice' as const, ...origin, created, actor, version: input.version + 1 };
  return { ...row, record_sha256: await checksum(row) };
};
async function history(data: RecordEntry[], status: History['status'], more = false): Promise<History> {
  const header = { ...origin, status, version: data[0]?.version ?? 0, previous_sha256: data[0]?.record_sha256 ?? null };
  return { object: 'customer_notice_list', ...header, review_sha256: status === 'unavailable' ? null : await checksum(header),
    data, has_more: more, next_cursor: more ? 'older' : null };
}
async function fixture() {
  const empty = await history([], 'needed');
  const body: Input = { version: 0, previous_sha256: null, review_sha256: empty.review_sha256!, availability_explained: true,
    reason: null, evidence_sha256: 'a'.repeat(64), action: 'record', notified_on: '2026-12-04', method: 'phone' };
  const row = await entry(body);
  const page = await history([row], 'reported');
  const correction = await entry({ version: 1, previous_sha256: row.record_sha256, review_sha256: page.review_sha256!,
    action: 'withdraw', notified_on: null, reason: 'wrong_recipient', method: null, evidence_sha256: null, availability_explained: false });
  return { empty, body, row, page, correction };
}
it('pins the exact invoice version, attempt, outcome, tenant and mode, including an empty contact history', async () => {
  const { empty, page } = await fixture();
  for (const original of [empty, page]) {
    expect(await inspectPage(original, company, invoice)).toBeUndefined();
    for (const bad of [{ invoice: 'else' }, { company: 'other' }, { livemode: false }, { attempt: 1 }, { invoice_version: 5 },
      { sdi_id: '101' }, { available_at: '2026-12-01' }, { review_sha256: 'a'.repeat(64) }]) {
      await expect(inspectPage({ ...original, ...bad }, company, invoice)).rejects.toThrow();
    }
  }
  expect(await inspectPage(await history([page.data[0]!], 'unavailable'), company, invoice)).toBeUndefined();
  await expect(inspectPage(await history([], 'reported'), company, invoice)).rejects.toThrow();
});
it('matches the digest and version links across pages, including withdrawal', async () => {
  const { page, row, correction } = await fixture();
  const first = await history([correction], 'needed', true);
  const second = { ...first, data: [row], has_more: false, next_cursor: null };
  const cursor = await inspectPage(first, company, invoice);
  expect(cursor?.version).toBe(1);
  expect(await inspectPage(second, company, invoice, cursor)).toBeUndefined();
  for (const invalid of [first, page, { ...second, data: [] }, { ...second, data: [{ ...row, method: 'paper' as const }] }]) {
    await expect(inspectPage(invalid, company, invoice, cursor)).rejects.toThrow();
  }
  await expect(inspectPage(second, company, invoice)).rejects.toThrow();
  await expect(inspectPage(await history([correction, row], 'reported'), company, invoice)).rejects.toThrow();
});
it('requires a committed entry for the same actor, attempt and exact reviewed proof', async () => {
  const { row, empty, body } = await fixture();
  await inspectResult(row, invoice, actor.id, empty, body);
  await expect(inspectResult(row, invoice, 'other', empty, body)).rejects.toThrow();
  for (const change of [{ notified_on: '2026-12-01' }, { evidence_sha256: 'c'.repeat(64) }, { availability_explained: false }]) {
    const different = await entry({ ...body, ...change });
    await expect(inspectResult(different, invoice, actor.id, empty, body)).rejects.toThrow();
  }
});

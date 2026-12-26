import { expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { categoryLabel, identify, inspectEntry, inspectHistory, inspectReport, inspectResult, type Entry, type Result } from '../src/features/invoices/purchase-work-model';

const origin = { company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB', livemode: false, purchase: 'pur_01JF9B6Z3V8Q4W2N7R5T0YXKCC',
  received_invoice: 'rin_01JF9B6Z3V8Q4W2N7R5T0YXKCB', source_sha256: 'a'.repeat(64), review: 'prv_01JF9B6Z3V8Q4W2N7R5T0YXKCB', body_index: 1 };
const created = '2026-12-01T10:00:00.000Z';
const file: Result['data'][number] = {
  received_invoice: origin.received_invoice, received_at: created, file_name: 'example.xml', sha256: origin.source_sha256,
  sdi_id: '18200', metadata_present: true, incomplete: false, supplier: { name: 'Caffè', vat_country: 'IT', vat_number: '00000000000' },
  body_count: 1, documents: [{ body_index: 1, date: '2026-12-01', document_type: 'TD01', number: '1/F', document_total: '122.00',
    currency: 'EUR', state: 'approved', review: origin.review, review_version: 1, reason: null, purchase: origin.purchase,
    category: 'travel', classification_reopened: false, classification_version: 1 }],
};
const page: Result = {
  company: origin.company, livemode: false, object: 'purchase_inbox', data: [file], has_more: false, next_cursor: null,
  page: { pending: 0, held: 0, approved: 1, excluded: 0, unclassified: 0, reopened: 0, missing_metadata: 0,
    incomplete_files: 0, files_examined: 1 },
};
async function decision(fields: Partial<Omit<Entry, 'record_sha256'>> = {}, prior?: Entry): Promise<Entry> {
  const data: Omit<Entry, 'record_sha256'> = { ...origin, object: 'purchase_classification', actor: { type: 'user', id: 'alice' }, created,
    version: (prior?.version ?? 0) + 1, action: 'assign', reason: 'initial', category: 'travel', previous_sha256: prior?.record_sha256 ?? null, ...fields };
  return { ...data, record_sha256: await checksum(data) };
}

it('maps only exact identifiers and localizes the catch-all category', () => {
  expect(identify('  ')).toEqual({});
  expect(identify(' 18200')).toEqual({ sdi_id: file.sdi_id });
  expect(identify(origin.purchase)).toEqual({ purchase: origin.purchase });
  expect(identify(origin.received_invoice)).toEqual({ received_invoice: origin.received_invoice });
  expect(identify(origin.source_sha256.toUpperCase())).toEqual({ sha256: origin.source_sha256 });
  for (const bad of ['0', '01', '-1', '1234567890123', 'rin_123', 'IT01234567890', 'example.xml', 'a'.repeat(63)]) expect(identify(bad)).toBeUndefined();
  expect(categoryLabel('other')).toBe('purchaseWork.category.cost_other');
});

it('binds searches to the company, mode, exact filters and page boundary, including empty pages', () => {
  const query = { supplier: 'caffÈ', number: '1/f', from: '2026-12-01', through: '2026-12-01', category: 'travel' } as const;
  expect(inspectResult(page, origin.company, false, query)).toEqual(page);
  const sparse = { ...page, data: [], has_more: true, next_cursor: 'next' };
  expect(inspectResult(sparse, origin.company, false, query).has_more).toBe(true);
  expect(() => inspectResult(sparse, origin.company, false, query, 'next')).toThrow();
  for (const update of [{ company: 'elsewhere' }, { livemode: true }, { page: { ...page.page, reopened: 2 } }, { data: [file, file] }]) {
    expect(() => inspectResult({ ...page, ...update }, origin.company, false, query)).toThrow();
  }
  for (const bad of [{ missing_metadata: true }, { supplier: 'another' }, { from: '2026-12-02' }, { number: '1' }, { category: 'reopened' }] as const) {
    expect(() => inspectResult(page, origin.company, false, bad)).toThrow();
  }
  for (const diff of [{ review: null }, { date: '2026-02-31' }, { classification_version: -1 }, { purchase: null }, { document_total: 'abc' }]) {
    const data = [{ ...file, documents: [{ ...file.documents[0]!, ...diff }] }];
    expect(() => inspectResult({ ...page, data }, origin.company, false, {})).toThrow();
  }
});

it('checks every category digest, approval, transition and predecessor across pages', async () => {
  const first = await decision();
  const second = await decision({ action: 'reopen', category: null, reason: 'needs_review' }, first);
  const third = await decision({ category: 'services', reason: 'reviewed' }, second);
  const list = { object: 'list', has_more: true, next_cursor: 'old', data: [third, second] } as const;
  const older = { object: 'list' as const, has_more: false, next_cursor: null, data: [first] };
  await inspectHistory({ ...list, data: [third, second] }, origin);
  await inspectHistory(older, origin, second);
  await expect(inspectHistory(older, origin, third)).rejects.toThrow();
  await expect(inspectHistory({ ...older, data: [third, second] }, origin)).rejects.toThrow();
  for (const bad of [{ ...first, category: 'rent' as const }, await decision({ review: 'different' }), await decision({ livemode: true })]) {
    await expect(inspectEntry(bad, origin)).rejects.toThrow();
  }
  for (const bad of [await decision({ reason: 'reviewed' }, first), await decision({ reason: 'correction' }, first),
    await decision({ reason: 'correction', category: 'goods' }, second)]) {
    await expect(inspectHistory({ ...older, data: bad.version === 2 ? [bad, first] : [bad, second, first] }, origin)).rejects.toThrow();
  }
});

it('checks both directions of the frozen report exception even on old reports without categories', async () => {
  const first = await decision();
  const second = await decision({ action: 'reopen', reason: 'missing_evidence', category: null }, first);
  const issue = { code: 'supplier_classification', id: origin.purchase, status: second.reason, version: 2 };
  const doc = { ...origin, kind: 'purchase', id: origin.purchase, sha256: origin.source_sha256 };
  const report = (rows?: Entry[], exceptions: typeof issue[] = [], source = doc) => inspectReport({
    company: origin.company, livemode: false, classifications: rows, exceptions, documents: [source],
  } as unknown as Parameters<typeof inspectReport>[0]);
  await report();
  await report([first]);
  await report([first, second], [issue]);
  await expect(report([first, second])).rejects.toThrow();
  await expect(report([first], [issue])).rejects.toThrow();
  await expect(report(undefined, [issue])).rejects.toThrow();
  await expect(report([first, second], [issue, issue])).rejects.toThrow();
  await expect(report([first], [], { ...doc, review: 'other' })).rejects.toThrow();
});

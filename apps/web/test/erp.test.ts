import { expect, it } from 'vitest';
import { approvedTerms, inspectTrial, validReference, type Trial, type Review } from '../src/features/invoices/erp-model';
import { checksum } from '../src/lib/checksum';

const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const id = 'ers_01JF9B6Z3V8Q4W2N7R5T0YXKCC';
const buyer_vat_number = '73635221994';
const supplier_vat_number = '20150261996';
const number = '007/ERP';
const date = '2026-12-01';
const document_total = '1878.80';
const review_sha256 = 'a'.repeat(64), source_sha256 = 'b'.repeat(64);
const expected = { number, date, document_total, buyer_vat_number, review_sha256, source_sha256 };
const review = {
  object: 'invoice_submission_preview', company, livemode: false, test_marker: true, number_reserved: false, dispatch_allowed: false,
  valid: true, matches: true, transformation: 'none', numbering_authority: 'erp', filing_status: 'not_submitted', format: 'FPR12',
  series: 'ERP', corrects: null, documents: [{ document_type: 'TD01', currency: 'EUR', number, date, document_total }],
  next_number: number, findings: [], body_count: 1, buyer: { vat_number: buyer_vat_number }, supplier: { vat_number: supplier_vat_number },
  review_sha256, source_sha256,
} as unknown as Review;
async function trial(change: Partial<Trial> = {}): Promise<Trial> {
  const values = {
    object: 'invoice_submission_simulation' as const, id, first_attempt: id, attempt: 1, corrects: null, company, livemode: false as const,
    test_marker: true as const, dispatch_allowed: false as const, simulated: true as const, transformation: 'none' as const,
    series_id: 'ser_01JF9B6Z3V8Q4W2N7R5T0YXKCF', series: 'ERP', numbering_authority: 'erp' as const, year: 2026, sequence: 7,
    client_reference_id: 'doc-7', outcome: 'NS' as const, document_type: 'TD01' as const, currency: 'EUR' as const,
    actor: { type: 'user' as const, id: 'owner' }, created: '2026-12-01T10:00:00Z', profile_version: 1,
    ...expected, supplier_vat_number, schemas: ['xsd'], bytes: 42, simulated_file_sha256: source_sha256, ...change,
  };
  return { ...values, simulation_sha256: await checksum(values) };
}
it('requires a clean rehearsal preview with unchanged marker, writer and exact padded number', () => {
  expect(approvedTerms(review)).toEqual(expected);
  for (const change of [{ test_marker: false }, { livemode: true }, { matches: false }, { number_reserved: true },
    { numbering_authority: 'openfatture' }, { filing_status: 'unverified' }, { next_number: '7/ERP' }, { corrects: id },
    { source_sha256: 'wrong' }, { body_count: 2 }, { findings: ['already_submitted'] }, { buyer: { vat_number: null } }]) {
    expect(approvedTerms({ ...review, ...change } as Review)).toBeUndefined();
  }
  expect(validReference('A-1/B_2.b')).toBe(true);
  for (const value of ['-', 'a b', 'a@b', 'X'.repeat(97)]) expect(validReference(value)).toBe(false);
});
it('only the rejected attempt can keep its number after the register has advanced', async () => {
  const correction = { ...review, corrects: id, source_sha256: 'c'.repeat(64), next_number: '009/ERP' };
  const old = await trial();
  expect(approvedTerms(correction, old)).toMatchObject({ number, source_sha256: correction.source_sha256 });
  expect(approvedTerms({ ...correction, source_sha256 }, old)).toBeUndefined();
  for (const change of [{ outcome: 'MC' }, { outcome: 'RC' }, { number: '7/ERP' }, { buyer_vat_number: '12345678903' },
    { supplier_vat_number: '12345678903' }, { series: 'X' }, { date: '2026-12-02' }, { company: 'other' }]) {
    expect(approvedTerms(correction, { ...old, ...change } as Trial)).toBeUndefined();
  }
});
it('validates stored attempts before presenting or downloading them', async () => {
  const saved = await trial();
  await expect(inspectTrial(company, saved)).resolves.toEqual(saved);
  await expect(inspectTrial(company, { ...saved, client_reference_id: 'wrong' })).rejects.toThrow();
  for (const change of [{ company: 'wrong' }, { sequence: 8 }, { series: 'FV' }, { year: 2025 }, { corrects: id },
    { attempt: 2 }, { simulated_file_sha256: 'c'.repeat(64) }, { bytes: 0 }, { bytes: 4 * 1024 * 1024 + 1 }]) {
    await expect(inspectTrial(company, await trial(change))).rejects.toThrow();
  }
});

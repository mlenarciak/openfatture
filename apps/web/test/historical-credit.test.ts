import { beforeAll, expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { inspectBasis, proposed, positive, type Band, type Basis, type Review, type Sale } from '../src/features/invoices/historical-credit-model';
import { useItalian } from './italian';

beforeAll(useItalian);
const band: Band = { rate: '22.00', taxable: '100.00', tax: '22.00', total: '122.00' };
const unused: Band = { rate: '10.00', taxable: '20.00', tax: '2.00', total: '22.00' };

it('enters each net amount in the current locale and rounds once per VAT rate', () => {
  expect(positive('0', 'en')).toBeUndefined();
  expect(positive('-2,50', 'it')).toBeUndefined();
  expect(proposed([band], { '22.00': '100.01' }, 'Return', 'en')).toBeUndefined();
  expect(proposed([band, unused], { '10.00': '0,05', '22.00': '2,52' }, ' Reso ', 'it')).toEqual({
    lines: [{ unit_price: '2.52', description: 'Reso', vat: { rate: '22.00' } },
      { unit_price: '0.05', description: 'Reso', vat: { rate: '10.00' } }],
    net: '2.57', tax: '0.56', total: '3.13',
  });
  expect(proposed([{ ...band, tax: '21.99', total: '121.99' }], { '22.00': '100' }, 'Return', 'en')).toBeUndefined();
  expect(proposed([band, unused], { '22.00': '2.52', '10.00': '' }, 'Return', 'en')?.total).toBe('3.07');
});

const scope = { company: 'cmp_a', source: 'imp_a', livemode: false, profile_version: 7, original_sha256: '1'.repeat(64),
  history_entries: 2, history_sha256: '5'.repeat(64), external_evidence_verified: false as const };
const original = { source: scope.source, number: '1/01', date: '2026-02-13', sdi_id: '18200',
  original_sha256: scope.original_sha256, receipt_type: 'RC' as const, receipt_sha256: '2'.repeat(64), rows: [band] };
const sale = {
  company: scope.company, id: scope.source, livemode: false, sdi_id: original.sdi_id,
  files: [{ kind: 'original', sha256: scope.original_sha256 }, { kind: 'notice', sha256: original.receipt_sha256 }],
  documents: [{ document_type: 'TD01', number: original.number, date: original.date, document_total: band.total }],
} as Sale;

async function reviewed(): Promise<Basis> {
  const part = { ...band, taxable: '10.00', tax: '2.20', total: '12.20' };
  const shared = { ...scope, original, prior_credits: [{ ...original, source: 'imp_b', rows: [part] }],
    available_after_imports: [{ ...band, taxable: '90.00', tax: '19.80', total: '109.80' }] };
  const body: Omit<Review, 'record_sha256'> = { ...shared, object: 'historical_credit_review', action: 'approve', sequence: 1,
    evidence_sha256: 'a'.repeat(64), reconciliation_sha256: 'b'.repeat(64), reviewed_by: 'owner',
    reviewed_at: '2026-05-01T10:00:00.000Z', previous_sha256: '0'.repeat(64) };
  const latest = { ...body, record_sha256: await checksum(body) };
  const note = { id: 'inv_1', source: original.source, review_sha256: latest.record_sha256, status: 'finalized' as const,
    number: '1/NC', reserved: true, rows: [part], date: '2026-05-02', version: 1 };
  return { ...shared, object: 'historical_credit_basis', blocked_by: null, related_import: null, status: 'approved', latest,
    notes: [note, { ...note, id: 'inv_2', reserved: false, status: 'draft', number: null }], review_token: 'a'.repeat(64),
    available_for_new_notes: [{ ...band, taxable: '80.00', tax: '17.60', total: '97.60' }] };
}

it('deducts earlier credit notes and reservations, keeping drafts outside the balance', async () => {
  const value = await reviewed();
  await expect(inspectBasis(value, sale, 7)).resolves.toBeUndefined();
  for (const change of [
    { company: 'cmp_b' }, { notes: [] }, { available_for_new_notes: value.available_after_imports },
    { latest: { ...value.latest!, reviewed_by: 'other' } }, { history_entries: 3 },
    { notes: [{ ...value.notes![0]!, rows: [unused] }] },
    { notes: value.notes!.map(n => ({ ...n, reserved: true })) },
  ]) await expect(inspectBasis({ ...value, ...change }, sale, 7)).rejects.toThrow();
  await expect(inspectBasis(value, sale, 8)).rejects.toThrow();
});

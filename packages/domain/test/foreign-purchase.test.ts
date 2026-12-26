import { describe, expect, it } from 'vitest';
import {
  EU_VAT_PREFIXES, ForeignPurchaseError, reviewForeignPurchase, supportedSupplierCountries,
  type ForeignPurchaseCase,
} from '../src/index.js';

const original = { number: 'PO/445', date: '2026-11-30', received_on: '2026-12-03', sha256: '1'.repeat(64) };
const invoice = (kind: ForeignPurchaseCase = 'services', country = 'IE', tax_id = '1234567AA') => ({
  origin: 'foreign_supplier_invoice', kind, currency: 'EUR',
  supplier: { name: 'Example Ltd', tax_regime: 'RF18', tax_id, address: { country, street: 'Main Road', city: 'Dublin' } },
  original, operation_on: '2026-11-29',
  lines: [{ description: 'Software', amount: '49.00', vat_rate: '22.00' }],
});
const review = (input: unknown) => reviewForeignPurchase(input, '2026-12-04').assessment;
function rejects(input: unknown, code: ForeignPurchaseError['code'], field: string) {
  expect(() => review(input)).toThrow(expect.objectContaining({ code, field }));
}

describe('reviewing a foreign purchase independently of sales and commission self-billing', () => {
  it('uses the EU service receipt date and keeps VAT separate from the supplier and revenue', () => {
    const data = invoice();
    const before = structuredClone(data);
    expect(review(data)).toEqual({
      supplier_area: 'eu', result: 'review_document', document_type: 'TD17', document_date: '2026-12-03', date_basis: 'received_on',
      reporting_target: '2027-01-15', supplier_amount: '49.00', tax: '10.78',
      summaries: [{ vat_rate: '22.00', amount: '49.00', tax: '10.78', nature: null }],
      document_total: '59.78', revenue_effect: '0.00', outside_limit: null, limit_source: null, rules_version: 'it-2026.1',
    });
    expect(data).toEqual(before);
  });

  it.each([
    ['US', 'services', 'TD17', 'operation_on'], ['DE', 'intra_eu_goods', 'TD18', 'received_on'],
    ['FR', 'goods_in_italy', 'TD19', 'received_on'], ['CA', 'goods_in_italy', 'TD19', 'operation_on'],
    ['IE', 'services', 'TD17', 'received_on'],
  ] as const)('uses the explicit %s %s case for %s', (country, kind, document_type, date_basis) => {
    const date = date_basis === 'operation_on' ? '2026-11-29' : '2026-12-03';
    expect(review(invoice(kind, country))).toMatchObject({ document_type, date_basis, document_date: date,
      reporting_target: date_basis === 'operation_on' ? '2026-12-15' : '2027-01-15' });
  });

  it('does not equate buying goods from a European supplier with an intra-EU goods acquisition', () => {
    for (const country of supportedSupplierCountries) {
      const record = invoice('intra_eu_goods', country);
      if (Object.hasOwn(EU_VAT_PREFIXES, country)) expect(review(record).document_type).toBe('TD18');
      else rejects(record, 'not_intra_eu', 'kind');
      expect(review(invoice('goods_in_italy', country)).document_type).toBe('TD19');
    }
    for (const country of ['SM', 'VA', 'XI', 'ZZ', 'MC', 'EL']) {
      rejects(invoice('services', country), 'unsupported_supplier', 'supplier.address.country');
    }
    expect(() => review(invoice('services', 'IT'))).toThrow();
    for (const [country, vat] of [['IE', 'IE12345'], ['DE', 'DE1234'], ['IE', '234-432'], ['GR', 'EL0000'], ['GB', 'XI123']] as const) {
      rejects(invoice('services', country, vat), 'supplier_tax_id', 'supplier.tax_id');
    }
    expect(review(invoice('services', 'FR', 'FR123456789')).supplier_area).toBe('eu');
  });

  it('aggregates an entire VAT band before rounding, without mixing rates', () => {
    const line = (amount: string, vat_rate: string) => ({ amount, vat_rate, description: 'Example' });
    const data = invoice();
    expect(review({ ...data, lines: [line('0.02', '22.00'), line('0.05', '10.00'), line('0.02', '22.00')] })).toMatchObject({
      supplier_amount: '0.09', tax: '0.02', document_total: '0.11',
      summaries: [{ amount: '0.04', tax: '0.01', vat_rate: '22.00' }, { amount: '0.05', tax: '0.01', vat_rate: '10.00' }],
    });
    const maximum = Array.from({ length: 100 }, () => line('99999999.99', '22.00'));
    expect(review({ ...data, lines: maximum })).toMatchObject({ supplier_amount: '9999999999.00', document_total: '12199999998.78' });
    expect(() => review({ ...data, lines: [...maximum, maximum[0]] })).toThrow();
  });

  it.each(['services_outside_italy', 'goods_outside_italy'] as const)('only excludes a declared %s at or below the per-transaction limit', kind => {
    const data = invoice(kind);
    const line = (amount: string) => ({ ...data.lines[0]!, vat_rate: '0.00', amount });
    rejects(data, 'outside_rate', 'lines.0.vat_rate');
    for (const amount of ['300.00', '5000.00']) expect(review({ ...data, lines: [line(amount)] })).toMatchObject({
      result: 'outside_reporting', document_type: null, document_date: null, document_total: null, reporting_target: null,
      supplier_amount: amount, outside_limit: '5000.00', tax: '0.00', limit_source: expect.stringContaining('127~art1'),
    });
    expect(review({ ...data, lines: [line('4999.99'), line('0.02')] })).toMatchObject({
      result: 'review_document', document_type: kind === 'services_outside_italy' ? 'TD17' : 'TD19',
      document_total: '5000.01', summaries: [{ nature: 'N2.2', amount: '5000.01', vat_rate: '0.00', tax: '0.00' }],
    });
    expect(review({ ...invoice(), lines: [{ ...line('0.01'), vat_rate: '22.00' }] }).result).toBe('review_document');
  });

  it('selects the transaction rule independently of the document month at the 2027 changeover', () => {
    const record = { ...invoice('services_outside_italy'), original: { ...original, received_on: '2027-01-02' },
      lines: [{ description: 'Example', amount: '5000.00', vat_rate: '0.00' }] };
    const december = reviewForeignPurchase(record, '2027-01-07').assessment;
    expect(december.rules_version).toBe('it-2027.1');
    expect(december.limit_source).toContain('127~art1');
    const january = reviewForeignPurchase({ ...record, operation_on: '2027-01-01' }, '2027-01-07').assessment;
    expect(january.limit_source).toContain('10~art77');
    expect(january.result).toBe('outside_reporting');
    expect(() => reviewForeignPurchase({ ...record, operation_on: '2028-01-03' }, '2028-01-03'))
      .toThrow(expect.objectContaining({ code: 'date_not_covered' }));
  });

  it('keeps domestic commissions, imports, ambiguous territoriality, redrafts and unreviewed rates out', () => {
    const purchase = invoice();
    for (const change of [
      { origin: 'customer_commission' }, { origin: 'customs' }, { document_type: 'TD17' }, { currency: 'USD' },
      { kind: 'goods' }, { kind: 'goods_import' }, { receipt: 'RC' }, { number: 'AF-01' }, { sending: true },
      { original: { ...original, sha256: 'missing' } }, { original: { ...original, number: 'A'.repeat(21) } },
      { original: { ...original, date: '2026-02-29' } }, { original: { ...original, date: '2026-01-15', received_on: '' } },
      { supplier: { ...purchase.supplier, name: 'Hidden\u202edelivery' } }, { lines: [] },
    ]) expect(() => review({ ...purchase, ...change })).toThrow();
    for (const amount of [49, '0.00', '-49.00', '49', '049.00', '100000000.00', '1e5', '12.3', '4,99']) {
      expect(() => review({ ...purchase, lines: [{ ...purchase.lines[0], amount }] })).toThrow();
    }
    rejects({ ...purchase, original: { ...original, received_on: '2026-11-01' } }, 'receipt_before_original', 'original.received_on');
    rejects({ ...purchase, original: { ...original, received_on: '2026-12-05' } }, 'future_date', 'original.received_on');
    rejects({ ...purchase, operation_on: '2026-12-12' }, 'future_date', 'operation_on');
    for (const vat_rate of ['0.00', '7.00', '25.00']) {
      rejects({ ...purchase, lines: [{ ...purchase.lines[0], vat_rate }] }, 'italian_rate', 'lines.0.vat_rate');
    }
  });
});

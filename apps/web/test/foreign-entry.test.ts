import { expect, it } from 'vitest';
import { blank, blankLine, classify, validate, type Fields } from '../src/features/invoices/foreign-entry';
import { assessmentFor } from '../src/features/invoices/foreign-model';
import { typed } from '../src/features/invoices/money';

const today = '2026-12-07';
function fields(): Fields {
  return { ...blank(), name: 'Fornitore', country: 'IE', city: 'Dublin', street: 'Example Road',
    number: 'S-487', date: '2026-11-30', received_on: '2026-12-03', operation_on: '2026-11-29',
    kind: 'services', tax_id: '1234567aa', tax_regime: 'RF18', sha256: 'a'.repeat(64),
    lines: [{ amount: typed('49,00', 'it', 'price'), description: 'Software', vat_rate: '22.00' }] };
}

it('starts with no assumption about the transaction, supplier, files or tax rate', () => {
  const { errors, purchase } = validate(blank(), today);
  expect(purchase).toBeUndefined();
  expect(errors).toMatchObject({ kind: 'format', 'supplier.address.country': 'format', 'supplier.tax_regime': 'format',
    'original.sha256': 'original', 'lines.0.amount': 'price', 'lines.0.vat_rate': 'format' });
  expect(validate({ ...fields(), tax_id: 'IE1234567AA' }, today).errors['supplier.tax_id']).toBe('supplier_tax_id');
  expect(validate({ ...fields(), received_on: '2026-11-25' }, today).errors['original.received_on']).toBe('receipt_before_original');
  expect(validate({ ...fields(), country: 'US', kind: 'intra_eu_goods' }, today).errors.kind).toBe('not_intra_eu');
});

it('preserves exact amounts, requires each taxable rate and maps issues to the correct row', () => {
  const form = fields();
  form.lines.push(blankLine());
  expect(validate(form, today).errors['lines.1.amount']).toBe('price');
  form.lines[1] = { description: 'Service', amount: typed('100.00', 'en', 'price'), vat_rate: '10.00' };
  const reviewed = validate(form, today);
  expect(reviewed.errors).toEqual({});
  expect(reviewed.purchase?.supplier).toMatchObject({ tax_id: '1234567AA' });
  expect(reviewed.purchase?.supplier.address).not.toHaveProperty('postal_code');
  expect(assessmentFor(reviewed.purchase, today).assessment).toMatchObject({
    document_type: 'TD17', date_basis: 'received_on', supplier_amount: '149.00', tax: '20.78', revenue_effect: '0.00',
  });
  form.lines[1].amount = typed('100.1234', 'en', 'price');
  expect(validate(form, today).errors['lines.1.amount']).toBe('price');
  form.lines[1].amount = typed('100.00', 'en', 'price');
  form.lines[1].vat_rate = '13.00';
  expect(validate(form, today).errors['lines.1.vat_rate']).toBe('italian_rate');
});

it('clears prior rates when switching across the territorial treatment and checks the whole purchase', () => {
  const form = classify(fields(), 'services_outside_italy');
  expect(form.lines[0]!.vat_rate).toBe('');
  form.lines[0]!.amount = typed('5.000,00', 'it', 'price');
  const excluded = validate(form, today);
  expect(excluded.purchase?.lines[0]!.vat_rate).toBe('0.00');
  expect(assessmentFor(excluded.purchase, today).assessment.result).toBe('outside_reporting');
  form.lines.push({ description: 'Service', amount: typed('0,01', 'it', 'price'), vat_rate: '' });
  expect(assessmentFor(validate(form, today).purchase, today).assessment.result).toBe('review_document');
  expect(validate(classify(form, 'services'), today).errors['lines.0.vat_rate']).toBe('format');
});

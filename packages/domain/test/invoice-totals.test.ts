import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DecimalError, invoiceTotals, lineTotal, revenueEffect, summarizeVat, totalsAreConsistent } from '../src/index.js';

describe('PrezzoTotale (Elenco controlli 2.1, 00423)', () => {
  it('reproduces the three worked examples of the Elenco controlli', () => {
    // Case 1: amounts are summed.
    expect(lineTotal({ quantity: '100.00', unit_price: '500.00', discounts: [{ amount: '10.05' }, { amount: '5.25' }, { amount: '4.70' }] })).toBe('48000.00');
    // Case 2: percentages cascade on the running price (exact 42092.05875, rounded once).
    expect(lineTotal({ quantity: '100.00', unit_price: '500.00', discounts: [{ percent: '8.50' }, { percent: '5.15' }, { percent: '3.00' }] })).toBe('42092.06');
    // Case 3: mixed blocks, in order; a block with both counts its amount only.
    expect(lineTotal({ quantity: '100.00', unit_price: '500.00', discounts: [{ percent: '8.50' }, { percent: '5.15', amount: '23.56' }, { amount: '15.00' }, { percent: '2.00' }] })).toBe('41056.12');
  });

  it('defaults the quantity to 1 and keeps 8-decimal prices exact until the line total', () => {
    expect(lineTotal({ unit_price: '1500.00' })).toBe('1500.00');
    expect(lineTotal({ quantity: '3', unit_price: '0.33333333' })).toBe('1.00');
    expect(lineTotal({ quantity: '0.5', unit_price: '0.01' })).toBe('0.01');
  });

  it('rounds a negative line half away from zero (API-05)', () => {
    expect(lineTotal({ quantity: '0.5', unit_price: '-0.01' })).toBe('-0.01');
    expect(lineTotal({ unit_price: '-500.00' })).toBe('-500.00');
    fc.assert(fc.property(fc.integer({ min: 1, max: 10 ** 9 }), fc.integer({ min: 1, max: 10 ** 6 }), (priceUnits, quantityUnits) => {
      const price = (priceUnits / 10 ** 4).toFixed(4);
      const quantity = (quantityUnits / 10 ** 3).toFixed(3);
      const positive = lineTotal({ quantity, unit_price: price });
      const negative = lineTotal({ quantity, unit_price: `-${price}` });
      expect(negative).toBe(positive === '0.00' ? '0.00' : `-${positive}`);
    }), { numRuns: 300 });
  });

  it('throws DecimalError when the total exceeds 11 integer digits', () => {
    expect(() => lineTotal({ quantity: '1000', unit_price: '99999999999.00' })).toThrow(DecimalError);
  });
});

describe('riepilogo and document totals (§3.6)', () => {
  it('groups by rate, Natura, esigibilità and legal reference in order of appearance, with Imposta rounded half-up', () => {
    const summary = summarizeVat([
      { rate: '22.00', esigibilita: 'I', amount: '100.01' },
      { rate: '0.00', nature: 'N4', amount: '50.00', legal_reference: 'Esente art. 10 DPR 633/1972' },
      { rate: '22.00', esigibilita: 'I', amount: '0.01' },
      { rate: '22.00', esigibilita: 'D', amount: '10.00' },
      { rate: '0.00', nature: 'N4', amount: '25.00' },
      { rate: '0.00', nature: 'N4', amount: '7.50', legal_reference: 'Esente art. 10 c.1 n. 18 DPR 633/1972' },
      { rate: '0.00', nature: 'N4', amount: '2.50', legal_reference: 'Esente art. 10 DPR 633/1972' },
    ]);
    // C3-6: each norm keeps its own block (one RiferimentoNormativo per DatiRiepilogo), and an item with no norm is never filed under another's.
    expect(summary).toEqual([
      { rate: '22.00', esigibilita: 'I', taxable_amount: '100.02', vat_amount: '22.00' },
      { rate: '0.00', nature: 'N4', taxable_amount: '52.50', vat_amount: '0.00', legal_reference: 'Esente art. 10 DPR 633/1972' },
      { rate: '22.00', esigibilita: 'D', taxable_amount: '10.00', vat_amount: '2.20' },
      { rate: '0.00', nature: 'N4', taxable_amount: '25.00', vat_amount: '0.00' },
      { rate: '0.00', nature: 'N4', taxable_amount: '7.50', vat_amount: '0.00', legal_reference: 'Esente art. 10 c.1 n. 18 DPR 633/1972' },
    ]);
    // 1500.2448 → 1500.24 and 1500.2458 → 1500.25 (Elenco controlli examples, 00421).
    expect(summarizeVat([{ rate: '10.00', amount: '15002.45' }])[0]!.vat_amount).toBe('1500.25');
  });

  it('never adds the stamp duty twice and never subtracts withholding from the document total', () => {
    const lines = [{ amount: '1000.00', derived: false }, { amount: '2.00', derived: true, derived_by: 'stamp_duty' as const }];
    const vat_summary = summarizeVat([{ rate: '22.00', amount: '1000.00' }, { rate: '0.00', nature: 'N1', amount: '2.00' }]);
    const totals = invoiceTotals({ type: 'invoice', lines, social_security: [], vat_summary, withholding: [{ amount: '200.00' }] });
    expect(totals).toEqual({ lines: '1000.00', social_security: '0.00', stamp_duty_recharge: '2.00', taxable: '1002.00', vat: '220.00', document_total: '1222.00', withholding: '200.00', amount_payable: '1022.00', revenue_effect: '1222.00' });
    expect(totalsAreConsistent(totals)).toBe(true);
  });

  it('signs the revenue effect by type (API-03)', () => {
    expect(revenueEffect('invoice', '100.00')).toBe('100.00');
    expect(revenueEffect('debit_note', '100.00')).toBe('100.00');
    expect(revenueEffect('credit_note', '100.00')).toBe('-100.00');
    expect(revenueEffect('self_invoice', '100.00')).toBe('0.00');
  });
});

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  amountSchema, applyPercentage, canonicalizeDecimal, DECIMAL_PATTERNS, DECIMAL_SCALE, decimalToUnits, DecimalError, formatDecimal, formatEuro,
  multiplyUnits, parseDecimal, parseLocalizedDecimal, percentageSchema, quantitySchema, rescale, roundToAmount, sumAmounts, unitPriceSchema,
  unitsToDecimal, type DecimalKind,
} from '../src/index.js';

const KINDS: DecimalKind[] = ['amount', 'unit_price', 'quantity', 'percentage'];
const decimalOf = (kind: DecimalKind) => fc.stringMatching(DECIMAL_PATTERNS[kind]).filter(value => kind !== 'percentage' || Number(value) <= 100);

describe('strict wire parser (plan §2.2)', () => {
  it('rejects JSON numbers and every other non-string with invalid_decimal', () => {
    for (const kind of KINDS) {
      for (const input of [1500, 1500.5, 0, -0.01, Number.NaN, null, undefined, true, {}, ['1.00'], 10n]) {
        expect(parseDecimal(input, kind)).toEqual({ ok: false, error: { code: 'invalid_decimal', kind, reason: 'not_a_string' } });
      }
    }
    const body = JSON.parse('{"unit_price": 1500.00, "amount": 12}') as Record<string, unknown>;
    expect(unitPriceSchema.safeParse(body.unit_price).success).toBe(false);
    const result = amountSchema.safeParse(body.amount);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('invalid_decimal');
    fc.assert(fc.property(fc.oneof(fc.double(), fc.integer()), value => KINDS.every(kind => !parseDecimal(value, kind).ok)));
  });

  it('accepts exactly the four patterns', () => {
    expect(parseDecimal('1500.00', 'amount')).toEqual({ ok: true, value: '1500.00' });
    for (const bad of ['1500', '1500.0', '1500.000', '1,500.00', '1e3', ' 1.00', '+1.00', '123456789012.00', '']) expect(parseDecimal(bad, 'amount').ok).toBe(false);
    for (const bad of ['1.123456789', '1.', '.5', '1_000', '0x10']) expect(parseDecimal(bad, 'unit_price').ok).toBe(false);
    expect(parseDecimal('-1', 'quantity').ok).toBe(false);
    expect(parseDecimal('999999999999.12345678', 'quantity')).toEqual({ ok: true, value: '999999999999.12345678' });
    expect(parseDecimal('22', 'percentage').ok).toBe(false);
    expect(parseDecimal('100.00', 'percentage')).toEqual({ ok: true, value: '100.00' });
    expect(parseDecimal('100.01', 'percentage')).toEqual({ ok: false, error: { code: 'invalid_decimal', kind: 'percentage', reason: 'out_of_range' } });
  });

  it('canonicalises "1500", "1500.0" and "1500.00" identically for unit prices', () => {
    const forms = ['1500', '1500.0', '1500.00', '01500.000', '1500.00000000'];
    expect(new Set(forms.map(value => canonicalizeDecimal(value, 'unit_price')))).toEqual(new Set(['1500.00']));
    expect(canonicalizeDecimal('-0', 'unit_price')).toBe('0.00');
    expect(canonicalizeDecimal('-0.00', 'amount')).toBe('0.00');
    expect(canonicalizeDecimal('1.12345670', 'unit_price')).toBe('1.1234567');
    expect(canonicalizeDecimal('-12.5', 'unit_price')).toBe('-12.50');
    expect(canonicalizeDecimal('3', 'quantity')).toBe('3.00');
    expect(() => canonicalizeDecimal(15, 'amount')).toThrow(DecimalError);
  });

  it('Zod schemas canonicalise without changing the string type', () => {
    expect(unitPriceSchema.parse('0012')).toBe('12.00');
    expect(quantitySchema.parse('1.50000')).toBe('1.50');
    expect(percentageSchema.safeParse('100.01').success).toBe(false);
    expect(amountSchema.safeParse('-0.00').data).toBe('0.00');
  });
});

describe('BigInt arithmetic and rounding (plan §3.6)', () => {
  it('rounds a negative -0.005 to -0.01 (half away from zero) and a positive 0.005 to 0.01', () => {
    expect(roundToAmount('-0.005')).toBe('-0.01');
    expect(roundToAmount('0.005')).toBe('0.01');
    expect(roundToAmount('-0.00499999')).toBe('0.00');
    expect(roundToAmount('2.675')).toBe('2.68'); // binary floating point gives 2.67
    expect(rescale(-5n, 3, 2)).toBe(-1n);
    expect(rescale(-4n, 3, 2)).toBe(0n);
    expect(rescale(15n, 1, 0)).toBe(2n);
    expect(rescale(-15n, 1, 0)).toBe(-2n);
  });

  it('uses 1e8 units for prices and quantities and 1e2 for amounts and percentages', () => {
    expect(DECIMAL_SCALE).toEqual({ amount: 2, unit_price: 8, quantity: 8, percentage: 2 });
    expect(decimalToUnits('1.5', 'unit_price')).toBe(150_000_000n);
    expect(decimalToUnits('-1500.25', 'amount')).toBe(-150_025n);
    expect(unitsToDecimal(1n, 'unit_price')).toBe('0.00000001');
    expect(unitsToDecimal(-150_025n, 'amount')).toBe('-1500.25');
    expect(() => unitsToDecimal(-1n, 'quantity')).toThrow(DecimalError);
    expect(() => unitsToDecimal(10_001n, 'percentage')).toThrow(DecimalError);
  });

  it('multiplies, applies percentages and sums exactly', () => {
    const line = (price: string, quantity: string) => unitsToDecimal(multiplyUnits(decimalToUnits(price, 'unit_price'), 8, decimalToUnits(quantity, 'quantity'), 8, 2), 'amount');
    expect(line('0.33333333', '3')).toBe('1.00');
    expect(line('1.005', '1')).toBe('1.01');
    expect(line('-10.005', '1')).toBe('-10.01');
    expect(line('99999999999.99', '1')).toBe('99999999999.99');
    expect(applyPercentage('100.00', '22.00')).toBe('22.00');
    expect(applyPercentage('0.25', '22.00')).toBe('0.06');
    expect(applyPercentage('-0.25', '22.00')).toBe('-0.06');
    expect(sumAmounts(['0.10', '0.20'])).toBe('0.30');
    expect(() => sumAmounts(['99999999999.99', '0.01'])).toThrow(DecimalError);
  });

  it('property: canonicalisation is idempotent and the canonical form matches the pattern', () => {
    for (const kind of KINDS) {
      fc.assert(fc.property(decimalOf(kind), value => {
        const once = canonicalizeDecimal(value, kind);
        expect(canonicalizeDecimal(once, kind)).toBe(once);
        expect(DECIMAL_PATTERNS[kind].test(once)).toBe(true);
      }));
    }
  });

  it('property: string → units → string round-trips to the canonical form, and units round-trip exactly', () => {
    for (const kind of KINDS) {
      fc.assert(fc.property(decimalOf(kind), value => {
        expect(unitsToDecimal(decimalToUnits(value, kind), kind)).toBe(canonicalizeDecimal(value, kind));
      }));
    }
    const limits: Record<DecimalKind, [bigint, bigint]> = {
      amount: [-(10n ** 13n) + 1n, 10n ** 13n - 1n], unit_price: [-(10n ** 19n) + 1n, 10n ** 19n - 1n], quantity: [0n, 10n ** 20n - 1n], percentage: [0n, 10_000n],
    };
    for (const kind of KINDS) {
      const [min, max] = limits[kind];
      fc.assert(fc.property(fc.bigInt({ min, max }), units => { expect(decimalToUnits(unitsToDecimal(units, kind), kind)).toBe(units); }));
    }
  });

  it('property: rounding is symmetric around zero and never off by more than half a unit', () => {
    fc.assert(fc.property(fc.bigInt({ min: -(10n ** 19n), max: 10n ** 19n }), units => {
      const rounded = rescale(units, 8, 2);
      expect(rescale(-units, 8, 2)).toBe(-rounded);
      const error = rounded * 1_000_000n - units;
      expect(error <= 500_000n && error >= -500_000n).toBe(true);
    }));
  });
});

describe('localised formatting and the UI parser', () => {
  it('formats 1500.00 as 1.500,00 (it) and 1,500.00 (en) without floating point', () => {
    expect(formatDecimal('1500.00', 'it')).toBe('1.500,00');
    expect(formatDecimal('1500.00', 'en')).toBe('1,500.00');
    expect(formatDecimal('-1234567.5', 'it')).toBe('-1.234.567,5');
    expect(formatDecimal('99999999999.12345678', 'it')).toBe('99.999.999.999,12345678');
    expect(formatDecimal('12', 'it', { minimumFractionDigits: 2 })).toBe('12,00');
    expect(formatEuro('1500', 'it')).toBe('1.500,00 €');
    expect(formatEuro('-2.5', 'en')).toBe('-€2.50');
  });

  it('parses what people type, never rounding', () => {
    const it_ = (input: string, kind: DecimalKind = 'amount') => parseLocalizedDecimal(input, kind, 'it');
    expect(it_('1.500,00')).toEqual({ ok: true, value: '1500.00' });
    expect(it_('1500,5')).toEqual({ ok: true, value: '1500.50' });
    expect(it_('1.500')).toEqual({ ok: true, value: '1500.00' });
    expect(it_('1500.25')).toEqual({ ok: true, value: '1500.25' });
    expect(it_('€ 1.500,00')).toEqual({ ok: true, value: '1500.00' });
    expect(it_('1 500,00 EUR')).toEqual({ ok: true, value: '1500.00' });
    expect(it_('−5,00', 'unit_price')).toEqual({ ok: true, value: '-5.00' });
    expect(it_('0,12345678', 'unit_price')).toEqual({ ok: true, value: '0.12345678' });
    expect(parseLocalizedDecimal('1,500.25', 'amount', 'en')).toEqual({ ok: true, value: '1500.25' });
    for (const bad of ['1.50.0', '12.34,5', '1,2,3', '', 'abc', ',5', '1.2.3,4']) expect(it_(bad).ok).toBe(false);
    expect(it_('1,234')).toEqual({ ok: false, error: { code: 'invalid_decimal', kind: 'amount', reason: 'too_many_decimals' } });
    expect(it_('-1', 'quantity')).toEqual({ ok: false, error: { code: 'invalid_decimal', kind: 'quantity', reason: 'out_of_range' } });
    expect(it_('100,01', 'percentage').ok).toBe(false);
    expect(parseLocalizedDecimal(12, 'amount')).toEqual({ ok: false, error: { code: 'invalid_decimal', kind: 'amount', reason: 'not_a_string' } });
  });

  it('property: format → parse round-trips in both locales', () => {
    for (const kind of KINDS) {
      for (const locale of ['it', 'en'] as const) {
        fc.assert(fc.property(decimalOf(kind), value => {
          const canonical = canonicalizeDecimal(value, kind);
          expect(parseLocalizedDecimal(formatDecimal(canonical, locale), kind, locale)).toEqual({ ok: true, value: canonical });
        }));
      }
    }
  });
});

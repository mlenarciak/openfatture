import fc from 'fast-check';
import { derive, rulePackFor, type DeriveContext } from '@openfatture/domain';
import { describe, expect, it } from 'vitest';
import { hasTestModeMarker, renderInvoice, validateInvoiceXml } from '../src/index.js';
import { business, forfettario, privatePerson, srl, TODAY } from './fixtures/cases.js';

const cents = (min: number, max: number) => fc.integer({ min, max }).map(value => `${value < 0 ? '-' : ''}${Math.floor(Math.abs(value) / 100)}.${String(Math.abs(value) % 100).padStart(2, '0')}`);
const unitPrice = fc.oneof(cents(1, 500_000), cents(-200_000, -1), fc.integer({ min: 1, max: 9_999_999 }).map(value => `${Math.floor(value / 1000)}.${String(value % 1000).padStart(3, '0')}`));
const quantity = fc.option(fc.oneof(fc.integer({ min: 1, max: 40 }).map(String), fc.integer({ min: 1, max: 4000 }).map(value => `${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`)), { nil: undefined });
const discount = fc.oneof(fc.integer({ min: 1, max: 5000 }).map(value => ({ percent: `${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}` })), cents(1, 1000).map(amount => ({ amount })));
const rf01Vat = fc.oneof(
  fc.constantFrom('22.00', '10.00', '5.00', '4.00').map(rate => ({ rate })),
  fc.constant({ rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 DPR 633/1972' }),
  // C3-6: a second norm of the same Natura gets a summary of its own (00421 per block, 00422 per rate); a norm on a
  // taxable rate stays in the rate's one summary.
  fc.constant({ rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 c.1 n. 20 DPR 633/1972' }),
  fc.constant({ rate: '10.00', legal_reference: 'Aliquota ridotta Tab. A parte III DPR 633/1972' }),
);
const line = (vat: fc.Arbitrary<Record<string, string> | undefined>) => fc.record({ unit_price: unitPrice, quantity, discounts: fc.option(fc.array(discount, { maxLength: 3 }), { nil: undefined }), vat }).map(value => ({
  description: 'Prestazione sandbox – voce “generata”', ...Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)),
}));

/** The customer and the mode vary too: a business (recipient code) or a private person (codice fiscale only, 0000000); test or live. */
const customer = fc.constantFrom('business', 'private').map(kind => (kind === 'business' ? business() : privatePerson()));
const mode = fc.constantFrom('test' as const, 'live' as const);

describe('render → XSD-valid under 1.2.3 and 1.2.4, and L1-clean, for random valid models (fast-check)', () => {
  const run = async (profile: DeriveContext['profile'], lines: unknown[], party: ReturnType<typeof business>, renderMode: 'test' | 'live') => {
    const result = derive({ customer: 'cus_01SANDBOX', date: TODAY, lines }, { profile, customer: party, rules: rulePackFor(TODAY), today: TODAY });
    // A model derive() refuses (for example a non-positive total) is not a valid model.
    if (!result.invoice || result.errors.length > 0) return false;
    const rendered = renderInvoice({ invoice: result.invoice, issuer: profile, number: 'P-1', mode: renderMode });
    expect(rendered.ok ? [] : rendered.errors).toEqual([]);
    if (!rendered.ok) return true;
    expect(hasTestModeMarker(rendered.tree)).toBe(renderMode === 'test');
    const report = await validateInvoiceXml(rendered.xml, { schemas: ['fatturapa-1.2.3', 'fatturapa-1.2.4'], reception_date: TODAY, pointers: rendered.pointers });
    expect(report.issues).toEqual([]);
    return true;
  };

  it('forfettario (RF19): random lines, negative ones included, any customer and mode', async () => {
    let rendered = 0;
    await fc.assert(fc.asyncProperty(fc.array(line(fc.constant(undefined)), { minLength: 1, maxLength: 6 }), customer, mode, async (lines, party, renderMode) => { if (await run(forfettario(), lines, party, renderMode)) rendered++; }), { numRuns: 60, seed: 1301 });
    expect(rendered).toBeGreaterThan(30);
  });

  it('SRL (RF01): random lines, rates and exempt lines, negative ones included, any customer and mode', async () => {
    let rendered = 0;
    await fc.assert(fc.asyncProperty(fc.array(line(fc.option(rf01Vat, { nil: undefined })), { minLength: 1, maxLength: 6 }), customer, mode, async (lines, party, renderMode) => { if (await run(srl(), lines, party, renderMode)) rendered++; }), { numRuns: 60, seed: 1302 });
    expect(rendered).toBeGreaterThan(30);
  });
});

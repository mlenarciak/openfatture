/**
 * Two fixes from the PR-20 review (C3-6, C5-6). All parties are synthetic.
 *
 * - C3-6: lines of one rate and Natura that cite different legal references get a DatiRiepilogo each, so
 *   every RiferimentoNormativo reaches the XML (Allegato A: one norm per block, required for the Natura
 *   operations; Elenco controlli 00419/00422 count and sum several blocks of a rate).
 * - C5-6: a forfettario line that sets N2.2 (or N2.1) itself for an EU business raises U-05 too.
 */
import { describe, expect, it } from 'vitest';
import { derive, invoiceToInput, rulePackFor, sumAmounts, totalsAreConsistent, type DeriveResult } from '../src/index.js';
import { business, context, fee, foreignBusiness, forfettarioProfessional, forfettarioTrader, invoice, rf01Professional, srl } from './fixtures/invoice.js';

const N20 = 'Esente art. 10 c.1 n. 20 DPR 633/1972';
const N18 = 'Esente art. 10 c.1 n. 18 DPR 633/1972';
const exempt = (unit_price: string, legal_reference?: string) => fee(unit_price, { description: 'Corso di formazione', vat: { rate: '0.00', nature: 'N4', ...(legal_reference ? { legal_reference } : {}) } });
const summary = (result: DeriveResult) => result.invoice!.vat_summary.map(group => [group.rate, group.nature, group.taxable_amount, group.legal_reference]);
const u05 = (result: DeriveResult) => result.warnings.filter(issue => issue.uncertainty === 'U-05');

describe('C3-6: one summary per legal reference within a rate and Natura', () => {
  it('keeps both norms of two exempt lines, and merges lines that cite the same one', () => {
    const result = derive(invoice([fee('1000.00'), exempt('100.00', N20), exempt('50.00', N18), exempt('25.00', N20)]), context(srl()));
    expect(result.errors).toEqual([]);
    expect(summary(result)).toEqual([
      ['22.00', undefined, '1000.00', undefined],
      ['0.00', 'N4', '125.00', N20],
      ['0.00', 'N4', '50.00', N18],
    ]);
    expect(totalsAreConsistent(result.invoice!.totals)).toBe(true);
    expect(result.invoice!.totals.document_total).toBe('1395.00');
    expect(result.warnings.map(issue => issue.code)).not.toContain('vat.nature_reference_missing');
    // The canonical input and the representation derive the same summaries again.
    for (const again of [invoiceToInput(result.invoice!), result.invoice!]) expect(derive(again, context(srl())).invoice).toEqual(result.invoice);
  });

  it('never files a line without a norm under another line\'s norm, and points the missing-reference advice at that line', () => {
    const result = derive(invoice([exempt('100.00', N20), exempt('40.00')]), context(srl()));
    expect(summary(result)).toEqual([['0.00', 'N4', '100.00', N20], ['0.00', 'N4', '40.00', undefined]]);
    expect(result.warnings.filter(issue => issue.code === 'vat.nature_reference_missing')).toEqual([
      expect.objectContaining({ pointer: '/lines/1/vat/legal_reference', target: 'input', params: { nature: 'N4' } }),
    ]);
  });

  it('puts a cassa block in the summary of the first fee it is charged on, so 00422 still holds per rate', () => {
    // A professional with a 4% cassa: one N4 cassa block on both exempt fees, in the first fee's summary.
    const result = derive(invoice([exempt('1000.00', N18), exempt('500.00', N20)]), context(rf01Professional(), { customer: business() }));
    expect(result.errors).toEqual([]);
    const doc = result.invoice!;
    expect(doc.social_security.map(entry => [entry.vat, entry.base, entry.amount])).toEqual([[{ rate: '0.00', nature: 'N4' }, '1500.00', '60.00']]);
    expect(summary(result)).toEqual([['0.00', 'N4', '1060.00', N18], ['0.00', 'N4', '500.00', N20]]);
    // 00422: Σ ImponibileImporto of the 0.00 blocks = Σ PrezzoTotale + Σ ImportoContributoCassa of the 0.00 rate.
    expect(sumAmounts(doc.vat_summary.map(group => group.taxable_amount))).toBe(sumAmounts([...doc.lines.map(line => line.amount), ...doc.social_security.map(entry => entry.amount)]));
    expect(totalsAreConsistent(doc.totals)).toBe(true);
  });

  it('keeps a forfettario\'s own N1 norm apart from the default art. 15 of the stamp-duty recharge', () => {
    const own = 'Escluse art. 15 c.1 n. 1 DPR 633/1972';
    const result = derive(invoice([fee('1500.00'), fee('100.00', { description: 'Interessi di mora', vat: { rate: '0.00', nature: 'N1', legal_reference: own } })]), context(forfettarioProfessional(), { settings: { 'U-02': { value: 'N1' } } }));
    expect(result.errors).toEqual([]);
    expect(summary(result)).toEqual([
      ['0.00', 'N2.2', '1564.00', 'Art. 1 c.54-89 L.190/2014 - regime forfettario'],
      ['0.00', 'N1', '100.00', own],
      ['0.00', 'N1', '2.00', 'Esclusa art. 15 DPR 633/1972'],
    ]);
    expect(result.defaults_applied.filter(entry => entry.rule === 'vat.excluded_legal_reference').map(entry => entry.pointer)).toEqual(['/vat_summary/2/legal_reference']);
  });

  it('splits a taxable rate by reference too, each block with its own Imposta as 00421 checks it', () => {
    // A norm on a taxable line is optional; when two lines cite different ones, both are kept. Imposta is rounded
    // per block (here 0.005 → 0.01 twice), which 00421 checks per block and 00422 sums per rate.
    const result = derive(invoice([fee('0.05', { vat: { rate: '10.00', legal_reference: 'Norma A' } }), fee('0.05', { vat: { rate: '10.00', legal_reference: 'Norma B' } })]), context(srl()));
    expect(result.errors).toEqual([]);
    expect(result.invoice!.vat_summary.map(group => [group.taxable_amount, group.vat_amount, group.legal_reference])).toEqual([['0.05', '0.01', 'Norma A'], ['0.05', '0.01', 'Norma B']]);
    expect(result.invoice!.totals).toMatchObject({ taxable: '0.10', vat: '0.02', document_total: '0.12' });
    expect(totalsAreConsistent(result.invoice!.totals)).toBe(true);
  });
});

describe('C5-6: U-05 for a Natura a line sets itself for an EU business', () => {
  const n22 = (unit_price = '500.00') => fee(unit_price, { vat: { rate: '0.00', nature: 'N2.2' } });

  it('warns about an explicit N2.2, at the line, with the line\'s value', () => {
    const result = derive(invoice([n22()]), context(forfettarioProfessional(), { customer: foreignBusiness('DE') }));
    expect(result.errors).toEqual([]);
    expect(result.invoice!.lines[0]).toMatchObject({ vat: { rate: '0.00', nature: 'N2.2' }, vat_source: 'input' });
    // No default was applied for the Natura: the U-05 question was answered on the line.
    expect(result.defaults_applied.filter(entry => entry.uncertainty === 'U-05')).toEqual([]);
    expect(u05(result)).toEqual([expect.objectContaining({
      code: 'fiscal.uncertain_default', severity: 'warning', pointer: '/lines/0/vat/nature', target: 'input',
      params: expect.objectContaining({ value: 'N2.2', is_default: true, reason: 'line_choice' }),
    })]);
    expect(u05(result)[0]!.message.en).toContain('the Natura this line gives');
    expect(u05(result)[0]!.message.it).toContain('la Natura indicata su questa riga');
    // A derived invoice sent back keeps the line explicit, and warns the same way.
    expect(u05(derive(result.invoice!, context(forfettarioProfessional(), { customer: foreignBusiness('DE') })))).toEqual(u05(result));
  });

  it('warns once per invoice: a default or an N2.1 reference that raised U-05 already covers the line', () => {
    const ctx = context(forfettarioProfessional(), { customer: foreignBusiness('FR') });
    const mixed = derive(invoice([n22(), fee('300.00')]), ctx);
    expect(u05(mixed)).toEqual([expect.objectContaining({ pointer: '/lines/1/vat', params: expect.not.objectContaining({ reason: 'line_choice' }) })]);
    const n21 = derive(invoice([fee('500.00', { vat: { rate: '0.00', nature: 'N2.1' } })]), ctx);
    expect(u05(n21)).toEqual([expect.objectContaining({ pointer: '/vat_summary/0/legal_reference', target: 'invoice' })]);
    // An explicit N2.2 beside an explicit N2.1: the N2.1 reference raises it.
    expect(u05(derive(invoice([n22(), fee('500.00', { vat: { rate: '0.00', nature: 'N2.1' } })]), ctx))).toHaveLength(1);
  });

  it('stays quiet once the commercialista verified U-05, and outside a professional\'s EU services', () => {
    expect(u05(derive(invoice([n22()]), context(forfettarioProfessional(), { customer: foreignBusiness('DE'), settings: { 'U-05': { verified_by_accountant: true } } })))).toEqual([]);
    for (const customer of [foreignBusiness('US'), foreignBusiness('CH'), business()]) {
      expect(u05(derive(invoice([n22()]), context(forfettarioProfessional(), { customer }))), customer.type === 'foreign_business' ? customer.country : customer.type).toEqual([]);
    }
    // A business-activity forfettario to an EU business is refused (BL-01), with none of the services' advice.
    const trader = derive(invoice([n22()]), context(forfettarioTrader(), { customer: foreignBusiness('DE') }));
    expect(trader.errors.map(issue => issue.code)).toContain('derivation.feature_pending');
    expect(u05(trader)).toEqual([]);
    // The 2027 pack too.
    const day = '2027-01-20';
    expect(u05(derive(invoice([n22()], { date: day }), context(forfettarioProfessional(), { today: day, rules: rulePackFor(day), customer: foreignBusiness('DE') })))).toHaveLength(1);
  });
});

/**
 * Two fixes from the PR-20 review (C3-6, C5-6) and their review round 1. All parties are synthetic.
 *
 * - C3-6: lines of one rate and Natura that cite different legal references get a DatiRiepilogo each, so
 *   every RiferimentoNormativo reaches the XML (Allegato A: one norm per block, required for the Natura
 *   operations; Elenco controlli 00419/00422 count and sum several blocks of a rate). A taxable rate keeps
 *   one summary. References compare as the XML prints them, and a cassa block is shared pro rata.
 * - C5-6: a forfettario line that sets N2.2 (or N2.1) itself for an EU business raises U-05 too.
 */
import { describe, expect, it } from 'vitest';
import { derive, invoiceToInput, prorate, rulePackFor, sumAmounts, totalsAreConsistent, type DeriveResult } from '../src/index.js';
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

  it('compares references as the XML prints them: spellings that sanitise alike are one summary, with the first text', () => {
    const result = derive(invoice([exempt('10.00', 'Art. 10 – DPR 633/72'), exempt('50.00', 'Art. 10 - DPR 633/72'), exempt('5.00', 'Art. 10\u00a0- DPR 633/72'), exempt('1.00', 'ART. 10 - DPR 633/72')]), context(srl()));
    expect(summary(result)).toEqual([['0.00', 'N4', '65.00', 'Art. 10 – DPR 633/72'], ['0.00', 'N4', '1.00', 'ART. 10 - DPR 633/72']]);
  });

  it('shares a cassa block among the norms of the fees it is charged on, pro rata to the cent (00422 holds exactly)', () => {
    // A professional with a 4% cassa: one N4 cassa block of 60.00 on fees of 1,000 and 500 under two norms.
    const result = derive(invoice([exempt('1000.00', N18), exempt('500.00', N20)]), context(rf01Professional(), { customer: business() }));
    expect(result.errors).toEqual([]);
    const doc = result.invoice!;
    expect(doc.social_security.map(entry => [entry.vat, entry.base, entry.amount])).toEqual([[{ rate: '0.00', nature: 'N4' }, '1500.00', '60.00']]);
    expect(summary(result)).toEqual([['0.00', 'N4', '1040.00', N18], ['0.00', 'N4', '520.00', N20]]);
    // 00422: Σ ImponibileImporto of the 0.00 blocks = Σ PrezzoTotale + Σ ImportoContributoCassa of the 0.00 rate.
    expect(sumAmounts(doc.vat_summary.map(group => group.taxable_amount))).toBe(sumAmounts([...doc.lines.map(line => line.amount), ...doc.social_security.map(entry => entry.amount)]));
    expect(totalsAreConsistent(doc.totals)).toBe(true);
    // A negative fee takes its own (negative) share, as its own cassa would be.
    const credit = derive(invoice([exempt('-100.00', N18), exempt('1000.00', N20)]), context(rf01Professional(), { customer: business() }));
    expect(summary(credit)).toEqual([['0.00', 'N4', '-104.00', N18], ['0.00', 'N4', '1040.00', N20]]);
  });

  it('files an RF01 stamp-duty recharge in N2.2 (U-02) under its fees\' first norm, as before, not in a summary without one', () => {
    const n22 = (unit_price: string, legal_reference?: string) => fee(unit_price, { vat: { rate: '0.00', nature: 'N2.2', ...(legal_reference ? { legal_reference } : {}) } });
    const ctx = context(srl(), { settings: { 'U-02': { value: 'N2.2' } } });
    const charged = { overrides: { stamp_duty: { charge_customer: true } } };
    const result = derive(invoice([n22('100.00', 'Art. 2 c.3 DPR 633/72'), n22('50.00', 'Art. 26 c.3 DPR 633/72')], charged), ctx);
    expect(result.errors).toEqual([]);
    expect(summary(result)).toEqual([['0.00', 'N2.2', '102.00', 'Art. 2 c.3 DPR 633/72'], ['0.00', 'N2.2', '50.00', 'Art. 26 c.3 DPR 633/72']]);
    expect(result.warnings.map(issue => issue.code)).not.toContain('vat.nature_reference_missing');
    // A client line that is not a fee (an analytic reimbursement) lends its norm too, as on main.
    const reimbursed = derive(invoice([fee('100.00', { kind: 'expense_reimbursement_analytic', traceable_payment: true, description: 'Trasferta', vat: { rate: '0.00', nature: 'N2.2', legal_reference: 'Art. 15 c.1 n.3 DPR 633/72' } })], charged), ctx);
    expect(reimbursed.errors).toEqual([]);
    expect(summary(reimbursed)).toEqual([['0.00', 'N2.2', '102.00', 'Art. 15 c.1 n.3 DPR 633/72']]);
    // With no N2.2 line citing a norm, the recharge has none either, and the advice points at the line (unchanged).
    const bare = derive(invoice([n22('100.00')], charged), ctx);
    expect(summary(bare)).toEqual([['0.00', 'N2.2', '102.00', undefined]]);
    expect(bare.warnings.filter(issue => issue.code === 'vat.nature_reference_missing').map(issue => issue.pointer)).toEqual(['/lines/0/vat/legal_reference']);
  });

  it('prorates to the cent with the largest remainders, and always sums to the amount', () => {
    expect(prorate('60.00', ['1000.00', '500.00'])).toEqual(['40.00', '20.00']);
    expect(prorate('0.10', ['1.00', '1.00', '1.00'])).toEqual(['0.04', '0.03', '0.03']);
    expect(prorate('0.02', ['1.00', '2.00', '3.00'])).toEqual(['0.00', '0.01', '0.01']);
    expect(prorate('36.00', ['-100.00', '1000.00'])).toEqual(['-4.00', '40.00']);
    expect(prorate('-4.00', ['-50.00', '-50.00'])).toEqual(['-2.00', '-2.00']);
    expect(prorate('1.00', ['10.00', '-10.00'])).toEqual(['1.00', '0.00']);
    // A tie goes to the earlier part for a negative amount too.
    expect(prorate('0.01', ['1.00', '1.00'])).toEqual(['0.01', '0.00']);
    expect(prorate('-0.01', ['1.00', '1.00'])).toEqual(['-0.01', '0.00']);
    expect(prorate('-0.05', ['1.00', '2.00'])).toEqual(['-0.02', '-0.03']);
    for (const malformed of ['--1.00', '-', '1.001']) expect(() => prorate(malformed, ['1.00', '1.00'])).toThrow();
    for (const [amount, bases] of [['12.34', ['0.01', '9999.99', '3.33']], ['-0.05', ['1.00', '2.00']], ['99.99', ['-1.00', '3.00', '5.00']]] as const) {
      expect(sumAmounts(prorate(amount, bases))).toBe(amount);
    }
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

  it('keeps one summary per taxable rate, with the first norm, and warns about a line whose norm is not in it', () => {
    // A norm is optional on a taxable rate, and one block keeps Imposta rounded once per rate (0.20 × 10% = 0.02).
    const result = derive(invoice([fee('0.05', { vat: { rate: '10.00' } }), fee('0.05', { vat: { rate: '10.00', legal_reference: 'Norma A' } }), fee('0.05', { vat: { rate: '10.00', legal_reference: 'Norma B' } }), fee('0.05', { vat: { rate: '10.00', legal_reference: 'Norma A' } })]), context(srl()));
    expect(result.errors).toEqual([]);
    expect(result.invoice!.vat_summary.map(group => [group.taxable_amount, group.vat_amount, group.legal_reference])).toEqual([['0.20', '0.02', 'Norma A']]);
    expect(result.warnings.filter(issue => issue.code === 'vat.legal_reference_not_in_summary')).toEqual([
      expect.objectContaining({ pointer: '/lines/2/vat/legal_reference', target: 'input', params: { rate: '10.00', summary_reference: 'Norma A' } }),
    ]);
  });
});

describe('C5-6: U-05 for a Natura a line sets itself for an EU business', () => {
  const n22 = (unit_price = '500.00') => fee(unit_price, { vat: { rate: '0.00', nature: 'N2.2' } });
  const n21 = (unit_price = '500.00') => fee(unit_price, { vat: { rate: '0.00', nature: 'N2.1' } });

  it('warns about an explicit N2.2, at the line, with the line\'s value', () => {
    const result = derive(invoice([n22()]), context(forfettarioProfessional(), { customer: foreignBusiness('DE') }));
    expect(result.errors).toEqual([]);
    expect(result.invoice!.lines[0]).toMatchObject({ vat: { rate: '0.00', nature: 'N2.2' }, vat_source: 'input' });
    // No default was applied for the Natura: the U-05 question was answered on the line.
    expect(result.defaults_applied.filter(entry => entry.uncertainty === 'U-05')).toEqual([]);
    expect(u05(result)).toEqual([expect.objectContaining({
      code: 'fiscal.uncertain_default', severity: 'warning', pointer: '/lines/0/vat/nature', target: 'input',
      params: expect.objectContaining({ value: 'N2.2', is_default: false, reason: 'line_choice' }),
    })]);
    expect(u05(result)[0]!.message.en).toContain('this line gives one');
    expect(u05(result)[0]!.message.it).toContain('questa riga ne indica una');
    // A derived invoice sent back keeps the line explicit, and warns the same way.
    expect(u05(derive(result.invoice!, context(forfettarioProfessional(), { customer: foreignBusiness('DE') })))).toEqual(u05(result));
  });

  it('warns about an explicit N2.1 at the line too, and records no U-05 on its art. 7-ter reference', () => {
    const result = derive(invoice([n21()]), context(forfettarioProfessional(), { customer: foreignBusiness('FR') }));
    expect(result.invoice!.vat_summary[0]!.legal_reference).toBe('Operazione non soggetta art. 7-ter DPR 633/1972');
    expect(result.defaults_applied.find(entry => entry.rule === 'regime.rf19.eu_services_riferimento_normativo')).not.toHaveProperty('uncertainty');
    expect(u05(result)).toEqual([expect.objectContaining({ pointer: '/lines/0/vat/nature', target: 'input', params: expect.objectContaining({ value: 'N2.1', reason: 'line_choice' }) })]);
    // The profile's N2.1 on a defaulted line keeps U-05 on the reference, with the profile's setting.
    const profiled = derive(invoice([fee('500.00')]), context(forfettarioProfessional({ eu_services_nature: 'N2.1' }), { customer: foreignBusiness('FR') }));
    expect(profiled.defaults_applied.find(entry => entry.rule === 'regime.rf19.eu_services_riferimento_normativo')).toMatchObject({ uncertainty: 'U-05', setting: { value: 'N2.1', is_default: false } });
  });

  it('warns once per invoice: a default that raised U-05 already covers the lines', () => {
    const ctx = context(forfettarioProfessional(), { customer: foreignBusiness('FR') });
    const mixed = derive(invoice([n22(), fee('300.00')]), ctx);
    expect(u05(mixed)).toEqual([expect.objectContaining({ pointer: '/lines/1/vat', params: expect.not.objectContaining({ reason: 'line_choice' }) })]);
    // Two explicit Natures: one warning, at the first.
    expect(u05(derive(invoice([n22(), n21()]), ctx))).toEqual([expect.objectContaining({ pointer: '/lines/0/vat/nature', params: expect.objectContaining({ value: 'N2.2' }) })]);
  });

  it('once U-05 is verified, warns only about a line that departs from the profile\'s Natura', () => {
    const verified = { 'U-05': { verified_by_accountant: true } };
    expect(u05(derive(invoice([n22()]), context(forfettarioProfessional(), { customer: foreignBusiness('DE'), settings: verified })))).toEqual([]);
    const differs = derive(invoice([n22(), n21()]), context(forfettarioProfessional(), { customer: foreignBusiness('DE'), settings: verified }));
    expect(u05(differs)).toEqual([expect.objectContaining({ pointer: '/lines/1/vat/nature', params: expect.objectContaining({ value: 'N2.1', reason: 'line_differs', verified_value: 'N2.2' }) })]);
    expect(u05(differs)[0]!.message.en).toContain('different Natura from the one the commercialista verified');
    expect(u05(derive(invoice([n22()]), context(forfettarioProfessional({ eu_services_nature: 'N2.1' }), { customer: foreignBusiness('DE'), settings: verified })))).toEqual([
      expect.objectContaining({ params: expect.objectContaining({ value: 'N2.2', reason: 'line_differs', verified_value: 'N2.1' }) }),
    ]);
  });

  it('stays quiet outside a professional\'s EU services, and follows the 2027 pack', () => {
    for (const customer of [foreignBusiness('US'), foreignBusiness('CH'), business()]) {
      expect(u05(derive(invoice([n22()]), context(forfettarioProfessional(), { customer }))), customer.type === 'foreign_business' ? customer.country : customer.type).toEqual([]);
    }
    // A business-activity forfettario to an EU business is refused (BL-01), with none of the services' advice.
    const trader = derive(invoice([n22()]), context(forfettarioTrader(), { customer: foreignBusiness('DE') }));
    expect(trader.errors.map(issue => issue.code)).toContain('derivation.feature_pending');
    expect(u05(trader)).toEqual([]);
    const day = '2027-01-20';
    expect(u05(derive(invoice([n22()], { date: day }), context(forfettarioProfessional(), { today: day, rules: rulePackFor(day), customer: foreignBusiness('DE') })))).toHaveLength(1);
  });
});

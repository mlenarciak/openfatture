import { describe, expect, it } from 'vitest';
import { derive, explainDefaults, rulePackFor } from '../src/index.js';
import { context, fee, forfettarioProfessional, invoice, srl } from './fixtures/invoice.js';

const issue = (code: string) => expect.objectContaining({ code });

describe('L3 advisories (plan §3.5)', () => {
  it('warns about date order in a series (U-24), and refuses a future date or another year', () => {
    const series = { year: 2026, last_finalized_date: '2026-12-01' as const };
    const backdated = derive(invoice([fee('100.00')], { date: '2026-11-28' }), context(srl(), { series }));
    expect(backdated.errors).toEqual([]);
    expect(backdated.warnings).toContainEqual(expect.objectContaining({ code: 'numbering.date_order', severity: 'warning', uncertainty: 'U-24' }));
    expect(derive(invoice([fee('100.00')], { date: '2026-11-28' }), context(srl(), { series, settings: { 'U-24': { value: 'off' } } })).warnings).not.toContainEqual(issue('numbering.date_order'));
    expect(derive(invoice([fee('100.00')], { date: '2026-12-02' }), context(srl())).errors).toEqual([expect.objectContaining({ code: 'date.in_future', sdi_code: '00403' })]);
    expect(derive(invoice([fee('100.00')]), context(srl(), { series: { year: 2027 } })).errors).toEqual([issue('numbering.date_other_year')]);
  });

  it('computes the transmission deadline with the adapter allowance (FISC-10)', () => {
    // Operation on 2026-11-20: 12 days end on 2026-12-02. Through Aruba (2 days), today 2026-12-01 is late.
    const late = (adapter: 'manual' | 'aruba') => derive(invoice([fee('100.00')], { date: '2026-11-20' }), context(srl(), { adapter })).warnings;
    expect(late('manual')).not.toContainEqual(issue('deadline.transmission_late'));
    expect(late('aruba')).toContainEqual(expect.objectContaining({ code: 'deadline.transmission_late', params: { deadline: '2026-12-02', days: 12, adapter: 'aruba', allowance_days: 2 } }));
    // A deferred invoice (TD24) dated in October is due by 15 November.
    expect(derive(invoice([fee('100.00')], { date: '2026-10-31', document_type: 'TD24' }), context(srl())).warnings).toContainEqual(expect.objectContaining({ code: 'deadline.deferred_late', params: expect.objectContaining({ deadline: '2026-11-15' }) }));
    expect(derive(invoice([fee('100.00')], { date: '2026-11-30', document_type: 'TD24' }), context(srl())).warnings).not.toContainEqual(issue('deadline.deferred_late'));
  });

  it('gives hard warnings at the forfettario thresholds, from the collections so far', () => {
    const at = (prior: string) => derive(invoice([fee('1500.00')]), context(forfettarioProfessional({}, { cockpit: { prior_collections_this_year: prior } }))).warnings;
    expect(at('80000.00')).not.toContainEqual(issue('forfettario.threshold_revenue_cap'));
    expect(at('84000.00')).toContainEqual(expect.objectContaining({ code: 'forfettario.threshold_revenue_cap', params: { prior_collections: '84000.00', invoice_revenue: '1562.00', after: '85562.00', threshold: '85000.00' } }));
    expect(at('99000.00')).toContainEqual(expect.objectContaining({ code: 'forfettario.threshold_immediate_exit', params: expect.objectContaining({ threshold: '100000.00' }) }));
    expect(at('99000.00')).not.toContainEqual(issue('forfettario.threshold_revenue_cap'));
  });

  it('flags N1 lines for a stamp-duty check, and silences verified [U] defaults', () => {
    const n1 = derive(invoice([fee('100.00'), fee('50.00', { vat: { rate: '0.00', nature: 'N1', legal_reference: 'Escluso art. 15 DPR 633/1972' } })]), context(srl()));
    expect(n1.warnings).toContainEqual(expect.objectContaining({ code: 'stamp_duty.verify_n1', pointer: '/lines/1/vat/nature' }));
    const verified = derive(invoice([fee('1500.00')]), context(forfettarioProfessional(), { settings: { 'U-02': { verified_by_accountant: true }, 'U-06': { verified_by_accountant: true }, 'U-19': { verified_by_accountant: true } } }));
    expect(verified.warnings).toEqual([]);
    expect(verified.defaults_applied.filter(entry => entry.uncertainty === 'U-19').map(entry => entry.setting)).toEqual([{ value: false, is_default: true, verified_by_accountant: true }]);
  });

  it('explains every default in both languages', () => {
    const result = derive(invoice([fee('1500.00')]), context(forfettarioProfessional()));
    const it = explainDefaults(result.defaults_applied, 'it');
    const en = explainDefaults(result.defaults_applied, 'en');
    expect(it).toHaveLength(result.defaults_applied.length);
    expect(it.find(line => line.startsWith('/social_security/0/base'))).toContain('U-19');
    expect(it.find(line => line.startsWith('/social_security/0/base'))).toContain('da verificare con il commercialista');
    expect(en.find(line => line.startsWith('/social_security/0/base'))).toContain('to confirm with the commercialista');
    expect(it.find(line => line.startsWith('/notes/0'))).not.toContain('U-');
  });

  it('runs the same advisories with the 2027 pack', () => {
    const day = '2027-02-01';
    const result = derive(invoice([fee('100.00')], { date: day }), context(srl(), { rules: rulePackFor(day), today: day }));
    expect(result.errors).toEqual([]);
    expect(result.invoice!.rules_version).toBe('it-2027.1+sdi-1.8.5');
  });
});

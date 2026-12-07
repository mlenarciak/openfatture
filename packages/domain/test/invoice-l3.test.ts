import { describe, expect, it } from 'vitest';
import { companyFiscalProfileSchema, derive, explainDefaults, rulePackFor, transmissionDeadline } from '../src/index.js';
import { context, fee, forfettarioProfessional, forfettarioTrader, invoice, srl } from './fixtures/invoice.js';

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

  it('gives the legal transmission deadline per document type (the send queue drains by it, API-06)', () => {
    const rules = rulePackFor('2026-12-01');
    expect(transmissionDeadline('TD01', '2026-11-20', rules)).toBe('2026-12-02');
    expect(transmissionDeadline('TD05', '2026-12-25', rules)).toBe('2027-01-06');
    expect(transmissionDeadline('TD24', '2026-12-31', rules)).toBe('2027-01-15');
    expect(transmissionDeadline('TD04', '2026-11-20', rules)).toBeUndefined();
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

  it('warns about a non-default [U] choice until it is verified: U-01 dual citation and U-04 exclude', () => {
    const day = '2027-01-02';
    const dual = derive(invoice([fee('1500.00')], { date: day }), context(forfettarioProfessional(), { rules: rulePackFor(day), today: day, settings: { 'U-01': { value: 'dual_citation' } } }));
    expect(dual.warnings.filter(issue => issue.display === 'company_banner')).toEqual([]);
    expect(dual.warnings).toContainEqual(expect.objectContaining({ code: 'fiscal.uncertain_default', uncertainty: 'U-01', params: expect.objectContaining({ value: 'dual_citation', is_default: false }) }));
    for (const entry of dual.defaults_applied.filter(item => item.uncertainty === 'U-01')) expect(entry.explanation.en).toContain('It is our own text');
    const excluded = derive(invoice([fee('76.00')]), context(forfettarioProfessional(), { settings: { 'U-04': { value: 'exclude' } } }));
    expect(excluded.invoice!.stamp_duty.applies).toBe(false);
    expect(excluded.warnings).toContainEqual(expect.objectContaining({ code: 'fiscal.uncertain_default', uncertainty: 'U-04', params: expect.objectContaining({ value: 'exclude' }) }));
    expect(excluded.defaults_applied.find(entry => entry.uncertainty === 'U-04')!.explanation.en).toContain('penalties may follow');
    // Verified, both are quiet.
    expect(derive(invoice([fee('76.00')]), context(forfettarioProfessional(), { settings: { 'U-04': { value: 'exclude', verified_by_accountant: true } } })).warnings.map(issue => issue.uncertainty)).not.toContain('U-04');
  });

  it('counts a recharge line (U-06 = line) toward the stamp duty whatever U-04 says, as AdE elenco B does', () => {
    const result = derive(invoice([fee('76.00')]), context(forfettarioProfessional(), { settings: { 'U-06': { value: 'line' }, 'U-04': { value: 'exclude' } } }));
    expect(result.invoice!.stamp_duty).toMatchObject({ applies: true, trigger_base: '79.04' });
    expect(result.invoice!.totals.document_total).toBe('81.04');
    expect(result.defaults_applied.map(entry => entry.uncertainty)).not.toContain('U-04');
    expect(result.defaults_applied).toContainEqual(expect.objectContaining({ rule: 'stamp_duty.trigger_includes_social_security_line', value: '3.04' }));
    expect(result.warnings.map(issue => issue.code)).not.toContain('stamp_duty.social_security_decisive');
  });

  it('records U-23 switched off, and counts the cassa integrativo toward the thresholds per U-07', () => {
    const off = forfettarioTrader();
    const without = derive(invoice([fee('500.00')]), context({ ...off, forfettario: { ...off.forfettario!, c67_on_business_invoices: false } }));
    expect(without.defaults_applied).toContainEqual(expect.objectContaining({ rule: 'regime.rf19.no_withholding_wording_business', pointer: '/notes', uncertainty: 'U-23', setting: { value: false, is_default: false, verified_by_accountant: false } }));
    expect(without.warnings).toContainEqual(expect.objectContaining({ code: 'fiscal.uncertain_default', uncertainty: 'U-23' }));
    const base = forfettarioProfessional();
    const psychologist = (prior: string) => companyFiscalProfileSchema.parse({ ...base, social_security: { scheme: 'cassa', cassa: 'TC21' }, forfettario: { ...base.forfettario!, inps_recharge: { enabled: false, rate: '4.00' }, cassa: { type: 'TC21', rate: '2.00' } }, cockpit: { prior_collections_this_year: prior } });
    const at = (settings = {}) => derive(invoice([fee('1000.00')]), context(psychologist('83990.00'), { settings })).warnings;
    // 1,000 + 2 (stamp duty) = 1,002 brings 83,990 to 84,992; with the 20.00 integrativo it is 85,012.
    expect(at().map(issue => issue.code)).not.toContain('forfettario.threshold_revenue_cap');
    expect(at({ 'U-07': { value: 'include' } })).toContainEqual(expect.objectContaining({ code: 'forfettario.threshold_revenue_cap', uncertainty: 'U-07', params: expect.objectContaining({ invoice_revenue: '1022.00', cassa_integrativo: 'include' }) }));
  });

  it('explains a non-default choice as the choice in effect (snapshot)', () => {
    const settings = { 'U-02': { value: 'N1' }, 'U-06': { value: 'line' }, 'U-14': { value: 'skip' } } as const;
    const result = derive(invoice([fee('1500.00')]), context(forfettarioProfessional({ recharge_in_social_security_base: true }), { settings }));
    const chosen = result.defaults_applied.filter(entry => entry.setting && !entry.setting.is_default);
    expect(chosen.map(entry => entry.uncertainty)).toEqual(['U-06', 'U-19', 'U-02']);
    expect(explainDefaults(chosen, 'en')).toMatchSnapshot();
    expect(explainDefaults(chosen, 'it')).toMatchSnapshot();
  });

  it('words the transmission deadline with its 12 days', () => {
    const late = derive(invoice([fee('100.00')], { date: '2026-11-20' }), context(srl(), { adapter: 'aruba' })).warnings.find(issue => issue.code === 'deadline.transmission_late')!;
    expect(late.message.it).toContain('entro 12 giorni');
    expect(late.message.en).toContain('within 12 days');
  });
});

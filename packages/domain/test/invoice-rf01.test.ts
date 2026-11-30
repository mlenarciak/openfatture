/**
 * PR-17 golden tables: RF01 professionals and companies (withholding, cassa, REA, N6.x) and the
 * forfettario's services to EU businesses (U-05, U-20, VIES and Intrastat). All parties are synthetic.
 */
import { describe, expect, it } from 'vitest';
import {
  companyFiscalProfileSchema, DERIVATION_RULES, derive, invoiceToInput, reverseChargeSplitPayment, rulePackFor, totalsAreConsistent, withholdingTypeCheck,
  type CompanyFiscalProfile, type DeriveResult, type Party, type UncertaintyChoices,
} from '../src/index.js';
import {
  business, condominium, CONDOMINIUM_TAX_CODE, context, fee, foreignBusiness, forfettarioProfessional, individual, invoice, rf01Professional, soleTrader, srl, studioAssociato,
} from './fixtures/invoice.js';

const codes = (result: DeriveResult, severity: 'errors' | 'warnings') => result[severity].map(issue => issue.code);
const professional1000 = (customer: ReturnType<typeof business> | ReturnType<typeof individual> | ReturnType<typeof condominium>, extra: Record<string, unknown> = {}, profile: CompanyFiscalProfile = rf01Professional()) =>
  derive(invoice([fee('1000.00', { description: 'Progettazione impianto' })], { payment: { method: 'MP05' }, ...extra }), context(profile, { customer }));

describe('golden cases (plan §8.2 PR-17)', () => {
  it('a professional, 1,000 + 4% cassa + 22% VAT + RT01 20%, to an it_business: total 1,268.80, ImportoPagamento 1,068.80', () => {
    const { invoice: result, errors, defaults_applied } = professional1000(business());
    expect(errors).toEqual([]);
    expect(result!.lines).toEqual([expect.objectContaining({ amount: '1000.00', vat: { rate: '22.00' }, withholding: true })]);
    expect(result!.social_security).toEqual([{ type: 'TC04', rate: '4.00', base: '1000.00', amount: '40.00', vat: { rate: '22.00' }, withholding: false, encoding: 'cassa_block' }]);
    expect(result!.vat_summary).toEqual([{ rate: '22.00', esigibilita: 'I', taxable_amount: '1040.00', vat_amount: '228.80' }]);
    expect(result!.withholding_taxes).toEqual([{ type: 'RT01', rate: '20.00', base: '1000.00', amount: '200.00', causale: 'A' }]);
    expect(result!.totals).toEqual({ lines: '1000.00', social_security: '40.00', stamp_duty_recharge: '0.00', taxable: '1040.00', vat: '228.80', document_total: '1268.80', withholding: '200.00', amount_payable: '1068.80', revenue_effect: '1268.80' });
    expect(result!.payment).toEqual({ method: 'MP05', amount: '1068.80' });
    expect(totalsAreConsistent(result!.totals)).toBe(true);
    expect(result!.notes).toEqual([]);
    expect(defaults_applied.map(entry => [entry.rule, entry.pointer])).toEqual(expect.arrayContaining([
      ['social_security.cassa_professional', '/social_security'],
      ['withholding.professional', '/withholding_taxes/0'],
      ['withholding.causale', '/withholding_taxes/0/causale'],
      ['withholding.base', '/withholding_taxes/0/base'],
    ]));
    expect(defaults_applied.find(entry => entry.rule === 'withholding.causale')).toMatchObject({ uncertainty: 'U-13', value: 'A', setting: { value: 'A', is_default: true, verified_by_accountant: false } });
  });

  it('the same to an it_individual: no ritenuta, ImportoPagamento = total', () => {
    const { invoice: result, errors, defaults_applied } = professional1000(individual());
    expect(errors).toEqual([]);
    expect(result!.withholding_taxes).toEqual([]);
    expect(result!.lines[0]!.withholding).toBe(false);
    expect(result!.social_security[0]).toMatchObject({ amount: '40.00', withholding: false });
    expect(result!.totals).toMatchObject({ document_total: '1268.80', withholding: '0.00', amount_payable: '1268.80' });
    expect(defaults_applied).toContainEqual(expect.objectContaining({ rule: 'withholding.customer_not_agent', pointer: '/withholding_taxes', value: false }));
  });

  it('the same to an it_entity (a condominium): ritenuta, ImportoPagamento 1,068.80', () => {
    const { invoice: result, errors } = professional1000(condominium());
    expect(errors).toEqual([]);
    expect(result!.customer_tax_ids).toEqual({ tax_code: CONDOMINIUM_TAX_CODE });
    expect(result!.withholding_taxes).toEqual([{ type: 'RT01', rate: '20.00', base: '1000.00', amount: '200.00', causale: 'A' }]);
    expect(result!.totals).toMatchObject({ document_total: '1268.80', amount_payable: '1068.80' });
    // A customer marked as not withholding (for example a forfettario) gets none.
    expect(professional1000(business({ is_withholding_agent: false })).invoice!.withholding_taxes).toEqual([]);
    expect(professional1000(condominium({ is_withholding_agent: false })).invoice!.totals.amount_payable).toBe('1268.80');
  });

  it('a sole trader (business activity) to an it_business: no ritenuta and no cassa', () => {
    const { invoice: result, errors, warnings, defaults_applied } = professional1000(business(), {}, soleTrader());
    expect(errors).toEqual([]);
    expect(result!.withholding_taxes).toEqual([]);
    expect(result!.social_security).toEqual([]);
    expect(result!.totals).toMatchObject({ document_total: '1220.00', amount_payable: '1220.00' });
    expect(codes({ invoice: result, errors, warnings, defaults_applied }, 'warnings')).not.toContain('withholding.not_configured');
    expect(defaults_applied.map(entry => entry.rule).filter(rule => rule.startsWith('withholding.'))).toEqual([]);
  });

  it('a forfettario to an EU business: N2.2 (U-05), forfettario + c. 67 + U-20 Causali, and the VIES and Intrastat advisories', () => {
    const result = derive(invoice([fee('1500.00')]), context(forfettarioProfessional(), { customer: foreignBusiness('DE') }));
    expect(result.errors).toEqual([]);
    const doc = result.invoice!;
    expect(doc.lines.map(line => [line.kind, line.vat, line.vat_source])).toEqual([['standard', { rate: '0.00', nature: 'N2.2' }, 'regime'], ['stamp_duty_recharge', { rate: '0.00', nature: 'N2.2' }, 'regime']]);
    expect(doc.social_security).toEqual([expect.objectContaining({ type: 'TC22', amount: '60.00', vat: { rate: '0.00', nature: 'N2.2' } })]);
    expect(doc.notes.map(note => [note.derived_by, note.text])).toEqual([
      ['regime_wording', 'Operazione effettuata in regime forfettario ai sensi dell\'articolo 1, commi da 54 a 89, della Legge n. 190/2014 e successive modificazioni'],
      ['no_withholding_wording', 'Operazione non soggetta a ritenuta alla fonte a titolo di acconto ai sensi dell\'articolo 1, comma 67, Legge n. 190 del 2014 e successive modificazioni'],
      ['reverse_charge_wording', 'Inversione contabile'],
    ]);
    expect(doc).toMatchObject({ delivery: { recipient_code: 'XXXXXXX', channel: 'foreign' }, customer_tax_ids: { vat: { country: 'DE', id: '123456789' } }, stamp_duty: { applies: true }, totals: { document_total: '1562.00', amount_payable: '1562.00' }, withholding_taxes: [] });
    const advisories = result.warnings.filter(issue => issue.code.startsWith('eu_b2b.'));
    expect(advisories).toEqual([
      expect.objectContaining({ code: 'eu_b2b.vies_registration', pointer: '/customer', target: 'input', params: { country: 'DE', vies_registered: 'unknown', profile_pointer: '/cockpit/vies_registered' } }),
      expect.objectContaining({ code: 'eu_b2b.intrastat_services', pointer: '/customer', target: 'input', params: { country: 'DE' } }),
    ]);
    expect(advisories.every(issue => issue.message.it.length > 0 && issue.message.en.length > 0 && issue.source_url)).toBe(true);
    expect(result.defaults_applied.find(entry => entry.rule === 'regime.rf19.eu_services_nature')).toMatchObject({ pointer: '/lines/0/vat', uncertainty: 'U-05', setting: { value: 'N2.2', is_default: true, verified_by_accountant: false } });
    expect(result.defaults_applied.find(entry => entry.rule === 'regime.rf19.eu_reverse_charge_wording')).toMatchObject({ pointer: '/notes/2', uncertainty: 'U-20', setting: { value: true, is_default: true } });
    // Every [U] default is surfaced until the commercialista verifies it.
    expect(result.warnings.filter(issue => issue.code === 'fiscal.uncertain_default').map(issue => issue.uncertainty)).toEqual(expect.arrayContaining(['U-05', 'U-20']));
  });
});

describe('RF01 withholding (FISC-03)', () => {
  it('puts a cassa with Ritenuta = SI in the base: the 4% INPS recharge of Gestione separata, subject to VAT and withholding', () => {
    const gs = rf01Professional({ cassa: { type: 'TC22', rate: '4.00', withholding_on_cassa: true } }, { social_security: { scheme: 'gestione_separata' } });
    const { invoice: result, errors } = professional1000(business(), {}, gs);
    expect(errors).toEqual([]);
    expect(result!.social_security).toEqual([{ type: 'TC22', rate: '4.00', base: '1000.00', amount: '40.00', vat: { rate: '22.00' }, withholding: true, encoding: 'cassa_block' }]);
    expect(result!.withholding_taxes).toEqual([{ type: 'RT01', rate: '20.00', base: '1040.00', amount: '208.00', causale: 'A' }]);
    expect(result!.totals).toMatchObject({ document_total: '1268.80', withholding: '208.00', amount_payable: '1060.80' });
    // Without a withholding on the invoice, the block never says Ritenuta = SI (00415).
    expect(professional1000(individual(), {}, gs).invoice!.social_security[0]!.withholding).toBe(false);
  });

  it('splits the cassa by VAT group and leaves excluded amounts (N1) out of the cassa and withholding bases', () => {
    const lines = [
      fee('1000.00'),
      fee('200.00', { description: 'Prestazione esente', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 DPR 633/1972' } }),
      fee('50.00', { description: 'Diritti anticipati', vat: { rate: '0.00', nature: 'N1', legal_reference: 'Escluso art. 15 DPR 633/1972' } }),
    ];
    const result = derive(invoice(lines), context(rf01Professional()));
    expect(result.errors).toEqual([]);
    const doc = result.invoice!;
    expect(doc.social_security.map(entry => [entry.base, entry.amount, entry.vat])).toEqual([['1000.00', '40.00', { rate: '22.00' }], ['200.00', '8.00', { rate: '0.00', nature: 'N4' }]]);
    expect(doc.lines.map(line => line.withholding)).toEqual([true, true, false]);
    expect(doc.withholding_taxes[0]).toMatchObject({ base: '1200.00', amount: '240.00' });
    expect(doc.vat_summary.map(group => [group.nature ?? group.rate, group.taxable_amount, group.vat_amount])).toEqual([['22.00', '1040.00', '228.80'], ['N4', '208.00', '0.00'], ['N1', '50.00', '0.00']]);
    // The N4 cassa counts toward the stamp duty (U-04), which the RF01 profile absorbs by default (U-03).
    expect(doc.stamp_duty).toMatchObject({ applies: true, trigger_base: '208.00', charged_to_customer: false });
    expect(doc.totals).toMatchObject({ document_total: '1526.80', withholding: '240.00', amount_payable: '1286.80' });
    expect(totalsAreConsistent(doc.totals)).toBe(true);
  });

  it('leaves traceable analytic reimbursements and the stamp-duty recharge out of the base', () => {
    const charging = rf01Professional({ stamp_duty_policy: 'charge_customer' });
    const lines = [fee('500.00', { vat: { rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 DPR 633/1972' } }), fee('80.00', { description: 'Trasferta', kind: 'expense_reimbursement_analytic', traceable_payment: true })];
    const doc = derive(invoice(lines), context(charging)).invoice!;
    expect(doc.lines.map(line => [line.kind, line.withholding])).toEqual([['standard', true], ['expense_reimbursement_analytic', false], ['stamp_duty_recharge', false]]);
    expect(doc.withholding_taxes[0]).toMatchObject({ base: '500.00', amount: '100.00' });
    expect(doc.social_security.map(entry => entry.base)).toEqual(['500.00']);
  });

  it('a studio associato behaves as a professional (UX-03): withholding and cassa, no REA', () => {
    const { invoice: result, errors } = professional1000(business(), {}, studioAssociato('RT02'));
    expect(errors).toEqual([]);
    expect(result!.withholding_taxes).toEqual([{ type: 'RT02', rate: '20.00', base: '1000.00', amount: '200.00', causale: 'A' }]);
    expect(result!.social_security).toHaveLength(1);
    expect(result!).not.toHaveProperty('issuer_rea');
    expect(result!.totals.amount_payable).toBe('1068.80');
  });

  it('warns a professional with no withholding in the profile who invoices a withholding agent', () => {
    const base = rf01Professional();
    const bare = companyFiscalProfileSchema.parse({ ...base, ordinario: { ...base.ordinario!, withholding: undefined } });
    const result = professional1000(business(), {}, bare);
    expect(result.errors).toEqual([]);
    expect(result.invoice!.withholding_taxes).toEqual([]);
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: 'withholding.not_configured', pointer: '/ordinario/withholding', target: 'profile', params: { customer_type: 'it_business' } }));
    expect(codes(professional1000(individual(), {}, bare), 'warnings')).not.toContain('withholding.not_configured');
  });

  it('applies the invoice\'s own withholding: an agent\'s commissions, or none', () => {
    const agent = derive(invoice([fee('2000.00', { description: 'Provvigioni ottobre' })], { overrides: { withholding: [{ type: 'RT01', rate: '11.50', causale: 'R' }] } }), context(soleTrader()));
    expect(agent.errors).toEqual([]);
    expect(agent.invoice!.withholding_taxes).toEqual([{ type: 'RT01', rate: '11.50', base: '2000.00', amount: '230.00', causale: 'R' }]);
    expect(agent.invoice!.totals).toMatchObject({ document_total: '2440.00', amount_payable: '2210.00' });
    expect(agent.defaults_applied).toContainEqual(expect.objectContaining({ rule: 'withholding.override', pointer: '/withholding_taxes' }));
    const none = professional1000(business(), { overrides: { withholding: [] } });
    expect(none.errors).toEqual([]);
    expect(none.invoice!.withholding_taxes).toEqual([]);
    expect(none.invoice!.lines[0]!.withholding).toBe(false);
    expect(none.invoice!.totals.amount_payable).toBe('1268.80');
  });

  it('refuses two withholdings of one type, and RT02 for a natural person', () => {
    const twice = professional1000(business(), { overrides: { withholding: [{ type: 'RT01', rate: '20.00', causale: 'A' }, { type: 'RT01', rate: '4.00', causale: 'A' }] } });
    expect(twice.errors).toEqual([expect.objectContaining({ code: 'withholding.duplicate_type', pointer: '/overrides/withholding/1/type', params: { type: 'RT01' } })]);
    const legal = professional1000(business(), { overrides: { withholding: [{ type: 'RT02', rate: '20.00', causale: 'A' }] } });
    // An invoice-level code (not a `profile.*` one): the fix is on this invoice.
    expect(legal.errors).toEqual([expect.objectContaining({ code: 'withholding.type_mismatch', pointer: '/overrides/withholding/0/type', target: 'input', params: { type: 'RT02', expected: 'RT01', legal_form: 'individual', reason: 'natural_person' } })]);
    expect(legal.errors[0]!.message.en).toBe('For an individual, this invoice\'s withholding is RT01, not RT02.');
  });

  it('reads U-13 from the profile and reports a non-default causale', () => {
    const custom = professional1000(business(), {}, rf01Professional({ withholding: { type: 'RT01', rate: '20.00', causale: 'M' } }));
    expect(custom.invoice!.withholding_taxes[0]!.causale).toBe('M');
    expect(custom.defaults_applied.find(entry => entry.rule === 'withholding.causale')!.setting).toEqual({ value: 'M', is_default: false, verified_by_accountant: false });
    expect(custom.warnings).toContainEqual(expect.objectContaining({ code: 'fiscal.uncertain_default', uncertainty: 'U-13', params: expect.objectContaining({ value: 'M', is_default: false }) }));
    const verified: UncertaintyChoices = { 'U-13': { verified_by_accountant: true } };
    expect(derive(invoice([fee('1000.00')]), context(rf01Professional(), { settings: verified })).warnings.map(issue => issue.uncertainty)).not.toContain('U-13');
  });

  it('turns the cassa off per invoice, and refuses it where the profile has none', () => {
    const off = professional1000(business(), { overrides: { social_security: { recharge: false } } });
    expect(off.invoice!.social_security).toEqual([]);
    expect(off.invoice!.withholding_taxes[0]).toMatchObject({ base: '1000.00', amount: '200.00' });
    expect(off.invoice!.totals).toMatchObject({ document_total: '1220.00', amount_payable: '1020.00' });
    expect(codes(professional1000(business(), { overrides: { social_security: { recharge: true } } }, soleTrader()), 'errors')).toEqual(['social_security.recharge_not_available']);
  });

  it('withholds nothing for a foreign customer, and reverses the withholding on a credit note', () => {
    expect(derive(invoice([fee('1000.00')]), context(rf01Professional(), { customer: foreignBusiness('DE') })).invoice!.withholding_taxes).toEqual([]);
    const note = professional1000(business(), { type: 'credit_note', related_document: { number: '7', date: '2026-11-02' } });
    expect(note.errors).toEqual([]);
    expect(note.invoice).toMatchObject({ document_type: 'TD04', withholding_taxes: [{ amount: '200.00' }], totals: { document_total: '1268.80', amount_payable: '1068.80', revenue_effect: '-1268.80' } });
  });
});

describe('REA and reverse charge (RF01)', () => {
  it('carries the REA of a company in the Registro delle Imprese, and refuses a profile without it', () => {
    const company = srl();
    const result = derive(invoice([fee('100.00')]), context(company));
    expect(result.invoice!.issuer_rea).toEqual(company.rea);
    expect(result.defaults_applied).toContainEqual(expect.objectContaining({ rule: 'issuer.rea', pointer: '/issuer_rea', confidence: 'V' }));
    const { rea: _rea, ...withoutRea } = company;
    expect(derive(invoice([fee('100.00')]), context(withoutRea as CompanyFiscalProfile)).errors).toEqual([expect.objectContaining({ code: 'profile.rea.required', pointer: '/rea', target: 'profile', params: { legal_form: 'srl' } })]);
    // A professional is not in the Registro delle Imprese.
    expect(derive(invoice([fee('100.00')]), context(rf01Professional())).invoice).not.toHaveProperty('issuer_rea');
  });

  it('derives an N6.x sale with the "Inversione contabile" Causale and the norm in the riepilogo', () => {
    const vat = { rate: '0.00', nature: 'N6.3', legal_reference: 'Inversione contabile art. 17 c. 6 lett. a) DPR 633/1972' };
    const result = derive(invoice([fee('5000.00', { description: 'Subappalto opere murarie', vat })]), context(srl()));
    expect(result.errors).toEqual([]);
    const doc = result.invoice!;
    expect(doc.vat_summary).toEqual([{ rate: '0.00', nature: 'N6.3', taxable_amount: '5000.00', vat_amount: '0.00', legal_reference: vat.legal_reference }]);
    expect(doc.notes).toEqual([{ text: 'Inversione contabile', derived: true, derived_by: 'reverse_charge_wording', causale: ['Inversione contabile'] }]);
    expect(doc.stamp_duty.applies).toBe(false);
    expect(doc.totals.document_total).toBe('5000.00');
    expect(result.defaults_applied).toContainEqual(expect.objectContaining({ rule: 'vat.reverse_charge_annotation', pointer: '/notes/0' }));
    for (const again of [invoiceToInput(doc), doc]) expect(derive(again, context(srl())).invoice).toEqual(doc);
  });

  it('refuses an N6.x line without its norm, once', () => {
    const result = derive(invoice([fee('5000.00', { vat: { rate: '0.00', nature: 'N6.7' } })]), context(srl()));
    expect(result.errors).toEqual([expect.objectContaining({ code: 'vat.reverse_charge_reference_required', pointer: '/lines/0/vat/legal_reference', params: { nature: 'N6.7', example: 'Art. 17 c. 6 lett. a) DPR 633/1972' } })]);
    expect(result.errors[0]!.message.it).toContain('Art. 17 c. 6 lett. a) DPR 633/1972');
    expect(codes(result, 'warnings')).not.toContain('vat.nature_reference_missing');
  });

  it('guards 00420: an N6.x riepilogo group with split-payment chargeability', () => {
    const group = (nature: 'N6.3' | 'N4', esigibilita: 'I' | 'S') => ({ rate: '0.00', nature, esigibilita, taxable_amount: '100.00', vat_amount: '0.00' });
    expect(reverseChargeSplitPayment([group('N4', 'S'), group('N6.3', 'I'), group('N6.3', 'S')])).toEqual([2]);
  });
});

describe('a forfettario\'s services to EU businesses (FISC-04)', () => {
  it('follows the U-05 and U-20 choices: N2.1 on the lines and the recharge, no annotation', () => {
    const profile = forfettarioProfessional({ eu_services_nature: 'N2.1', eu_services_reverse_charge_note: false }, { cockpit: { vies_registered: true } });
    const result = derive(invoice([fee('1500.00')]), context(profile, { customer: foreignBusiness('FR') }));
    expect(result.errors).toEqual([]);
    const doc = result.invoice!;
    expect(doc.lines[0]!.vat).toEqual({ rate: '0.00', nature: 'N2.1' });
    expect(doc.social_security[0]!.vat).toEqual({ rate: '0.00', nature: 'N2.1' });
    expect(doc.vat_summary.map(group => [group.nature, group.taxable_amount])).toEqual([['N2.1', '1560.00'], ['N2.2', '2.00']]);
    expect(doc.stamp_duty).toMatchObject({ applies: true, trigger_base: '1560.00' });
    expect(doc.notes.map(note => note.derived_by)).toEqual(['regime_wording', 'no_withholding_wording']);
    expect(result.defaults_applied.find(entry => entry.rule === 'regime.rf19.eu_reverse_charge_wording')).toMatchObject({ pointer: '/notes', value: false, setting: { value: false, is_default: false } });
    expect(result.defaults_applied.find(entry => entry.rule === 'regime.rf19.eu_services_nature')!.explanation.en).toContain('N2.1');
    // Registered in VIES: only the Intrastat advisory remains.
    expect(codes(result, 'warnings').filter(code => code.startsWith('eu_b2b.'))).toEqual(['eu_b2b.intrastat_services']);
    for (const again of [invoiceToInput(doc), doc]) expect(derive(again, context(profile, { customer: foreignBusiness('FR') })).invoice).toEqual(doc);
  });

  it('keeps an explicit Natura on a line, and asks nothing for a business outside the EU or a consumer', () => {
    const explicit = derive(invoice([fee('500.00', { vat: { rate: '0.00', nature: 'N2.2' } })]), context(forfettarioProfessional({ eu_services_nature: 'N2.1' }), { customer: foreignBusiness('ES') }));
    expect(explicit.invoice!.lines[0]).toMatchObject({ vat: { rate: '0.00', nature: 'N2.2' }, vat_source: 'input' });
    for (const country of ['CH', 'US', 'GB']) {
      const outside = derive(invoice([fee('500.00')]), context(forfettarioProfessional(), { customer: foreignBusiness(country) }));
      expect(codes(outside, 'warnings').filter(code => code.startsWith('eu_b2b.'))).toEqual([]);
      expect(outside.defaults_applied.map(entry => entry.rule)).not.toContain('regime.rf19.eu_services_nature');
    }
  });

  it('has an IT and EN explanation, a source and a register ID for every new rule', () => {
    for (const id of ['withholding.professional', 'withholding.causale', 'withholding.base', 'withholding.customer_not_agent', 'withholding.override', 'social_security.cassa_professional', 'issuer.rea', 'vat.reverse_charge_annotation', 'regime.rf19.eu_services_nature', 'regime.rf19.eu_reverse_charge_wording'] as const) {
      const rule = DERIVATION_RULES[id];
      expect(rule.explanation.it.length, id).toBeGreaterThan(20);
      expect(rule.explanation.en.length, id).toBeGreaterThan(20);
      expect(rule.source_url, id).toMatch(/^https:\/\//);
      if (rule.confidence === 'U') expect('uncertainty' in rule, id).toBe(true);
    }
  });
});

describe('a forfettario\'s EU services: the recharge follows its services, and a draft follows its context (review round 1)', () => {
  const n21 = forfettarioProfessional({ eu_services_nature: 'N2.1' });

  it('puts the recharge in the Natura of the fees, not the U-05 choice, and records a U-05 Natura on a block too', () => {
    // An explicit N2.2 line: the recharge on it is N2.2 as well, and nothing is N2.1.
    const explicit = derive(invoice([fee('1500.00', { vat: { rate: '0.00', nature: 'N2.2' } })]), context(n21, { customer: foreignBusiness('DE') }));
    expect(explicit.errors).toEqual([]);
    expect(explicit.invoice!.social_security.map(entry => [entry.vat, entry.amount])).toEqual([[{ rate: '0.00', nature: 'N2.2' }, '60.00']]);
    expect(explicit.invoice!.vat_summary.map(group => [group.nature, group.taxable_amount])).toEqual([['N2.2', '1562.00']]);
    // A defaulted N2.1 line and an explicit N2.2 line: one block per Natura, each on its own services.
    const mixed = derive(invoice([fee('1000.00'), fee('500.00', { vat: { rate: '0.00', nature: 'N2.2' } })]), context(n21, { customer: foreignBusiness('DE') }));
    expect(mixed.errors).toEqual([]);
    const doc = mixed.invoice!;
    expect(doc.social_security.map(entry => [entry.vat.nature, entry.base, entry.amount])).toEqual([['N2.1', '1000.00', '40.00'], ['N2.2', '500.00', '20.00']]);
    expect(doc.vat_summary.map(group => [group.nature, group.taxable_amount, group.legal_reference])).toEqual([
      ['N2.1', '1040.00', 'Operazione non soggetta art. 7-ter DPR 633/1972'],
      ['N2.2', '522.00', 'Art. 1 c.54-89 L.190/2014 - regime forfettario'],
    ]);
    expect(doc.totals).toMatchObject({ document_total: '1562.00', social_security: '60.00' });
    expect(totalsAreConsistent(doc.totals)).toBe(true);
    // Every U-05 Natura is recorded where it lands: the defaulted line, its block and the N2.1 reference.
    expect(mixed.defaults_applied.filter(entry => entry.uncertainty === 'U-05').map(entry => [entry.rule, entry.pointer])).toEqual([
      ['regime.rf19.eu_services_nature', '/lines/0/vat'],
      ['regime.rf19.eu_services_nature', '/social_security/0/vat'],
      ['regime.rf19.eu_services_riferimento_normativo', '/vat_summary/0/legal_reference'],
    ]);
    expect(mixed.warnings).toContainEqual(expect.objectContaining({ code: 'fiscal.uncertain_default', uncertainty: 'U-05', params: expect.objectContaining({ value: 'N2.1', is_default: false }) }));
    // As a line (U-06), one recharge line per Natura.
    const asLines = derive(invoice([fee('1000.00'), fee('500.00', { vat: { rate: '0.00', nature: 'N2.2' } })]), context(n21, { customer: foreignBusiness('DE'), settings: { 'U-06': { value: 'line' } } })).invoice!;
    expect(asLines.lines.map(line => [line.kind, line.vat.nature, line.amount])).toEqual([
      ['standard', 'N2.1', '1000.00'], ['standard', 'N2.2', '500.00'], ['social_security_recharge', 'N2.1', '40.00'], ['social_security_recharge', 'N2.2', '20.00'], ['stamp_duty_recharge', 'N2.2', '2.00'],
    ]);
    expect(asLines.totals.document_total).toBe('1562.00');
  });

  it('explains the recharge without naming a Natura, and cites art. 7-ter for an explicit N2.1 outside the EU', () => {
    expect(DERIVATION_RULES['social_security.inps_recharge'].explanation.en).not.toContain('N2.2');
    const swiss = derive(invoice([fee('500.00', { vat: { rate: '0.00', nature: 'N2.1' } })]), context(forfettarioProfessional(), { customer: foreignBusiness('CH') }));
    expect(swiss.invoice!.vat_summary[0]).toMatchObject({ nature: 'N2.1', legal_reference: 'Operazione non soggetta art. 7-ter DPR 633/1972' });
    // Outside the EU there is no U-05 question: the reference is recorded without it.
    expect(swiss.defaults_applied.find(entry => entry.rule === 'regime.rf19.eu_services_riferimento_normativo')).not.toHaveProperty('uncertainty');
  });

  it('follows a change of customer or U-05 through the canonical input and the representation alike', () => {
    const cases: Array<[CompanyFiscalProfile, Party, CompanyFiscalProfile, Party]> = [
      [n21, business(), n21, foreignBusiness('DE')],
      [forfettarioProfessional(), foreignBusiness('DE'), n21, foreignBusiness('DE')],
      [n21, foreignBusiness('DE'), forfettarioProfessional(), foreignBusiness('DE')],
      [n21, foreignBusiness('DE'), n21, business()],
      [n21, foreignBusiness('DE'), n21, foreignBusiness('CH')],
      [n21, foreignBusiness('CH'), n21, foreignBusiness('FR')],
    ];
    for (const [beforeProfile, beforeCustomer, afterProfile, afterCustomer] of cases) {
      const label = `${beforeCustomer.type}/${'country' in beforeCustomer ? beforeCustomer.country : 'IT'} -> ${'country' in afterCustomer ? afterCustomer.country : 'IT'}`;
      const draft = derive(invoice([fee('1500.00')]), context(beforeProfile, { customer: beforeCustomer })).invoice!;
      const after = context(afterProfile, { customer: afterCustomer });
      const fresh = derive(invoice([fee('1500.00')]), after);
      expect(fresh.errors, label).toEqual([]);
      for (const again of [invoiceToInput(draft), draft]) {
        const result = derive(again, after);
        expect(result.invoice, label).toEqual(fresh.invoice);
        expect(result.errors, label).toEqual([]);
      }
    }
    // An edited Natura is still explicit, so it is checked: N2.1 for an Italian customer is refused (PR-09).
    const draft = derive(invoice([fee('1500.00')]), context(n21, { customer: business() })).invoice!;
    const edited = { ...draft, lines: [{ ...draft.lines[0]!, vat: { rate: '0.00', nature: 'N2.1' } }] };
    expect(codes(derive(edited, context(n21, { customer: business() })), 'errors')).toEqual(['regime.rf19.nature_requires_foreign_customer']);
  });

  it('says "register first" when the profile says the company is not in VIES', () => {
    const result = derive(invoice([fee('1500.00')]), context(forfettarioProfessional({}, { cockpit: { vies_registered: false } }), { customer: foreignBusiness('DE') }));
    const vies = result.warnings.find(issue => issue.code === 'eu_b2b.vies_registration')!;
    expect(vies.params).toMatchObject({ vies_registered: false, reason: 'not_registered' });
    expect(vies.message.en).toContain('Your profile says you are not registered in VIES');
    expect(vies.message.it).toContain('non sei iscritto al VIES');
    expect(result.warnings.find(issue => issue.code === 'eu_b2b.intrastat_services')!.message.en).toContain('Check the periodicity and thresholds in force with your commercialista.');
  });
});

describe('RF01 withholding and cassa checks (review round 1)', () => {
  const rt01 = { type: 'RT01', rate: '20.00', causale: 'A' } as const;
  const n1 = (amount: string) => fee(amount, { description: 'Diritti anticipati', vat: { rate: '0.00', nature: 'N1', legal_reference: 'Escluso art. 15 DPR 633/1972' } });
  const n21 = (amount: string) => fee(amount, { vat: { rate: '0.00', nature: 'N2.1', legal_reference: 'Art. 7-ter DPR 633/1972' } });

  it('checks the type of the invoice\'s own withholding against the issuer: RT01 persone fisiche, RT02 persone giuridiche', () => {
    const company = derive(invoice([fee('100.00')], { overrides: { withholding: [rt01] } }), context(srl()));
    expect(company.errors).toEqual([expect.objectContaining({ code: 'withholding.type_mismatch', pointer: '/overrides/withholding/0/type', params: { type: 'RT01', expected: 'RT02', legal_form: 'srl', reason: 'legal_person' } })]);
    expect(company.errors[0]!.message.en).toContain('RT02 (legal persons)');
    expect(derive(invoice([fee('100.00')], { overrides: { withholding: [{ ...rt01, type: 'RT02' }] } }), context(srl())).errors).toEqual([]);
    // A partnership has no legal personality: RT01 is unusual, not refused.
    const partnership = derive(invoice([fee('100.00')], { overrides: { withholding: [rt01] } }), context(companyFiscalProfileSchema.parse({ ...srl(), legal_form: 'snc' })));
    expect(partnership.errors).toEqual([]);
    expect(partnership.warnings).toContainEqual(expect.objectContaining({ code: 'withholding.type_unusual', pointer: '/overrides/withholding/0/type', target: 'input', params: { type: 'RT01', expected: 'RT02', legal_form: 'snc' } }));
    // A studio associato may use either type; the contribution types (RT03-RT06) are never checked.
    expect(codes(professional1000(business(), { overrides: { withholding: [rt01] } }, studioAssociato('RT02')), 'errors')).toEqual([]);
    expect(withholdingTypeCheck('srl', 'RT04')).toBeUndefined();
    expect(withholdingTypeCheck('cooperative', 'RT01')).toMatchObject({ severity: 'error', expected: 'RT02' });
    expect(withholdingTypeCheck('association', 'RT01')).toMatchObject({ severity: 'warning' });
  });

  it('warns when the invoice\'s own withholding is toward a customer that is not a withholding agent', () => {
    for (const [customer, line] of [[individual(), fee('1000.00')], [foreignBusiness('DE'), n21('1000.00')]] as const) {
      const result = derive(invoice([line], { overrides: { withholding: [rt01] } }), context(rf01Professional(), { customer }));
      expect(result.errors, customer.type).toEqual([]);
      expect(result.warnings, customer.type).toContainEqual(expect.objectContaining({ code: 'withholding.override_customer_not_agent', pointer: '/overrides/withholding', target: 'input', params: { customer_type: customer.type }, source_url: expect.stringContaining('600~art23') }));
    }
    expect(codes(professional1000(business(), { overrides: { withholding: [rt01] } }), 'warnings')).not.toContain('withholding.override_customer_not_agent');
    // `[]` withholds nothing, so there is nothing to warn about.
    expect(codes(professional1000(individual(), { overrides: { withholding: [] } }), 'warnings')).not.toContain('withholding.override_customer_not_agent');
  });

  it('carries no DatiRitenuta and no cassa without a fee, and says why', () => {
    for (const lines of [[n1('100.00')], [fee('80.00', { description: 'Trasferta', kind: 'expense_reimbursement_analytic', traceable_payment: true })]]) {
      const result = derive(invoice(lines), context(rf01Professional()));
      expect(result.errors).toEqual([]);
      expect(result.invoice).toMatchObject({ withholding_taxes: [], social_security: [], totals: { withholding: '0.00' } });
      expect(result.invoice!.lines.every(line => line.withholding === false)).toBe(true);
      expect(result.defaults_applied).toContainEqual(expect.objectContaining({ rule: 'withholding.no_fees', pointer: '/withholding_taxes', value: { base: '0.00' } }));
      const rules = result.defaults_applied.map(entry => entry.rule);
      for (const rule of ['withholding.professional', 'withholding.base', 'social_security.cassa_professional'] as const) expect(rules, rule).not.toContain(rule);
    }
    // An override with no fee is not applied, with a warning; a cassa required with no fee is refused.
    const override = derive(invoice([n1('100.00')], { overrides: { withholding: [rt01] } }), context(soleTrader()));
    expect(override.invoice!.withholding_taxes).toEqual([]);
    expect(override.warnings).toContainEqual(expect.objectContaining({ code: 'withholding.no_fees', pointer: '/overrides/withholding' }));
    const required = derive(invoice([n1('100.00')], { overrides: { social_security: { recharge: true } } }), context(rf01Professional()));
    expect(required.errors).toEqual([expect.objectContaining({ code: 'social_security.recharge_not_available', pointer: '/overrides/social_security/recharge', params: { reason: 'no_fees' } })]);
    expect(required.errors[0]!.message.en).toContain('no fees');
  });

  it('refuses a 0.00 withholding rate, and a withholding above the document total', () => {
    const zero = professional1000(business(), { overrides: { withholding: [{ ...rt01, rate: '0.00' }] } });
    expect(zero.invoice).toBeUndefined();
    expect(zero.errors).toEqual([expect.objectContaining({ code: 'invalid_rate_zero', pointer: '/overrides/withholding/0/rate' })]);
    const over = professional1000(business(), { overrides: { withholding: [{ ...rt01, rate: '100.00' }, { type: 'RT03', rate: '100.00', causale: 'A' }] } });
    expect(over.errors).toEqual([expect.objectContaining({ code: 'withholding.exceeds_total', pointer: '/overrides/withholding', target: 'input', params: { withholding: '2000.00', document_total: '1268.80' } })]);
  });

  it('always puts the 4% INPS recharge (TC22) in the withholding base: it is part of the fee', () => {
    const gs = rf01Professional({ cassa: { type: 'TC22', rate: '4.00', withholding_on_cassa: false } }, { social_security: { scheme: 'gestione_separata' } });
    const result = professional1000(business(), {}, gs);
    expect(result.errors).toEqual([]);
    expect(result.invoice!.social_security).toEqual([expect.objectContaining({ type: 'TC22', amount: '40.00', withholding: true })]);
    expect(result.invoice!.withholding_taxes).toEqual([{ type: 'RT01', rate: '20.00', base: '1040.00', amount: '208.00', causale: 'A' }]);
    expect(result.invoice!.totals).toMatchObject({ document_total: '1268.80', amount_payable: '1060.80' });
    expect(result.defaults_applied).toContainEqual(expect.objectContaining({ rule: 'social_security.inps_recharge_withholding', pointer: '/social_security', value: true }));
    // An order cassa's contributo integrativo still follows the profile (the TC04 fixture: no).
    expect(professional1000(business()).invoice!.social_security[0]!.withholding).toBe(false);
  });

  it('tells a professional without a cassa in the profile where to add it when the invoice requires one', () => {
    const gs = companyFiscalProfileSchema.parse({ ...rf01Professional(), social_security: { scheme: 'gestione_separata' }, ordinario: { ...rf01Professional().ordinario!, cassa: undefined } });
    const result = professional1000(business(), { overrides: { social_security: { recharge: true } } }, gs);
    expect(result.errors).toEqual([expect.objectContaining({ code: 'social_security.recharge_not_available', params: { reason: 'rf01_profile', regime: 'RF01', profile_pointer: '/ordinario/cassa' } })]);
    expect(result.errors[0]!.message.en).toBe('Under the standard regime, add the 4% INPS recharge or your cassa in the company settings first (pension-fund data).');
    // A business activity has none: the general message.
    const trader = professional1000(business(), { overrides: { social_security: { recharge: true } } }, soleTrader());
    expect(trader.errors[0]).not.toHaveProperty('params');
  });

  it('reports a `withholding` sent back that differs from the computed one: the base is not editable per line', () => {
    const doc = professional1000(business()).invoice!;
    const ctx = context(rf01Professional(), { customer: business() });
    expect(codes(derive(doc, ctx), 'warnings')).not.toContain('line.output_field_ignored');
    const edited = derive({ ...doc, lines: [{ ...doc.lines[0]!, withholding: false }] }, ctx);
    expect(edited.warnings).toContainEqual(expect.objectContaining({ code: 'line.output_field_ignored', pointer: '/lines/0/withholding', target: 'input', params: { field: 'withholding', sent: false, computed: true } }));
    expect(edited.invoice!.lines[0]!.withholding).toBe(true);
  });
});

describe('REA, reverse charge and dates (review round 1)', () => {
  it('never carries a REA on a studio associato\'s invoice, and the profile refuses one', () => {
    const withRea = { ...studioAssociato('RT01'), rea: srl().rea };
    const parsed = companyFiscalProfileSchema.safeParse(withRea);
    expect(parsed.success).toBe(false);
    expect(parsed.error!.issues.map(issue => [issue.message, issue.path.join('/')])).toEqual([['profile.rea.not_applicable', 'rea']]);
    const result = derive(invoice([fee('1000.00')]), context(withRea as CompanyFiscalProfile));
    expect(result.invoice).not.toHaveProperty('issuer_rea');
    expect(result.defaults_applied.map(entry => entry.rule)).not.toContain('issuer.rea');
  });

  it('refuses reverse charge toward a private person, an entity without a VAT number, or a party abroad', () => {
    const vat = { rate: '0.00', nature: 'N6.3', legal_reference: 'Art. 17 c. 6 lett. a) DPR 633/1972' };
    for (const customer of [individual(), condominium(), foreignBusiness('DE')]) {
      const result = derive(invoice([fee('1000.00', { vat })]), context(srl(), { customer }));
      expect(result.errors, customer.type).toEqual([expect.objectContaining({ code: 'vat.reverse_charge_customer_not_taxable', pointer: '/lines/0/vat/nature', target: 'input', params: { nature: 'N6.3', customer_type: customer.type } })]);
    }
    expect(derive(invoice([fee('1000.00', { vat })]), context(srl(), { customer: business() })).errors).toEqual([]);
  });

  it('words the reverse-charge help and takes its source by invoice date: no DPR 633/1972 article from 2027', () => {
    const day = '2027-01-20';
    const ctx = context(srl(), { today: day });
    const missing = derive(invoice([fee('5000.00', { vat: { rate: '0.00', nature: 'N6.7' } })], { date: day }), ctx);
    expect(missing.errors).toEqual([expect.objectContaining({ code: 'vat.reverse_charge_reference_required', params: { nature: 'N6.7', reason: 'tu_iva' } })]);
    expect(missing.errors[0]!.message.it).not.toContain('DPR 633');
    expect(missing.errors[0]!.message.en).toContain('TU IVA (D.Lgs. 10/2026)');
    const given = derive(invoice([fee('5000.00', { vat: { rate: '0.00', nature: 'N6.7', legal_reference: 'Inversione contabile, norma verificata dal commercialista' } })], { date: day }), ctx);
    expect(given.errors).toEqual([]);
    expect(given.defaults_applied.find(entry => entry.rule === 'vat.reverse_charge_annotation')!.source_url).toBe(rulePackFor(day).vat.reverse_charge_annotation.source_url);
    expect(rulePackFor(day).vat.reverse_charge_annotation.source_url).not.toBe(DERIVATION_RULES['vat.reverse_charge_annotation'].source_url);
    // A 2027 forfettario's N2.1 reference takes the 2027 pack's source (the TU IVA).
    const eu = derive(invoice([fee('1500.00')], { date: day }), context(forfettarioProfessional({ eu_services_nature: 'N2.1' }), { today: day, customer: foreignBusiness('DE') }));
    expect(eu.errors).toEqual([]);
    expect(eu.defaults_applied.find(entry => entry.rule === 'regime.rf19.eu_services_riferimento_normativo')!.source_url).toBe(rulePackFor(day).forfettario.eu_services_riferimento_normativo.source_url);
  });
});

import fc from 'fast-check';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import {
  companyFiscalProfileSchema, createPresetProfile, DERIVATION_RULES, derive, invoiceInputSchema, uncertaintyChoicesSchema, derivationFingerprint, invoiceToInput, isDerivationStale, rulePackFor, solveTargetTotal, splitCausale, sumAmounts, totalsAreConsistent, uncertaintyIds,
  type DeriveContext, type DeriveResult, type UncertaintyChoices,
} from '../src/index.js';
import { business, condominium, context, fee, foreignBusiness, foreignConsumer, forfettarioProfessional, forfettarioTrader, individual, invoice, rf01Professional, soleTrader, srl, studioAssociato, TODAY } from './fixtures/invoice.js';

const codes = (result: DeriveResult, severity: 'errors' | 'warnings') => result[severity].map(issue => issue.code);
const uncertainties = (result: DeriveResult) => [...new Set(result.defaults_applied.flatMap(entry => (entry.uncertainty ? [entry.uncertainty] : [])))].sort();
const forfettario1500 = (settings: Parameters<typeof forfettarioProfessional>[0] = {}, extra: Record<string, unknown> = {}) =>
  derive(invoice([fee('1500.00')], extra), context(forfettarioProfessional(settings)));

describe('golden cases (plan §8.2 PR-09)', () => {
  it('forfettario 1,500 euro with TC22 4%, U-19 exclude: recharge line, cassa 60.00, riepilogo 1,562.00, trigger 1,560.00, total 1,562.00', () => {
    const { invoice: result, errors } = forfettario1500();
    expect(errors).toEqual([]);
    expect(result!.lines.map(line => [line.description, line.amount, line.derived, line.vat])).toEqual([
      ['Sviluppo applicazione web', '1500.00', false, { rate: '0.00', nature: 'N2.2' }],
      ['Rimborso imposta di bollo', '2.00', true, { rate: '0.00', nature: 'N2.2' }],
    ]);
    expect(result!.lines[1]).toMatchObject({ kind: 'stamp_duty_recharge', derived_by: 'stamp_duty', counts_as_revenue: true });
    expect(result!.social_security).toEqual([{ type: 'TC22', rate: '4.00', base: '1500.00', amount: '60.00', vat: { rate: '0.00', nature: 'N2.2' }, withholding: false, encoding: 'cassa_block' }]);
    expect(result!.vat_summary).toEqual([{ rate: '0.00', nature: 'N2.2', taxable_amount: '1562.00', vat_amount: '0.00', legal_reference: 'Art. 1 c.54-89 L.190/2014 - regime forfettario' }]);
    expect(result!.stamp_duty).toEqual({ applies: true, virtual: true, amount: '2.00', threshold: '77.47', trigger_base: '1560.00', charged_to_customer: true, included_in_total: true });
    expect(result!.totals).toEqual({ lines: '1500.00', social_security: '60.00', stamp_duty_recharge: '2.00', taxable: '1562.00', vat: '0.00', document_total: '1562.00', withholding: '0.00', amount_payable: '1562.00', revenue_effect: '1562.00' });
    expect(result!.notes.map(note => note.derived_by)).toEqual(['regime_wording', 'no_withholding_wording']);
    expect(result).toMatchObject({ tax_regime: 'RF19', document_type: 'TD01', type: 'invoice', rules_version: 'it-2026.1+sdi-1.8.4', withholding_taxes: [] });
  });

  it('the same with U-19 include: cassa 60.08, total 1,562.08', () => {
    const { invoice: result, errors } = forfettario1500({ recharge_in_social_security_base: true });
    expect(errors).toEqual([]);
    expect(result!.social_security[0]).toMatchObject({ base: '1502.00', amount: '60.08' });
    expect(result!.vat_summary[0]!.taxable_amount).toBe('1562.08');
    expect(result!.totals.document_total).toBe('1562.08');
  });

  it('the same with absorb: total 1,560.00 and a U-03 warning', () => {
    const result = forfettario1500({ stamp_duty_policy: 'absorb' });
    expect(result.invoice!.lines).toHaveLength(1);
    expect(result.invoice!.stamp_duty).toMatchObject({ applies: true, charged_to_customer: false, included_in_total: false });
    expect(result.invoice!.totals.document_total).toBe('1560.00');
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: 'stamp_duty.absorbed', uncertainty: 'U-03' }));
  });

  it('a 70 euro invoice has no stamp duty; 76 euro + 4% (79.04) has it with U-04, and not without', () => {
    const at = (amount: string, choices?: UncertaintyChoices) => derive(invoice([fee(amount)]), context(forfettarioProfessional(), { settings: choices })).invoice!;
    expect(at('70.00').stamp_duty).toMatchObject({ applies: false, trigger_base: '72.80' });
    expect(at('70.00').totals.document_total).toBe('72.80');
    const included = at('76.00');
    expect(included.stamp_duty).toMatchObject({ applies: true, trigger_base: '79.04' });
    expect(included.totals.document_total).toBe('81.04');
    const decisive = derive(invoice([fee('76.00')]), context(forfettarioProfessional()));
    expect(decisive.warnings).toContainEqual(expect.objectContaining({ code: 'stamp_duty.social_security_decisive', uncertainty: 'U-04' }));
    expect(at('76.00', { 'U-04': { value: 'exclude' } }).stamp_duty).toMatchObject({ applies: false, trigger_base: '76.00' });
  });

  it('an advance deduction of -500 on 2,000 gives correct, positive totals', () => {
    const { invoice: result, errors } = derive(invoice([fee('2000.00'), fee('-500.00', { description: 'Acconto già fatturato' })]), context(forfettarioProfessional()));
    expect(errors).toEqual([]);
    expect(result!.lines.map(line => line.amount)).toEqual(['2000.00', '-500.00', '2.00']);
    expect(result!.social_security[0]).toMatchObject({ base: '1500.00', amount: '60.00' });
    expect(result!.stamp_duty.trigger_base).toBe('1560.00');
    expect(result!.totals).toMatchObject({ lines: '1500.00', taxable: '1562.00', document_total: '1562.00' });
  });

  it('a 2027-01-02 invoice keeps the 2026 wording (U-01 default), with one company banner', () => {
    const day = '2027-01-02';
    const result = derive(invoice([fee('1500.00')], { date: day }), context(forfettarioProfessional(), { rules: rulePackFor(day), today: day }));
    expect(result.errors).toEqual([]);
    expect(result.invoice!.notes[0]!.text).toBe('Operazione effettuata in regime forfettario ai sensi dell\'articolo 1, commi da 54 a 89, della Legge n. 190/2014 e successive modificazioni');
    expect(result.invoice!.notes[0]!.text).toContain('forfettario');
    expect(result.invoice!.rules_version).toBe('it-2027.1+sdi-1.8.4');
    expect(result.defaults_applied.filter(entry => entry.uncertainty === 'U-01').map(entry => entry.pointer)).toEqual(['/vat_summary/0/legal_reference', '/notes/0', '/notes/1']);
    const banners = result.warnings.filter(issue => issue.display === 'company_banner');
    expect(banners).toEqual([expect.objectContaining({ code: 'regime.rf19.wording_2027', uncertainty: 'U-01' })]);
    // The commercialista chose the dual citation: no banner, the TUIR text, spelling unchanged.
    const dual = derive(invoice([fee('1500.00')], { date: day }), context(forfettarioProfessional(), { rules: rulePackFor(day), today: day, settings: { 'U-01': { value: 'dual_citation', verified_by_accountant: true } } }));
    expect(dual.invoice!.notes[0]!.text).toContain('articoli da 232 a 243 del TUIR');
    expect(dual.invoice!.notes[0]!.text).toContain('forfettario');
    expect(dual.warnings.filter(issue => issue.display === 'company_banner')).toEqual([]);
  });

  it('SRL 1,200 + 4 × 85 at 22%: total 1,878.80', () => {
    const { invoice: result, errors } = derive(invoice([fee('1200.00'), fee('85.00', { quantity: '4', description: 'Ore di assistenza' })]), context(srl()));
    expect(errors).toEqual([]);
    expect(result!.lines.map(line => [line.amount, line.vat, line.vat_source])).toEqual([['1200.00', { rate: '22.00' }, 'default'], ['340.00', { rate: '22.00' }, 'default']]);
    expect(result!.vat_summary).toEqual([{ rate: '22.00', esigibilita: 'I', taxable_amount: '1540.00', vat_amount: '338.80' }]);
    expect(result!.totals).toMatchObject({ taxable: '1540.00', vat: '338.80', document_total: '1878.80', amount_payable: '1878.80' });
    expect(result!.notes).toEqual([]);
    expect(result!.stamp_duty.applies).toBe(false);
  });

  it('a forfettario line with 22% VAT is regime.rf19.vat_forbidden, kept as given so a round trip refuses it again', () => {
    const result = derive(invoice([fee('1500.00', { vat: { rate: '22.00' } })]), context(forfettarioProfessional()));
    expect(result.errors).toContainEqual(expect.objectContaining({ code: 'regime.rf19.vat_forbidden', pointer: '/lines/0/vat/rate', target: 'input' }));
    expect(result.invoice!.lines[0]).toMatchObject({ vat: { rate: '22.00' }, vat_source: 'input' });
    for (const again of [invoiceToInput(result.invoice!), result.invoice!]) expect(codes(derive(again, context(forfettarioProfessional())), 'errors')).toEqual(codes(result, 'errors'));
  });

  it('a health professional invoicing a private patient is sdi_blocked (paper_health)', () => {
    const result = derive(invoice([fee('80.00', { description: 'Seduta' })]), context(forfettarioProfessional({}, { health_professional: true }), { customer: individual() }));
    expect(result.invoice).toMatchObject({ sdi_blocked: true, document_channel: 'paper_health', stamp_duty: { applies: true, virtual: false } });
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: 'delivery.sdi_blocked_health', uncertainty: 'U-18' }));
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: 'stamp_duty.paper_document' }));
    // A business customer of the same professional is not blocked.
    expect(derive(invoice([fee('80.00')]), context(forfettarioProfessional({}, { health_professional: true }))).invoice!.sdi_blocked).toBe(false);
  });

  it('expected_total 1500.00 on the first case is total_mismatch, with the breakdown', () => {
    const result = forfettario1500({}, { expected_total: '1500.00' });
    expect(result.errors).toEqual([expect.objectContaining({
      code: 'total_mismatch', pointer: '/expected_total',
      params: { expected: '1500.00', computed: '1562.00', breakdown: { lines: '1500.00', social_security: '60.00', stamp_duty_recharge: '2.00', vat: '0.00', withholding: '0.00', document_total: '1562.00' } },
    })]);
    expect(forfettario1500({}, { expected_total: '1562.00' }).errors).toEqual([]);
  });

  it('target_total 1562.00 solves the unit price 1500.00', () => {
    const solved = solveTargetTotal(invoice([fee('1.00')]), context(forfettarioProfessional()), '1562.00');
    expect(solved).toMatchObject({ ok: true, unit_price: '1500.00' });
    if (solved.ok) expect(solved.result.invoice!.totals.document_total).toBe('1562.00');
    // An SRL at 22%: 1,000.00 is 1,220.00.
    expect(solveTargetTotal(invoice([fee('1.00')]), context(srl()), '1220.00')).toMatchObject({ ok: true, unit_price: '1000.00' });
    // A fractional quantity needs a price with more than 2 decimals.
    const third = solveTargetTotal(invoice([fee('1.00', { quantity: '3' })]), context(srl()), '1220.00');
    expect(third.ok && third.result.invoice!.totals.document_total).toBe('1220.00');
  });

  it('target_total reports the nearest totals when no price reaches it, and needs a single line', () => {
    // Crossing the stamp-duty threshold adds 2 euro: the totals jump from 77.47 (74.49) to 79.48 (74.50).
    const unreachable = solveTargetTotal(invoice([fee('1.00')]), context(forfettarioProfessional()), '78.30');
    expect(unreachable.ok).toBe(false);
    if (!unreachable.ok) expect(unreachable.error).toMatchObject({ code: 'target_total_unreachable', params: { target: '78.30' } });
    const two = solveTargetTotal(invoice([fee('1.00'), fee('2.00')]), context(forfettarioProfessional()), '100.00');
    expect(two).toMatchObject({ ok: false, error: { code: 'target_total_single_line' } });
  });

  it('records the register ID of every [U] default it applies', () => {
    const scenarios: DeriveResult[] = [
      forfettario1500(),
      forfettario1500({ stamp_duty_policy: 'absorb' }),
      derive(invoice([fee('500.00')]), context(forfettarioTrader())),
      derive(invoice([fee('500.00')]), context(forfettarioProfessional({}, { foreign_consumer_placeholder: '99999999999' }), { customer: foreignConsumer() })),
      derive(invoice([fee('500.00')], { date: '2027-01-02' }), context(forfettarioProfessional(), { rules: rulePackFor('2027-01-02'), today: '2027-01-02' })),
      derive(invoice([fee('500.00')], { type: 'credit_note', related_document: { number: '1', date: '2026-11-02' } }), context(forfettarioProfessional())),
      derive(invoice([fee('80.00')]), context(forfettarioProfessional({}, { health_professional: true }), { customer: individual() })),
    ];
    const seen = new Set<string>();
    for (const result of scenarios) {
      for (const entry of result.defaults_applied) {
        if (entry.confidence === 'U') expect(entry.uncertainty, entry.rule).toMatch(/^U-\d{2}$/);
        if (entry.uncertainty) {
          expect(uncertaintyIds).toContain(entry.uncertainty);
          expect(entry.setting, entry.rule).toBeDefined();
          seen.add(entry.uncertainty);
          // Each one is surfaced to the user, except U-04, whose guard is the explanation unless it decides the outcome.
          if (entry.uncertainty !== 'U-04') expect(result.warnings.map(issue => issue.uncertainty), entry.rule).toContain(entry.uncertainty);
        }
      }
    }
    expect([...seen].sort()).toEqual(['U-01', 'U-02', 'U-03', 'U-04', 'U-06', 'U-14', 'U-18', 'U-19', 'U-22', 'U-23']);
    for (const definition of Object.values(DERIVATION_RULES)) if (definition.confidence === 'U') expect('uncertainty' in definition).toBe(true);
  });

  it('keeps a stable defaults_applied for the first case (snapshot)', () => {
    expect(forfettario1500().defaults_applied.map(({ explanation: _explanation, ...entry }) => entry)).toMatchSnapshot();
  });
});

describe('derivation details', () => {
  it('per-invoice overrides pin the stamp duty and the recharge (API-02), under `overrides` as in the invoice', () => {
    expect(forfettario1500({}, { overrides: { social_security: { recharge: false } } }).invoice!.totals.document_total).toBe('1502.00');
    const absorbed = forfettario1500({}, { overrides: { stamp_duty: { charge_customer: false } } });
    expect(absorbed.invoice!.totals.document_total).toBe('1560.00');
    expect(absorbed.invoice!.overrides).toEqual({ stamp_duty: { charge_customer: false } });
    const trader = derive(invoice([fee('500.00')], { overrides: { social_security: { recharge: true } } }), context(forfettarioTrader()));
    expect(trader.errors.map(issue => [issue.code, issue.pointer])).toEqual([['social_security.recharge_not_available', '/overrides/social_security/recharge']]);
    // The plan's earlier top-level shape is refused, never silently ignored.
    const old = forfettario1500({}, { stamp_duty: { charge_customer: false } });
    expect(old.errors).toEqual([expect.objectContaining({ code: 'unknown_field', pointer: '/stamp_duty/charge_customer', params: { replaced_by: '/overrides/stamp_duty/charge_customer' } })]);
  });

  it('encodes the recharge as a line with U-06 = line, with the same totals', () => {
    const { invoice: result } = derive(invoice([fee('1500.00')]), context(forfettarioProfessional(), { settings: { 'U-06': { value: 'line' } } }));
    expect(result!.lines.map(line => [line.kind, line.amount])).toEqual([['standard', '1500.00'], ['social_security_recharge', '60.00'], ['stamp_duty_recharge', '2.00']]);
    expect(result!.social_security[0]!.encoding).toBe('line');
    expect(result!.totals).toMatchObject({ social_security: '60.00', taxable: '1562.00', document_total: '1562.00' });
  });

  it('puts the recharge line in N1 with U-02 = N1, with its own riepilogo', () => {
    const { invoice: result } = derive(invoice([fee('1500.00')]), context(forfettarioProfessional(), { settings: { 'U-02': { value: 'N1' } } }));
    expect(result!.vat_summary.map(group => [group.nature, group.taxable_amount, group.legal_reference])).toEqual([['N2.2', '1560.00', 'Art. 1 c.54-89 L.190/2014 - regime forfettario'], ['N1', '2.00', 'Esclusa art. 15 DPR 633/1972']]);
    expect(result!.totals.document_total).toBe('1562.00');
  });

  it('prints the c. 67 wording on business invoices per U-23, and not when switched off', () => {
    const trader = derive(invoice([fee('500.00')]), context(forfettarioTrader()));
    expect(trader.invoice!.notes.map(note => note.derived_by)).toEqual(['regime_wording', 'no_withholding_wording']);
    expect(trader.defaults_applied.find(entry => entry.pointer === '/notes/1')).toMatchObject({ rule: 'regime.rf19.no_withholding_wording_business', uncertainty: 'U-23' });
    expect(trader.invoice!.social_security).toEqual([]);
    expect(trader.invoice!.totals.document_total).toBe('502.00');
    const off = forfettarioTrader();
    const without = derive(invoice([fee('500.00')]), context({ ...off, forfettario: { ...off.forfettario!, c67_on_business_invoices: false } }));
    expect(without.invoice!.notes.map(note => note.derived_by)).toEqual(['regime_wording']);
  });

  it('uses the U-22 placeholder for a foreign consumer with no tax ID, and refuses without one', () => {
    const missing = derive(invoice([fee('500.00')]), context(forfettarioProfessional(), { customer: foreignConsumer() }));
    expect(codes(missing, 'errors')).toEqual(['customer.foreign_consumer_placeholder_missing']);
    const withPlaceholder = derive(invoice([fee('500.00')]), context(forfettarioProfessional({}, { foreign_consumer_placeholder: '99999999999' }), { customer: foreignConsumer() }));
    expect(withPlaceholder.invoice).toMatchObject({ customer_tax_ids: { vat: { country: 'DE', id: '99999999999' }, tax_code: '99999999999' }, delivery: { recipient_code: 'XXXXXXX', channel: 'foreign', courtesy_copy: true } });
    expect(withPlaceholder.warnings).toContainEqual(expect.objectContaining({ code: 'customer.foreign_consumer_placeholder', uncertainty: 'U-22' }));
    const own = derive(invoice([fee('500.00')]), context(forfettarioProfessional(), { customer: foreignConsumer('DE-STEUER-1') }));
    expect(own.invoice!.customer_tax_ids).toEqual({ vat: { country: 'DE', id: 'DE-STEUER-1' } });
  });

  it('derives the delivery codes', () => {
    const at = (customer: ReturnType<typeof business>) => derive(invoice([fee('100.00')]), context(srl(), { customer })).invoice!.delivery;
    expect(at(business())).toEqual({ recipient_code: 'RC00000', channel: 'recipient_code', courtesy_copy: false });
    expect(at(business({ delivery: { pec: 'fatture@pec.example.com' } }))).toEqual({ recipient_code: '0000000', pec: 'fatture@pec.example.com', channel: 'pec', courtesy_copy: false });
    expect(at(business({ delivery: { none: true } }))).toEqual({ recipient_code: '0000000', channel: 'none', courtesy_copy: true });
    expect(at(individual())).toEqual({ recipient_code: '0000000', channel: 'none', courtesy_copy: true });
  });

  it('charges a forfettario\'s cassa integrativo at the profile rate, without VAT (N2.2)', () => {
    const base = forfettarioProfessional();
    const psychologist = companyFiscalProfileSchema.parse({ ...base, social_security: { scheme: 'cassa', cassa: 'TC21' }, forfettario: { ...base.forfettario!, inps_recharge: { enabled: false, rate: '4.00' }, cassa: { type: 'TC21', rate: '2.00' } } });
    const { invoice: result, defaults_applied } = derive(invoice([fee('1000.00', { description: 'Consulenza' })]), context(psychologist));
    expect(result!.social_security).toEqual([{ type: 'TC21', rate: '2.00', base: '1000.00', amount: '20.00', vat: { rate: '0.00', nature: 'N2.2' }, withholding: false, encoding: 'cassa_block' }]);
    expect(result!.totals).toMatchObject({ social_security: '20.00', taxable: '1022.00', document_total: '1022.00' });
    expect(defaults_applied).toContainEqual(expect.objectContaining({ rule: 'social_security.cassa', pointer: '/social_security/0' }));
    expect(defaults_applied.map(entry => entry.uncertainty)).not.toContain('U-06');
  });

  it('keeps traceable analytic reimbursements out of revenue and of the recharge base; untraceable ones are fees', () => {
    const { invoice: result, warnings } = derive(invoice([fee('1000.00'), fee('120.00', { description: 'Trasferta Milano', kind: 'expense_reimbursement_analytic', traceable_payment: true }), fee('30.00', { description: 'Taxi', kind: 'expense_reimbursement_analytic' })]), context(forfettarioProfessional()));
    expect(result!.social_security[0]).toMatchObject({ base: '1030.00', amount: '41.20' });
    expect(result!.lines.map(line => line.counts_as_revenue)).toEqual([true, false, true, true]);
    expect(result!.stamp_duty.trigger_base).toBe('1191.20');
    expect(warnings.map(issue => issue.code)).toEqual(expect.arrayContaining(['line.expense_reimbursement_nature', 'line.expense_reimbursement_not_attested']));
  });

  it('refuses any withholding on a forfettario invoice; RF01 withholding, cassa and N6.x are derived (PR-17, see invoice-rf01.test.ts)', () => {
    const withholding = { overrides: { withholding: [{ type: 'RT01', rate: '20.00', causale: 'A' }] } };
    expect(codes(derive(invoice([fee('100.00')], withholding), context(forfettarioProfessional())), 'errors')).toEqual(['regime.rf19.withholding_forbidden']);
    const professional = derive(invoice([fee('100.00')]), context(createPresetProfile('rf01_professional')));
    expect(professional.errors).toEqual([]);
    expect(professional.invoice!.withholding_taxes).toHaveLength(1);
    expect(professional.invoice!.social_security).toHaveLength(1);
  });

  it('handles RF01 zero-rate lines: Natura required, legal reference recommended', () => {
    const missing = derive(invoice([fee('100.00', { vat: { rate: '0.00' } })]), context(srl()));
    expect(missing.errors).toEqual([expect.objectContaining({ code: 'vat.nature_required', pointer: '/lines/0/vat/nature', sdi_code: '00400' })]);
    const exempt = derive(invoice([fee('100.00', { vat: { rate: '0.00', nature: 'N4' } })]), context(srl()));
    expect(exempt.invoice!.vat_summary).toEqual([{ rate: '0.00', nature: 'N4', taxable_amount: '100.00', vat_amount: '0.00' }]);
    expect(exempt.invoice!.stamp_duty).toMatchObject({ applies: true, charged_to_customer: false });
    expect(codes(exempt, 'warnings')).toEqual(expect.arrayContaining(['vat.nature_reference_missing', 'stamp_duty.absorbed']));
    const charged = derive(invoice([fee('100.00', { vat: { rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 DPR 633/1972' } })], { overrides: { stamp_duty: { charge_customer: true } } }), context(srl()));
    expect(charged.invoice!.vat_summary.map(group => [group.nature, group.taxable_amount])).toEqual([['N4', '100.00'], ['N1', '2.00']]);
    expect(codes(charged, 'warnings')).not.toContain('vat.nature_reference_missing');
    expect(derive(invoice([fee('100.00', { vat: { rate: '10.00', nature: 'N4' } })]), context(srl())).errors).toEqual([expect.objectContaining({ code: 'vat.nature_forbidden', sdi_code: '00401' })]);
  });

  it('computes credit notes with a negative revenue effect, and U-14 on their stamp duty, never recharged by default', () => {
    const note = derive(invoice([fee('500.00')], { type: 'credit_note', related_document: { number: '12', date: '2026-11-02' } }), context(forfettarioProfessional()));
    expect(note.errors).toEqual([]);
    expect(note.invoice).toMatchObject({ document_type: 'TD04', totals: { document_total: '520.00', revenue_effect: '-520.00' }, stamp_duty: { applies: true, charged_to_customer: false, included_in_total: false } });
    expect(note.defaults_applied).toContainEqual(expect.objectContaining({ rule: 'stamp_duty.credit_note', uncertainty: 'U-14' }));
    expect(note.defaults_applied).toContainEqual(expect.objectContaining({ rule: 'stamp_duty.credit_note_recharge', uncertainty: 'U-14', value: false, setting: { value: false, is_default: true, verified_by_accountant: false } }));
    expect(codes(derive(invoice([fee('500.00')], { type: 'credit_note' }), context(forfettarioProfessional())), 'errors')).toEqual(['related_document.required']);
    expect(codes(derive(invoice([fee('500.00')], { type: 'credit_note', document_type: 'TD01' }), context(forfettarioProfessional())), 'errors')).toEqual(['document_type.type_mismatch']);
  });

  it('refuses a non-positive invoice total and suggests a credit note', () => {
    expect(codes(derive(invoice([fee('100.00'), fee('-100.00')]), context(srl())), 'errors')).toEqual(['total_not_positive']);
  });

  it('defaults the date to today and needs a rule pack for it', () => {
    const today = derive({ customer: 'cus_01SANDBOX', lines: [fee('100.00')] }, context(srl()));
    expect(today.invoice).toMatchObject({ date: TODAY, date_source: 'today' });
    expect(today.defaults_applied[0]).toMatchObject({ rule: 'invoice.date_today', pointer: '/date' });
    expect(codes(derive(invoice([fee('100.00')], { date: '2027-01-04' }), context(srl())), 'errors')).toEqual(['rules.pack_not_applicable']);
    expect(codes(derive(invoice([fee('100.00')]), { ...context(srl()), customer: undefined }), 'errors')).toEqual(['customer.unresolved']);
  });

  it('splits long notes into Causale elements of at most 200 sanitised characters, keeping the note as written', () => {
    const long = `Commessa n. 42 – l’attività di consulenza ${'sviluppo '.repeat(60)}€ fine`;
    const { invoice: result } = derive(invoice([fee('100.00')], { notes: [long] }), context(srl()));
    expect(result!.notes).toHaveLength(1);
    expect(result!.notes[0]!.text).toBe(long);
    const causale = result!.notes[0]!.causale;
    expect(causale.length).toBeGreaterThanOrEqual(3);
    for (const element of causale) {
      expect(element.length).toBeLessThanOrEqual(200);
      expect(element).toMatch(/^[\x20-\xFF]+$/);
    }
    expect(causale[0]).toContain('Commessa n. 42 - l\'attività');
    expect(causale.at(-1)!.endsWith('EUR fine')).toBe(true);
    // An unmappable note is reported at its position in the input, derived notes included.
    const cyrillic = derive({ ...invoiceToInput(forfettario1500().invoice!), notes: [{ text: 'x', derived: true }, 'Привет'] }, context(forfettarioProfessional()));
    expect(cyrillic.errors).toEqual([expect.objectContaining({ code: 'text_unmappable', pointer: '/notes/1' })]);
    expect(splitCausale('a'.repeat(450))).toEqual(['a'.repeat(200), 'a'.repeat(200), 'a'.repeat(50)]);
  });
});

describe('input validation', () => {
  it('rejects JSON numbers and reports the original line pointer', () => {
    const derived = { description: 'Rimborso imposta di bollo', unit_price: '2.00', derived: true, kind: 'stamp_duty_recharge' };
    const result = derive(invoice([derived, fee(1500 as unknown as string)]), context(forfettarioProfessional()));
    expect(result.invoice).toBeUndefined();
    expect(result.errors).toEqual([expect.objectContaining({ code: 'invalid_decimal', pointer: '/lines/1/unit_price' })]);
  });

  it('reports the fields of an invalid inline customer', () => {
    const result = derive(invoice([fee('100.00')], { customer: { ...business(), vat_number: '12345678901', delivery: { recipient_code: '0000000' } } }), context(srl()));
    expect(result.errors.map(issue => [issue.code, issue.pointer])).toEqual([['invalid_vat_number', '/customer/vat_number'], ['invalid_recipient_code', '/customer/delivery/recipient_code']]);
    expect(codes(derive(invoice([fee('100.00')], { customer: 'customer-1' }), context(srl())), 'errors')).toEqual(['invalid_customer_reference']);
  });

  it('refuses derived-only line kinds, unknown fields and non-allowlisted overrides', () => {
    expect(codes(derive(invoice([fee('2.00', { kind: 'stamp_duty_recharge' })]), context(srl())), 'errors')).toEqual(['line.kind_derived_only']);
    expect(codes(derive(invoice([fee('2.00', { unitPrice: '1.00' })]), context(srl())), 'errors')).toEqual(['unknown_field']);
    const override = derive(invoice([fee('2.00')], { fatturapa_overrides: { DatiDDT: [{ NumeroDDT: '1' }], DatiTrasmissione: {} } }), context(srl()));
    expect(override.errors).toEqual([expect.objectContaining({ code: 'override_path_not_allowed', pointer: '/fatturapa_overrides/DatiTrasmissione' })]);
  });

  it('caps a document at 500 lines and 256 KB (invoice_too_large)', () => {
    expect(codes(derive(invoice(Array.from({ length: 501 }, () => fee('1.00'))), context(srl())), 'errors')).toEqual(['invoice_too_large']);
    expect(derive(invoice(Array.from({ length: 500 }, () => fee('1.00'))), context(srl())).errors).toEqual([]);
    // Above the request cap, before parsing; then the 256 KB cap of the document (its canonical input).
    const huge = derive(invoice([fee('1.00')], { metadata: { a: 'x'.repeat(600_000) } }), context(srl()));
    expect(huge.errors).toEqual([expect.objectContaining({ code: 'invoice_too_large', params: expect.objectContaining({ max_bytes: 524288 }) })]);
    const big = derive(invoice(Array.from({ length: 500 }, (_, index) => fee('1.00', { description: `Riga ${index} ${'d'.repeat(600)}` }))), context(srl()));
    expect(big.errors).toEqual([expect.objectContaining({ code: 'invoice_too_large', params: expect.objectContaining({ max_bytes: 262144 }) })]);
  });
});

describe('the schemas convert to JSON Schema for the OpenAPI pipeline (PR-10)', () => {
  it('in input and output mode', () => {
    for (const io of ['input', 'output'] as const) {
      const schema = JSON.stringify(z.toJSONSchema(invoiceInputSchema, { io }));
      expect(schema).toContain('"unit_price"');
      expect(schema).toContain('"maxItems":500');
      expect(JSON.stringify(z.toJSONSchema(uncertaintyChoicesSchema, { io }))).toContain('"U-25"');
    }
  });
});

describe('round trips and staleness (API-02, API-10a)', () => {
  it('strips a derived line sent back, with a warning, and never duplicates the stamp duty', () => {
    const first = forfettario1500();
    // The canonical input has no derived lines or notes; the invoice itself (a GET representation) has them.
    const canonical = derive(invoiceToInput(first.invoice!), context(forfettarioProfessional()));
    expect(canonical.invoice).toEqual(first.invoice);
    expect(canonical.warnings).toEqual(first.warnings);
    const again = derive(first.invoice, context(forfettarioProfessional()));
    expect(again.invoice).toEqual(first.invoice);
    expect(again.defaults_applied).toEqual(first.defaults_applied);
    expect(again.errors).toEqual([]);
    expect(again.warnings.filter(issue => issue.code === 'line.derived_stripped').map(issue => issue.pointer)).toEqual(['/lines/1', '/notes/0', '/notes/1']);
    expect(again.warnings.filter(issue => issue.code !== 'line.derived_stripped')).toEqual(first.warnings);
  });

  it('drops the recharge line when an edit takes the total under the threshold', () => {
    const input = invoiceToInput(forfettario1500().invoice!) as { lines: Array<Record<string, unknown>> };
    input.lines[0] = { ...input.lines[0], unit_price: '50.00' };
    const edited = derive(input, context(forfettarioProfessional()));
    expect(edited.invoice!.lines.map(line => line.kind)).toEqual(['standard']);
    expect(edited.invoice!.totals.document_total).toBe('52.00');
  });

  it('is idempotent: derive(derive(x)) = derive(x), through the canonical input and the representation (fast-check)', () => {
    const amount = fc.integer({ min: -50_000, max: 500_000 }).map(cents => (cents / 100).toFixed(2));
    // Valid and refused VAT alike: a refused explicit value is kept, so the round trip raises the same error.
    const vat = fc.constantFrom({ rate: '22.00' }, { rate: '10.00' }, { rate: '0.00', nature: 'N2.2' }, { rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10' }, { rate: '0.00', nature: 'N1', legal_reference: 'Escluso art. 15' }, { rate: '0.00', nature: 'N2.1' }, { rate: '0.00', nature: 'N6.1' }, { rate: '0.00', nature: 'N6.3', legal_reference: 'Art. 17 c. 6 lett. a) DPR 633/1972' });
    const line = fc.record({
      unit_price: amount,
      quantity: fc.option(fc.constantFrom('1', '2', '0.5', '3.333'), { nil: undefined }),
      discounts: fc.option(fc.array(fc.oneof(fc.record({ percent: fc.constantFrom('10.00', '5.15', '50.00') }), fc.record({ amount: fc.constantFrom('1.00', '0.33') })), { maxLength: 2 }), { nil: undefined }),
      kind: fc.constantFrom('standard', 'expense_reimbursement_flat', 'expense_reimbursement_analytic'),
      vat: fc.option(vat, { nil: undefined }),
    });
    const note = fc.oneof(fc.constant('Pagamento a 30 giorni – “bonifico” €'), fc.constant(`Nota lunga ${'parola '.repeat(70)}`), fc.string({ maxLength: 60 }));
    const profiles = [
      forfettarioProfessional(), forfettarioProfessional({ recharge_in_social_security_base: true }), forfettarioProfessional({ stamp_duty_policy: 'absorb' }), forfettarioProfessional({ eu_services_nature: 'N2.1', eu_services_reverse_charge_note: false }), forfettarioTrader(), srl(),
      rf01Professional(), rf01Professional({ cassa: { type: 'TC22', rate: '4.00', withholding_on_cassa: true }, stamp_duty_policy: 'charge_customer' }, { social_security: { scheme: 'gestione_separata' } }), soleTrader(), studioAssociato(),
    ];
    const choices: UncertaintyChoices[] = [{}, { 'U-06': { value: 'line' } }, { 'U-02': { value: 'N1' }, 'U-04': { value: 'exclude' } }, { 'U-14': { value: 'skip' } }];
    const customers: unknown[] = ['cus_01SANDBOX', business(), individual(), foreignBusiness('CH'), foreignBusiness('DE'), condominium(), business({ is_withholding_agent: false })];
    const withholding = fc.option(fc.constantFrom([], [{ type: 'RT01', rate: '20.00', causale: 'A' }], [{ type: 'RT01', rate: '11.50', causale: 'R' }, { type: 'RT04', rate: '1.00', causale: 'R' }]), { nil: undefined });
    fc.assert(fc.property(
      fc.array(line, { minLength: 1, maxLength: 5 }), fc.nat(profiles.length - 1), fc.nat(choices.length - 1), fc.boolean(),
      fc.option(fc.array(note, { maxLength: 20 }), { nil: undefined }), fc.nat(customers.length - 1), fc.boolean(), withholding,
      (lines, p, c, credit, notes, k, undated, withheld) => {
        const ctx: DeriveContext = context(profiles[p]!, { settings: choices[c] });
        const input = invoice(lines.map((entry, index) => ({ description: `Riga ${index + 1}`, ...Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined)) })), {
          ...(credit ? { type: 'credit_note', related_document: { number: '7', date: '2026-10-01' } } : {}),
          ...(notes ? { notes } : {}), customer: customers[k], ...(undated ? { date: undefined } : {}), ...(withheld ? { overrides: { withholding: withheld } } : {}),
        });
        const first = derive(input, ctx);
        expect(first.invoice, JSON.stringify(first.errors)).toBeDefined();
        expect(totalsAreConsistent(first.invoice!.totals)).toBe(true);
        // ImportoPagamento = ImportoTotaleDocumento − Σ ritenute; only the fees and a withheld cassa are in the base.
        const doc = first.invoice!;
        expect(sumAmounts([doc.totals.amount_payable, doc.totals.withholding])).toBe(doc.totals.document_total);
        expect(doc.lines.every(line => line.withholding !== true || (!line.derived && line.counts_as_revenue && line.vat.nature !== 'N1'))).toBe(true);
        expect(doc.lines.every(line => typeof line.withholding === 'boolean')).toBe(true);
        if (doc.withholding_taxes.length === 0) expect(doc.lines.some(line => line.withholding) || doc.social_security.some(entry => entry.withholding)).toBe(false);
        // And never a DatiRitenuta without a line with Ritenuta = SI (00411), nor a negative ImportoPagamento without an error.
        else expect(doc.lines.some(line => line.withholding)).toBe(true);
        if (doc.totals.amount_payable.startsWith('-') && doc.withholding_taxes.length > 0) expect(codes(first, 'errors')).toContain('withholding.exceeds_total');
        // RF19: every N2.1 comes from the client's input or from U-05, recorded in defaults_applied (a [U] choice is never silent).
        if (doc.tax_regime === 'RF19') {
          const natures = [...doc.lines.map(entry => entry.vat.nature), ...doc.social_security.map(entry => entry.vat.nature), ...doc.vat_summary.map(group => group.nature)];
          const fromInput = doc.lines.some(entry => !entry.derived && entry.vat.nature === 'N2.1' && entry.vat_source === 'input');
          if (natures.includes('N2.1')) expect(fromInput || first.defaults_applied.some(entry => entry.uncertainty === 'U-05')).toBe(true);
          // An N2.1 block is charged on services typed as N2.1, or its U-05 Natura is recorded on the block itself.
          for (const [index, entry] of doc.social_security.entries()) {
            if (entry.vat.nature !== 'N2.1') continue;
            const typed = doc.lines.filter(line => !line.derived && line.vat.nature === 'N2.1');
            const recorded = first.defaults_applied.some(item => item.uncertainty === 'U-05' && item.pointer === `/social_security/${index}/vat`);
            expect(recorded || (typed.length > 0 && typed.every(line => line.vat_source === 'input'))).toBe(true);
          }
        }
        for (const again of [invoiceToInput(first.invoice!), first.invoice!]) {
          const second = derive(again, ctx);
          expect(second.invoice).toEqual(first.invoice);
          expect(second.defaults_applied).toEqual(first.defaults_applied);
          expect(second.errors).toEqual(first.errors);
          expect(second.warnings.filter(issue => issue.code !== 'line.derived_stripped')).toEqual(first.warnings.filter(issue => issue.code !== 'line.derived_stripped'));
          expect(derive(invoiceToInput(second.invoice!), ctx).invoice).toEqual(first.invoice);
        }
      },
    ), { numRuns: 400 });
    // 400 runs of three derivations can exceed vitest's 5 s default on a loaded host: the test gets 30 s, not fewer runs.
  }, 30_000);

  it('follows a change of customer or U-05 alike through the canonical input and the representation (fast-check)', () => {
    const amount = fc.integer({ min: 1_00, max: 300_000 }).map(cents => (cents / 100).toFixed(2));
    const vat = fc.option(fc.constantFrom({ rate: '0.00', nature: 'N2.2' }, { rate: '0.00', nature: 'N2.1' }, { rate: '0.00', nature: 'N1', legal_reference: 'Escluso art. 15' }, { rate: '22.00' }, { rate: '0.00', nature: 'N2.1', legal_reference: 'Art. 7-ter DPR 633/1972' }), { nil: undefined });
    const profiles = [forfettarioProfessional(), forfettarioProfessional({ eu_services_nature: 'N2.1' }), rf01Professional(), srl()];
    const customers = [business(), individual(), foreignBusiness('DE'), foreignBusiness('FR'), foreignBusiness('CH'), condominium()];
    const choices: UncertaintyChoices[] = [{}, { 'U-06': { value: 'line' } }];
    fc.assert(fc.property(
      fc.array(fc.record({ unit_price: amount, vat }), { minLength: 1, maxLength: 4 }), fc.nat(profiles.length - 1), fc.nat(profiles.length - 1), fc.nat(customers.length - 1), fc.nat(customers.length - 1), fc.nat(choices.length - 1),
      (lines, p1, p2, k1, k2, c) => {
        // Same regime before and after (a regime change is a new company, not an edit).
        if ((p1 < 2) !== (p2 < 2)) return;
        const input = invoice(lines.map((entry, index) => ({ description: `Riga ${index + 1}`, unit_price: entry.unit_price, ...(entry.vat ? { vat: entry.vat } : {}) })));
        const draft = derive(input, context(profiles[p1]!, { customer: customers[k1]!, settings: choices[c] })).invoice!;
        const after = context(profiles[p2]!, { customer: customers[k2]!, settings: choices[c] });
        const canonical = derive(invoiceToInput(draft), after);
        const representation = derive(draft, after);
        expect(representation.invoice).toEqual(canonical.invoice);
        expect(representation.errors).toEqual(canonical.errors);
        expect(representation.defaults_applied).toEqual(canonical.defaults_applied);
      },
    ), { numRuns: 300 });
  });

  it('flags a draft as stale when the profile, customer, rule pack or register choices change', () => {
    const ctx = context(forfettarioProfessional());
    const { invoice: result } = derive(invoice([fee('1500.00')]), ctx);
    expect(isDerivationStale(result!, ctx)).toBe(false);
    // A saved customer stored without the schema defaults (courtesy_copy) is the same customer.
    const stored: Record<string, unknown> = { ...individual() };
    delete stored.courtesy_copy;
    const patient = derive(invoice([fee('1500.00')]), { ...ctx, customer: stored as never }).invoice!;
    expect(isDerivationStale(patient, { ...ctx, customer: stored as never })).toBe(false);
    expect(isDerivationStale(patient, { ...ctx, customer: individual() })).toBe(false);
    expect(isDerivationStale(result!, { ...ctx, profile: forfettarioProfessional({ recharge_in_social_security_base: true }) })).toBe(true);
    expect(isDerivationStale(result!, { ...ctx, customer: business({ delivery: { none: true } }) })).toBe(true);
    expect(isDerivationStale(result!, { ...ctx, rules: rulePackFor('2027-01-01') })).toBe(true);
    expect(isDerivationStale(result!, { ...ctx, settings: { 'U-19': { verified_by_accountant: true } } })).toBe(true);
    // The cockpit tier does not affect a derivation.
    const pack = rulePackFor(TODAY);
    expect(derivationFingerprint({ ...ctx, rules: pack, profile: { ...ctx.profile, cockpit: { prior_collections_this_year: '1000.00' } } })).toBe(derivationFingerprint({ ...ctx, rules: pack }));
  });
});

describe('the engine sums with zero tolerance (fast-check)', () => {
  it('riepilogo groups equal Σ line totals + Σ cassa of the same rate and Natura (00422), and Imposta is rate × base (00421)', () => {
    const amount = fc.integer({ min: -100_000, max: 1_000_000 }).map(cents => (cents / 100).toFixed(2));
    const rate = fc.constantFrom(
      undefined, { rate: '22.00' }, { rate: '10.00' }, { rate: '4.00' }, { rate: '0.00', nature: 'N4' }, { rate: '0.00', nature: 'N3.1' },
      { rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 c.1 n. 20 DPR 633/1972' }, { rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 c.1 n. 18 DPR 633/1972' },
    );
    fc.assert(fc.property(fc.array(fc.record({ unit_price: amount, vat: rate }), { minLength: 1, maxLength: 8 }), lines => {
      const result = derive(invoice(lines.map(line => fee(line.unit_price, line.vat ? { vat: line.vat } : {}))), context(srl()));
      const doc = result.invoice!;
      // Blocks of one rate and Natura (one per legal reference, C3-6) sum to its lines, as 00422 sums every block of a rate.
      const same = (vat: { rate: string; nature?: string }, other: { rate: string; nature?: string }) => vat.rate === other.rate && vat.nature === other.nature;
      for (const group of doc.vat_summary) {
        const members = doc.lines.filter(line => same(line.vat, group)).map(line => line.amount);
        expect(sumAmounts(doc.vat_summary.filter(other => same(other, group)).map(other => other.taxable_amount))).toBe(sumAmounts(members));
        const expected = (BigInt(group.taxable_amount.replace('.', '').replace('-', '')) * BigInt(group.rate.replace('.', '')) + 5000n) / 10000n;
        expect(group.vat_amount.replace('-', '')).toBe((Number(expected) / 100).toFixed(2));
      }
      // One block per rate, Natura, esigibilità and reference, and every line's own reference reaches the XML.
      expect(new Set(doc.vat_summary.map(group => JSON.stringify([group.rate, group.nature, group.esigibilita, group.legal_reference]))).size).toBe(doc.vat_summary.length);
      for (const line of doc.lines) if (line.vat.legal_reference) expect(doc.vat_summary.some(group => same(line.vat, group) && group.legal_reference === line.vat.legal_reference)).toBe(true);
      expect(totalsAreConsistent(doc.totals)).toBe(true);
      expect(doc.totals.amount_payable).toBe(doc.totals.document_total);
    }), { numRuns: 300 });
  });
});

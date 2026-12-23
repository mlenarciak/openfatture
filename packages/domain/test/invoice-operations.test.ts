import { describe, expect, it } from 'vitest';
import {
  companyFiscalProfileSchema, derive, invoiceToInput, isDerivationStale, isInvoiceRegimeAllowed, rulePackFor, solveTargetTotal,
  transmissionDeadline, type CompanyFiscalProfile, type OperationRegime,
} from '../src/index.js';
import { context, fee, forfettarioProfessional, invoice, soleTrader, srl, studioAssociato, TODAY } from './fixtures/invoice.js';

function enabled(additional_tax_regimes: OperationRegime[] = ['RF11', 'RF18'], profile = srl()): CompanyFiscalProfile {
  return companyFiscalProfileSchema.parse({ ...profile, ordinario: { ...(profile.ordinario ?? srl().ordinario!), additional_tax_regimes } });
}
const ordinary = srl();
const company = enabled();
const ctx = context(company);
const zero = (nature: string, unit_price = '100.00', legal_reference = 'Norma di prova ' + nature) =>
  fee(unit_price, { vat: { rate: '0.00', nature, legal_reference } });
const travel = (lines: unknown[] = [zero('N5')], extra: Record<string, unknown> = {}) => invoice(lines, { operation_regime: 'RF11', ...extra });
const exempt = (extra: Record<string, unknown> = {}, price = '100.00') => invoice([zero('N4', price)], { operation_regime: 'RF18', ...extra });
const duty = (applies: boolean, charge_customer?: boolean) => ({ overrides: { stamp_duty: { applies, charge_customer } } });
const insurance = { altri_dati_gestionali: [{ type: 'NB1' }] };
const issue = (code: string, pointer?: string) => expect.objectContaining({ code, ...(pointer ? { pointer } : {}) });

describe('additional activities are opt-in per RF01 business S.r.l. and per document', () => {
  it('accepts S.r.l. and S.r.l.s., without changing the primary regime', () => {
    expect(company.tax_regime).toBe('RF01');
    expect(enabled(['RF11'], { ...ordinary, legal_form: 'srls' }).tax_regime).toBe('RF01');
    expect(() => enabled(['RF11', 'RF11'])).toThrow('profile.additional_regimes.duplicate');
    for (const profile of [soleTrader(), studioAssociato(), forfettarioProfessional(), { ...ordinary, activity_kind: 'professional' as const }]) {
      expect(() => enabled(['RF11'], profile)).toThrow('profile.additional_regimes.not_applicable');
      expect(derive(travel(), context(profile)).errors).toContainEqual(issue('operation_regime.disabled', '/operation_regime'));
    }
    for (const tax_regime of ['RF11', 'RF18']) expect(companyFiscalProfileSchema.safeParse({ ...company, tax_regime }).success).toBe(false);
  });

  it('rejects a revoked selection, a forged effective regime, and the wrong issuer shape', () => {
    const on = { operation_regime: 'RF11', tax_regime: 'RF11' } as const;
    expect(isInvoiceRegimeAllowed(company, on)).toBe(true);
    expect(isInvoiceRegimeAllowed(ordinary, on)).toBe(false);
    expect(isInvoiceRegimeAllowed(enabled(['RF18']), on)).toBe(false);
    expect(isInvoiceRegimeAllowed({ ...company, identity: soleTrader().identity }, on)).toBe(false);
    expect(isInvoiceRegimeAllowed({ ...company, rea: undefined }, on)).toBe(false);
    expect(isInvoiceRegimeAllowed(company, { tax_regime: 'RF11' })).toBe(false);
    expect(isInvoiceRegimeAllowed(company, { ...on, tax_regime: 'RF01' })).toBe(false);
    const sale = derive(travel(), ctx).invoice!;
    expect(isDerivationStale(sale, ctx)).toBe(false);
    expect(isDerivationStale(sale, context(ordinary))).toBe(true);
    expect(derive(sale, context(ordinary)).errors).toContainEqual(issue('operation_regime.disabled'));
  });

  it('keeps RF01 rates and totals unchanged, regardless of the series', () => {
    const sub = invoice(['22.00', '10.00', '5.00', '4.00'].map(rate => fee('101.07', { vat: { rate } })), { series: 'RF11' });
    const result = derive(sub, ctx);
    expect(result.errors).toEqual([]);
    expect(result.invoice).toMatchObject({ tax_regime: 'RF01', totals: { lines: '404.28', vat: '41.44', document_total: '445.72' } });
    expect(result.invoice?.operation_regime).toBeUndefined();
    expect(result.invoice?.vat_summary).toEqual(derive(sub, context(ordinary)).invoice?.vat_summary);
    expect(derive(invoice([zero('N4')]), ctx).invoice?.tax_regime).toBe('RF01');
    expect(derive(invoice([zero('N5')]), context(ordinary)).invoice?.tax_regime).toBe('RF01');
    expect(derive(invoice([zero('N5')]), ctx).errors).toContainEqual(issue('operation_regime.required'));
    expect(derive(invoice([zero('N4')], insurance), ctx).errors).toContainEqual(issue('operation_regime.required'));
    for (const tax_regime of ['RF11', 'RF18']) {
      const partial = invoice([fee('90.00')], { tax_regime });
      expect(derive(partial, ctx).errors).toContainEqual(issue('operation_regime.required'));
      expect(derive(partial, context(ordinary)).invoice).toBeUndefined();
    }
    expect(derive(invoice([fee('90.00')], duty(true)), ctx).errors).toContainEqual(issue('operation_regime.stamp_conflict'));
  });

  it('supports ordinary advances with a positive amount and the immediate-invoice deadline', () => {
    const advance = (price = '100.00') => invoice([fee(price)], { document_type: 'TD02' });
    for (const profile of [ordinary, company, forfettarioProfessional()]) {
      const result = derive(advance(), context(profile));
      expect(result.errors).toEqual([]);
      expect(result.invoice).toMatchObject({ document_type: 'TD02', type: 'invoice', tax_regime: profile.tax_regime });
    }
    expect(transmissionDeadline('TD02', TODAY, rulePackFor(TODAY))).toBe('2026-12-13');
    expect(derive(advance('-1.00'), ctx).errors).toContainEqual(issue('total_not_positive'));
    expect(derive({ ...advance(), type: 'credit_note' }, ctx).errors).toContainEqual(issue('document_type.type_mismatch'));
    for (const document_type of ['TD02', 'TD24']) {
      for (const input of [travel(), exempt()]) expect(derive({ ...input, document_type }, ctx).errors).toContainEqual(issue('operation_regime.document_type'));
    }
  });
});

describe('travel and exempt sales require explicit line treatment', () => {
  it('does not expose VAT or charge duty for N5, including a partial cancellation and a debit adjustment', () => {
    const original = travel([zero('N5', '303.45', 'Art. 74-ter DPR 633/1972')], { series: 'FV', notes: ['Rif. pratica 123'] });
    const sale = derive(original, ctx);
    expect(sale.errors).toEqual([]);
    expect(sale.invoice).toMatchObject({
      operation_regime: 'RF11', tax_regime: 'RF11', totals: { vat: '0.00', amount_payable: '303.45' },
      stamp_duty: { applies: false }, vat_summary: [{ nature: 'N5', legal_reference: 'Art. 74-ter DPR 633/1972' }],
    });
    expect(sale.invoice?.notes.map(note => note.text)).toEqual(['Regime del margine - agenzie di viaggio', 'Rif. pratica 123']);
    for (const document_type of ['TD04', 'TD05']) {
      const adjustment = travel([zero('N5', '131.15')], { document_type });
      expect(derive(adjustment, ctx).errors).toContainEqual(issue('related_document.required'));
      const result = derive({ ...adjustment, related_document: { number: 'FV-21', date: '2026-11-30' } }, ctx);
      expect(result.errors).toEqual([]);
      expect(result.invoice?.totals).toMatchObject({ document_total: '131.15', revenue_effect: document_type === 'TD04' ? '-131.15' : '131.15' });
    }
  });

  it('keeps an explicit negative N2.2 line, its norm and its decision across edits', () => {
    const input = travel([zero('N5', '115.05'), zero('N2.2', '-11.11')], duty(false));
    const sale = derive(input, ctx);
    expect(sale.errors).toEqual([]);
    expect(sale.invoice?.totals).toMatchObject({ document_total: '103.94', vat: '0.00' });
    expect(sale.invoice?.vat_summary).toContainEqual(expect.objectContaining({ nature: 'N2.2', taxable_amount: '-11.11', legal_reference: 'Norma di prova N2.2' }));
    expect(derive(invoiceToInput(sale.invoice!), ctx).invoice).toEqual(sale.invoice);
    expect(derive(sale.invoice, ctx).invoice).toEqual(sale.invoice);
    const correction = derive({ ...invoiceToInput(sale.invoice!), lines: [zero('N5', '105.05'), zero('N2.2', '-11.11')] }, ctx);
    expect(correction.invoice).toMatchObject({ tax_regime: 'RF11', totals: { amount_payable: '93.94' } });
  });

  it('prevents silent defaults, unsupported mixtures, or missing legal references', () => {
    expect(derive(travel([fee('4.00')]), ctx).errors).toContainEqual(issue('operation_regime.vat', '/lines/0/vat'));
    expect(derive(travel([fee('4.00', { vat: { rate: '10.00' } })]), ctx).errors).toContainEqual(issue('operation_regime.vat'));
    expect(derive(travel([{ derived: true, kind: 'stamp_duty_recharge' }, zero('N5', '10.00'), fee('3.00', { vat: { rate: '0.00', nature: 'N5' } })]), ctx).errors)
      .toContainEqual(issue('operation_regime.reference', '/lines/2/vat/legal_reference'));
    for (const natures of [['N1'], ['N2.2'], ['N5', 'N3.6'], ['N5', 'N1'], ['N3.6', 'N2.2']]) {
      expect(derive(travel(natures.map(n => zero(n)), duty(false)), ctx).errors).toContainEqual(issue('operation_regime.travel_lines'));
    }
    expect(derive(travel([zero('N4')]), ctx).errors).toContainEqual(issue('operation_regime.vat'));
    expect(derive({ ...exempt(), lines: [zero('N5')] }, ctx).errors).toContainEqual(issue('operation_regime.vat'));
    for (const lines of [[zero('N3.6')], [zero('N5'), zero('N2.2')]]) {
      expect(derive(travel(lines), ctx).errors).toContainEqual(issue('operation_regime.stamp_decision'));
    }
    expect(derive(travel([zero('N5')], duty(true)), ctx).errors).toContainEqual(issue('operation_regime.stamp_conflict'));
  });

  it('preserves the operator’s RF11 duty decision, absorbing or recharging once', () => {
    const input = (charge: boolean) => travel([zero('N3.6', '120.00'), zero('N1', '3.50')], duty(true, charge));
    const absorbed = derive(input(false), ctx);
    expect(absorbed.errors).toEqual([]);
    expect(absorbed.invoice).toMatchObject({
      stamp_duty: { applies: true, virtual: true, amount: '2.00', charged_to_customer: false },
      totals: { document_total: '123.50' }, notes: [{ text: 'Operazione non imponibile' }],
    });
    const charged = derive(input(true), ctx);
    expect(charged.errors).toEqual([]);
    expect(charged.invoice?.totals).toMatchObject({ stamp_duty_recharge: '2.00', document_total: '125.50' });
    expect(charged.invoice?.lines.at(-1)).toMatchObject({ kind: 'stamp_duty_recharge', vat: { nature: 'N1' }, derived: true });
    expect(derive(charged.invoice, ctx).invoice).toEqual(charged.invoice);
    expect(derive(input(true), { ...ctx, settings: { 'U-02': { value: 'N2.2' } } }).errors).toContainEqual(issue('operation_regime.stamp_nature'));
    expect(derive(travel([{ ...zero('N3.6'), item_code: 'bollo' }], duty(true, true)), ctx).errors).toContainEqual(issue('operation_regime.stamp_line'));
    expect(derive(travel([zero('N3.6')], duty(false, true)), ctx).errors).toContainEqual(issue('operation_regime.stamp_conflict'));
  });

  it('distinguishes an N4 sale from an insurance document explicitly marked NB1', () => {
    const charge = { overrides: { stamp_duty: { charge_customer: true } } };
    expect(derive(exempt({}, '77.47'), ctx).invoice?.stamp_duty.applies).toBe(false);
    const ordinaryExempt = derive(exempt(charge, '77.48'), ctx);
    expect(ordinaryExempt.errors).toEqual([]);
    expect(ordinaryExempt.invoice).toMatchObject({ tax_regime: 'RF18', totals: { document_total: '79.48' }, notes: [{ text: 'Operazione esente' }] });
    const policy = derive(exempt(insurance), ctx);
    expect(policy.errors).toEqual([]);
    expect(policy.invoice).toMatchObject({ stamp_duty: { applies: false }, totals: { document_total: '100.00' } });
    const rechargeProfile = { ...company, ordinario: { ...company.ordinario!, stamp_duty_policy: 'charge_customer' as const } };
    expect(solveTargetTotal(exempt(insurance), context(rechargeProfile), '105.00')).toMatchObject({ ok: true, unit_price: '105.00' });
    expect(derive(exempt({ ...insurance, ...charge }), ctx).errors).toContainEqual(issue('operation_regime.stamp_conflict'));
    expect(derive(exempt(duty(false)), ctx).errors).toContainEqual(issue('operation_regime.stamp_conflict'));
    expect(derive(travel([zero('N5')], insurance), ctx).errors).toContainEqual(issue('operation_regime.insurance_marker'));
    for (const types of [['NB1', 'NB1'], ['NB2'], ['NB3']]) {
      expect(derive(exempt({ altri_dati_gestionali: types.map(type => ({ type })) }), ctx).errors).toContainEqual(issue('operation_regime.insurance_marker'));
    }
  });
});

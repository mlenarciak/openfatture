import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import {
  COEFFICIENT_GROUPS, companyFiscalProfileSchema, DERIVATION_RULES, derive, INVOICE_LIMITS, invoiceInputSchema, invoiceToInput, isDerivationStale, IT_2026, IT_2027, IT_RULE_PACKS,
  rulePackFor, solveTargetTotal, UNCERTAINTY_REGISTER, type DeriveResult,
} from '../src/index.js';
import { context, fee, foreignBusiness, foreignConsumer, forfettarioProfessional, forfettarioTrader, individual, invoice, rf01Professional, srl, TODAY } from './fixtures/invoice.js';

const codes = (result: DeriveResult, severity: 'errors' | 'warnings') => result[severity].map(issue => issue.code);
const clone = <T>(value: T): T => structuredClone(value);
type Mutable = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('explicit values win over round-trip markers (API-02)', () => {
  it('an edited VAT rate on a defaulted RF01 line is kept, in the representation and in the canonical input', () => {
    const first = derive(invoice([fee('100.00')]), context(srl())).invoice!;
    expect(first.lines[0]).toMatchObject({ vat: { rate: '22.00' }, vat_source: 'default' });
    const representation = clone(first) as Mutable;
    representation.lines[0].vat = { rate: '10.00' };
    const canonical = invoiceToInput(first) as Mutable;
    expect(canonical.lines[0].vat).toBeUndefined();
    canonical.lines[0].vat = { rate: '10.00' };
    for (const edited of [representation, canonical]) {
      const result = derive(edited, context(srl()));
      expect(result.errors).toEqual([]);
      expect(result.invoice!.lines[0]).toMatchObject({ vat: { rate: '10.00' }, vat_source: 'input' });
      expect(result.invoice!.totals.document_total).toBe('110.00');
    }
  });

  it('an edited VAT on a forfettario line is checked, never replaced by N2.2', () => {
    const first = derive(invoice([fee('1500.00')]), context(forfettarioProfessional())).invoice!;
    const taxed = clone(first) as Mutable;
    taxed.lines[0].vat = { rate: '22.00' };
    expect(codes(derive(taxed, context(forfettarioProfessional())), 'errors')).toEqual(['regime.rf19.vat_forbidden']);
    const outside = clone(first) as Mutable;
    outside.lines[0].vat = { rate: '0.00', nature: 'N2.1' };
    expect(derive(outside, context(forfettarioProfessional())).errors).toEqual([expect.objectContaining({ code: 'regime.rf19.nature_requires_foreign_customer', pointer: '/lines/0/vat/nature' })]);
  });

  it('an edited date is kept; a draft dated today stays floating only while the date is still today', () => {
    const draft = derive({ customer: 'cus_01SANDBOX', lines: [fee('100.00')] }, context(srl())).invoice!;
    expect(draft).toMatchObject({ date: TODAY, date_source: 'today' });
    expect(invoiceToInput(draft).date).toBeUndefined();
    expect(derive(draft, context(srl())).invoice).toMatchObject({ date: TODAY, date_source: 'today' });
    const patched = { ...clone(draft), date: '2026-11-28' };
    expect(derive(patched, context(srl())).invoice).toMatchObject({ date: '2026-11-28', date_source: 'input' });
    expect(derive({ ...invoiceToInput(draft), date: '2026-11-28' }, context(srl())).invoice).toMatchObject({ date: '2026-11-28', date_source: 'input' });
  });

  it('a floating draft sent back on a later day keeps its old date with date.pinned; the canonical input takes the new today', () => {
    const draft = derive({ customer: 'cus_01SANDBOX', lines: [fee('100.00')] }, context(srl())).invoice!;
    const tomorrow = context(srl(), { today: '2026-12-02' });
    const representation = derive(draft, tomorrow);
    expect(representation.invoice).toMatchObject({ date: TODAY, date_source: 'input' });
    expect(representation.warnings.filter(issue => issue.code === 'date.pinned')).toEqual([
      expect.objectContaining({ pointer: '/date', target: 'input', params: { date: TODAY, today: '2026-12-02' }, fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/Data' }),
    ]);
    const canonical = derive(invoiceToInput(draft), tomorrow);
    expect(canonical.invoice).toMatchObject({ date: '2026-12-02', date_source: 'today' });
    expect(codes(canonical, 'warnings')).not.toContain('date.pinned');
    // Once fixed, the date stays fixed without a further warning; the same day, a floating draft gets none.
    expect(codes(derive(representation.invoice!, tomorrow), 'warnings')).not.toContain('date.pinned');
    expect(codes(derive(draft, context(srl())), 'warnings')).not.toContain('date.pinned');
    // An edit on the representation is fixed too, and says so.
    expect(codes(derive({ ...clone(draft), date: '2026-11-28' }, context(srl())), 'warnings')).toContain('date.pinned');
  });

  it('expected_total is a request-only check: it is not stored, and a later edit without it does not fail', () => {
    const created = derive(invoice([fee('100.00')], { expected_total: '122.00' }), context(srl()));
    expect(created.errors).toEqual([]);
    expect(created.invoice).not.toHaveProperty('expected_total');
    expect(invoiceToInput(created.invoice!)).not.toHaveProperty('expected_total');
    const edited = clone(created.invoice!) as Mutable;
    edited.lines = [...edited.lines, fee('50.00')];
    const result = derive(edited, context(srl()));
    expect(result.errors).toEqual([]);
    expect(result.invoice!.totals.document_total).toBe('183.00');
  });
});

describe('round trips keep the client\'s notes and fit the size cap', () => {
  it('ten notes of 420 characters round-trip as ten notes (30 Causale elements)', () => {
    const notes = Array.from({ length: 10 }, (_, index) => `Nota ${index} ${'parola '.repeat(59)}`.trim());
    for (const profile of [srl(), forfettarioProfessional()]) {
      const first = derive(invoice([fee('100.00')], { notes }), context(profile));
      expect(first.errors).toEqual([]);
      const client = first.invoice!.notes.filter(note => !note.derived);
      expect(client.map(note => note.text)).toEqual(notes);
      expect(client.flatMap(note => note.causale)).toHaveLength(30);
      for (const again of [invoiceToInput(first.invoice!), first.invoice!]) {
        const second = derive(again, context(profile));
        expect(second.errors).toEqual([]);
        expect(second.invoice).toEqual(first.invoice);
      }
    }
  });

  it('a document just under the 256 KB cap round-trips both ways', () => {
    const lines = Array.from({ length: 500 }, (_, index) => fee('1.00', { description: `Riga ${index} ${'d'.repeat(440)}` }));
    const input = invoice(lines);
    const bytes = new TextEncoder().encode(JSON.stringify(input)).length;
    expect(bytes).toBeGreaterThan(230_000);
    expect(bytes).toBeLessThan(INVOICE_LIMITS.max_json_bytes);
    const first = derive(input, context(srl()));
    expect(first.errors).toEqual([]);
    expect(new TextEncoder().encode(JSON.stringify(first.invoice)).length).toBeGreaterThan(INVOICE_LIMITS.max_json_bytes);
    for (const again of [invoiceToInput(first.invoice!), first.invoice!]) expect(derive(again, context(srl())).invoice).toEqual(first.invoice);
  });
});

describe('fail closed where the engine does not derive yet', () => {
  it('a business forfettario\'s invoice to an EU business is derivation.feature_pending (goods or services); a professional\'s is derived (PR-17)', () => {
    const trader = derive(invoice([fee('1500.00')]), context(forfettarioTrader(), { customer: foreignBusiness('DE') }));
    expect(trader.errors).toEqual([expect.objectContaining({ code: 'derivation.feature_pending', pointer: '/customer', target: 'input', params: { feature: 'rf19_eu_b2b_business', planned_in: 'BL-01', country: 'DE' } })]);
    expect(trader.errors[0]!.message.en).toContain('cannot tell them apart yet');
    // Refused, with none of the services' defaults: no VIES or Intrastat advice, no U-05/U-20, no "Inversione contabile".
    expect(trader.warnings.map(issue => issue.code).filter(code => code.startsWith('eu_b2b.'))).toEqual([]);
    for (const id of ['U-05', 'U-20']) expect(trader.warnings.map(issue => issue.uncertainty), id).not.toContain(id);
    expect(trader.defaults_applied.map(entry => entry.uncertainty)).not.toContain('U-05');
    expect(trader.invoice!.notes.map(note => note.derived_by)).not.toContain('reverse_charge_wording');
    expect(trader.invoice!.lines[0]!.vat).toEqual({ rate: '0.00', nature: 'N2.2' });
    expect(derive(invoice([fee('1500.00')]), context(forfettarioProfessional(), { customer: foreignBusiness('DE') })).errors).toEqual([]);
    // Outside the EU there is no U-05 question: N2.2 and XXXXXXX.
    const swiss = derive(invoice([fee('1500.00')]), context(forfettarioProfessional(), { customer: foreignBusiness('CH') }));
    expect(swiss.errors).toEqual([]);
    expect(swiss.invoice).toMatchObject({ delivery: { recipient_code: 'XXXXXXX' }, lines: [expect.objectContaining({ vat: { rate: '0.00', nature: 'N2.2' } }), expect.anything()] });
    expect(swiss.invoice!.notes.map(note => note.derived_by)).toEqual(['regime_wording', 'no_withholding_wording']);
    expect(swiss.warnings.map(issue => issue.code)).not.toContain('eu_b2b.vies_registration');
    // An RF01 line to a business abroad is never defaulted to the profile rate (services N2.1, goods N3.2: BL-02); an explicit VAT is derived.
    for (const country of ['DE', 'US']) {
      const defaulted = derive(invoice([fee('100.00'), fee('50.00', { vat: { rate: '0.00', nature: 'N2.1', legal_reference: 'Art. 7-ter DPR 633/1972' } })]), context(srl(), { customer: foreignBusiness(country) }));
      expect(defaulted.errors).toEqual([expect.objectContaining({ code: 'derivation.feature_pending', pointer: '/lines/0/vat', params: { feature: 'rf01_foreign_business_vat', planned_in: 'BL-02', country } })]);
      expect(defaulted.errors[0]!.message.en).toContain('give this line\'s VAT');
    }
    const services = derive(invoice([fee('1000.00', { vat: { rate: '0.00', nature: 'N2.1', legal_reference: 'Art. 7-ter DPR 633/1972' } })]), context(rf01Professional(), { customer: foreignBusiness('DE') }));
    expect(services.errors).toEqual([]);
    expect(services.invoice).toMatchObject({ withholding_taxes: [], social_security: [{ vat: { rate: '0.00', nature: 'N2.1' }, amount: '40.00' }], totals: { document_total: '1040.00', amount_payable: '1040.00' } });
    // A consumer abroad keeps the profile rate (B2C services are territorial).
    expect(derive(invoice([fee('100.00')]), context(srl(), { customer: foreignConsumer('DE1234567') })).errors).toEqual([]);
  });

  it('N2.1 needs a foreign customer; an explicit N1 keeps its legal reference; other natures are refused', () => {
    for (const nature of ['N4', 'N3.1', 'N6.1']) {
      expect(derive(invoice([fee('100.00', { vat: { rate: '0.00', nature } })]), context(forfettarioProfessional())).errors).toEqual([expect.objectContaining({ code: 'regime.rf19.nature_not_allowed', pointer: '/lines/0/vat/nature', params: { nature, allowed: ['N2.2', 'N2.1', 'N1'] } })]);
    }
    const domestic = derive(invoice([fee('100.00', { vat: { rate: '0.00', nature: 'N2.1' } })]), context(forfettarioProfessional()));
    expect(codes(domestic, 'errors')).toEqual(['regime.rf19.nature_requires_foreign_customer']);
    const abroad = derive(invoice([fee('100.00', { vat: { rate: '0.00', nature: 'N2.1' } })]), context(forfettarioProfessional(), { customer: foreignBusiness('US') }));
    expect(abroad.errors).toEqual([]);
    expect(abroad.invoice!.lines[0]!.vat).toEqual({ rate: '0.00', nature: 'N2.1' });
    const excluded = derive(invoice([fee('1500.00'), fee('40.00', { description: 'Spese anticipate', vat: { rate: '0.00', nature: 'N1', legal_reference: 'Art. 15 spese anticipate' } })]), context(forfettarioProfessional()));
    expect(excluded.invoice!.lines[1]!.vat).toEqual({ rate: '0.00', nature: 'N1', legal_reference: 'Art. 15 spese anticipate' });
    expect(excluded.invoice!.vat_summary.find(group => group.nature === 'N1')!.legal_reference).toBe('Art. 15 spese anticipate');
  });

  it('a health cassa with the health question unanswered refuses an invoice to a private patient (U-18)', () => {
    const base = forfettarioProfessional();
    const doctor = companyFiscalProfileSchema.parse({ ...base, social_security: { scheme: 'cassa', cassa: 'TC09' }, forfettario: { ...base.forfettario!, inps_recharge: { enabled: false, rate: '4.00' } } });
    const pending = derive(invoice([fee('80.00', { description: 'Visita' })]), context(doctor, { customer: individual() }));
    expect(pending.errors).toEqual([expect.objectContaining({ code: 'delivery.health_question_pending', pointer: '/customer', uncertainty: 'U-18', params: expect.objectContaining({ profile_pointer: '/health_professional', cassa: 'TC09' }) })]);
    expect(pending.invoice!.sdi_blocked).toBe(false);
    expect(derive(invoice([fee('80.00')]), context(doctor)).errors).toEqual([]);
    expect(derive(invoice([fee('80.00')]), context({ ...doctor, health_professional: false }, { customer: individual() })).errors).toEqual([]);
    expect(derive(invoice([fee('80.00')]), context({ ...doctor, health_professional: true }, { customer: individual() })).invoice!.sdi_blocked).toBe(true);
  });

  it('verbatim fatturapa_overrides blocks are refused until PR-13 types them; the allowlist is in the JSON Schema', () => {
    const result = derive(invoice([fee('2.00')], { fatturapa_overrides: { DatiDDT: [{ NumeroDDT: '<!ENTITY x SYSTEM "file:///etc/passwd">' }] } }), context(srl()));
    expect(result.errors).toEqual([expect.objectContaining({ code: 'derivation.feature_pending', pointer: '/fatturapa_overrides/DatiDDT', params: { feature: 'fatturapa_overrides', planned_in: 'PR-13' } })]);
    const schema = z.toJSONSchema(invoiceInputSchema, { io: 'input' }) as Mutable;
    const overrides = schema.properties.fatturapa_overrides;
    expect(overrides.additionalProperties).toBe(false);
    expect(Object.keys(overrides.properties)).toEqual(['DatiOrdineAcquisto', 'DatiContratto', 'DatiConvenzione', 'DatiRicezione', 'DatiDDT', 'DatiTrasporto', 'AltriDatiGestionali', 'Allegati', 'DatiVeicoli']);
  });
});

describe('totals never throw (amounts at the 11-digit limit)', () => {
  it('turns an overflowing sum into totals.amount_out_of_range', () => {
    const cases: Array<[unknown, ReturnType<typeof context>]> = [
      [invoice([fee('82000000000.00')]), context(srl())],
      [invoice([fee('99999999999.00', { vat: { rate: '0.00', nature: 'N4', legal_reference: 'Esente' } }), fee('99999999999.00', { vat: { rate: '0.00', nature: 'N4', legal_reference: 'Esente' } })]), context(srl())],
      [invoice([fee('99999999999.00')]), context(forfettarioProfessional())],
    ];
    for (const [input, ctx] of cases) {
      let result: DeriveResult | undefined;
      expect(() => { result = derive(input, ctx); }).not.toThrow();
      expect(result!.invoice).toBeUndefined();
      expect(result!.errors).toContainEqual(expect.objectContaining({ code: 'totals.amount_out_of_range', pointer: '/lines', fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/ImportoTotaleDocumento' }));
    }
    const line = derive(invoice([fee('99999999999.00', { quantity: '2' })]), context(srl()));
    expect(line.errors).toContainEqual(expect.objectContaining({ code: 'line.amount_out_of_range', pointer: '/lines/0' }));
  });

  it('the advisories never throw either: the forfettario thresholds sum without a limit once cockpit.prior_collections_this_year is set', () => {
    const withPrior = (profile: ReturnType<typeof srl>, prior: string) => companyFiscalProfileSchema.parse({ ...profile, cockpit: { ...profile.cockpit, prior_collections_this_year: prior } });
    // The invoice fits (total 99,999,950,002.00); the year's collections go past 11 integer digits.
    const trader = context(withPrior(forfettarioTrader(), '50001.00'));
    let result: DeriveResult | undefined;
    expect(() => { result = derive(invoice([fee('99999950000.00')]), trader); }).not.toThrow();
    expect(result!.errors).toEqual([]);
    expect(result!.invoice!.totals.document_total).toBe('99999950002.00');
    expect(result!.warnings).toContainEqual(expect.objectContaining({
      code: 'forfettario.threshold_immediate_exit',
      params: { prior_collections: '50001.00', invoice_revenue: '99999950002.00', after: '100000000003.00', threshold: '100000.00' },
    }));
    // The revenue subset overflows while the totals fit: a traceable reimbursement offsets the fee (revenue: fee, recharge 4% and the 2 euro).
    const professional = context(withPrior(forfettarioProfessional(), '0.00'));
    const offset = invoice([fee('99999999999.00'), fee('-99999999999.00', { kind: 'expense_reimbursement_analytic', traceable_payment: true })]);
    expect(() => { result = derive(offset, professional); }).not.toThrow();
    expect(result!.invoice).toBeDefined();
    expect(codes(result!, 'errors')).not.toContain('totals.amount_out_of_range');
    expect(result!.warnings).toContainEqual(expect.objectContaining({ code: 'forfettario.threshold_immediate_exit', params: expect.objectContaining({ invoice_revenue: '104000000000.96', after: '104000000000.96' }) }));
    // The solver derives in full through the same path.
    let solved: ReturnType<typeof solveTargetTotal> | undefined;
    expect(() => { solved = solveTargetTotal(invoice([fee('1.00')]), trader, '99999950002.00'); }).not.toThrow();
    expect(solved).toMatchObject({ ok: true, unit_price: '99999950000.00' });
  });

  it('solveTargetTotal never throws, validates the target, and is ok only for an issuable result', () => {
    expect(() => solveTargetTotal(invoice([fee('1.00')]), context(srl()), '99999999999.99')).not.toThrow();
    expect(() => solveTargetTotal(invoice([fee('1.00')]), context(forfettarioProfessional()), '99999999999.00')).not.toThrow();
    for (const target of ['1562', 1562]) expect(solveTargetTotal(invoice([fee('1.00')]), context(srl()), target)).toMatchObject({ ok: false, error: { code: 'invalid_decimal', pointer: '/target_total' } });
    expect(solveTargetTotal(invoice([fee('1.00', { vat: { rate: '22.00' } })]), context(forfettarioProfessional()), '1562.00')).toMatchObject({ ok: false, error: { code: 'regime.rf19.vat_forbidden' } });
    expect(solveTargetTotal(invoice([fee('1.00')]), context(srl()), '0.00')).toMatchObject({ ok: false, error: { code: 'total_not_positive' } });
  });

  it('solveTargetTotal parses a large payload a bounded number of times', () => {
    const spy = vi.spyOn(invoiceInputSchema, 'safeParse');
    const notes = Array.from({ length: 20 }, () => 'nota '.repeat(399));
    const solved = solveTargetTotal(invoice([fee('1.00')], { notes, metadata: Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`k${index}`, 'v'.repeat(500)])) }), context(forfettarioProfessional()), '1562.00');
    expect(solved).toMatchObject({ ok: true, unit_price: '1500.00' });
    expect(spy.mock.calls.length).toBeLessThanOrEqual(3);
    spy.mockRestore();
  });
});

describe('credit notes and the stamp duty (U-14)', () => {
  const note = (extra: Record<string, unknown> = {}) => invoice([fee('100.00', { description: 'Sconto concordato sulla fattura 12' })], { type: 'credit_note', related_document: { number: '12', date: '2026-11-02' }, ...extra });

  it('a partial TD04 owes its own duty but credits no recharge by default (golden)', () => {
    const result = derive(note(), context(forfettarioProfessional()));
    expect(result.errors).toEqual([]);
    expect(result.invoice!.lines.map(line => [line.description, line.amount])).toEqual([['Sconto concordato sulla fattura 12', '100.00']]);
    expect(result.invoice!.stamp_duty).toEqual({ applies: true, virtual: true, amount: '2.00', threshold: '77.47', trigger_base: '104.00', charged_to_customer: false, included_in_total: false });
    expect(result.invoice!.totals).toMatchObject({ social_security: '4.00', document_total: '104.00', revenue_effect: '-104.00' });
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: 'stamp_duty.absorbed', uncertainty: 'U-03' }));
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: 'fiscal.uncertain_default', uncertainty: 'U-14' }));
    // Crediting the 2 euro back is an explicit choice for this note.
    const credited = derive(note({ overrides: { stamp_duty: { charge_customer: true } } }), context(forfettarioProfessional()));
    expect(credited.invoice!.totals.document_total).toBe('106.00');
    expect(credited.defaults_applied).toContainEqual(expect.objectContaining({ rule: 'stamp_duty.credit_note_recharge', value: true, setting: { value: true, is_default: false, verified_by_accountant: false } }));
    // U-14 skip: no duty on credit notes.
    const skipped = derive(note(), context(forfettarioProfessional(), { settings: { 'U-14': { value: 'skip' } } }));
    expect(skipped.invoice!.stamp_duty.applies).toBe(false);
    expect(skipped.defaults_applied.find(entry => entry.rule === 'stamp_duty.credit_note')!.explanation.en).toContain('As the company chose');
  });

  it('refuses a note dated before the invoice it corrects (00418), and derives TD05 debit notes', () => {
    const early = derive(note({ related_document: { number: '12', date: '2026-12-01' }, date: '2026-11-30' }), context(forfettarioProfessional()));
    expect(early.errors).toEqual([expect.objectContaining({ code: 'related_document.date_order', sdi_code: '00418', pointer: '/related_document/date' })]);
    const debit = derive(invoice([fee('100.00')], { type: 'debit_note', related_document: { number: '12', date: '2026-11-02' } }), context(srl()));
    expect(debit.errors).toEqual([]);
    expect(debit.invoice).toMatchObject({ document_type: 'TD05', totals: { document_total: '122.00', revenue_effect: '122.00' } });
  });
});

describe('issue pointers point into the request', () => {
  it('maps derivation and L3 issues back to the client\'s line index when a derived line sits in the middle', () => {
    const recharge = { description: 'Rimborso imposta di bollo', unit_price: '2.00', derived: true, kind: 'stamp_duty_recharge' };
    const result = derive(invoice([fee('100.00'), recharge, fee('50.00', { vat: { rate: '22.00' } })]), context(forfettarioProfessional()));
    expect(result.errors).toEqual([expect.objectContaining({ code: 'regime.rf19.vat_forbidden', pointer: '/lines/2/vat/rate', target: 'input' })]);
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: 'line.derived_stripped', pointer: '/lines/1', target: 'input' }));
    const n1 = derive(invoice([fee('100.00'), recharge, fee('50.00', { vat: { rate: '0.00', nature: 'N1', legal_reference: 'Escluso art. 15 DPR 633/1972' } })]), context(srl()));
    expect(n1.warnings).toContainEqual(expect.objectContaining({ code: 'stamp_duty.verify_n1', pointer: '/lines/2/vat/nature', target: 'input' }));
    const reference = derive(invoice([fee('100.00'), recharge, fee('90.00', { vat: { rate: '0.00', nature: 'N4' } })]), context(srl()));
    expect(reference.warnings).toContainEqual(expect.objectContaining({ code: 'vat.nature_reference_missing', pointer: '/lines/2/vat/legal_reference', target: 'input' }));
    expect(reference.warnings).toContainEqual(expect.objectContaining({ code: 'stamp_duty.absorbed', pointer: '/stamp_duty/charged_to_customer', target: 'invoice' }));
  });

  it('puts a profile-caused issue at the request field, with the profile pointer', () => {
    const missing = derive(invoice([fee('500.00')]), context(forfettarioProfessional(), { customer: foreignConsumer() }));
    expect(missing.errors).toEqual([expect.objectContaining({ code: 'customer.foreign_consumer_placeholder_missing', pointer: '/customer', target: 'input', params: { profile_pointer: '/foreign_consumer_placeholder' } })]);
    expect(missing.errors[0]!.message.en).toContain('in the company settings');
    expect(derive(invoice([fee('100.00'), fee('-100.00')]), context(srl())).errors).toEqual([expect.objectContaining({ code: 'total_not_positive', pointer: '/lines', target: 'input' })]);
  });
});

describe('input fields that only derive() writes', () => {
  it('ignores output-only line fields and reports a value that differs from the computed one', () => {
    const result = derive(invoice([fee('200.00', { number: 1, amount: '100.00', counts_as_revenue: true, derived: false })]), context(srl()));
    expect(result.errors).toEqual([]);
    expect(result.invoice!.lines[0]!.amount).toBe('200.00');
    expect(result.warnings.filter(issue => issue.code === 'line.output_field_ignored')).toEqual([expect.objectContaining({ pointer: '/lines/0/amount', params: { field: 'amount', sent: '100.00', computed: '200.00' } })]);
  });

  it('keeps output-only fields and derived-only kinds out of the input JSON Schema', () => {
    const schema = z.toJSONSchema(invoiceInputSchema, { io: 'input' }) as Mutable;
    const line = schema.properties.lines.items;
    for (const field of ['number', 'amount', 'counts_as_revenue', 'derived']) expect(Object.keys(line.properties)).not.toContain(field);
    expect(line.properties.kind.enum).toEqual(['standard', 'expense_reimbursement_analytic', 'expense_reimbursement_flat']);
    for (const field of ['stamp_duty', 'social_security', 'withholding', 'customer_details', 'totals']) expect(Object.keys(schema.properties)).not.toContain(field);
    expect(Object.keys(schema.properties.overrides.properties)).toEqual(['stamp_duty', 'social_security', 'withholding']);
    // The schema is the canonical input and says so: a representation goes through derive(), which strips it first.
    expect(line.additionalProperties).toBe(false);
    expect(line.description).not.toContain('accepted and ignored');
    expect(line.description).toContain('`derive()` removes them');
    expect(schema.description).toContain('the request body is this schema or an `Invoice`');
    const representation = derive(invoice([fee('100.00')]), context(srl())).invoice!;
    expect(invoiceInputSchema.safeParse(representation).success).toBe(false);
    expect(invoiceInputSchema.safeParse(invoiceToInput(representation)).success).toBe(true);
    expect(derive(representation, context(srl())).errors).toEqual([]);
    expect(codes(derive(invoice([fee('2.00', { kind: 'social_security_recharge' })]), context(srl())), 'errors')).toEqual(['line.kind_derived_only']);
  });

  it('accepts a numbering series identifier only', () => {
    expect(derive(invoice([fee('1.00')], { series: 'FV' }), context(srl())).invoice!.series).toBe('FV');
    for (const series of ['FV#2026', '<x>&\u0007', 'una serie lunghissima', '-FV']) {
      expect(derive(invoice([fee('1.00')], { series }), context(srl())).errors).toEqual([expect.objectContaining({ code: 'invalid_series', pointer: '/series' })]);
    }
  });
});

describe('RF01 stamp-duty policy (U-03)', () => {
  it('recharges the duty with an N1 line when the ordinario profile says so', () => {
    const base = srl();
    const charging = companyFiscalProfileSchema.parse({ ...base, ordinario: { ...base.ordinario!, stamp_duty_policy: 'charge_customer' } });
    const result = derive(invoice([fee('100.00', { vat: { rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 DPR 633/1972' } })]), context(charging));
    expect(result.invoice!.vat_summary.map(group => [group.nature, group.taxable_amount])).toEqual([['N4', '100.00'], ['N1', '2.00']]);
    expect(result.invoice!.totals.document_total).toBe('102.00');
    expect(codes(result, 'warnings')).not.toContain('stamp_duty.absorbed');
    // Absorbed (the RF01 default): U-03 is its own register question, never a /forfettario pointer.
    const absorbed = derive(invoice([fee('100.00', { vat: { rate: '0.00', nature: 'N4', legal_reference: 'Esente' } })]), context(base));
    expect(absorbed.defaults_applied.find(entry => entry.uncertainty === 'U-03')!.setting).toEqual({ value: 'not_included', is_default: true, verified_by_accountant: false });
  });
});

describe('context and staleness', () => {
  it('picks the rule pack of the derived date from IT_RULE_PACKS', () => {
    const late = derive(invoice([fee('100.00')], { date: '2026-12-31' }), context(srl(), { rules: IT_RULE_PACKS, today: '2027-01-02' }));
    expect(late.errors).toEqual([]);
    expect(late.invoice!.rules_version).toBe('it-2026.1+sdi-1.8.4');
    const draft = derive({ customer: 'cus_01SANDBOX', lines: [fee('100.00')] }, context(srl(), { rules: IT_RULE_PACKS, today: '2027-01-02' }));
    expect(draft.invoice!.rules_version.startsWith('it-2027.1')).toBe(true);
    const single = derive(invoice([fee('100.00')], { date: '2027-01-04' }), context(srl()));
    expect(single.errors).toEqual([expect.objectContaining({ code: 'rules.pack_not_applicable', params: expect.objectContaining({ covers: [{ rules_version: 'it-2026.1', from: '2026-01-01', to: '2026-12-31' }] }) })]);
  });

  it('is stale when a draft dated today is read on a later day, or the adapter moves the SdI rule set', () => {
    const ctx = context(srl());
    const draft = derive({ customer: 'cus_01SANDBOX', lines: [fee('100.00')] }, ctx).invoice!;
    expect(isDerivationStale(draft, ctx)).toBe(false);
    expect(isDerivationStale(draft, { ...ctx, today: '2026-12-02' })).toBe(true);
    const day = '2027-01-09';
    const near = context(forfettarioProfessional(), { rules: rulePackFor(day), today: day });
    const january = derive(invoice([fee('100.00')], { date: day }), near).invoice!;
    expect(january.rules_version).toBe('it-2027.1+sdi-1.8.4');
    expect(isDerivationStale(january, near)).toBe(false);
    expect(isDerivationStale(january, { ...near, adapter: 'aruba' })).toBe(true);
  });
});

describe('process-global data is immutable', () => {
  it('deep-freezes the rule packs, the register and the rule catalogue', () => {
    for (const value of [IT_2026, IT_2026.stamp_duty, IT_2026.stamp_duty.natures.value, IT_2026.vat.rates.value, IT_2026.covers, IT_2027.forfettario.wording.regime.value, COEFFICIENT_GROUPS[0]!.ateco_2007_prefixes, UNCERTAINTY_REGISTER[1]!.setting!.options, DERIVATION_RULES['stamp_duty.trigger'].explanation]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
    expect(() => (IT_2026.vat.rates.value as string[]).push('99.00')).toThrow(TypeError);
    expect(() => { (IT_2026.stamp_duty.threshold as Mutable).value = '1.00'; }).toThrow(TypeError);
  });
});

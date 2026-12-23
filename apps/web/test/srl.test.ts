import { describe, expect, it } from 'vitest';
import { companyFiscalProfileRequestSchema, createPresetProfile, createSyntheticIdentifiers } from '@openfatture/domain';
import {
  capital, companyAnswers, companyDraft, companyFieldOf, companyPatch, companyRequest, companyResume,
  isCompany, registrationErrors, updateCompany, type CompanyAnswers,
} from '../src/features/onboarding/company-model';
import type { FiscalProfile } from '../src/features/onboarding/profile-model';
import { bodyOf, canCopy, draftOf, emptyDraft, invoiceChoices, type EditorDraft, type Invoice } from '../src/features/invoices/model';
import { acceptsNature, needsForeignVat, vatErrors } from '../src/features/invoices/vat-model';
import { typed } from '../src/features/invoices/money';

const ids = createSyntheticIdentifiers(7890);
const entity = ids.partitaIva();
it('opens foreign VAT controls only for a line-level preview refusal', () => {
  const issue = { code: 'derivation.feature_pending', detail: 'Synthetic refusal', pointer: '/lines/12/vat' };
  expect(needsForeignVat({ status: 422, errors: [issue] })).toBe(true);
  expect(needsForeignVat({ status: 422, errors: [{ ...issue, pointer: '/customer' }] })).toBe(false);
  expect(needsForeignVat({ status: 422, errors: [{ ...issue, code: 'invalid_type' }] })).toBe(false);
  expect(needsForeignVat({ status: 403, errors: [issue] })).toBe(false);
});

const details = (): CompanyAnswers => ({
  ...companyDraft(undefined, 'company@example.invalid'),
  denomination: 'Esempio Prove S.r.l.', vat_number: 'IT ' + entity, tax_code: entity,
  street: 'Via delle Prove', city: 'Milano', postal_code: '20100', province: 'mi', pec: 'studio@pec.example.invalid',
  office: 'mi', number: '0073', share_capital: '12.500,00', sole_shareholder: 'SM', liquidation_status: 'LN',
  next_invoice_number: '37', iban: ids.iban(),
});

describe('company registration and profile', () => {
  it('resumes at the first incomplete screen and resets corrupted select values', () => {
    const draft = details();
    expect(companyResume(companyDraft(undefined))).toBe('company');
    expect(companyResume({ ...draft, iban: 'invalid' })).toBe('billing');
    expect(companyResume(draft)).toBe('review');
    expect(companyDraft({ ...draft, vat_default_rate: '0.00' } as unknown as CompanyAnswers).vat_number).toBe('');
    expect(companyDraft({ ...draft, RF11: 'maybe' } as unknown as CompanyAnswers).RF11).toBe('no');
    expect(companyFieldOf('/profile/rea/share_capital')).toBe('share_capital');
    expect(companyFieldOf('/profile/ordinario/additional_tax_regimes/1')).toBe('RF11');
    expect(companyFieldOf('/profile/bank_accounts/0/iban')).toBe('iban');
  });

  it('keeps entered numbers exact and separates the company tax identifier from a personal code', () => {
    const draft = details();
    expect(registrationErrors(draft)).toEqual({});
    expect(capital(draft)).toBe('12500.00');
    expect(capital(updateCompany(draft, 'share_capital', '1,234.56', 'en'))).toBe('1234.56');
    expect(capital({ ...draft, share_capital: '-10' })).toBeUndefined();
    expect(registrationErrors({
      ...draft, denomination: 'A'.repeat(81), pec: 'sdi01@pec.fatturapa.it', tax_code: ids.codiceFiscale(), office: 'XYZ',
      sole_shareholder: '', liquidation_status: '', number: '123456789012345678901', share_capital: '',
    })).toMatchObject({
      denomination: 'srl.errors.longName', pec: 'srl.errors.pec', tax_code: 'srl.errors.taxCode', office: 'onboarding.f.errors.province',
      number: 'srl.errors.number', share_capital: 'srl.errors.capital', sole_shareholder: 'onboarding.f.errors.choose', liquidation_status: 'onboarding.f.errors.choose',
    });
  });

  it('builds an ordinary legal entity with its own register, bank account and no implicit secondary regimes', () => {
    const draft = details();
    const created = companyRequest(draft, 'account');
    expect(created).toMatchObject({
      account: 'account', next_invoice_number: 37, profile: {
        segment: 'societa', tax_regime: 'RF01', legal_form: 'srl', activity_kind: 'business',
        identity: { vat_number: entity, tax_code: entity, name: { denomination: draft.denomination } },
        rea: { office: 'MI', number: '0073', share_capital: '12500.00', sole_shareholder: 'SM', liquidation_status: 'LN' },
        ordinario: { vat_default_rate: '22.00', esigibilita_default: 'I', stamp_duty_policy: 'absorb' },
        bank_accounts: [{ iban: draft.iban, default: true }],
      },
    });
    expect(created.profile.ordinario).not.toHaveProperty('additional_tax_regimes');
    expect(created.profile).not.toHaveProperty('forfettario');
    expect(companyFiscalProfileRequestSchema.safeParse(created.profile).success).toBe(true);
    expect(companyRequest({ ...draft, legal_form: 'srls', RF11: 'yes', RF18: 'yes' }).profile)
      .toMatchObject({ legal_form: 'srls', ordinario: { additional_tax_regimes: ['RF11', 'RF18'] } });
  });

  it('patches only the changed fields and leaves identity, numbering and named bank accounts alone', () => {
    const profile = createPresetProfile('srl') as FiscalProfile;
    expect(isCompany(profile)).toBe(true);
    const original = companyAnswers(profile);
    expect(companyPatch(profile, original)).toEqual({});
    const locked = { ...profile, bank_accounts: [{ iban: ids.iban(), default: true, label: 'Business' }] };
    expect(companyPatch(locked, {
      ...original, denomination: 'changed', next_invoice_number: '8', number: '0009', RF18: 'yes', vat_default_rate: '4.00',
      email: 'accounting@example.invalid', pec: 'accounting@pec.example.invalid',
    })).toEqual({
      rea: { number: '0009' }, ordinario: { vat_default_rate: '4.00', additional_tax_regimes: ['RF18'] },
      contacts: { email: 'accounting@example.invalid', pec: 'accounting@pec.example.invalid' },
    });
  });
});

function zeroLine(nature: string, reference = 'Riferimento di prova') {
  const draft = emptyDraft('it');
  return { ...draft.lines[0]!, vat: '0.00', description: 'Servizio', price: typed('120', 'it', 'price'), nature, reference };
}
const draft = (operation: string, ...natures: string[]): EditorDraft => ({
  ...emptyDraft('it'), customerType: 'it_business', choices: { operation }, lines: natures.map(nature => zeroLine(nature)),
});

describe('VAT and linked documents', () => {
  it('keeps the series code, zero nature and norm on create, preview and line replacement', () => {
    const invoice = draft('', 'N4');
    invoice.choices = { series: '01', document: 'TD02' };
    for (const patch of [false, true]) {
      expect(bodyOf(invoice, { patch })).toMatchObject({
        series: '01', document_type: 'TD02', lines: [{ vat: { rate: '0.00', nature: 'N4', legal_reference: 'Riferimento di prova' }, vat_source: 'input' }],
      });
    }
    expect(bodyOf({ ...invoice, customerType: 'foreign_business' }).lines[0]).toMatchObject({ vat: { nature: 'N4' } });
    expect(acceptsNature('N6.1', '', 'it_individual')).toBe(false);
    expect(acceptsNature('N6.1', '', 'it_business')).toBe(true);
    expect(acceptsNature('N5', '', 'it_business', true)).toBe(false);
    const reverse = draft('', 'N6.2');
    reverse.lines[0]!.reference = '';
    expect(Object.values(vatErrors(reverse))).toContain('srl.vat.referenceHint');
  });

  it('blocks clearing or changing an imported foreign VAT rate to an implicit domestic default', () => {
    const invoice = draft('', 'N4');
    invoice.customerType = 'foreign_business';
    const line = invoice.lines[0]!;
    line.source = { vat_source: 'input', vat: { rate: '10.00' } };
    line.vat = '10.00';
    expect(vatErrors(invoice)).toEqual({});
    for (const rate of ['', '22.00']) {
      line.vat = rate;
      expect(Object.values(vatErrors(invoice))).toContain('srl.vat.abroad');
    }
  });

  it('flags a recharge when the form explicitly excludes stamp duty', () => {
    const travel = draft('RF11', 'N3.6');
    travel.choices = { ...travel.choices, duty: 'no', recharge: 'yes' };
    expect(vatErrors(travel)).toEqual({ recharge: 'srl.vat.conflict' });
    const exempt = draft('RF18', 'N4');
    exempt.choices = { ...exempt.choices, nb1: true, recharge: 'yes' };
    expect(vatErrors(exempt)).toEqual({ recharge: 'srl.vat.conflict' });
    exempt.choices.recharge = '';
    expect(vatErrors(exempt)).toEqual({});
  });

  it('requires explicit mixed-line duty and rejects incompatible operation families', () => {
    const enabled = ['RF11', 'RF18'];
    expect(vatErrors(draft('RF11', 'N5'), enabled)).toEqual({});
    expect(vatErrors(draft('RF11', 'N5'), []).operation).toBe('srl.vat.unknown');
    expect(vatErrors(draft('RF18', 'N4'), enabled)).toEqual({});
    expect(Object.values(vatErrors(draft('RF18', 'N5'), enabled))).toContain('srl.vat.verify');
    for (const lines of [['N5', 'N3.6'], ['N5', 'N1'], ['N1'], ['N2.2']]) expect(Object.values(vatErrors(draft('RF11', ...lines), enabled))).toContain('srl.vat.travel');
    for (const lines of [['N5', 'N2.2'], ['N3.6'], ['N3.6', 'N1']]) {
      const invoice = draft('RF11', ...lines);
      expect(vatErrors(invoice, enabled).duty).toBe('srl.vat.reviewDuty');
      invoice.choices!.duty = 'no';
      expect(vatErrors(invoice, enabled)).toEqual({});
      expect(bodyOf(invoice)).toMatchObject({ operation_regime: 'RF11', overrides: { stamp_duty: { applies: false } } });
    }
  });

  it('removes reset fields by merge patch while retaining unrelated accounting and reporting choices', () => {
    const invoice = draft('RF18', 'N4');
    invoice.extra = { operation_regime: 'RF11', overrides: { stamp_duty: { applies: true }, withholding: [] }, altri_dati_gestionali: [{ type: 'ORDER' }] };
    invoice.choices = { operation: 'RF18', duty: '', nb1: true };
    expect(bodyOf(invoice, { patch: true })).toMatchObject({ operation_regime: 'RF18', overrides: { stamp_duty: { applies: null } }, altri_dati_gestionali: [{ type: 'ORDER' }, { type: 'NB1' }] });
    expect(bodyOf(invoice)).toMatchObject({ overrides: { withholding: [] } });
    invoice.choices = { operation: '', duty: '', nb1: false };
    expect(bodyOf(invoice, { patch: true })).toMatchObject({ operation_regime: null, altri_dati_gestionali: [{ type: 'ORDER' }] });
    expect(bodyOf(invoice)).not.toHaveProperty('operation_regime');
  });

  it('previews the original linked recipient, regime and reference without overwriting them in a note patch', () => {
    const source = {
      document_type: 'TD04', type: 'credit_note', client_reference_id: 'note:1', operation_regime: 'RF11', tax_regime: 'RF11', series: '01',
      customer: 'customer', customer_details: { type: 'it_business', name: 'Cliente' }, related_document: { number: '15/01', date: '2026-03-01' },
      lines: [{ description: 'Servizio', unit_price: '100.00', vat_source: 'input', vat: { rate: '0.00', nature: 'N5', legal_reference: 'Rif.' } }], notes: [],
    } as unknown as Invoice;
    const invoice = draftOf(source, 'it');
    expect(invoiceChoices(invoice)).toMatchObject({ operation: 'RF11', document: 'TD04', series: '01' });
    expect(bodyOf(invoice)).toMatchObject({ customer: source.customer, client_reference_id: 'note:1', related_document: source.related_document, operation_regime: 'RF11' });
    const patch = bodyOf({ ...invoice, choices: { document: 'TD01', operation: 'RF18' } }, { patch: true });
    for (const key of ['customer', 'client_reference_id', 'document_type', 'type', 'related_document', 'operation_regime']) expect(patch).not.toHaveProperty(key);
    expect(canCopy(source)).toBe(false);
  });
});

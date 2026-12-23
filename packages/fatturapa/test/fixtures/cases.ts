/**
 * The golden render cases and the per-code L1 fixtures (PR-13). Every identity is synthetic and
 * checksum-valid (`createSyntheticIdentifiers`, the developer presets), every address and email is
 * fictional, and the files are never sent anywhere.
 *
 * `scripts/gen-fixtures.ts` renders the golden cases, derives each L1 fixture from a golden file by one
 * hand-written mutation, and writes `manifest.json` with the **declared** expectations: the schema
 * verdicts and the SdI codes each file must raise. The unit tests check the WASM validator and L1
 * against the manifest; `tests/integration/test_fatturapa_oracle.py` checks Python lxml against the same
 * manifest, so the two engines must agree on every fixture.
 */
import {
  companyFiscalProfileSchema, createPresetProfile, createSyntheticIdentifiers, derive, partySchema, rulePackFor,
  type CompanyFiscalProfile, type DeriveContext, type ForfettarioSettings, type PartyInput, type UncertaintyChoices,
} from '@openfatture/domain';
import type { RenderInput } from '../../src/render.js';
import type { SchemaId } from '../../src/references.js';
import type { TransmissionProfile } from '../../src/transmission-profile.js';

export const TODAY = '2026-12-01' as const;
const ids = createSyntheticIdentifiers(1301);
export const CUSTOMER_VAT = ids.partitaIva();
export const PRIVATE_TAX_CODE = ids.codiceFiscale({ sex: 'M', birth_date: '1988-06-15' });
const ADDRESS = { street: 'Via di Prova', street_number: '7', postal_code: '20121', city: 'Milano', province: 'MI' } as const;

export const business = (extra: Partial<PartyInput> = {}) => partySchema.parse({ type: 'it_business', name: 'Cliente Sandbox SRL', vat_number: CUSTOMER_VAT, address: ADDRESS, delivery: { recipient_code: 'SBX0000' }, ...extra });
export const privatePerson = () => partySchema.parse({ type: 'it_individual', first_name: 'Mario', last_name: 'Sandbox', tax_code: PRIVATE_TAX_CODE, address: ADDRESS });
const foreignAddress = (country: string) => ({ street: 'Sandbox Avenue', street_number: '1', postal_code: '10001', city: 'New York', country });
export const foreignBusiness = (country = 'US') => partySchema.parse({ type: 'foreign_business', name: 'Sandbox Inc.', country, tax_id: '12-3456789', address: foreignAddress(country) });
export const foreignConsumer = () => partySchema.parse({ type: 'foreign_individual', first_name: 'Jane', last_name: 'Sandbox', country: 'DE', address: { street: 'Teststrasse', street_number: '1', postal_code: '10115', city: 'Berlin', country: 'DE' } });

export function forfettario(settings: Partial<ForfettarioSettings> = {}, extra: Partial<CompanyFiscalProfile> = {}): CompanyFiscalProfile {
  const base = createPresetProfile('forfettario_professional', { seed: 13 });
  return { ...base, ...extra, forfettario: { ...base.forfettario!, ...settings } };
}
export const srl = () => createPresetProfile('srl', { seed: 13 });
export function multiActivitySrl(): CompanyFiscalProfile {
  const profile = srl();
  return companyFiscalProfileSchema.parse({ ...profile, ordinario: { ...profile.ordinario!, additional_tax_regimes: ['RF11', 'RF18'] } });
}

const fee = (unit_price: string, extra: Record<string, unknown> = {}) => ({ description: 'Sviluppo applicazione web', unit_price, ...extra });
const doc = (lines: unknown[], extra: Record<string, unknown> = {}) => ({ customer: 'cus_01SANDBOX', date: TODAY, lines, ...extra });

export interface GoldenCase {
  readonly name: string;
  readonly description: string;
  readonly input: Record<string, unknown>;
  readonly profile: CompanyFiscalProfile;
  readonly context?: Partial<DeriveContext>;
  readonly number: string;
  readonly mode?: RenderInput['mode'];
  readonly transmission?: TransmissionProfile;
}

const at = (date: string): Partial<DeriveContext> => ({ rules: rulePackFor(date as typeof TODAY), today: date as typeof TODAY });
const settings = (choices: UncertaintyChoices): Partial<DeriveContext> => ({ settings: choices });

/** Every PR-09 golden case that derives without errors, plus the shapes the renderer must cover. */
export const GOLDEN_CASES: readonly GoldenCase[] = [
  { name: 'forfettario-1500', description: 'PR-09: forfettario 1,500 euro, TC22 4%, U-19 exclude, stamp duty recharged', input: doc([fee('1500.00')]), profile: forfettario(), number: '1' },
  { name: 'forfettario-1500-u19-include', description: 'PR-09: the same with U-19 include (cassa 60.08)', input: doc([fee('1500.00')]), profile: forfettario({ recharge_in_social_security_base: true }), number: '2' },
  { name: 'forfettario-1500-absorb', description: 'PR-09: the same with the stamp duty absorbed (U-03)', input: doc([fee('1500.00')]), profile: forfettario({ stamp_duty_policy: 'absorb' }), number: '3' },
  { name: 'forfettario-70', description: 'PR-09: 70 euro, under the stamp-duty threshold', input: doc([fee('70.00')]), profile: forfettario(), number: '4' },
  { name: 'forfettario-76-u04', description: 'PR-09: 76 euro + 4% crosses the threshold with U-04', input: doc([fee('76.00')]), profile: forfettario(), number: '5' },
  { name: 'forfettario-advance-deduction', description: 'PR-09: a negative line of -500 on 2,000', input: doc([fee('2000.00'), fee('-500.00', { description: 'Acconto già fatturato' })]), profile: forfettario(), number: '6' },
  { name: 'forfettario-2027-wording', description: 'PR-09: dated 2027-01-02, the 2026 wording kept (U-01 default)', input: doc([fee('1500.00')], { date: '2027-01-02' }), profile: forfettario(), context: at('2027-01-02'), number: '1' },
  { name: 'forfettario-2027-dual-citation', description: 'PR-09: dated 2027-01-02, the dual citation chosen (U-01)', input: doc([fee('1500.00')], { date: '2027-01-02' }), profile: forfettario(), context: { ...at('2027-01-02'), ...settings({ 'U-01': { value: 'dual_citation', verified_by_accountant: true } }) }, number: '2' },
  { name: 'srl-22', description: 'PR-09: SRL, 1,200 + 4 x 85 at 22%', input: doc([fee('1200.00'), fee('85.00', { quantity: '4', description: 'Ore di assistenza', unit: 'ore' })]), profile: srl(), number: 'FV-12/2026' },
  { name: 'credit-note', description: 'PR-09: a forfettario credit note (TD04) with its related invoice', input: doc([fee('500.00')], { type: 'credit_note', related_document: { number: '12', date: '2026-11-02' } }), profile: forfettario(), number: 'NC-1' },
  { name: 'forfettario-n1-recharge', description: 'U-02 = N1: the recharge line in its own N1 summary', input: doc([fee('1500.00')]), profile: forfettario(), context: settings({ 'U-02': { value: 'N1' } }), number: '7' },
  { name: 'forfettario-recharge-line', description: 'U-06 = line: the INPS recharge as a line', input: doc([fee('1500.00')]), profile: forfettario(), context: settings({ 'U-06': { value: 'line' } }), number: '8' },
  { name: 'forfettario-private', description: 'A private customer: codice fiscale only, 0000000', input: doc([fee('300.00', { description: 'Consulenza' })]), profile: forfettario(), context: { customer: privatePerson() }, number: '9' },
  { name: 'forfettario-foreign-consumer', description: 'A foreign consumer with no tax ID: the U-22 placeholder, XXXXXXX', input: doc([fee('300.00')]), profile: forfettario({}, { foreign_consumer_placeholder: '99999999999' }), context: { customer: foreignConsumer() }, number: '10' },
  { name: 'forfettario-pec', description: 'Delivery by PEC (CodiceDestinatario 0000000)', input: doc([fee('400.00')]), profile: forfettario(), context: { customer: business({ delivery: { pec: 'fatture@pec.sandbox.invalid' } }) }, number: '11' },
  { name: 'srl-foreign-business', description: 'An SRL invoicing a non-EU business: N2.1, XXXXXXX, CAP 00000', input: doc([fee('2500.00', { vat: { rate: '0.00', nature: 'N2.1', legal_reference: 'Non soggetta art. 7-ter DPR 633/1972' } })]), profile: srl(), context: { customer: foreignBusiness() }, number: 'FV-13/2026' },
  { name: 'srl-mixed-rates', description: 'Two rates and an exempt line: three summaries, discounts, a fractional quantity', input: doc([
    fee('1000.00', { discounts: [{ percent: '10.00' }, { amount: '15.50' }] }),
    fee('12.345', { quantity: '3.5', description: 'Materiale di consumo', vat: { rate: '10.00' } }),
    fee('100.00', { description: 'Formazione esente', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 DPR 633/1972' } }),
  ]), profile: srl(), number: 'FV-14/2026' },
  { name: 'srl-full', description: 'Notes over 200 characters, item code, period, references, AltriDatiGestionali and a bank transfer', input: doc([
    fee('950.00', { item_code: 'SKU-1042', period: { from: '2026-11-01', to: '2026-11-30' }, description: 'Canone mensile 100 € incluso – novembre' }),
  ], {
    notes: [`Commessa n. 42 – l’attività di consulenza concordata ${'sviluppo '.repeat(30)}fine`],
    references: { purchase_order: { id: 'PO-2026-77', date: '2026-10-15', cig: 'ABC1234567' } },
    altri_dati_gestionali: [{ type: 'NOTE', text: 'Riferimento interno sandbox', date: '2026-11-30' }],
    payment: { terms: 'TP02', method: 'MP05', due_date: '2026-12-31', iban: ids.iban() },
  }), profile: srl(), context: { customer: business({ name: 'L’Officina S.r.l.' }) }, number: 'FV-15/2026' },
  { name: 'srl-intento', description: 'A declaration of intent (INTENTO) on the N3.5 line, where SdI reads it; another AltriDatiGestionali on line 1', input: doc([
    fee('1000.00'),
    fee('500.00', { description: 'Fornitura non imponibile', vat: { rate: '0.00', nature: 'N3.5', legal_reference: 'Non imponibile art. 8 c.1 lett. c DPR 633/1972' } }),
  ], { altri_dati_gestionali: [{ type: 'INTENTO', text: '08060120341234567-000001', date: '2026-11-01' }, { type: 'NOTE', text: 'Riferimento interno sandbox' }] }), profile: srl(), number: 'FV-16/2026' },
  { name: 'forfettario-test-mode', description: 'A test-mode render: the SEC-02 Causale marker comes first', input: doc([fee('1500.00')]), profile: forfettario(), number: '12', mode: 'test' },
  { name: 'forfettario-aruba', description: 'The Aruba transmission profile (IdTrasmittente IT01879020517)', input: doc([fee('1500.00')]), profile: forfettario(), number: '13', transmission: { kind: 'aruba', progressivo_invio: 'OF0000013' } },
  { name: 'srl-exempt-references', description: 'C3-6: two exempt (N4) norms on three lines: one DatiRiepilogo per RiferimentoNormativo, both at 0.00/N4', input: doc([
    fee('1000.00'),
    fee('100.00', { description: 'Corso di formazione', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 c.1 n. 20 DPR 633/1972' } }),
    fee('50.00', { description: 'Visita medica del lavoro', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 c.1 n. 18 DPR 633/1972' } }),
    fee('25.00', { description: 'Materiale didattico del corso', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 c.1 n. 20 DPR 633/1972' } }),
  ]), profile: srl(), number: 'FV-17/2026' },
  { name: 'professional-cassa-exempt-references', description: 'C3-6: a professional\'s 4% cassa (N4) on fees under two exempt norms, shared pro rata; the fees carry Ritenuta SI', input: doc([
    fee('1000.00', { description: 'Prestazione esente (prima norma)', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 c.1 n. 18 DPR 633/1972' } }),
    fee('500.00', { description: 'Prestazione esente (seconda norma)', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Esente art. 10 c.1 n. 20 DPR 633/1972' } }),
  ]), profile: createPresetProfile('rf01_professional', { seed: 13 }), number: 'P-1/2026' },
  { name: 'srl-advance', description: 'RF01 TD02 advance, two VAT rates and independent rounding', input: doc([
    fee('101.07', { description: 'Acconto pernottamento', vat: { rate: '10.00' } }),
    fee('15.21', { description: 'Acconto servizi accessori', vat: { rate: '22.00' } }),
  ], { document_type: 'TD02' }), profile: multiActivitySrl(), number: 'AC-1/2026' },
  { name: 'srl-travel-margin', description: 'RF11 travel margin with a separately classified negative adjustment and explicit duty decision', input: doc([
    fee('1265.92', { description: 'Pacchetto turistico di prova', vat: { rate: '0.00', nature: 'N5', legal_reference: 'Art. 74-ter DPR 633/1972' } }),
    fee('-18.45', { description: 'Rettifica di prova', vat: { rate: '0.00', nature: 'N2.2', legal_reference: 'Norma di prova N2.2' } }),
  ], { operation_regime: 'RF11', overrides: { stamp_duty: { applies: false } } }), profile: multiActivitySrl(), number: 'VI-1/2026' },
  { name: 'srl-travel-non-taxable', description: 'RF11 non-taxable service and one explicit stamp duty recharge in N1', input: doc([
    fee('920.85', { description: 'Servizi di viaggio di prova', vat: { rate: '0.00', nature: 'N3.6', legal_reference: 'Art. 74-ter c. 6 DPR 633/1972' } }),
  ], { operation_regime: 'RF11', overrides: { stamp_duty: { applies: true, charge_customer: true } } }), profile: multiActivitySrl(), number: 'VI-2/2026' },
  { name: 'srl-travel-credit', description: 'RF11 TD04 partial credit referring to a previous-year sale', input: doc([
    fee('180.33', { description: 'Rimborso parziale di prova', vat: { rate: '0.00', nature: 'N5', legal_reference: 'Art. 141 TU IVA' } }),
  ], { document_type: 'TD04', date: '2027-01-12', operation_regime: 'RF11', related_document: { number: 'VI-1/2026', date: TODAY } }), profile: multiActivitySrl(), context: at('2027-01-12'), number: 'NC-1/2027' },
  { name: 'srl-other-exempt', description: 'RF18 exempt insurance document with the issuer-provided NB1 declaration', input: doc([
    fee('122.45', { description: 'Premio assicurativo di prova', vat: { rate: '0.00', nature: 'N4', legal_reference: 'Art. 10 c. 1 n. 2 DPR 633/1972' } }),
  ], { operation_regime: 'RF18', altri_dati_gestionali: [{ type: 'NB1' }] }), profile: multiActivitySrl(), number: 'AS-1/2026' },
];

/** Derives a golden case. Throws when the derivation has errors (a golden case must not). */
/** One delivery supplies two distinct rows. The second refers only to the last row. */
export function deliveryCase() {
  const base = GOLDEN_CASES.find(row => row.name === 'srl-22')!;
  return {
    ...base, name: 'deferred-supplies',
    input: { ...base.input, document_type: 'TD24', date: TODAY, lines: [
      fee('1.50', { description: 'Quaderno' }), fee('0.50', { description: 'Penna' }), fee('2.00', { description: 'Album' }),
    ], references: {
      purchase_order: { id: 'OD-1' },
      delivery_notes: [{ number: 'DDT & 61', date: TODAY, lines: [1, 2] }, { number: 'DDT/62', date: TODAY, lines: [3] }],
    } },
  };
}

export function deriveCase(entry: GoldenCase) {
  const context: DeriveContext = { profile: entry.profile, customer: business(), rules: rulePackFor(TODAY), today: TODAY, ...entry.context };
  const result = derive(entry.input, context);
  if (!result.invoice || result.errors.length > 0) throw new Error(`${entry.name}: ${result.errors.map(error => `${error.code} ${error.pointer}`).join(', ')}`);
  return { invoice: result.invoice, context };
}

export interface FixtureExpectation {
  readonly file: string;
  readonly kind: 'golden' | 'l1' | 'schema';
  readonly description: string;
  /** The declared verdict of each schema; both engines must agree. */
  readonly schemas: Readonly<Partial<Record<SchemaId, boolean>>>;
  /** The SdI codes L1/L2 must raise (sorted, without duplicates); empty for a clean file. */
  readonly codes: readonly string[];
  readonly context?: {
    readonly reception_date?: string;
    readonly file_name?: string;
    readonly file_size?: number;
    readonly file_name_used?: boolean;
    readonly invoice_registered?: boolean;
  };
}

export const BOTH: Readonly<Partial<Record<SchemaId, boolean>>> = { 'fatturapa-1.2.3': true, 'fatturapa-1.2.4': true };
export const NEITHER: Readonly<Partial<Record<SchemaId, boolean>>> = { 'fatturapa-1.2.3': false, 'fatturapa-1.2.4': false };

/**
 * Italian rule pack for invoices dated in 2027 (plan §3.10), under the law in force on its review date.
 *
 * - From 2027-01-01 the forfettario moves to the new TUIR (D.Lgs. 117/2026, artt. 232-243) and the VAT
 *   references to the TU IVA (D.Lgs. 10/2026). The AdE has published no new invoice wording, so the
 *   wording is a U-01 choice whose default keeps the 2026 text [R:forfettario §2.2].
 * - The employment-income cap goes back to 30,000 euro (TUIR art. 233 c. 1 lett. f) [V].
 * - The DDL Bilancio 2027 thresholds are pending legislation [P]: they are listed under `pending`
 *   with **no value**, and ship only after publication in the Gazzetta Ufficiale (U-16).
 * - INPS publishes the 2027 rates and amounts in February: `social_security.inps` is absent.
 * - XSD 1.2.4 and the SdI rules 1.8.5 apply to files received from 2027-01-11 (`sdi`).
 */
import type { CivilDate } from '../../src/civil-date.js';
import { deepFreeze } from '../../src/deep-freeze.js';
import type { RuleConfidence, RuleParameter, RulePack } from '../../src/rule-pack.js';
import { COEFFICIENT_GROUPS, LAST_REVIEWED, SDI_RULE_SETS, SOURCES, WORDING_2026, WORDING_2027_DUAL_CITATION } from './shared.js';

const FROM: CivilDate = '2027-01-01';
const TO: CivilDate = '2027-12-31';

function p<T>(value: T, source_url: string, confidence: RuleConfidence, extra: Partial<Omit<RuleParameter<T>, 'value' | 'source_url' | 'confidence'>> = {}): RuleParameter<T> {
  return Object.freeze({ value, effective_from: FROM, source_url, confidence, last_reviewed: LAST_REVIEWED, ...extra });
}

const U01_NOTE = { it: 'Scelta del commercialista (U-01): la dicitura 2026 resta predefinita finché l\'Agenzia non pubblica quella nuova.', en: 'The commercialista\'s choice (U-01): the 2026 wording stays the default until the Agenzia publishes new wording.' };

export const IT_2027: RulePack = deepFreeze({
  version: 'it-2027.1',
  country: 'IT',
  year: 2027,
  covers: { from: FROM, to: TO },
  last_reviewed: LAST_REVIEWED,

  forfettario: {
    revenue_cap: p('85000.00', SOURCES.TUIR_2026, 'V', { note: { it: 'TUIR art. 232.', en: 'TUIR art. 232.' } }),
    immediate_exit: p('100000.00', SOURCES.TUIR_2026, 'V', { note: { it: 'TUIR art. 238.', en: 'TUIR art. 238.' } }),
    staff_cost_cap: p('20000.00', SOURCES.TUIR_2026, 'V'),
    employment_income_cap: p('30000.00', SOURCES.TUIR_2026, 'V', { note: { it: 'TUIR art. 233 c. 1 lett. f; il DDL Bilancio 2027 lo porterebbe a 35.000 euro (U-16).', en: 'TUIR art. 233 c. 1 lett. f; the DDL Bilancio 2027 would raise it to 35,000 euro (U-16).' } }),
    tax_rate: p('15.00', SOURCES.TUIR_2026, 'V'),
    startup_tax_rate: p('5.00', SOURCES.TUIR_2026, 'V'),
    startup_years: p(5, SOURCES.TUIR_2026, 'V'),
    coefficient_groups: p(COEFFICIENT_GROUPS, SOURCES.TUIR_2026, 'V', { note: { it: 'Ancora per ATECO 2007 (TUIR art. 235 c. 6).', en: 'Still keyed on ATECO 2007 (TUIR art. 235 c. 6).' } }),
    substitute_tax_f24_codes: p({ first_advance: '1790', second_advance: '1791', balance: '1792' }, SOURCES.REDDITI_PF_2026_LM, 'S'),
    advance_thresholds: p({ none_below: '51.65', single_payment_below: '257.52' }, SOURCES.RIS_93E_2019, 'S'),
    eu_services_riferimento_normativo: p('Operazione non soggetta art. 7-ter DPR 633/1972', SOURCES.TU_IVA_2026, 'U', { uncertainty: 'U-05', note: { it: 'Dal 2027 il TU IVA (D.Lgs. 10/2026) rinumera l\'art. 7-ter (artt. 17-23): il riferimento resta quello del 2026 finché il commercialista non lo verifica.', en: 'From 2027 the TU IVA (D.Lgs. 10/2026) renumbers art. 7-ter (arts. 17-23): the reference stays the 2026 one until the commercialista verifies it.' } }),
    wording: {
      regime: p({ keep_2026_wording: WORDING_2026.regime, dual_citation: WORDING_2027_DUAL_CITATION.regime }, SOURCES.GUIDA_FE, 'U', { uncertainty: 'U-01', note: U01_NOTE }),
      no_withholding_c67: p({ keep_2026_wording: WORDING_2026.no_withholding_c67, dual_citation: WORDING_2027_DUAL_CITATION.no_withholding_c67 }, SOURCES.GUIDA_FE, 'U', { uncertainty: 'U-01', note: U01_NOTE }),
      riferimento_normativo: p({ keep_2026_wording: WORDING_2026.riferimento_normativo, dual_citation: WORDING_2027_DUAL_CITATION.riferimento_normativo }, SOURCES.TUIR_2026, 'U', { uncertainty: 'U-01', note: U01_NOTE }),
    },
  },

  social_security: {
    inps_recharge_rate: p('4.00', SOURCES.L_662_1996_ART_1, 'V'),
    inps_recharge_description: p('Rivalsa INPS 4% (art. 1, c. 212, L. 662/1996)', SOURCES.L_662_1996_ART_1, 'S', { uncertainty: 'U-06' }),
  },

  stamp_duty: {
    amount: p('2.00', SOURCES.DPR_642_1972, 'V'),
    threshold: p('77.47', SOURCES.DPR_642_1972, 'V'),
    natures: p(['N2.1', 'N2.2', 'N3.5', 'N3.6', 'N4'] as const, SOURCES.GUIDA_BOLLO, 'V'),
    excluded_document_types: p(['TD16', 'TD17', 'TD18', 'TD19', 'TD28'] as const, SOURCES.GUIDA_BOLLO, 'V'),
    recharge_description: p('Rimborso imposta di bollo', SOURCES.GUIDA_FE, 'V'),
    excluded_legal_reference: p('Esclusa art. 15 DPR 633/1972', SOURCES.DPR_633_1972_ART_15, 'S', { note: { it: 'Dal 2027 il TU IVA (D.Lgs. 10/2026) rinumera l\'articolo.', en: 'From 2027 the TU IVA (D.Lgs. 10/2026) renumbers the article.' } }),
    payment_deadlines: p([
      { id: 'stamp_duty_q1', label: { it: 'Bollo 1° trimestre', en: 'Stamp duty Q1' }, date: '2027-05-31' },
      { id: 'stamp_duty_q2', label: { it: 'Bollo 2° trimestre', en: 'Stamp duty Q2' }, date: '2027-09-30' },
      { id: 'stamp_duty_q3', label: { it: 'Bollo 3° trimestre', en: 'Stamp duty Q3' }, date: '2027-11-30' },
      { id: 'stamp_duty_q4', label: { it: 'Bollo 4° trimestre', en: 'Stamp duty Q4' }, date: '2028-02-29' },
    ], SOURCES.GUIDA_BOLLO, 'V'),
    deferral_threshold: p('5000.00', SOURCES.GUIDA_BOLLO, 'V'),
    f24_codes: p({ q1: '2521', q2: '2522', q3: '2523', q4: '2524', penalties: '2525', interest: '2526' }, SOURCES.GUIDA_BOLLO, 'V'),
  },

  vat: {
    foreign_outside_limit: p('5000.00', SOURCES.TU_IVA_2026 + '~art77', 'V', { last_reviewed: '2026-12-24' }),
    // TU IVA art. 72 c. 6 lett. b), c) ed e), including travel agencies under art. 141.
    operation_annotations: p({ N5: 'Regime del margine - agenzie di viaggio', 'N3.6': 'Operazione non imponibile', N4: 'Operazione esente' }, SOURCES.TU_IVA_2026 + '~art72', 'V', { last_reviewed: '2026-12-20' }),
    rates: p(['22.00', '10.00', '5.00', '4.00'], SOURCES.TU_IVA_2026, 'S'),
    reverse_charge_reference_example: p(null, SOURCES.TU_IVA_2026, 'S', { note: { it: 'Dal 2027 l\'inversione contabile è nel TU IVA (D.Lgs. 10/2026); l\'articolo del subappalto edile non è verificato, quindi il messaggio non suggerisce un articolo.', en: 'From 2027 reverse charge is in the TU IVA (D.Lgs. 10/2026); the construction-subcontracting article is not verified, so the message suggests none.' } }),
    reverse_charge_annotation: p('Inversione contabile', SOURCES.TU_IVA_2026, 'S', { note: { it: 'Dal 2027 il TU IVA (D.Lgs. 10/2026) rinumera gli artt. 17 e 21 DPR 633/1972; l\'annotazione "inversione contabile" resta.', en: 'From 2027 the TU IVA (D.Lgs. 10/2026) renumbers arts. 17 and 21 DPR 633/1972; the "inversione contabile" annotation stays.' } }),
  },

  sdi: p(SDI_RULE_SETS, SOURCES.SDI_1_8_5, 'V'),
  adapter_allowance_days: p({ sandbox: 0, manual: 0, 'sdi-direct': 0, aruba: 2, pec: 1 }, SOURCES.ARUBA_SLA, 'S'),

  deadlines: {
    immediate_invoice_days: p(12, SOURCES.TU_IVA_2026, 'S', { note: { it: 'Art. 21 c. 4 DPR 633/1972, ripreso dal TU IVA.', en: 'Art. 21 c. 4 DPR 633/1972, carried into the TU IVA.' } }),
    deferred_invoice_day: p(15, SOURCES.TU_IVA_2026, 'S'),
    foreign_purchase_day: p(15, SOURCES.GUIDA_COMP, 'S'),
    td29_days: p(90, SOURCES.GUIDA_COMP, 'S'),
    roll_forward: p('next_business_day' as const, SOURCES.DL_70_2011_ART_7, 'S'),
    august_shift: p({ from: '08-01', to: '08-20' }, SOURCES.DL_223_2006_ART_37, 'S'),
    calendar: p([
      { id: 'substitute_tax_balance_first_advance', label: { it: 'Imposta sostitutiva: saldo 2026 e primo acconto 2027', en: 'Substitute tax: 2026 balance and first 2027 advance' }, date: '2027-06-30' },
      { id: 'substitute_tax_second_advance', label: { it: 'Imposta sostitutiva: secondo acconto 2027', en: 'Substitute tax: second 2027 advance' }, date: '2027-11-30' },
      { id: 'reverse_charge_vat_q1', label: { it: 'IVA reverse charge 1° trimestre', en: 'Reverse-charge VAT Q1' }, date: '2027-05-16', uncertainty: 'U-21' },
      { id: 'reverse_charge_vat_q2', label: { it: 'IVA reverse charge 2° trimestre', en: 'Reverse-charge VAT Q2' }, date: '2027-08-16', uncertainty: 'U-21' },
      { id: 'reverse_charge_vat_q3', label: { it: 'IVA reverse charge 3° trimestre', en: 'Reverse-charge VAT Q3' }, date: '2027-11-16', uncertainty: 'U-21' },
      { id: 'reverse_charge_vat_q4', label: { it: 'IVA reverse charge 4° trimestre', en: 'Reverse-charge VAT Q4' }, date: '2028-02-16', uncertainty: 'U-21' },
    ], SOURCES.TUIR_2026, 'S', { note: { it: 'Date ordinarie secondo la legge vigente, prima di eventuali proroghe.', en: 'Ordinary dates under current law, before any deferral.' } }),
  },

  pending: [
    {
      uncertainty: 'U-16',
      summary: { it: 'Il DDL Bilancio 2027 (art. 9) separerebbe le soglie per imposte dirette e IVA e manterrebbe il tetto dei redditi di lavoro dipendente a 35.000 euro. Nessun valore è attivo finché la legge non è in Gazzetta Ufficiale.', en: 'The DDL Bilancio 2027 (art. 9) would split the income-tax and VAT thresholds and keep the employment-income cap at 35,000 euro. No value is active until the law is in the Gazzetta Ufficiale.' },
      source_url: SOURCES.DDL_BILANCIO_2027,
      confidence: 'P',
    },
  ],
} satisfies RulePack);

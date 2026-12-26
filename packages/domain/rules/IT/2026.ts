/**
 * Italian rule pack for invoices dated in 2026 (plan §3.10). Values and confidence follow the research
 * reports [R:forfettario §1, §4-§7, §9.1; R:fatturapa-sdi-rules §1, §6, §13, §15].
 */
import type { CivilDate } from '../../src/civil-date.js';
import { deepFreeze } from '../../src/deep-freeze.js';
import type { RuleConfidence, RuleParameter, RulePack } from '../../src/rule-pack.js';
import { COEFFICIENT_GROUPS, LAST_REVIEWED, SDI_RULE_SETS, SOURCES, WORDING_2026 } from './shared.js';

const FROM: CivilDate = '2026-01-01';
const TO: CivilDate = '2026-12-31';

function p<T>(value: T, source_url: string, confidence: RuleConfidence, extra: Partial<Omit<RuleParameter<T>, 'value' | 'source_url' | 'confidence'>> = {}): RuleParameter<T> {
  return Object.freeze({ value, effective_from: FROM, source_url, confidence, last_reviewed: LAST_REVIEWED, ...extra });
}

export const IT_2026: RulePack = deepFreeze({
  version: 'it-2026.1',
  country: 'IT',
  year: 2026,
  covers: { from: FROM, to: TO },
  last_reviewed: LAST_REVIEWED,

  forfettario: {
    revenue_cap: p('85000.00', SOURCES.L_190_2014, 'V', { note: { it: 'Ricavi o compensi dell\'anno precedente (c. 54 lett. a, come modificato dalla L. 197/2022).', en: 'Revenue of the previous year (c. 54 lett. a, as amended by L. 197/2022).' } }),
    immediate_exit: p('100000.00', SOURCES.CIRC_32E_2023, 'V', { note: { it: 'Oltre 100.000 euro incassati nell\'anno il regime cessa subito: IVA dall\'operazione che supera la soglia (c. 71).', en: 'Above 100,000 euro collected in the year the regime ends at once: VAT from the operation that crosses it (c. 71).' } }),
    staff_cost_cap: p('20000.00', SOURCES.L_190_2014, 'V'),
    employment_income_cap: p('35000.00', SOURCES.REDDITI_PF_2026_LM, 'V', { effective_to: TO, note: { it: 'Per gli anni di regime 2025 e 2026 (L. 199/2025, art. 1 c. 27).', en: 'For regime years 2025 and 2026 (L. 199/2025, art. 1 c. 27).' } }),
    tax_rate: p('15.00', SOURCES.L_190_2014, 'V'),
    startup_tax_rate: p('5.00', SOURCES.L_190_2014, 'V'),
    startup_years: p(5, SOURCES.L_190_2014, 'V'),
    coefficient_groups: p(COEFFICIENT_GROUPS, SOURCES.L_190_2014, 'V'),
    substitute_tax_f24_codes: p({ first_advance: '1790', second_advance: '1791', balance: '1792' }, SOURCES.REDDITI_PF_2026_LM, 'V'),
    advance_thresholds: p({ none_below: '51.65', single_payment_below: '257.52' }, SOURCES.RIS_93E_2019, 'S'),
    eu_services_riferimento_normativo: p('Operazione non soggetta art. 7-ter DPR 633/1972', SOURCES.DPR_633_1972_ART_7_TER, 'U', { uncertainty: 'U-05', note: { it: 'Riepilogo N2.1 del forfettario (servizi a imprese estere): la carenza di territorialità, non il regime.', en: 'A forfettario\'s N2.1 riepilogo (services to businesses abroad): not territorial, rather than the regime.' } }),
    wording: {
      regime: p({ keep_2026_wording: WORDING_2026.regime }, SOURCES.GUIDA_FE, 'V', { effective_to: TO }),
      no_withholding_c67: p({ keep_2026_wording: WORDING_2026.no_withholding_c67 }, SOURCES.GUIDA_FE, 'V', { effective_to: TO }),
      riferimento_normativo: p({ keep_2026_wording: WORDING_2026.riferimento_normativo }, SOURCES.GUIDA_COMP, 'S', { effective_to: TO }),
    },
  },

  social_security: {
    inps_recharge_rate: p('4.00', SOURCES.L_662_1996_ART_1, 'V'),
    inps_recharge_description: p('Rivalsa INPS 4% (art. 1, c. 212, L. 662/1996)', SOURCES.L_662_1996_ART_1, 'S', { uncertainty: 'U-06' }),
    inps: {
      gestione_separata_rate: p('26.07', SOURCES.INPS_GS_2026, 'V'),
      gestione_separata_reduced_rate: p('24.00', SOURCES.INPS_GS_2026, 'V'),
      gestione_separata_ceiling: p('122295.00', SOURCES.INPS_GS_2026, 'V'),
      minimum_income: p('18808.00', SOURCES.INPS_GS_2026, 'V'),
      full_year_contribution: p('4903.25', SOURCES.INPS_GS_2026, 'V'),
      artigiani_fixed_contribution: p('4521.36', SOURCES.INPS_AC_2026, 'S'),
      commercianti_fixed_contribution: p('4611.64', SOURCES.INPS_AC_2026, 'S'),
      artigiani_rate: p('24.00', SOURCES.INPS_AC_2026, 'S'),
      commercianti_rate: p('24.48', SOURCES.INPS_AC_2026, 'S'),
      ivs_rate_step_income: p('56224.00', SOURCES.INPS_AC_2026, 'S'),
      forfettario_reduction: p('35.00', SOURCES.L_190_2014, 'V'),
      gestione_separata_advance_share: p('80.00', SOURCES.INPS_GS_2026, 'S', { uncertainty: 'U-12' }),
    },
  },

  stamp_duty: {
    amount: p('2.00', SOURCES.DPR_642_1972, 'V'),
    threshold: p('77.47', SOURCES.DPR_642_1972, 'V'),
    natures: p(['N2.1', 'N2.2', 'N3.5', 'N3.6', 'N4'] as const, SOURCES.GUIDA_BOLLO, 'V'),
    excluded_document_types: p(['TD16', 'TD17', 'TD18', 'TD19', 'TD28'] as const, SOURCES.GUIDA_BOLLO, 'V'),
    recharge_description: p('Rimborso imposta di bollo', SOURCES.GUIDA_FE, 'V'),
    excluded_legal_reference: p('Esclusa art. 15 DPR 633/1972', SOURCES.DPR_633_1972_ART_15, 'S'),
    payment_deadlines: p([
      { id: 'stamp_duty_q1', label: { it: 'Bollo 1° trimestre', en: 'Stamp duty Q1' }, date: '2026-05-31' },
      { id: 'stamp_duty_q2', label: { it: 'Bollo 2° trimestre', en: 'Stamp duty Q2' }, date: '2026-09-30' },
      { id: 'stamp_duty_q3', label: { it: 'Bollo 3° trimestre', en: 'Stamp duty Q3' }, date: '2026-11-30' },
      { id: 'stamp_duty_q4', label: { it: 'Bollo 4° trimestre', en: 'Stamp duty Q4' }, date: '2027-02-28' },
    ], SOURCES.GUIDA_BOLLO, 'V'),
    deferral_threshold: p('5000.00', SOURCES.GUIDA_BOLLO, 'V'),
    f24_codes: p({ q1: '2521', q2: '2522', q3: '2523', q4: '2524', penalties: '2525', interest: '2526' }, SOURCES.GUIDA_BOLLO, 'V'),
  },

  vat: {
    foreign_outside_limit: p('5000.00', SOURCES.DLGS_127_2015_ART_1, 'V', { last_reviewed: '2026-12-24' }),
    // DPR 633/1972 art. 21 c. 6 lett. b), c) ed e), including travel agencies under art. 74-ter.
    operation_annotations: p({ N5: 'Regime del margine - agenzie di viaggio', 'N3.6': 'Operazione non imponibile', N4: 'Operazione esente' }, SOURCES.DPR_633_1972_ART_21, 'V', { last_reviewed: '2026-12-20' }),
    rates: p(['22.00', '10.00', '5.00', '4.00'], SOURCES.DPR_633_1972_ART_16, 'V'),
    reverse_charge_reference_example: p('Art. 17 c. 6 lett. a) DPR 633/1972', SOURCES.DPR_633_1972_ART_17, 'V'),
    reverse_charge_annotation: p('Inversione contabile', SOURCES.DPR_633_1972_ART_17, 'S', { note: { it: 'Annotazione della fattura in inversione contabile (art. 17 c. 5-6 e art. 21 c. 6-bis DPR 633/1972); la norma va nel RiferimentoNormativo del riepilogo.', en: 'The annotation of a reverse-charge invoice (art. 17 c. 5-6 and art. 21 c. 6-bis DPR 633/1972); the norm goes in the riepilogo RiferimentoNormativo.' } }),
  },

  sdi: p(SDI_RULE_SETS, SOURCES.SDI_1_8_5, 'V'),
  adapter_allowance_days: p({ sandbox: 0, manual: 0, 'sdi-direct': 0, aruba: 2, pec: 1 }, SOURCES.ARUBA_SLA, 'S', { note: { it: 'Aruba: fino a 24 ore per la presa in carico e 24 ore per l\'invio a SdI.', en: 'Aruba: up to 24 hours to take an invoice in charge and 24 hours to send it to SdI.' } }),

  deadlines: {
    immediate_invoice_days: p(12, SOURCES.DPR_633_1972_ART_21, 'V'),
    deferred_invoice_day: p(15, SOURCES.DPR_633_1972_ART_21, 'V'),
    foreign_purchase_day: p(15, SOURCES.GUIDA_COMP, 'V'),
    td29_days: p(90, SOURCES.GUIDA_COMP, 'V'),
    roll_forward: p('next_business_day' as const, SOURCES.DL_70_2011_ART_7, 'S'),
    august_shift: p({ from: '08-01', to: '08-20' }, SOURCES.DL_223_2006_ART_37, 'S'),
    calendar: p([
      { id: 'substitute_tax_balance_first_advance', label: { it: 'Imposta sostitutiva: saldo 2025 e primo acconto 2026 (proroga)', en: 'Substitute tax: 2025 balance and first 2026 advance (deferred)' }, date: '2026-07-20' },
      { id: 'substitute_tax_second_advance', label: { it: 'Imposta sostitutiva: secondo acconto 2026', en: 'Substitute tax: second 2026 advance' }, date: '2026-11-30' },
      { id: 'reverse_charge_vat_q1', label: { it: 'IVA reverse charge 1° trimestre', en: 'Reverse-charge VAT Q1' }, date: '2026-05-16', uncertainty: 'U-21' },
      { id: 'reverse_charge_vat_q2', label: { it: 'IVA reverse charge 2° trimestre', en: 'Reverse-charge VAT Q2' }, date: '2026-08-16', uncertainty: 'U-21' },
      { id: 'reverse_charge_vat_q3', label: { it: 'IVA reverse charge 3° trimestre', en: 'Reverse-charge VAT Q3' }, date: '2026-11-16', uncertainty: 'U-21' },
      { id: 'reverse_charge_vat_q4', label: { it: 'IVA reverse charge 4° trimestre', en: 'Reverse-charge VAT Q4' }, date: '2027-02-16', uncertainty: 'U-21' },
    ], SOURCES.DEFERRAL_2026, 'S', { note: { it: 'Date nominali, prima dello spostamento al primo giorno lavorativo e della sospensione di agosto. La proroga al 20 luglio 2026 è riportata dalla stampa.', en: 'Nominal dates, before the move to the next working day and the August shift. The deferral to 20 July 2026 is reported by the press.' } }),
  },

  pending: [],
} satisfies RulePack);

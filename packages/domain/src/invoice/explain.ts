/**
 * Explainability (plan §3.4 "Explainability and overrides"): every field `derive()` fills appends
 * `{ pointer, rule, source_url, confidence }` to `defaults_applied`, with an IT/EN explanation, the
 * value, and, when the rule is a [U] default, its register ID and the setting in effect.
 */
import type { BilingualText, Locale } from '../codes/code-list.js';
import type { RuleConfidence } from '../rule-pack.js';
import { uncertaintyItem, type UncertaintyId, type UncertaintyValue } from './uncertainty.js';

export interface DefaultApplied {
  /** JSON pointer into the derived invoice. */
  readonly pointer: string;
  /** Stable rule ID, a key of `DERIVATION_RULES`. */
  readonly rule: DerivationRuleId;
  readonly explanation: BilingualText;
  readonly source_url: string;
  readonly confidence: RuleConfidence;
  readonly value?: unknown;
  readonly uncertainty?: UncertaintyId;
  /** For a [U] rule: the setting in effect, whether it is the default, and whether the commercialista verified it. */
  readonly setting?: { readonly value: UncertaintyValue | null; readonly is_default: boolean; readonly verified_by_accountant: boolean };
}

interface RuleDefinition { readonly explanation: BilingualText; readonly source_url: string; readonly confidence: RuleConfidence; readonly uncertainty?: UncertaintyId }

const GUIDA_FE = 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/guida_fattura_elettronica_dicembre_2025';
const GUIDA_BOLLO = 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/l-imposta_di_bollo_sulle_fatture_elettronichegiugno2026';
const ALLEGATO_A = 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_';
const L_662_1996_ART_1 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1996-12-23;662~art1';
const L_190_2014 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2014-12-23;190';
const DPR_633_1972_ART_15 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art15';
const DPR_642_1972 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;642';
const CIRC_13E_2018 = 'https://www.agenziaentrate.gov.it/portale/documents/20143/297470/Circolare+n+13+del+02+luglio+2018_Circolare_13_02072018.pdf/da0b0db7-64eb-ac7b-c925-4fdbc776279d';
const RISPOSTA_428_2022 = 'https://agenziaentrate.gov.it/portale/documents/20143/4629422/Risposta%20all\'interpello%20n.%20428%20del%2012%20agosto%202022.pdf/e15564db-6ef3-132f-f6e0-a425e55cb576';
const RISPOSTA_213_2026 = 'https://www.fiscoetasse.com/files/22671/risposta-n213-2026.pdf';
const DLGS_81_2025_ART_2 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2025-06-12;81~art2';
const XSD = 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.4/Schema_VFPR12_v1.2.3.xsd';
const TUIR_2026 = 'https://www.normattiva.it/eli/id/2026/07/03/26G00131/ORIGINAL';

const rule = (it: string, en: string, source_url: string, confidence: RuleConfidence, uncertainty?: UncertaintyId): RuleDefinition =>
  Object.freeze({ explanation: Object.freeze({ it, en }), source_url, confidence, ...(uncertainty ? { uncertainty } : {}) });

/** Every rule `derive()` applies, with its explanation, source and confidence. */
export const DERIVATION_RULES = Object.freeze({
  'invoice.date_today': rule('Data della fattura: oggi (ora italiana), perché non è stata indicata. La data di emissione è quella del campo Data.', 'Invoice date: today (Italian time), because none was given. The issue date is the one in the Data field.', CIRC_13E_2018, 'V'),
  'regime.rf19.vat_not_applicable': rule('Regime forfettario: aliquota IVA 0% e Natura N2.2 "Non soggette - altri casi" su ogni riga.', 'Flat-rate scheme: 0% VAT and Natura N2.2 "not subject - other cases" on every line.', GUIDA_FE, 'V'),
  'regime.rf19.wording': rule('Dicitura obbligatoria del regime forfettario nella Causale, nel testo pubblicato dall\'Agenzia delle Entrate.', 'The mandatory flat-rate wording in the Causale, in the text published by the Agenzia delle Entrate.', GUIDA_FE, 'V'),
  'regime.rf19.wording_2027': rule('Dal 2027 il regime è nel nuovo TUIR (artt. 232-243): finché il commercialista non sceglie, resta la dicitura 2026 dell\'Agenzia delle Entrate.', 'From 2027 the scheme is in the new TUIR (arts. 232-243): until the commercialista chooses, the 2026 Agenzia delle Entrate wording stays.', TUIR_2026, 'U', 'U-01'),
  'regime.rf19.no_withholding_wording': rule('Il professionista forfettario non subisce la ritenuta d\'acconto: seconda Causale ai sensi del c. 67.', 'A flat-rate professional suffers no withholding: a second Causale under c. 67.', GUIDA_FE, 'V'),
  'regime.rf19.no_withholding_wording_business': rule('La dicitura del c. 67 (nessuna ritenuta) è stampata anche per l\'attività d\'impresa: non nuoce e copre gli agenti di commercio.', 'The c. 67 wording (no withholding) is printed for business activity too: it is harmless and covers commercial agents.', L_190_2014, 'U', 'U-23'),
  'regime.rf19.riferimento_normativo': rule('Riferimento normativo del riepilogo senza IVA: il regime forfettario.', 'Legal reference of the non-VAT summary line: the flat-rate scheme.', GUIDA_FE, 'S'),
  'regime.rf01.vat_default_rate': rule('Aliquota IVA predefinita del profilo aziendale.', 'The default VAT rate of the company profile.', 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art16', 'V'),
  'regime.rf01.esigibilita_default': rule('Esigibilità IVA predefinita del profilo aziendale (immediata o differita).', 'The default VAT chargeability of the company profile (immediate or deferred).', XSD, 'V'),
  'social_security.inps_recharge': rule('Rivalsa INPS 4% della Gestione separata, addebitata al cliente come previsto dal profilo, senza IVA (N2.2).', 'The 4% Gestione separata INPS recharge, charged to the customer as the profile says, without VAT (N2.2).', L_662_1996_ART_1, 'S'),
  'social_security.cassa': rule('Contributo integrativo della cassa professionale, con l\'aliquota indicata nel profilo (da verificare con la cassa).', 'The professional fund\'s integrativo contribution, at the rate in the profile (to check with the fund).', L_190_2014, 'S'),
  'social_security.encoding': rule('La rivalsa INPS è indicata nel blocco Dati cassa previdenziale (TC22), come nello strumento web dell\'Agenzia; in alternativa come riga.', 'The INPS recharge goes in the pension-fund block (TC22), as in the Agenzia web tool; alternatively as a line.', GUIDA_FE, 'U', 'U-06'),
  'social_security.base': rule('Base della rivalsa: i compensi. Il bollo addebitato al cliente è escluso, salvo diversa scelta.', 'Recharge base: the fees. The stamp duty recharged to the customer is excluded unless chosen otherwise.', L_662_1996_ART_1, 'U', 'U-19'),
  'social_security.base_excludes_reimbursements': rule('I rimborsi spese analitici non sono compensi: restano fuori dalla base della rivalsa o della cassa.', 'Analytic expense reimbursements are not fees: they stay out of the recharge or cassa base.', DPR_633_1972_ART_15, 'S'),
  'social_security.override': rule('Rivalsa o cassa impostata per questa fattura.', 'Recharge or cassa set for this invoice.', L_662_1996_ART_1, 'V'),
  'stamp_duty.trigger': rule('Imposta di bollo sulle fatture con importi senza IVA oltre la soglia del rule pack (righe aggiunte automaticamente escluse).', 'Stamp duty on invoices whose non-VAT amounts exceed the rule-pack threshold (derived lines excluded).', DPR_642_1972, 'V'),
  'stamp_duty.trigger_includes_social_security': rule('Per prudenza la rivalsa o la cassa senza IVA contano per la soglia del bollo.', 'As a conservative reading, a non-VAT recharge or cassa counts toward the stamp-duty threshold.', GUIDA_BOLLO, 'U', 'U-04'),
  'stamp_duty.credit_note': rule('Sulla nota di credito il bollo si applica oltre la soglia, come sulle fatture.', 'On a credit note the stamp duty applies above the threshold, as on invoices.', GUIDA_BOLLO, 'U', 'U-14'),
  'stamp_duty.virtual': rule('Bollo virtuale (BolloVirtuale = SI): l\'Agenzia lo calcola per trimestre e si paga online o con F24.', 'Virtual stamp duty (BolloVirtuale = SI): the Agenzia totals it per quarter and it is paid online or by F24.', GUIDA_BOLLO, 'V'),
  'stamp_duty.paper_document': rule('Documento fuori SdI: il bollo si assolve con un contrassegno fisico o con l\'autorizzazione al bollo virtuale, non con il pagamento trimestrale delle fatture elettroniche.', 'Document outside SdI: the stamp duty is paid with a physical stamp or under a virtual-stamp authorisation, not through the e-invoice quarterly payment.', DPR_642_1972, 'S'),
  'stamp_duty.policy': rule('Bollo addebitato al cliente come previsto dal profilo.', 'Stamp duty charged to the customer, as the profile says.', RISPOSTA_428_2022, 'V'),
  'stamp_duty.override': rule('Addebito del bollo impostato per questa fattura.', 'Stamp-duty charge set for this invoice.', RISPOSTA_428_2022, 'V'),
  'stamp_duty.recharge_line': rule('Riga "Rimborso imposta di bollo": l\'importo del bollo entra nel totale del documento ed è un ricavo.', 'A "Rimborso imposta di bollo" line: the stamp duty is in the document total and is revenue.', GUIDA_FE, 'V'),
  'stamp_duty.recharge_nature': rule('Natura della riga di rimborso del bollo: N2.2 per il forfettario, N1 (art. 15) per il regime ordinario, salvo diversa scelta.', 'Natura of the stamp-duty recharge line: N2.2 for the flat-rate scheme, N1 (art. 15) for the standard regime, unless chosen otherwise.', DPR_633_1972_ART_15, 'U', 'U-02'),
  'stamp_duty.absorbed': rule('Bollo a carico tuo: nessuna riga di rimborso, e il bollo non è nel totale del documento. Resta comunque dovuto.', 'Stamp duty borne by you: no recharge line, and the duty is not in the document total. It is still due.', GUIDA_FE, 'U', 'U-03'),
  'vat.excluded_legal_reference': rule('Somme escluse dalla base imponibile (N1): riferimento all\'art. 15 DPR 633/1972.', 'Amounts excluded from the VAT base (N1): reference to art. 15 DPR 633/1972.', DPR_633_1972_ART_15, 'S'),
  'line.expense_reimbursement_analytic': rule('Rimborso spese analitico: fuori dai ricavi e dalle soglie solo se la spesa è stata pagata con mezzi tracciabili.', 'Analytic expense reimbursement: outside revenue and the thresholds only when the expense was paid by traceable means.', RISPOSTA_213_2026, 'V'),
  'delivery.recipient_code': rule('Codice destinatario: il canale del cliente, 0000000 con PEC o senza canale, XXXXXXX per i clienti esteri.', 'Recipient code: the customer\'s channel, 0000000 with a PEC or no channel, XXXXXXX for foreign customers.', ALLEGATO_A, 'V'),
  'delivery.sdi_blocked_health': rule('Prestazione sanitaria a un privato: la fattura non può passare dallo SdI ed è emessa solo in PDF o su carta.', 'Health service to a private patient: the invoice cannot go through SdI and is issued as PDF or paper only.', DLGS_81_2025_ART_2, 'V', 'U-18'),
  'customer.foreign_consumer_placeholder': rule('Consumatore estero senza codice fiscale: IdCodice e CodiceFiscale usano il segnaposto impostato dall\'azienda.', 'Foreign consumer with no tax ID: IdCodice and CodiceFiscale use the placeholder the company set.', 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/guida_compilazione-fe-esterometro-v1-10_aprile_2025', 'U', 'U-22'),
} satisfies Record<string, RuleDefinition>);
export type DerivationRuleId = keyof typeof DERIVATION_RULES;

/** Builds a `defaults_applied` entry from the rule catalogue. */
export function defaultApplied(ruleId: DerivationRuleId, pointer: string, extra: { value?: unknown; setting?: DefaultApplied['setting']; uncertainty?: UncertaintyId } = {}): DefaultApplied {
  const definition: RuleDefinition = DERIVATION_RULES[ruleId];
  const uncertainty = extra.uncertainty ?? definition.uncertainty;
  return {
    pointer, rule: ruleId, explanation: definition.explanation, source_url: definition.source_url, confidence: definition.confidence,
    ...(extra.value !== undefined ? { value: extra.value } : {}),
    ...(uncertainty ? { uncertainty } : {}),
    ...(extra.setting ? { setting: extra.setting } : {}),
  };
}

/** One line per entry, for "Vedi perché" and the CLI: `pointer: explanation (U-19, da verificare)`. */
export function explainDefaults(defaults: readonly DefaultApplied[], locale: Locale): string[] {
  const unverified = locale === 'it' ? 'da verificare con il commercialista' : 'to confirm with the commercialista';
  return defaults.map(entry => {
    const tag = entry.uncertainty && !entry.setting?.verified_by_accountant ? ` (${entry.uncertainty}: ${uncertaintyItem(entry.uncertainty).title[locale]}; ${unverified})` : '';
    return `${entry.pointer}: ${entry.explanation[locale]}${tag}`;
  });
}

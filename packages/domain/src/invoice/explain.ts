/**
 * Explainability (plan §3.4 "Explainability and overrides"): every field `derive()` fills appends
 * `{ pointer, rule, source_url, confidence }` to `defaults_applied`, with an IT/EN explanation, the
 * value, and, when the rule is a [U] default, its register ID and the setting in effect.
 *
 * `DefaultApplied` is the one `defaults_applied` shape of the package: the invoice engine uses it
 * with `DerivationRuleId`, and the profile helpers of PR-08 (`forfettarioSettings`) with their own
 * rule IDs.
 */
import type { BilingualText, Locale } from '../codes/code-list.js';
import { deepFreeze } from '../deep-freeze.js';
import type { RuleConfidence } from '../rule-pack.js';
import { uncertaintyItem, type UncertaintyId, type UncertaintyValue } from './uncertainty.js';

/** For a [U] rule: the setting in effect, whether it is the default, and whether the commercialista verified it. */
export interface DefaultAppliedSetting { readonly value: UncertaintyValue | null; readonly is_default: boolean; readonly verified_by_accountant: boolean }

export interface DefaultApplied<R extends string = DerivationRuleId> {
  /** JSON pointer into the derived invoice (or the profile, for the profile helpers). */
  readonly pointer: string;
  /** Stable rule ID: a key of `DERIVATION_RULES` for invoices, `profile.forfettario.<key>` for profiles. */
  readonly rule: R;
  /** Why, in IT and EN, for the value in effect. */
  readonly explanation: BilingualText;
  readonly source_url: string;
  readonly confidence: RuleConfidence;
  readonly value?: unknown;
  readonly uncertainty?: UncertaintyId;
  readonly setting?: DefaultAppliedSetting;
}

interface RuleDefinition {
  readonly explanation: BilingualText;
  /** For a [U] rule with options: the explanation of each option (keyed by `String(setting.value)`), so a non-default choice is never explained as the default. */
  readonly by_value?: Readonly<Record<string, BilingualText>>;
  readonly source_url: string;
  readonly confidence: RuleConfidence;
  readonly uncertainty?: UncertaintyId;
}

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
const GUIDA_COMP = 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/guida_compilazione-fe-esterometro-v1-10_aprile_2025';
const DPR_600_1973_ART_25 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1973-09-29;600~art25';
const DPR_600_1973_ART_25_BIS = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1973-09-29;600~art25bis';
const DPR_633_1972_ART_17 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art17';
const DPR_633_1972_ART_21 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art21';
const DPR_633_1972_ART_7_TER = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art7ter';
const CC_ART_2250 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1942-03-16;262~art2250';

const rule = (it: string, en: string, source_url: string, confidence: RuleConfidence, uncertainty?: UncertaintyId, by_value?: Record<string, BilingualText>): RuleDefinition =>
  ({ explanation: { it, en }, source_url, confidence, ...(uncertainty ? { uncertainty } : {}), ...(by_value ? { by_value } : {}) });
const t = (it: string, en: string): BilingualText => ({ it, en });

/** Every rule `derive()` applies, with its explanation, source and confidence. */
export const DERIVATION_RULES = deepFreeze({
  'operation_regime.selected': rule('Il regime di questa fattura è tra quelli abilitati sul profilo della società.', 'The company enabled this invoice regime in its fiscal profile.', ALLEGATO_A, 'V'),
  'operation_regime.annotation': rule('La causale riporta la dicitura per il trattamento IVA scelto.', 'The invoice notes carry the wording for the selected VAT treatment.', DPR_633_1972_ART_21, 'V'),
  'stamp_duty.travel': rule('Per RF11 il controllo automatico dell’elenco B non determina il bollo. Per importi N2.2 o N3.6 vale la decisione esplicita sul documento.', 'For RF11 the automated list B check does not determine stamp duty. For N2.2 or N3.6 amounts the document records an explicit decision.', GUIDA_BOLLO, 'V'),
  'stamp_duty.insurance': rule('Il codice NB1 dichiara che il bollo è assorbito nell’imposta sulle assicurazioni.', 'NB1 declares that the insurance tax includes stamp duty.', GUIDA_BOLLO, 'V'),
  'invoice.date_today': rule('Data della fattura: oggi (ora italiana), perché non è stata indicata. La data di emissione è quella del campo Data.', 'Invoice date: today (Italian time), because none was given. The issue date is the one in the Data field.', CIRC_13E_2018, 'V'),
  'regime.rf19.vat_not_applicable': rule('Regime forfettario: aliquota IVA 0% e Natura N2.2 "Non soggette - altri casi" su ogni riga.', 'Flat-rate scheme: 0% VAT and Natura N2.2 "not subject - other cases" on every line.', GUIDA_FE, 'V'),
  'regime.rf19.wording': rule('Dicitura obbligatoria del regime forfettario nella Causale, nel testo pubblicato dall\'Agenzia delle Entrate.', 'The mandatory flat-rate wording in the Causale, in the text published by the Agenzia delle Entrate.', GUIDA_FE, 'V'),
  'regime.rf19.wording_2027': rule('Dal 2027 il regime è nel nuovo TUIR (artt. 232-243): finché il commercialista non sceglie, resta la dicitura 2026 dell\'Agenzia delle Entrate.', 'From 2027 the scheme is in the new TUIR (arts. 232-243): until the commercialista chooses, the 2026 Agenzia delle Entrate wording stays.', TUIR_2026, 'U', 'U-01', {
    keep_2026_wording: t('Dal 2027 il regime è nel nuovo TUIR (artt. 232-243): finché il commercialista non sceglie, resta la dicitura 2026 dell\'Agenzia delle Entrate.', 'From 2027 the scheme is in the new TUIR (arts. 232-243): until the commercialista chooses, the 2026 Agenzia delle Entrate wording stays.'),
    dual_citation: t('Dal 2027 il regime è nel nuovo TUIR (artt. 232-243): su scelta dell\'azienda la dicitura cita i nuovi articoli e i vecchi riferimenti. È un testo nostro, non dell\'Agenzia delle Entrate.', 'From 2027 the scheme is in the new TUIR (arts. 232-243): as the company chose, the wording cites the new articles and the old references. It is our own text, not the Agenzia delle Entrate\'s.'),
  }),
  'regime.rf19.no_withholding_wording': rule('Il professionista forfettario non è soggetto a ritenuta d\'acconto: seconda Causale ai sensi del c. 67.', 'A flat-rate professional is not subject to withholding: a second Causale under c. 67.', GUIDA_FE, 'V'),
  'regime.rf19.no_withholding_wording_business': rule('La dicitura del c. 67 (nessuna ritenuta) è stampata anche per l\'attività d\'impresa: non nuoce e copre gli agenti di commercio.', 'The c. 67 wording (no withholding) is printed for business activity too: it is harmless and covers commercial agents.', L_190_2014, 'U', 'U-23', {
    true: t('La dicitura del c. 67 (nessuna ritenuta) è stampata anche per l\'attività d\'impresa: non nuoce e copre gli agenti di commercio.', 'The c. 67 wording (no withholding) is printed for business activity too: it is harmless and covers commercial agents.'),
    false: t('Su scelta dell\'azienda la dicitura del c. 67 (nessuna ritenuta) non è stampata sulle fatture per attività d\'impresa.', 'As the company chose, the c. 67 wording (no withholding) is not printed on business-activity invoices.'),
  }),
  'regime.rf19.riferimento_normativo': rule('Riferimento normativo del riepilogo senza IVA: il regime forfettario.', 'Legal reference of the non-VAT summary line: the flat-rate scheme.', GUIDA_FE, 'S'),
  'regime.rf01.vat_default_rate': rule('Aliquota IVA predefinita del profilo aziendale.', 'The default VAT rate of the company profile.', 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art16', 'V'),
  'regime.rf01.esigibilita_default': rule('Esigibilità IVA predefinita del profilo aziendale (immediata o differita).', 'The default VAT chargeability of the company profile (immediate or deferred).', XSD, 'V'),
  'social_security.inps_recharge': rule('Rivalsa INPS 4% della Gestione separata, addebitata al cliente come previsto dal profilo, senza IVA, nella Natura delle prestazioni su cui è calcolata.', 'The 4% Gestione separata INPS recharge, charged to the customer as the profile says, without VAT, in the Natura of the services it is charged on.', L_662_1996_ART_1, 'S'),
  'social_security.cassa': rule('Contributo integrativo della cassa professionale, con l\'aliquota indicata nel profilo (da verificare con la cassa).', 'The professional fund\'s integrativo contribution, at the rate in the profile (to check with the fund).', L_190_2014, 'S'),
  'social_security.encoding': rule('La rivalsa INPS è indicata nel blocco Dati cassa previdenziale (TC22), come nello strumento web dell\'Agenzia; in alternativa come riga.', 'The INPS recharge goes in the pension-fund block (TC22), as in the Agenzia web tool; alternatively as a line.', GUIDA_FE, 'U', 'U-06', {
    cassa_block: t('La rivalsa INPS è indicata nel blocco Dati cassa previdenziale (TC22), come nello strumento web dell\'Agenzia.', 'The INPS recharge goes in the pension-fund block (TC22), as in the Agenzia web tool.'),
    line: t('Su scelta dell\'azienda la rivalsa INPS è una riga della fattura (senza IVA, nella Natura delle prestazioni) invece del blocco cassa TC22.', 'As the company chose, the INPS recharge is an invoice line (no VAT, in the Natura of the services) instead of the TC22 cassa block.'),
  }),
  'social_security.base': rule('Base della rivalsa: i compensi. Il bollo addebitato al cliente è escluso, salvo diversa scelta.', 'Recharge base: the fees. The stamp duty recharged to the customer is excluded unless chosen otherwise.', L_662_1996_ART_1, 'U', 'U-19', {
    false: t('Base della rivalsa: i compensi. Il bollo addebitato al cliente è escluso.', 'Recharge base: the fees. The stamp duty recharged to the customer is excluded.'),
    true: t('Su scelta dell\'azienda la base della rivalsa comprende anche il bollo addebitato al cliente.', 'As the company chose, the recharge base includes the stamp duty recharged to the customer.'),
  }),
  'social_security.base_excludes_reimbursements': rule('I rimborsi spese analitici pagati con mezzi tracciabili non sono compensi né ricavi: restano fuori dalla base della rivalsa o della cassa. Quelli senza pagamento tracciabile contano come compensi.', 'Analytic expense reimbursements paid by traceable means are neither fees nor revenue: they stay out of the recharge or cassa base. Those without traceable payment count as fees.', RISPOSTA_213_2026, 'S'),
  'social_security.override': rule('Rivalsa o cassa impostata per questa fattura.', 'Recharge or cassa set for this invoice.', L_662_1996_ART_1, 'V'),
  'stamp_duty.trigger': rule('Imposta di bollo di 2 euro sulle fatture con importi senza IVA oltre 77,47 euro (la riga di rimborso del bollo esclusa).', 'A 2 euro stamp duty on invoices whose non-VAT amounts exceed 77.47 euro (the stamp-duty recharge line excluded).', DPR_642_1972, 'V'),
  'stamp_duty.trigger_includes_social_security': rule('Per prudenza la rivalsa o la cassa senza IVA contano per la soglia del bollo.', 'As a conservative reading, a non-VAT recharge or cassa counts toward the stamp-duty threshold.', GUIDA_BOLLO, 'U', 'U-04', {
    include: t('Per prudenza la rivalsa o la cassa senza IVA contano per la soglia del bollo.', 'As a conservative reading, a non-VAT recharge or cassa counts toward the stamp-duty threshold.'),
    exclude: t('Su scelta dell\'azienda la rivalsa o la cassa non contano per la soglia del bollo, come nel controllo automatico dell\'Agenzia: se il bollo è dovuto e manca, si rischiano sanzioni.', 'As the company chose, the recharge or cassa does not count toward the stamp-duty threshold, as in the Agenzia\'s automatic check: if the duty is due and missing, penalties may follow.'),
  }),
  'stamp_duty.trigger_includes_social_security_line': rule('La rivalsa indicata come riga senza IVA è una riga della fattura: conta per la soglia del bollo, come nel controllo automatico dell\'Agenzia.', 'A recharge given as a non-VAT line is an invoice line: it counts toward the stamp-duty threshold, as in the Agenzia\'s automatic check.', GUIDA_BOLLO, 'S'),
  'stamp_duty.credit_note': rule('Sulla nota di credito il bollo si applica oltre la soglia, come sulle fatture.', 'On a credit note the stamp duty applies above the threshold, as on invoices.', GUIDA_BOLLO, 'U', 'U-14', {
    apply: t('Sulla nota di credito il bollo si applica oltre la soglia, come sulle fatture.', 'On a credit note the stamp duty applies above the threshold, as on invoices.'),
    skip: t('Su scelta dell\'azienda il bollo non è indicato sulle note di credito.', 'As the company chose, the stamp duty is not given on credit notes.'),
  }),
  'stamp_duty.credit_note_recharge': rule('Sulla nota di credito ogni importo è un accredito al cliente: il bollo della nota resta a tuo carico e non è accreditato al cliente, salvo diversa scelta per questa nota.', 'On a credit note every amount is a credit to the customer: the note\'s stamp duty stays with you and is not credited to the customer, unless chosen otherwise for this note.', GUIDA_BOLLO, 'U', 'U-14', {
    false: t('Sulla nota di credito ogni importo è un accredito al cliente: il bollo della nota resta a tuo carico e non è accreditato al cliente.', 'On a credit note every amount is a credit to the customer: the note\'s stamp duty stays with you and is not credited to the customer.'),
    true: t('Su scelta per questa nota, i 2 euro del bollo sono accreditati al cliente con una riga di rimborso (per esempio per stornare il bollo addebitato sulla fattura).', 'As chosen for this note, the 2 euro stamp duty is credited to the customer with a recharge line (for example to reverse the duty charged on the invoice).'),
  }),
  'stamp_duty.virtual': rule('Bollo virtuale (BolloVirtuale = SI): l\'Agenzia lo calcola per trimestre e si paga online o con F24.', 'Virtual stamp duty (BolloVirtuale = SI): the Agenzia totals it per quarter and it is paid online or by F24.', GUIDA_BOLLO, 'V'),
  'stamp_duty.paper_document': rule('Documento fuori SdI: il bollo si assolve con un contrassegno fisico o con l\'autorizzazione al bollo virtuale, non con il pagamento trimestrale delle fatture elettroniche.', 'Document outside SdI: the stamp duty is paid with a physical stamp or under a virtual-stamp authorisation, not through the e-invoice quarterly payment.', DPR_642_1972, 'S'),
  'stamp_duty.policy': rule('Bollo addebitato al cliente come previsto dal profilo.', 'Stamp duty charged to the customer, as the profile says.', RISPOSTA_428_2022, 'V'),
  'stamp_duty.override': rule('Addebito del bollo impostato per questa fattura.', 'Stamp-duty charge set for this invoice.', RISPOSTA_428_2022, 'V'),
  'stamp_duty.recharge_line': rule('Riga "Rimborso imposta di bollo": l\'importo del bollo entra nel totale del documento ed è un ricavo.', 'A "Rimborso imposta di bollo" line: the stamp duty is in the document total and is revenue.', GUIDA_FE, 'V'),
  'stamp_duty.recharge_nature': rule('Natura della riga di rimborso del bollo: N2.2 per il forfettario, N1 (art. 15) per il regime ordinario, salvo diversa scelta.', 'Natura of the stamp-duty recharge line: N2.2 for the flat-rate scheme, N1 (art. 15) for the standard regime, unless chosen otherwise.', DPR_633_1972_ART_15, 'U', 'U-02', {
    'N2.2': t('Natura della riga di rimborso del bollo: N2.2 (non soggetta), come le altre righe del forfettario.', 'Natura of the stamp-duty recharge line: N2.2 (not subject), as for the other flat-rate lines.'),
    N1: t('Natura della riga di rimborso del bollo: N1, somma esclusa dalla base imponibile (art. 15 DPR 633/1972).', 'Natura of the stamp-duty recharge line: N1, an amount excluded from the VAT base (art. 15 DPR 633/1972).'),
  }),
  'stamp_duty.absorbed': rule('Bollo a carico tuo: nessuna riga di rimborso, e il bollo non è nel totale del documento. Resta comunque dovuto.', 'Stamp duty borne by you: no recharge line, and the duty is not in the document total. It is still due.', GUIDA_FE, 'U', 'U-03'),
  'vat.excluded_legal_reference': rule('Somme escluse dalla base imponibile (N1): riferimento all\'art. 15 DPR 633/1972.', 'Amounts excluded from the VAT base (N1): reference to art. 15 DPR 633/1972.', DPR_633_1972_ART_15, 'S'),
  'line.expense_reimbursement_analytic': rule('Rimborso spese analitico: fuori dai ricavi e dalle soglie solo se la spesa è stata pagata con mezzi tracciabili.', 'Analytic expense reimbursement: outside revenue and the thresholds only when the expense was paid by traceable means.', RISPOSTA_213_2026, 'V'),
  'delivery.recipient_code': rule('Codice destinatario: il canale del cliente, 0000000 con PEC o senza canale, XXXXXXX per i clienti esteri.', 'Recipient code: the customer\'s channel, 0000000 with a PEC or no channel, XXXXXXX for foreign customers.', ALLEGATO_A, 'V'),
  'delivery.sdi_blocked_health': rule('Prestazione sanitaria a un privato: la fattura non può passare dallo SdI ed è emessa solo in PDF o su carta.', 'Health service to a private patient: the invoice cannot go through SdI and is issued as PDF or paper only.', DLGS_81_2025_ART_2, 'V', 'U-18'),
  // RF01 professionals and companies, and the forfettario's EU services (PR-17)
  'withholding.professional': rule('Ritenuta d\'acconto sui compensi di lavoro autonomo: l\'attività è professionale e il cliente è un sostituto d\'imposta. Tipo e aliquota dal profilo. La ritenuta non riduce il totale del documento, ma solo l\'importo da pagare.', 'Withholding on self-employment fees: the activity is professional and the customer is a withholding agent. Type and rate from the profile. The withholding does not reduce the document total, only the amount payable.', DPR_600_1973_ART_25, 'V'),
  'withholding.causale': rule('Causale pagamento della ritenuta: A (lavoro autonomo abituale), il codice della Certificazione Unica, salvo diversa scelta nel profilo.', 'Withholding payment reason: A (regular self-employment), the Certificazione Unica code, unless the profile says otherwise.', XSD, 'U', 'U-13'),
  'withholding.base': rule('Base della ritenuta: i compensi, cioè le righe che sono ricavi, senza le somme escluse (N1) e il rimborso del bollo; più il contributo cassa quando il profilo lo assoggetta a ritenuta (Ritenuta = SI sul blocco cassa).', 'Withholding base: the fees, that is the lines that are revenue, without excluded amounts (N1) and the stamp-duty recharge; plus the cassa contribution when the profile makes it subject to withholding (Ritenuta = SI on the cassa block).', DPR_600_1973_ART_25, 'S'),
  'withholding.customer_not_agent': rule('Nessuna ritenuta: il cliente non è un sostituto d\'imposta (un privato, un soggetto estero, o un cliente indicato così nella sua scheda).', 'No withholding: the customer is not a withholding agent (a private person, a foreign party, or a customer marked so in its record).', DPR_600_1973_ART_25, 'V'),
  'withholding.override': rule('Ritenuta impostata per questa fattura (per esempio sulle provvigioni di un agente, art. 25-bis DPR 600/1973), al posto di quella eventualmente prevista dal profilo.', 'Withholding set for this invoice (for example on an agent\'s commissions, art. 25-bis DPR 600/1973), in place of any default from the profile.', DPR_600_1973_ART_25_BIS, 'V'),
  'withholding.no_fees': rule('Nessuna ritenuta: la fattura non ha compensi (righe che sono ricavi, senza le somme escluse N1 e i rimborsi spese pagati con mezzi tracciabili), quindi non c\'è una base su cui calcolarla.', 'No withholding: the invoice has no fees (revenue lines, other than excluded N1 amounts and expenses reimbursed after traceable payment), so there is no base to compute it on.', DPR_600_1973_ART_25, 'S'),
  'social_security.inps_recharge_withholding': rule('La rivalsa INPS 4% della Gestione separata fa parte del compenso: è nella base della ritenuta (Ritenuta = SI sul blocco TC22), anche se il profilo non la assoggetta.', 'The 4% Gestione separata INPS recharge is part of the fee: it is in the withholding base (Ritenuta = SI on the TC22 block), even though the profile does not make it subject.', L_662_1996_ART_1, 'S'),
  'social_security.cassa_professional': rule('Contributo della cassa professionale, o rivalsa INPS 4% della Gestione separata, nel blocco Dati cassa previdenziale: aliquota dal profilo, IVA delle prestazioni su cui è calcolato (un blocco per aliquota e Natura). Le somme escluse (N1) non sono nella base.', 'The professional fund contribution, or the 4% Gestione separata INPS recharge, in the pension-fund block: the profile rate, and the VAT of the services it is charged on (one block per rate and Natura). Excluded amounts (N1) are not in the base.', ALLEGATO_A, 'S'),
  'issuer.rea': rule('Dati di iscrizione al REA del cedente (ufficio, numero, capitale, socio unico, liquidazione), presi dal profilo: obbligatori per le società iscritte nel Registro delle Imprese.', 'The issuer\'s REA registration (office, number, capital, sole shareholder, liquidation), taken from the profile: required for companies in the Registro delle Imprese.', CC_ART_2250, 'V'),
  'vat.reverse_charge_annotation': rule('Inversione contabile (Natura N6): fattura senza IVA verso un\'impresa italiana, con l\'annotazione "Inversione contabile" e la norma nel riferimento normativo; il cliente integra la fattura con l\'IVA.', 'Reverse charge (Natura N6): an invoice without VAT to an Italian business, with the "Inversione contabile" annotation and the norm in the legal reference; the customer self-assesses the VAT.', DPR_633_1972_ART_17, 'S'),
  'regime.rf19.eu_services_nature': rule('Servizi a imprese UE: Natura N2.2, come per ogni operazione del forfettario, salvo diversa scelta (N2.1).', 'Services to EU businesses: Natura N2.2, as for every flat-rate operation, unless chosen otherwise (N2.1).', GUIDA_COMP, 'U', 'U-05', {
    'N2.2': t('Servizi a imprese UE: Natura N2.2, come per ogni operazione del forfettario (indicazione generale dell\'Agenzia).', 'Services to EU businesses: Natura N2.2, as for every flat-rate operation (the Agenzia\'s general instruction).'),
    'N2.1': t('Su scelta dell\'azienda i servizi a imprese UE usano la Natura N2.1 (non soggette per carenza di territorialità, art. 7-ter DPR 633/1972; dal 2027 nel Testo unico IVA).', 'As the company chose, services to EU businesses use Natura N2.1 (not subject, outside the territory, art. 7-ter DPR 633/1972; from 2027 in the TU IVA).'),
  }),
  'regime.rf19.eu_services_riferimento_normativo': rule('Riferimento normativo del riepilogo N2.1: servizi non soggetti per carenza di territorialità (art. 7-ter DPR 633/1972; dal 2027 nel Testo unico IVA), invece del regime forfettario.', 'Legal reference of the N2.1 summary line: services not subject because outside the territory (art. 7-ter DPR 633/1972; from 2027 in the TU IVA), instead of the flat-rate scheme.', DPR_633_1972_ART_7_TER, 'S'),
  'regime.rf19.eu_reverse_charge_wording': rule('Servizi a imprese UE: una terza Causale "Inversione contabile" (art. 21 c. 6-bis DPR 633/1972; dal 2027 nel Testo unico IVA), da confermare con il commercialista.', 'Services to EU businesses: a third Causale "Inversione contabile" (art. 21 c. 6-bis DPR 633/1972; from 2027 in the TU IVA), to confirm with the commercialista.', DPR_633_1972_ART_21, 'U', 'U-20', {
    true: t('Servizi a imprese UE: una terza Causale "Inversione contabile" (art. 21 c. 6-bis DPR 633/1972; dal 2027 nel Testo unico IVA), da confermare con il commercialista.', 'Services to EU businesses: a third Causale "Inversione contabile" (art. 21 c. 6-bis DPR 633/1972; from 2027 in the TU IVA), to confirm with the commercialista.'),
    false: t('Su scelta dell\'azienda la dicitura "Inversione contabile" non è stampata sui servizi a imprese UE.', 'As the company chose, the "Inversione contabile" wording is not printed on services to EU businesses.'),
  }),
  'customer.foreign_consumer_placeholder': rule('Consumatore estero senza codice fiscale: IdCodice e CodiceFiscale usano il segnaposto impostato dall\'azienda.', 'Foreign consumer with no tax ID: IdCodice and CodiceFiscale use the placeholder the company set.', 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/guida_compilazione-fe-esterometro-v1-10_aprile_2025', 'U', 'U-22'),
} satisfies Record<string, RuleDefinition>);
export type DerivationRuleId = keyof typeof DERIVATION_RULES;

/** The explanation of a rule for a value: the option's own text when the rule has one, else the rule's. */
export function ruleExplanation(definition: RuleDefinition, value: unknown): BilingualText {
  const key = typeof value === 'string' || typeof value === 'boolean' ? String(value) : undefined;
  return (key !== undefined ? definition.by_value?.[key] : undefined) ?? definition.explanation;
}

/**
 * Builds a `defaults_applied` entry from the rule catalogue. `source_url` overrides the rule's source
 * with the rule pack's for the invoice date (for example the TU IVA from 2027).
 */
export function defaultApplied(ruleId: DerivationRuleId, pointer: string, extra: { value?: unknown; setting?: DefaultAppliedSetting; uncertainty?: UncertaintyId; source_url?: string } = {}): DefaultApplied {
  const definition: RuleDefinition = DERIVATION_RULES[ruleId];
  const uncertainty = extra.uncertainty ?? definition.uncertainty;
  return {
    pointer, rule: ruleId, explanation: ruleExplanation(definition, extra.setting ? extra.setting.value : extra.value), source_url: extra.source_url ?? definition.source_url, confidence: definition.confidence,
    ...(extra.value !== undefined ? { value: extra.value } : {}),
    ...(uncertainty ? { uncertainty } : {}),
    ...(extra.setting ? { setting: extra.setting } : {}),
  };
}

/** One line per entry, for "Vedi perché" and the CLI: `pointer: explanation (U-19, da verificare)`. */
export function explainDefaults(defaults: readonly DefaultApplied<string>[], locale: Locale): string[] {
  const unverified = locale === 'it' ? 'da verificare con il commercialista' : 'to confirm with the commercialista';
  return defaults.map(entry => {
    const tag = entry.uncertainty && !entry.setting?.verified_by_accountant ? ` (${entry.uncertainty}: ${uncertaintyItem(entry.uncertainty).title[locale]}; ${unverified})` : '';
    return `${entry.pointer}: ${entry.explanation[locale]}${tag}`;
  });
}

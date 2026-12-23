/**
 * Bilingual messages for the issue codes of parties, fiscal profiles and the sanitiser (plan §3.5:
 * every rule has a stable ID and IT/EN messages). The rule issues carry the code as their Zod
 * `message`; the structural ones (an unknown key, a wrong type, an option outside an enum) keep
 * Zod's own text. `toDomainIssue` turns any issue of these schemas into a catalogue code with its
 * IT/EN text and a JSON pointer, so the problem+json mapper and the web app never show raw Zod text.
 */
import type { BilingualText, Locale } from './codes/code-list.js';

export interface DomainIssueDefinition {
  readonly message: BilingualText;
  /** A more precise message for some values of `params.reason`. */
  readonly reasons?: Readonly<Record<string, BilingualText>>;
  /** The rule's legal or technical source, for fiscal rules. */
  readonly source_url?: string;
  /** The SdI error the rule prevents, where there is one. */
  readonly sdi_code?: string;
  /** The FatturaPA element the rule is about, where there is one (plan §3.5), relative to `FatturaElettronica`. */
  readonly fatturapa_path?: string;
}

const XSD = 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.4/Schema_VFPR12_v1.2.3.xsd';
const ALLEGATO_A = 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_';
const DPR_600_ART_25 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1973-09-29;600~art25';
const L_190_2014 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2014-12-23;190';
const L_662_1996_ART_1 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1996-12-23;662~art1';
const GUIDA_FE = 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/guida_fattura_elettronica_dicembre_2025';
const GUIDA_COMP = 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/guida_compilazione-fe-esterometro-v1-10_aprile_2025';
const GUIDA_BOLLO = 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/l-imposta_di_bollo_sulle_fatture_elettronichegiugno2026';
const TUIR_2026 = 'https://www.normattiva.it/eli/id/2026/07/03/26G00131/ORIGINAL';
const DLGS_81_2025_ART_2 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2025-06-12;81~art2';
const DPR_633_ART_21 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art21';
const RISPOSTA_213_2026 = 'https://www.fiscoetasse.com/files/22671/risposta-n213-2026.pdf';
const DPR_633_ART_17 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art17';
const DPR_633_ART_35 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art35';
const DPR_600_ART_23 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1973-09-29;600~art23';
const CIRC_10E_2016 = 'https://www.agenziaentrate.gov.it/portale/documents/20143/241180/circ+10+del+04042016_Circolare+n.+10_E+del+4+aprile+2016.pdf/1d0995d7-ca23-ff81-b78f-b24132eea21b';
const CIRC_32E_2023 = 'https://www.agenziaentrate.gov.it/portale/documents/20143/5718712/Circolare_n_32_Regime+forfetario_05_12_2023.pdf/23d1370d-6bba-0eb7-70b8-d1d24d5a1c0f';

const issue = (it: string, en: string, extra: Omit<DomainIssueDefinition, 'message'> = {}): DomainIssueDefinition => Object.freeze({ message: Object.freeze({ it, en }), ...extra });
const text = (it: string, en: string): BilingualText => Object.freeze({ it, en });

export const DOMAIN_ISSUES = Object.freeze({
  // Structure (any schema): Zod's own issues, mapped by `toDomainIssue`
  required: issue('Campo obbligatorio.', 'This field is required.'),
  invalid_type: issue('Valore mancante o di tipo errato.', 'Missing value, or a value of the wrong type.'),
  unknown_field: issue('Campo non previsto: controlla il nome (i campi sono in snake_case).', 'Unknown field: check its name (fields are in snake_case).'),
  invalid_option: issue('Valore non ammesso: scegli una delle opzioni previste.', 'Value not allowed: choose one of the listed options.'),
  invalid_choice: issue('Il valore non corrisponde a nessuna delle forme ammesse.', 'The value matches none of the accepted shapes.'),
  too_small: issue('Valore troppo corto o troppo piccolo.', 'The value is too short or too small.'),
  too_big: issue('Valore troppo lungo o troppo grande, oppure troppi elementi.', 'The value is too long or too large, or there are too many items.'),
  invalid_format: issue('Formato non valido.', 'Invalid format.'),
  invalid_value: issue('Valore non valido.', 'Invalid value.'),

  // Code lists, decimals and dates (PR-03)
  invalid_code: issue('Codice sconosciuto per questa lista di codici FatturaPA.', 'Unknown code for this FatturaPA code list.', { source_url: XSD }),
  code_not_issuable: issue('Questo codice esiste ma OpenFatture non lo emette in questo contesto.', 'This code exists, but OpenFatture does not issue it in this context.'),
  code_retired: issue('Questo codice non è più valido per le fatture emesse oggi.', 'This code is no longer valid for invoices issued today.', { source_url: XSD }),
  invalid_decimal: issue('Importo o numero non valido: usa una stringa decimale con il punto, per esempio "1500.00".', 'Invalid amount or number: use a decimal string with a dot, for example "1500.00".'),
  invalid_date: issue('Data non valida: usa il formato AAAA-MM-GG.', 'Invalid date: use the format YYYY-MM-DD.'),

  // Text and identifiers (parties, profiles, the sanitiser)
  invalid_text: issue('Il valore deve essere un testo.', 'The value must be text.'),
  text_empty: issue('Il campo è vuoto, oppure contiene solo caratteri che la fattura elettronica non accetta.', 'The field is empty, or holds only characters that e-invoices do not accept.', { source_url: XSD, sdi_code: '00200' }),
  text_too_long: issue('Il testo è troppo lungo per la fattura elettronica, contando i caratteri dopo la conversione (per esempio € diventa EUR). Accorcialo: non lo tagliamo senza la tua conferma.', 'The text is too long for the e-invoice, counting characters after conversion (for example € becomes EUR). Shorten it: we never cut it without your confirmation.', { source_url: XSD, sdi_code: '00200' }),
  text_too_short: issue('Il testo è troppo corto per questo campo della fattura elettronica.', 'The text is too short for this e-invoice field.', { source_url: XSD, sdi_code: '00200' }),
  text_unmappable: issue('Il testo contiene lettere senza equivalente latino (per esempio cirillico, greco o cinese), che la fattura elettronica non accetta. Scrivile in caratteri latini, oppure conferma che possono essere tolte.', 'The text contains letters with no Latin equivalent (for example Cyrillic, Greek or Chinese), which e-invoices do not accept. Write them in Latin characters, or confirm that they can be removed.', { source_url: XSD, sdi_code: '00200' }),
  invalid_name: issue('Indica la denominazione oppure nome e cognome, non entrambi.', 'Give either a company name or a first and last name, not both.', { source_url: XSD, sdi_code: '00200' }),
  identifier_invalid_characters: issue('Il codice contiene caratteri non ammessi: usa solo caratteri senza accenti né simboli tipografici (per esempio il trattino normale - invece di –).', 'The code contains characters that are not allowed: use only characters without accents or typographic symbols (for example a plain hyphen - instead of –).', { source_url: XSD, sdi_code: '00200' }),
  identifier_too_long: issue('Il codice è troppo lungo. I codici non vengono mai accorciati: controlla il valore.', 'The code is too long. Codes are never shortened: check the value.', { source_url: XSD, sdi_code: '00200' }),
  invalid_vat_number: issue('Partita IVA non valida: servono 11 cifre senza il prefisso IT, con la cifra di controllo corretta.', 'Invalid VAT number: use 11 digits without the IT prefix, with a correct check digit.', { sdi_code: '00305' }),
  invalid_tax_code: issue('Codice fiscale non valido: 16 caratteri per una persona fisica, 11 cifre per società ed enti.', 'Invalid codice fiscale: 16 characters for an individual, 11 digits for companies and entities.', { sdi_code: '00306' }),
  invalid_recipient_code: issue('Codice destinatario non valido: servono 7 lettere o cifre.', 'Invalid recipient code: it has 7 letters or digits.', {
    source_url: ALLEGATO_A, sdi_code: '00311',
    reasons: {
      placeholder: text('0000000 non è un codice destinatario: se il cliente non ne ha uno, indica la PEC oppure { "none": true }.', '0000000 is not a recipient code: if the customer has none, give a PEC or { "none": true }.'),
      foreign_only: text('XXXXXXX è riservato ai clienti esteri: per loro scegli il tipo foreign_business o foreign_individual.', 'XXXXXXX is reserved for foreign customers: use the foreign_business or foreign_individual type for them.'),
    },
  }),
  invalid_pec: issue('Indirizzo PEC non valido per la fattura elettronica: usa solo lettere senza accenti, cifre e i simboli ammessi, senza spazi né punti doppi o finali.', 'Invalid PEC address for the e-invoice: use only unaccented letters, digits and the allowed symbols, with no spaces and no double or trailing dots.', {
    source_url: XSD, sdi_code: '00200',
    reasons: { sdi_mailbox: text('Le caselle PEC del Sistema di Interscambio (sdiXX@pec.fatturapa.it) non possono essere il recapito del cliente.', 'The SdI PEC mailboxes (sdiXX@pec.fatturapa.it) cannot be the customer\'s delivery address.') },
  }),
  invalid_email: issue('Indirizzo email non valido: da 7 a 256 caratteri, nella forma nome@dominio.it.', 'Invalid email address: 7 to 256 characters, in the form name@domain.com.', { source_url: XSD }),
  invalid_country: issue('Codice paese non valido: servono due lettere (ISO 3166).', 'Invalid country code: use two letters (ISO 3166).', {
    sdi_code: '00313',
    reasons: { not_foreign: text('Per un soggetto estero il paese deve essere diverso da IT.', 'For a foreign party, the country must not be IT.') },
  }),
  invalid_italian_country: issue('Per un soggetto o un indirizzo italiano il paese è IT.', 'For an Italian party or address, the country is IT.'),
  invalid_tax_id: issue('Identificativo fiscale estero non valido: da 1 a 28 caratteri (spazi esclusi), senza accenti né simboli tipografici.', 'Invalid foreign tax ID: 1 to 28 characters (not counting spaces), without accents or typographic symbols.', {
    reasons: { country_prefix: text('Togli il prefisso del paese dalla partita IVA (per esempio DE): il paese è già indicato a parte.', 'Remove the country prefix from the VAT number (for example DE): the country is given separately.') },
  }),
  invalid_foreign_consumer_placeholder: issue('Il codice segnaposto per i consumatori esteri deve avere da 11 a 16 lettere maiuscole o cifre, perché va sia in IdCodice sia in CodiceFiscale.', 'The placeholder for foreign consumers must have 11 to 16 capital letters or digits, because it fills both IdCodice and CodiceFiscale.', { source_url: XSD, sdi_code: '00200' }),
  invalid_postal_code: issue('CAP non valido: per l\'Italia servono 5 cifre.', 'Invalid postal code: Italian postal codes have 5 digits.'),
  invalid_foreign_postal_code: issue('Codice postale estero non valido: al massimo 12 lettere, cifre, spazi o trattini.', 'Invalid foreign postal code: at most 12 letters, digits, spaces or hyphens.'),
  invalid_province: issue('Sigla della provincia non valida: servono due lettere.', 'Invalid province code: use two letters.'),
  invalid_office_code: issue('Codice univoco ufficio non valido: servono 6 caratteri.', 'Invalid office code: it has 6 characters.', { sdi_code: '00427' }),
  invalid_cig: issue('CIG non valido.', 'Invalid CIG.'),
  invalid_cup: issue('CUP non valido.', 'Invalid CUP.'),
  invalid_delivery: issue('Indica un solo canale di recapito: codice destinatario, PEC oppure nessuno.', 'Give one delivery channel: recipient code, PEC, or none.'),
  invalid_iban: issue('IBAN non valido.', 'Invalid IBAN.'),
  invalid_bic: issue('BIC non valido.', 'Invalid BIC.'),
  invalid_phone: issue('Telefono non valido: da 5 a 12 caratteri, spazi esclusi. Se serve, ometti il prefisso +39.', 'Invalid phone number: 5 to 12 characters, not counting spaces. If needed, leave out the +39 prefix.', { source_url: XSD }),
  invalid_rea_number: issue('Numero REA non valido: al massimo 20 caratteri.', 'Invalid REA number: at most 20 characters.', { source_url: XSD }),
  invalid_ateco_code: issue('Codice ATECO non valido: usa il formato 00.00.00.', 'Invalid ATECO code: use the format 00.00.00.'),
  invalid_amount_negative: issue('L\'importo non può essere negativo.', 'The amount cannot be negative.'),
  invalid_rate_zero: issue('L\'aliquota deve essere maggiore di zero.', 'The rate must be greater than zero.'),

  // Fiscal-profile rules (segment invariants, UX-03, FISC-03)
  'regime.rf02.not_supported': issue('Il regime dei contribuenti minimi (RF02) non è ancora supportato. Puoi iscriverti alla lista d\'attesa.', 'The minimum taxpayers scheme (RF02) is not supported yet. You can join the waiting list.'),
  'regime.not_supported': issue('Questo regime fiscale non è ancora supportato: OpenFatture gestisce il regime forfettario (RF19) e il regime ordinario (RF01).', 'This tax regime is not supported yet: OpenFatture handles the flat-rate scheme (RF19) and the standard regime (RF01).'),
  'profile.segment.regime_mismatch': issue('Il regime fiscale non corrisponde al profilo scelto: il forfettario usa RF19, ordinario e società usano RF01.', 'The tax regime does not match the chosen profile: forfettario uses RF19, ordinario and società use RF01.', { source_url: L_190_2014 }),
  'profile.segment.requires_individual': issue('Il regime forfettario e la ditta individuale o il professionista sono per le persone fisiche: scegli la forma giuridica Persona fisica, oppure il profilo Società, studio o ente.', 'The forfettario and sole trader or professional profiles are for individuals: choose the legal form Individual, or the company, studio or entity profile.'),
  'profile.segment.requires_legal_entity': issue('Per una persona fisica scegli Partita IVA forfettaria oppure Ditta individuale o professionista.', 'For an individual, choose the flat-rate or the sole trader or professional profile.'),
  'profile.identity.person_name_required': issue('Una persona fisica fattura con nome e cognome, non con una denominazione.', 'An individual invoices with first and last name, not with a company name.'),
  'profile.identity.denomination_required': issue('Una società o un ente fattura con la denominazione, non con nome e cognome.', 'A company or entity invoices with its company name, not with a first and last name.'),
  'profile.identity.tax_code_kind': issue('Il codice fiscale non corrisponde alla forma giuridica: 16 caratteri per una persona fisica, 11 cifre per società ed enti.', 'The codice fiscale does not match the legal form: 16 characters for an individual, 11 digits for companies and entities.'),
  'profile.activity_kind.studio_associato_is_professional': issue('Uno studio associato svolge attività professionale: scegli Professionista.', 'A studio associato carries on professional work: choose Professional.'),
  'profile.activity_kind.professional_not_allowed': issue('Questa forma giuridica produce reddito d\'impresa: scegli Impresa. Per uno studio di professionisti scegli Studio associato.', 'This legal form earns business income: choose Business. For a partnership of professionals, choose Studio associato.'),
  'profile.rea.required': issue('Per le società iscritte al Registro delle Imprese servono i dati REA: ufficio, numero e stato di liquidazione.', 'Companies registered in the Registro delle Imprese need their REA details: office, number and liquidation status.', { source_url: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1942-03-16;262~art2250' }),
  'profile.rea.not_applicable': issue('Uno studio associato non è iscritto al REA: togli i dati REA dal profilo.', 'A studio associato is not registered in the REA: remove the REA details from the profile.', { source_url: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1986-12-22;917~art5', fatturapa_path: 'FatturaElettronicaHeader/CedentePrestatore/IscrizioneREA' }),
  'profile.contacts.pec_required': issue('Per le società iscritte al Registro delle Imprese serve l\'indirizzo PEC.', 'Companies registered in the Registro delle Imprese need a PEC address.', { source_url: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legge:2008-11-29;185~art16' }),
  'profile.social_security.required': issue('Indica la gestione previdenziale. Puoi rispondere Non lo so e completarla dopo.', 'Choose the social security scheme. You can answer I don\'t know and complete it later.'),
  'profile.social_security.cassa_required': issue('Scegli la cassa professionale.', 'Choose the professional pension fund (cassa).'),
  'profile.social_security.cassa_not_applicable': issue('La cassa si indica solo con la gestione Cassa professionale.', 'A cassa is set only with the professional pension fund scheme.'),
  'profile.social_security.cassa_invalid': issue('TC22 (INPS) corrisponde alla Gestione separata, e il contributo ENASARCO (TC07) non va nel blocco cassa ma in AltriDatiGestionali.', 'TC22 (INPS) means Gestione separata, and the ENASARCO contribution (TC07) goes in AltriDatiGestionali, not in a cassa block.', { source_url: 'https://www.agenziaentrate.gov.it/portale/documents/20143/287582/FAQ%20pubblicate%20il%2019%20luglio%202019_2.pdf/ba418b4a-9056-491a-b73f-9b47750b93a9' }),
  'profile.forfettario.required': issue('Il regime forfettario richiede le sue impostazioni: rivalsa, bollo e diciture.', 'The flat-rate profile needs its settings: recharge, stamp duty and wording.'),
  'profile.forfettario.not_applicable': issue('Le impostazioni del forfettario valgono solo per il regime forfettario.', 'Flat-rate settings apply only to the flat-rate profile.'),
  'profile.forfettario.inps_recharge_requires_gestione_separata': issue('La rivalsa INPS del 4% è possibile solo con la Gestione separata.', 'The 4% INPS recharge is possible only with Gestione separata.', { source_url: L_662_1996_ART_1 }),
  'profile.forfettario.cassa_mismatch': issue('Il contributo integrativo richiede la gestione Cassa professionale, con la stessa cassa.', 'The cassa contribution needs the professional pension fund scheme, with the same cassa.'),
  'profile.ordinario.required': issue('Il regime ordinario richiede le impostazioni IVA: aliquota ed esigibilità predefinite.', 'The standard regime needs its VAT settings: the default rate and VAT chargeability.'),
  'profile.ordinario.not_applicable': issue('Le impostazioni IVA del regime ordinario non valgono per il regime forfettario.', 'Standard-regime VAT settings do not apply to the flat-rate profile.'),
  'profile.withholding.requires_professional': issue('La ritenuta predefinita del profilo si applica solo all\'attività professionale (lavoro autonomo, art. 25 DPR 600/1973). Le ritenute sulle provvigioni di agenti e rappresentanti (art. 25-bis) si gestiscono sulla singola fattura.', 'The profile\'s default withholding applies only to professional (self-employed) activity (art. 25 DPR 600/1973). Withholding on agents\' commissions (art. 25-bis) is set per invoice.', { source_url: DPR_600_ART_25 }),
  'profile.withholding.type_mismatch': issue('Una persona fisica subisce la ritenuta RT01 (persone fisiche), non RT02 (persone giuridiche).', 'An individual is subject to RT01 withholding (natural persons), not RT02 (legal persons).', { source_url: XSD }),
  'profile.cassa.requires_professional': issue('Il contributo cassa previdenziale e la rivalsa INPS 4% riguardano solo l\'attività professionale (lavoro autonomo), non le imprese.', 'The pension fund contribution and the 4% INPS recharge apply only to professional (self-employed) activity, not to businesses.', { source_url: L_662_1996_ART_1 }),
  'profile.cassa.inps_rate': issue('La rivalsa INPS della Gestione separata (TC22) è pari al 4%.', 'The Gestione separata INPS recharge (TC22) is 4%.', { source_url: L_662_1996_ART_1 }),
  'profile.forfettario.inps_recharge_requires_professional': issue('La rivalsa INPS del 4% riguarda solo l\'attività professionale (lavoro autonomo), non le imprese.', 'The 4% INPS recharge applies only to professional (self-employed) activity, not to businesses.', { source_url: L_662_1996_ART_1 }),
  'profile.cockpit.startup_conditions_not_met': issue('L\'aliquota agevolata del 5% richiede tutte e tre le condizioni di avvio. Con almeno una risposta negativa si applica il 15%.', 'The 5% start-up rate needs all three start-up conditions. With any negative answer, the rate is 15%.', { source_url: L_190_2014 }),
  'profile.cassa.scheme_mismatch': issue('Il tipo di cassa non corrisponde alla gestione previdenziale: TC22 per la Gestione separata, la tua cassa per la Cassa professionale.', 'The cassa type does not match the social security scheme: TC22 for Gestione separata, your own cassa for the professional pension fund.'),
  'profile.bank_accounts.single_default': issue('Indica esattamente un conto come predefinito.', 'Mark exactly one bank account as the default.'),
  'profile.additional_regimes.not_applicable': issue('Per attivare i regimi aggiuntivi serve una S.r.l. o S.r.l.s. con attività di impresa e regime principale RF01.', 'Additional regimes require an S.r.l. or S.r.l.s. with a business activity and RF01 as its main regime.'),
  'profile.additional_regimes.duplicate': issue('Indica ogni regime aggiuntivo una sola volta.', 'List each additional regime once.'),

  // Invoices (PR-09): input
  invoice_too_large: issue('Il documento è troppo grande: al massimo 500 righe e 256 KB.', 'The document is too large: at most 500 lines and 256 KB.'),
  invalid_customer_reference: issue('Riferimento cliente non valido: usa l\'ID di un cliente salvato (cus_...) oppure i dati completi del cliente.', 'Invalid customer reference: use a saved customer ID (cus_...) or the full customer details.'),
  invalid_delivery_notes: issue('Usa una TD24 del mese di consegna. Collega ogni riga una sola volta ai DDT controllati, con date non successive alla fattura.', 'Use a TD24 dated in the delivery month. Link each line exactly once to the reviewed delivery notes dated on or before the invoice.'),
  invalid_document_reference: issue('Riferimento al documento non valido: al massimo 20 caratteri senza accenti.', 'Invalid document reference: at most 20 characters without accents.', { source_url: XSD }),
  invalid_altri_dati_gestionali: issue('Tipo dato non valido: al massimo 10 caratteri senza accenti.', 'Invalid data type: at most 10 characters without accents.', { source_url: XSD }),
  invalid_item_code: issue('Codice articolo non valido: al massimo 35 caratteri, senza accenti né spazi.', 'Invalid article code: at most 35 characters, with no accents or spaces.', { source_url: XSD }),
  override_path_not_allowed: issue('Questo blocco FatturaPA non si può impostare direttamente. Sono ammessi DatiOrdineAcquisto, DatiContratto, DatiConvenzione, DatiRicezione, DatiDDT, DatiTrasporto, AltriDatiGestionali, Allegati e DatiVeicoli.', 'This FatturaPA block cannot be set directly. The allowed ones are DatiOrdineAcquisto, DatiContratto, DatiConvenzione, DatiRicezione, DatiDDT, DatiTrasporto, AltriDatiGestionali, Allegati and DatiVeicoli.'),
  invalid_series: issue('Serie di numerazione non valida: da 1 a 10 lettere, cifre, _ o -, che inizia con una lettera o una cifra.', 'Invalid numbering series: 1 to 10 letters, digits, _ or -, starting with a letter or a digit.', { fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/Numero' }),
  'document_type.type_mismatch': issue('Per una fattura usa TD01, TD02 o TD24, per una nota di credito TD04 e per una nota di debito TD05.', 'Use TD01, TD02 or TD24 for an invoice, TD04 for a credit note and TD05 for a debit note.', { source_url: XSD, fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/TipoDocumento' }),
  'operation_regime.disabled': issue('Il profilo della società deve autorizzare il regime scelto per questa operazione.', 'The company profile must enable the regime selected for this transaction.'),
  'operation_regime.document_type': issue('Per questo regime OpenFatture gestisce TD01, TD04 e TD05.', 'OpenFatture supports TD01, TD04 and TD05 for this regime.'),
  'operation_regime.required': issue('Verifica il trattamento IVA e seleziona esplicitamente il regime in operation_regime. Il campo tax_regime è di sola lettura.', 'Review the VAT treatment and explicitly select the activity in operation_regime. The tax_regime field is read-only.'),
  'operation_regime.vat': issue('Per ogni riga indica IVA 0% e una Natura compatibile con il regime scelto.', 'Specify 0% VAT and a Natura compatible with the selected regime on each line.', { source_url: GUIDA_COMP }),
  'operation_regime.reference': issue('Inserisci il riferimento normativo verificato per ogni riga.', 'Enter the verified legal reference on each line.', { source_url: GUIDA_COMP }),
  'operation_regime.travel_lines': issue('Separa le righe N5 con eventuali N2.2 dalle N3.6 con eventuali N1. Occorre almeno una riga N5 oppure N3.6.', 'Keep N5 with optional N2.2 separate from N3.6 with optional N1. Include at least one N5 or N3.6 line.'),
  'operation_regime.stamp_decision': issue('Verifica il bollo per questa operazione con il commercialista e indica se è dovuto.', 'Check the stamp duty for this transaction with your accountant and specify whether it applies.', { source_url: GUIDA_BOLLO }),
  'operation_regime.stamp_conflict': issue('L’impostazione del bollo è incompatibile con questa operazione. Controlla regime, Natura e addebito al cliente.', 'The stamp duty setting conflicts with this transaction. Check the regime, Natura and customer recharge.', { source_url: GUIDA_BOLLO }),
  'operation_regime.stamp_line': issue('Rimuovi la riga BOLLO inserita a mano e configura il bollo del documento per evitare un doppio addebito.', 'Remove the manual BOLLO line and configure stamp duty on the document to avoid a double charge.'),
  'operation_regime.stamp_nature': issue('Per questo regime OpenFatture supporta solo il riaddebito del bollo in N1. Verifica la configurazione U-02 con il commercialista.', 'This regime supports only N1 for stamp duty recharges. Check setting U-02 with your accountant.'),
  'operation_regime.insurance_marker': issue('Usa NB1 una sola volta per il documento assicurativo esente con bollo assorbito nell’imposta sulle assicurazioni.', 'Use NB1 once for a qualifying exempt insurance document whose insurance tax includes the stamp duty.', { source_url: GUIDA_BOLLO }),
  'vat.nature_required': issue('Con aliquota IVA 0% indica la Natura (per esempio N2.2 o N4).', 'With a 0% VAT rate, give the Natura (for example N2.2 or N4).', { source_url: XSD, sdi_code: '00400', fatturapa_path: 'FatturaElettronicaBody/DatiBeniServizi/DettaglioLinee/Natura' }),
  'vat.nature_forbidden': issue('La Natura si indica solo con aliquota IVA 0%.', 'A Natura is given only with a 0% VAT rate.', { source_url: XSD, sdi_code: '00401', fatturapa_path: 'FatturaElettronicaBody/DatiBeniServizi/DettaglioLinee/Natura' }),
  'line.discount_empty': issue('Uno sconto indica una percentuale oppure un importo.', 'A discount has a percentage or an amount.'),
  'line.kind_derived_only': issue('Questo tipo di riga è aggiunto solo automaticamente (bollo o rivalsa): togli la riga, la calcola OpenFatture.', 'This kind of line is only added automatically (stamp duty or recharge): remove it, OpenFatture computes it.'),
  'line.traceable_payment_kind': issue('Il pagamento tracciabile si indica solo sui rimborsi spese analitici.', 'Traceable payment is set only on analytic expense reimbursements.'),
  'line.period_order': issue('Il periodo della riga finisce prima di iniziare.', 'The line period ends before it starts.'),
  'line.amount_out_of_range': issue('Il totale della riga supera il massimo ammesso (11 cifre intere).', 'The line total exceeds the maximum allowed (11 integer digits).', { source_url: XSD, fatturapa_path: 'FatturaElettronicaBody/DatiBeniServizi/DettaglioLinee/PrezzoTotale' }),
  'line.derived_stripped': issue('Una riga o una nota aggiunta automaticamente è stata ignorata: OpenFatture la ricalcola a ogni modifica.', 'A derived line or note was ignored: OpenFatture computes it again on every change.'),
  'line.output_field_ignored': issue('Questo campo è calcolato da OpenFatture e il valore inviato è stato ignorato: controlla il valore calcolato.', 'OpenFatture computes this field, and the value sent was ignored: check the computed value.'),
  'totals.amount_out_of_range': issue('Un totale della fattura supera il massimo ammesso (11 cifre intere): riduci gli importi o dividi il documento.', 'An invoice total exceeds the maximum allowed (11 integer digits): reduce the amounts or split the document.', { source_url: XSD, fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/ImportoTotaleDocumento' }),

  // Invoices (PR-09): derivation errors
  'rules.pack_not_applicable': issue('OpenFatture non ha ancora le regole fiscali per la data di questa fattura: scegli una data che le regole coprono.', 'OpenFatture does not have the fiscal rules for this invoice\'s date yet: choose a date the rules cover.', { fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/Data' }),
  'customer.unresolved': issue('Il cliente indicato non è stato trovato.', 'The customer was not found.'),
  'customer.foreign_consumer_placeholder_missing': issue('Il cliente privato estero non ha un codice fiscale: imposta il codice segnaposto per i consumatori esteri nelle impostazioni dell\'azienda (da confermare con il commercialista).', 'The foreign private customer has no tax ID: set the placeholder for foreign consumers in the company settings (to confirm with the commercialista).', { fatturapa_path: 'FatturaElettronicaHeader/CessionarioCommittente/DatiAnagrafici/IdFiscaleIVA/IdCodice' }),
  'regime.rf19.vat_forbidden': issue('Nel regime forfettario non si applica l\'IVA: ogni riga ha aliquota 0% e Natura N2.2.', 'Under the flat-rate scheme no VAT is charged: every line is 0% with Natura N2.2.', { source_url: GUIDA_FE }),
  'regime.rf19.nature_not_allowed': issue('Nel regime forfettario le righe usano la Natura N2.2 (N2.1 per i servizi fuori dal territorio, N1 per le somme escluse).', 'Under the flat-rate scheme lines use Natura N2.2 (N2.1 for services outside the territory, N1 for excluded amounts).', { source_url: GUIDA_FE, fatturapa_path: 'FatturaElettronicaBody/DatiBeniServizi/DettaglioLinee/Natura' }),
  'regime.rf19.nature_requires_foreign_customer': issue('La Natura N2.1 (operazioni non soggette per carenza di territorialità, artt. da 7 a 7-septies DPR 633/1972) vale solo per un cliente estero: per un cliente italiano usa N2.2.', 'Natura N2.1 (not subject because outside the territory, arts. 7 to 7-septies DPR 633/1972) applies only to a foreign customer: for an Italian customer use N2.2.', { source_url: GUIDA_FE, fatturapa_path: 'FatturaElettronicaBody/DatiBeniServizi/DettaglioLinee/Natura' }),
  'regime.rf19.withholding_forbidden': issue('Il forfettario non è soggetto a ritenuta d\'acconto: togli i dati della ritenuta.', 'A flat-rate taxpayer is not subject to withholding: remove the withholding data.', { source_url: L_190_2014, fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/DatiRitenuta' }),
  'social_security.recharge_not_available': issue('La rivalsa INPS 4% è possibile solo per i professionisti in Gestione separata, e la cassa solo se è indicata nel profilo.', 'The 4% INPS recharge is possible only for professionals in Gestione separata, and a cassa only when the profile has one.', {
    source_url: L_662_1996_ART_1,
    reasons: {
      rf01_profile: text('Nel regime ordinario la rivalsa INPS 4% o la cassa va prima indicata nelle impostazioni dell\'azienda (Dati cassa previdenziale).', 'Under the standard regime, add the 4% INPS recharge or your cassa in the company settings first (pension-fund data).'),
      no_fees: text('Questa fattura non ha compensi su cui calcolare la rivalsa o la cassa: solo somme escluse (N1) o rimborsi spese pagati con mezzi tracciabili.', 'This invoice has no fees to compute the recharge or cassa on: only excluded amounts (N1) or expenses reimbursed after traceable payment.'),
    },
  }),
  'derivation.feature_pending': issue('Questa fattura non si può ancora emettere con OpenFatture: richiede una funzione non ancora disponibile. Puoi emetterla con un altro strumento.', 'This invoice cannot be issued with OpenFatture yet: it needs a feature that is not available yet. You can issue it with another tool.', {
    reasons: {
      rf19_eu_b2b_business: text('Le fatture di un forfettario con attività d\'impresa a imprese di altri Paesi UE non si possono ancora emettere: le cessioni di beni e le prestazioni di servizi hanno annotazioni e obblighi diversi (VIES, Intrastat), e OpenFatture non sa ancora distinguerle. Puoi emetterla con un altro strumento.', 'Invoices from a flat-rate business to businesses in other EU countries cannot be issued yet: sales of goods and supplies of services carry different annotations and obligations (VIES, Intrastat), and OpenFatture cannot tell them apart yet. You can issue this one with another tool.'),
      rf01_foreign_business_vat: text('OpenFatture non sceglie ancora l\'IVA per un cliente impresa estero: indica l\'IVA di questa riga. Di norma i servizi a imprese estere sono non soggetti per carenza di territorialità (N2.1) e le cessioni di beni a imprese UE sono non imponibili (N3.2), con il riferimento normativo; verifica con il commercialista.', 'OpenFatture does not choose the VAT for a business customer abroad yet: give this line\'s VAT. Services to businesses abroad are usually not subject because outside the territory (N2.1), and goods sold to EU businesses are non-taxable (N3.2), with the legal reference; check with your commercialista.'),
      fatturapa_overrides: text('I blocchi FatturaPA impostati direttamente non sono ancora accettati: arrivano con la generazione dell\'XML. Togli il blocco, oppure usa i campi references e altri_dati_gestionali.', 'FatturaPA blocks set directly are not accepted yet: they come with the XML generation. Remove the block, or use the references and altri_dati_gestionali fields.'),
    },
  }),
  'withholding.type_mismatch': issue('Il tipo di ritenuta di questa fattura non corrisponde a chi la emette: RT01 per le persone fisiche, RT02 per le persone giuridiche.', 'This invoice\'s withholding type does not match the issuer: RT01 for individuals, RT02 for legal persons.', {
    source_url: XSD,
    fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/DatiRitenuta/TipoRitenuta',
    reasons: {
      natural_person: text('Per una persona fisica la ritenuta di questa fattura è RT01, non RT02.', 'For an individual, this invoice\'s withholding is RT01, not RT02.'),
      legal_person: text('Per una società di capitali o una cooperativa la ritenuta di questa fattura è RT02 (persone giuridiche), non RT01.', 'For a limited company or a cooperative, this invoice\'s withholding is RT02 (legal persons), not RT01.'),
    },
  }),
  'withholding.exceeds_total': issue('La ritenuta supera il totale del documento: l\'importo da pagare sarebbe negativo. Controlla le aliquote delle ritenute.', 'The withholding exceeds the document total: the amount payable would be negative. Check the withholding rates.', { source_url: ALLEGATO_A, fatturapa_path: 'FatturaElettronicaBody/DatiPagamento/DettaglioPagamento/ImportoPagamento' }),
  'vat.reverse_charge_customer_not_taxable': issue('L\'inversione contabile (Natura N6) vale solo verso un\'impresa italiana con partita IVA, che integra la fattura con l\'IVA: un privato o un soggetto estero non può farlo. Usa un\'altra Natura o l\'IVA.', 'Reverse charge (Natura N6) applies only to an Italian business with a VAT number, which self-assesses the VAT: a private person or a party abroad cannot. Use another Natura, or charge VAT.', { source_url: DPR_633_ART_17, fatturapa_path: 'FatturaElettronicaBody/DatiBeniServizi/DettaglioLinee/Natura' }),
  'withholding.duplicate_type': issue('Indica al massimo una ritenuta per tipo (un blocco DatiRitenuta per TipoRitenuta).', 'Give at most one withholding per type (one DatiRitenuta block per TipoRitenuta).', { source_url: ALLEGATO_A, fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/DatiRitenuta/TipoRitenuta' }),
  'vat.reverse_charge_reference_required': issue('Per l\'inversione contabile (Natura N6) indica la norma nel riferimento normativo, per esempio "Art. 17 c. 6 lett. a) DPR 633/1972" per il subappalto edile: il cliente integra la fattura sulla base di quella norma.', 'For reverse charge (Natura N6), give the norm in the legal reference, for example "Art. 17 c. 6 lett. a) DPR 633/1972" for construction subcontracting: the customer self-assesses the VAT under that norm.', {
    source_url: DPR_633_ART_17,
    fatturapa_path: 'FatturaElettronicaBody/DatiBeniServizi/DatiRiepilogo/RiferimentoNormativo',
    reasons: {
      // From 2027 the DPR 633/1972 articles move to the TU IVA (D.Lgs. 10/2026); the new article is not verified yet [U].
      tu_iva: text('Per l\'inversione contabile (Natura N6) indica la norma nel riferimento normativo: il cliente integra la fattura sulla base di quella norma. Dal 2027 le norme IVA sono nel Testo unico IVA (D.Lgs. 10/2026): verifica l\'articolo con il commercialista.', 'For reverse charge (Natura N6), give the norm in the legal reference: the customer self-assesses the VAT under that norm. From 2027 the VAT rules are in the TU IVA (D.Lgs. 10/2026): check the article with your commercialista.'),
    },
  }),
  'vat.reverse_charge_split_payment': issue('Un\'operazione in inversione contabile (Natura N6) non può avere esigibilità IVA in scissione dei pagamenti (S).', 'A reverse-charge operation (Natura N6) cannot have split-payment VAT chargeability (S).', { source_url: ALLEGATO_A, sdi_code: '00420', fatturapa_path: 'FatturaElettronicaBody/DatiBeniServizi/DatiRiepilogo/EsigibilitaIVA' }),
  total_not_positive: issue('Il totale della fattura deve essere maggiore di zero. Per ridurre un importo già fatturato emetti una nota di credito.', 'The invoice total must be greater than zero. To reduce an amount already invoiced, issue a credit note.', { fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/ImportoTotaleDocumento' }),
  total_mismatch: issue('Il totale calcolato è diverso da quello atteso: controlla il dettaglio (righe, rivalsa, bollo, IVA).', 'The computed total differs from the expected one: check the breakdown (lines, recharge, stamp duty, VAT).', { fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/ImportoTotaleDocumento' }),
  target_total_unreachable: issue('Nessun prezzo unitario dà esattamente questo totale: ecco i totali più vicini.', 'No unit price gives exactly this total: here are the nearest totals.'),
  target_total_single_line: issue('Il calcolo dal totale funziona con una sola riga.', 'Computing from the total works with a single line.'),
  'related_document.required': issue('Una nota di credito o di debito indica la fattura che corregge: numero e data.', 'A credit or debit note states the invoice it corrects: number and date.', { source_url: GUIDA_COMP }),
  'related_document.date_order': issue('La nota non può avere una data precedente a quella della fattura che corregge.', 'The note cannot be dated before the invoice it corrects.', { sdi_code: '00418', fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiFattureCollegate/Data' }),
  'date.in_future': issue('La data della fattura non può essere futura.', 'The invoice date cannot be in the future.', { sdi_code: '00403', fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/Data' }),
  'date.pinned': issue('La bozza seguiva la data di oggi, ma la data inviata è diversa da quella di oggi: ora resta fissa. Per datarla oggi, togli il campo date o invia l\'input canonico.', 'The draft followed today\'s date, but the date you sent is not today: it is now fixed. To date it today, leave out the date or send the canonical input.', { fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/Data' }),
  'numbering.date_other_year': issue('La data è in un anno diverso da quello della numerazione.', 'The date is in a different year from the numbering series.', { fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/Data' }),
  'delivery.health_question_pending': issue('Prima di fatturare a un privato indica nelle impostazioni dell\'azienda se sei un operatore sanitario: per le prestazioni sanitarie ai privati l\'invio allo SdI è vietato.', 'Before invoicing a private customer, state in the company settings whether you are a health professional: health services to private patients must not be sent to SdI.', { source_url: DLGS_81_2025_ART_2 }),

  // Invoices (PR-09): advisories
  'fiscal.uncertain_default': issue('Scelta fiscale da confermare con il commercialista: OpenFatture usa un valore predefinito prudente. Puoi cambiarlo, o segnarlo come verificato, nelle impostazioni.', 'A fiscal choice to confirm with the commercialista: OpenFatture uses a conservative default. You can change it, or mark it as verified, in the settings.', {
    reasons: {
      // U-05 answered on a line: no default was used, but the question is still open.
      line_choice: text('Scelta fiscale da confermare con il commercialista: per i servizi a un\'impresa UE non è ancora certo se la Natura corretta sia N2.2 o N2.1, e questa riga ne indica una. Puoi cambiarla sulla riga, o segnare la scelta come verificata nelle impostazioni.', 'A fiscal choice to confirm with the commercialista: for services to an EU business it is not settled whether the Natura is N2.2 or N2.1, and this line gives one. You can change it on the line, or mark the choice as verified in the settings.'),
      // U-05 verified for the profile's Natura, and this line gives the other one.
      line_differs: text('Scelta fiscale da confermare con il commercialista: per i servizi a un\'impresa UE questa riga indica una Natura diversa da quella verificata dal commercialista nelle impostazioni. Controllala con il commercialista, o cambiala sulla riga.', 'A fiscal choice to confirm with the commercialista: for services to an EU business this line gives a different Natura from the one the commercialista verified in the settings. Check it with them, or change it on the line.'),
    },
  }),
  'regime.rf19.wording_2027': issue('Dal 1° gennaio 2027 il regime forfettario è nel nuovo TUIR. L\'Agenzia delle Entrate non ha ancora pubblicato le nuove diciture: usiamo quelle del 2026 finché il tuo commercialista non sceglie.', 'From 1 January 2027 the flat-rate scheme is in the new TUIR. The Agenzia delle Entrate has not published new wording yet: we use the 2026 wording until your commercialista chooses.', { source_url: TUIR_2026 }),
  'stamp_duty.absorbed': issue('Il bollo è a tuo carico: resta dovuto, ma non è addebitato al cliente né incluso nel totale del documento.', 'The stamp duty is borne by you: it is still due, but it is not charged to the customer or included in the document total.', { source_url: GUIDA_BOLLO }),
  'stamp_duty.social_security_decisive': issue('Il bollo si applica solo perché la rivalsa o la cassa portano gli importi senza IVA oltre la soglia. Il controllo automatico dell\'Agenzia somma solo le righe, ma applicarlo è la scelta prudente.', 'The stamp duty applies only because the recharge or cassa takes the non-VAT amounts above the threshold. The Agenzia\'s automatic check adds up the lines only, but applying it is the conservative choice.', { source_url: GUIDA_BOLLO }),
  'stamp_duty.verify_n1': issue('Ci sono righe escluse (N1), che non contano per la soglia del bollo: verifica se il bollo è dovuto.', 'There are excluded (N1) lines, which do not count toward the stamp-duty threshold: check whether the duty is due.', { source_url: GUIDA_BOLLO }),
  'stamp_duty.paper_document': issue('Documento fuori SdI: il bollo si assolve con un contrassegno fisico o con l\'autorizzazione al bollo virtuale.', 'Document outside SdI: the stamp duty is paid with a physical stamp or under a virtual-stamp authorisation.'),
  'customer.foreign_consumer_placeholder': issue('Cliente estero senza codice fiscale: usiamo il codice segnaposto delle impostazioni (da confermare con il commercialista).', 'Foreign customer with no tax ID: we use the placeholder from the settings (to confirm with the commercialista).'),
  'delivery.sdi_blocked_health': issue('Prestazione sanitaria a un privato: è vietato inviarla allo SdI. La fattura si emette solo in PDF o su carta, e i dati vanno al Sistema Tessera Sanitaria.', 'Health service to a private patient: sending it to SdI is forbidden. The invoice is issued as PDF or paper only, and the data goes to the Sistema Tessera Sanitaria.', { source_url: DLGS_81_2025_ART_2 }),
  'delivery.public_administration_disabled': issue('L\'invio alla pubblica amministrazione non è ancora disponibile.', 'Sending to a public administration is not available yet.'),
  'numbering.date_order': issue('La data è precedente all\'ultima fattura di questa serie. È ammesso, ma valuta una serie separata per le fatture differite (da confermare con il commercialista).', 'The date is earlier than the last invoice of this series. It is allowed, but consider a separate series for deferred invoices (to confirm with the commercialista).'),
  'deadline.transmission_late': issue('Il documento va trasmesso entro 12 giorni dall\'operazione, e il canale di invio può impiegare alcuni giorni: la scadenza potrebbe essere superata.', 'The document must be transmitted within 12 days of the operation, and the sending channel can take some days: the deadline may be missed.', { source_url: DPR_633_ART_21 }),
  'deadline.deferred_late': issue('La fattura differita va trasmessa entro il 15 del mese successivo, e il canale di invio può impiegare alcuni giorni: la scadenza potrebbe essere superata.', 'A deferred invoice is transmitted by the 15th of the following month, and the sending channel can take some days: the deadline may be missed.', { source_url: DPR_633_ART_21 }),
  'vat.nature_reference_missing': issue('Indica il riferimento normativo per le righe senza IVA (per esempio l\'articolo di esenzione).', 'Give the legal reference for the lines without VAT (for example the exemption article).', { source_url: GUIDA_COMP }),
  'vat.legal_reference_not_in_summary': issue('Il riepilogo IVA di un\'aliquota con imposta (senza Natura) riporta un solo riferimento normativo, quello della prima riga che lo indica: il riferimento di questa riga non compare nel file. Il riferimento normativo è obbligatorio solo per le operazioni senza IVA (con Natura); toglilo, o indica lo stesso delle altre righe con questa aliquota.', 'The VAT summary of a taxable rate (without a Natura) carries one legal reference, from the first line that gives one: this line\'s reference is not in the file. A legal reference is required only for operations without VAT (with a Natura); remove it, or give the same one as the other lines at this rate.', { source_url: ALLEGATO_A, fatturapa_path: 'FatturaElettronicaBody/DatiBeniServizi/DatiRiepilogo/RiferimentoNormativo' }),
  'vat.rate_unusual': issue('Aliquota IVA diversa da quelle ordinarie italiane: controllala.', 'A VAT rate other than the standard Italian rates: check it.'),
  'line.expense_reimbursement_nature': issue('Per i rimborsi spese analitici l\'Agenzia non indica la Natura: usiamo N2.2, da confermare con il commercialista.', 'The Agenzia gives no Natura for analytic expense reimbursements: we use N2.2, to confirm with the commercialista.', { source_url: RISPOSTA_213_2026 }),
  'line.expense_reimbursement_not_attested': issue('Senza pagamento tracciabile il rimborso spese conta come ricavo.', 'Without traceable payment the reimbursement counts as revenue.', { source_url: RISPOSTA_213_2026 }),
  'forfettario.threshold_revenue_cap': issue('Con questa fattura gli incassi dell\'anno potrebbero superare la soglia del regime: dall\'anno prossimo il forfettario non si applicherebbe più. Parlane con il commercialista.', 'With this invoice the year\'s collections could exceed the scheme\'s threshold: from next year the flat-rate scheme would no longer apply. Talk to your commercialista.', { source_url: L_190_2014 }),
  'forfettario.threshold_immediate_exit': issue('Con questa fattura gli incassi dell\'anno potrebbero superare la soglia di uscita immediata: il forfettario cesserebbe subito e l\'IVA si applicherebbe da questa operazione. Parlane con il commercialista prima di emetterla.', 'With this invoice the year\'s collections could exceed the immediate-exit threshold: the flat-rate scheme would end at once and VAT would apply from this operation. Talk to your commercialista before issuing it.', { source_url: CIRC_32E_2023 }),
  'withholding.not_configured': issue('Sei un professionista e il cliente è un sostituto d\'imposta, ma il profilo non ha una ritenuta d\'acconto: la fattura è senza ritenuta. Aggiungi la ritenuta nelle impostazioni dell\'azienda; se invece il cliente non opera ritenute (per esempio è un forfettario), segnalo nella sua scheda.', 'You are a professional and the customer is a withholding agent, but the profile has no withholding: the invoice has none. Add the withholding in the company settings; if this customer does not withhold (for example a forfettario), mark it so in its record.', { source_url: DPR_600_ART_25, fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/DatiRitenuta' }),
  'withholding.override_customer_not_agent': issue('Hai indicato una ritenuta, ma il cliente non è un sostituto d\'imposta (un privato, un soggetto estero, o un cliente indicato così nella sua scheda): non la verserà, e l\'importo da pagare è ridotto. Controlla la ritenuta di questa fattura.', 'You set a withholding, but the customer is not a withholding agent (a private person, a party abroad, or a customer marked so in its record): it will not remit it, and the amount payable is reduced. Check this invoice\'s withholding.', { source_url: DPR_600_ART_23, fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/DatiRitenuta' }),
  'withholding.type_unusual': issue('Per un soggetto che non è una persona fisica (società di persone, associazione o altro ente) la ritenuta è di norma RT02 (persone giuridiche): verifica il tipo con il commercialista.', 'For an issuer that is not an individual (a partnership, an association or another entity) the withholding is normally RT02 (legal persons): check the type with your commercialista.', { source_url: XSD, fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/DatiRitenuta/TipoRitenuta' }),
  'withholding.no_fees': issue('La fattura non ha compensi su cui calcolare la ritenuta (solo somme escluse N1 o rimborsi spese pagati con mezzi tracciabili): la ritenuta indicata non è applicata.', 'The invoice has no fees to compute the withholding on (only excluded N1 amounts or expenses reimbursed after traceable payment): the withholding you set is not applied.', { source_url: DPR_600_ART_25, fatturapa_path: 'FatturaElettronicaBody/DatiGenerali/DatiGeneraliDocumento/DatiRitenuta' }),
  // The article is in `source_url`, not in the text: from 2027 the DPR 633/1972 articles move to the TU IVA (D.Lgs. 10/2026).
  'eu_b2b.vies_registration': issue('Per i servizi a imprese di altri Paesi UE serve di norma l\'iscrizione al VIES: verifica di esservi iscritto (Fisconline o Entratel, area IVA) e che la partita IVA del cliente sia valida nel VIES.', 'Services to businesses in other EU countries normally require VIES registration: check that you are registered (Fisconline or Entratel, VAT area) and that the customer\'s VAT number is valid in VIES.', {
    source_url: DPR_633_ART_35,
    reasons: {
      not_registered: text('Il profilo indica che non sei iscritto al VIES: per i servizi a imprese di altri Paesi UE serve di norma l\'iscrizione. Iscriviti (Fisconline o Entratel, area IVA) prima di emettere la fattura, e verifica che la partita IVA del cliente sia valida nel VIES.', 'Your profile says you are not registered in VIES: services to businesses in other EU countries normally require it. Register (Fisconline or Entratel, VAT area) before you issue the invoice, and check that the customer\'s VAT number is valid in VIES.'),
    },
  }),
  'eu_b2b.intrastat_services': issue('I servizi resi a imprese di altri Paesi UE vanno indicati negli elenchi Intrastat dei servizi resi (Circ. 10/E 2016, par. 4.1.2 lett. c), anche nel regime forfettario. Verifica con il commercialista periodicità e soglie in vigore.', 'Services rendered to businesses in other EU countries go in the Intrastat lists of services rendered (Circ. 10/E 2016, para. 4.1.2 lett. c), under the flat-rate scheme too. Check the periodicity and thresholds in force with your commercialista.', { source_url: CIRC_10E_2016 }),
  'credit_note.negative_total': issue('Per convenzione la nota di credito ha importi positivi: il segno lo dà il tipo documento TD04.', 'By convention a credit note has positive amounts: the TD04 document type gives the sign.'),
} satisfies Record<string, DomainIssueDefinition>);

export type DomainIssueCode = keyof typeof DOMAIN_ISSUES;

export function isDomainIssueCode(code: string): code is DomainIssueCode {
  return Object.hasOwn(DOMAIN_ISSUES, code);
}

/** The message for `code` in `locale` (the `reason` variant when there is one), or `undefined` for a code outside this catalogue. */
export function domainIssueMessage(code: string, locale: Locale, reason?: string): string | undefined {
  if (!isDomainIssueCode(code)) return undefined;
  const definition: DomainIssueDefinition = DOMAIN_ISSUES[code];
  return (reason !== undefined ? definition.reasons?.[reason] : undefined)?.[locale] ?? definition.message[locale];
}

/** The fields of a Zod issue that `toDomainIssue` reads (structurally typed, so this module does not depend on Zod). */
export interface SchemaIssueLike {
  readonly code: string;
  readonly message: string;
  readonly path: readonly PropertyKey[];
  readonly params?: Readonly<Record<string, unknown>>;
  readonly keys?: readonly string[];
  readonly values?: readonly unknown[];
  readonly options?: readonly unknown[];
  readonly discriminator?: string;
  readonly expected?: unknown;
  readonly minimum?: unknown;
  readonly maximum?: unknown;
}

/** An issue in catalogue terms: what the problem+json `errors[]` entries and the web app show. */
export interface DomainIssue {
  readonly code: DomainIssueCode;
  /** JSON pointer (RFC 6901) of the field. */
  readonly pointer: string;
  readonly message: BilingualText;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly source_url?: string;
  readonly sdi_code?: string;
}

const STRUCTURAL: Readonly<Record<string, DomainIssueCode>> = {
  unrecognized_keys: 'unknown_field', invalid_type: 'invalid_type', invalid_value: 'invalid_option', invalid_union: 'invalid_choice',
  too_small: 'too_small', too_big: 'too_big', invalid_format: 'invalid_format', not_multiple_of: 'invalid_value', invalid_key: 'unknown_field', invalid_element: 'invalid_value',
};

export const jsonPointer = (path: readonly PropertyKey[]) => path.map(key => `/${String(key).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');

/**
 * Maps an issue of the party and profile schemas onto the catalogue: a rule issue keeps its code
 * (its `message`), and Zod's structural issues get a generic code with their details in `params`
 * (`keys`, `options`, `expected`, `minimum`, `maximum`).
 */
export function toDomainIssue(issue: SchemaIssueLike): DomainIssue {
  let code: DomainIssueCode;
  let params: Record<string, unknown> | undefined = issue.params ? { ...issue.params } : undefined;
  if (isDomainIssueCode(issue.message)) code = issue.message;
  else {
    code = STRUCTURAL[issue.code] ?? 'invalid_value';
    const details: Record<string, unknown> = {};
    if (issue.keys) details.keys = [...issue.keys];
    if (issue.values) details.options = [...issue.values];
    if (issue.options) details.options = [...issue.options];
    if (issue.discriminator) { code = 'invalid_option'; details.field = issue.discriminator; }
    if (issue.expected !== undefined) details.expected = issue.expected;
    if (issue.minimum !== undefined) details.minimum = issue.minimum;
    if (issue.maximum !== undefined) details.maximum = issue.maximum;
    if (Object.keys(details).length > 0) params = { ...params, ...details };
  }
  const definition: DomainIssueDefinition = DOMAIN_ISSUES[code];
  const reason = typeof params?.reason === 'string' ? params.reason : undefined;
  const message = (reason !== undefined ? definition.reasons?.[reason] : undefined) ?? definition.message;
  return {
    code, pointer: jsonPointer(issue.path), message,
    ...(params ? { params } : {}),
    ...(definition.source_url ? { source_url: definition.source_url } : {}),
    ...(typeof params?.sdi_code === 'string' ? { sdi_code: params.sdi_code } : definition.sdi_code ? { sdi_code: definition.sdi_code } : {}),
  };
}

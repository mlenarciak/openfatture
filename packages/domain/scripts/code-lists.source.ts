/**
 * Hand-maintained input of `gen-codes.ts`: which XSD enumerations become code lists, their
 * bilingual labels, retired codes and the additions of newer official schemas.
 *
 * Codes come from the pinned XSD only. Labels are short UI texts (IT, EN) without normative
 * references, because those change with the Testo Unico IVA from 2027 and belong to rule packs;
 * the verbatim XSD documentation is kept next to each label. Run `npm run codes:gen` after editing.
 */
type Text = readonly [it: string, en: string];

export const XSD_FILE = 'docs/references/fatturapa/Schema_VFPR12_v1.2.3.xsd';
export const XSD_VERSION = '1.2.3';
export const XSD_URL = 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.4/Schema_VFPR12_v1.2.3.xsd';
export const XSD_1_2_4 = {
  version: '1.2.4',
  file: 'packages/fatturapa/references/Schema_VFPR12_v1.2.4.xsd',
  effective_from: '2027-01-11',
  url: 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Schema_VFPR12_v1.2.4.xsd',
  sha256: '0b238434b0ad24c4cfc543afd6d1adcabc5978cdeab0b4235b0bc72f748e7b31',
} as const;
export const ALLEGATO_A_1_10_URL = 'https://www.agenziaentrate.gov.it/portale/specifiche-tecniche-versione-1.10-utilizzabili-dall-11-gennaio-2027';
export const ADE_FAQ_FE_URL = 'https://www.agenziaentrate.gov.it/portale/documents/20143/287582/Tutte+le+faq+%28aggiornate+al+20+novembre%29.pdf/2b8dfc12-3087-259c-63f5-bd59b2a0b5d7';

export interface RetiredSource { since: string; reason: Text; sdi_error?: string; source_url: string }
export interface AdditionSource { code: string; label: Text; xsd_documentation: string; xsd_version_added: string; source_url: string; sha256: string; available_from: string; restricted_to?: 'third_sector_entity'; note?: Text }
export interface ListSource {
  id: string;
  /** camelCase prefix of the generated identifiers, e.g. `tipoDocumento`. */
  name: string;
  /** PascalCase type name, e.g. `TipoDocumento`. */
  typeName: string;
  file: string;
  fatturapa_element: string;
  title: Text;
  /** XSD simple type whose enumeration is the list; absent for lists defined only by the specification. */
  xsdType?: string;
  specification?: { document: string; source_url: string }[];
  label_confidence: 'V' | 'S' | 'U';
  label_note?: Text;
  labels: Record<string, Text>;
  retired?: Record<string, RetiredSource>;
  additions?: AdditionSource[];
  notes?: Record<string, Text>;
  /** For specification-only lists: the pattern every code must match (the XSD type of the element). */
  codePattern?: { xsdType: string; pattern: RegExp };
}

const GENERIC_NATURA: RetiredSource = {
  since: '2021-01-01',
  reason: ['Codice generico non più accettato da SdI dal 1° gennaio 2021: usare il codice di dettaglio.', 'Generic code rejected by SdI since 1 January 2021: use a detailed code.'],
  sdi_error: '00445',
  source_url: ALLEGATO_A_1_10_URL,
};

export const LISTS: ListSource[] = [
  {
    id: 'tipo_documento', name: 'tipoDocumento', typeName: 'TipoDocumento', file: 'tipo-documento', xsdType: 'TipoDocumentoType',
    fatturapa_element: 'DatiGeneraliDocumento/TipoDocumento', title: ['Tipo documento', 'Document type'], label_confidence: 'V',
    labels: {
      TD01: ['Fattura', 'Invoice'],
      TD02: ['Acconto/anticipo su fattura', 'Advance payment on an invoice'],
      TD03: ['Acconto/anticipo su parcella', 'Advance payment on a professional fee note'],
      TD04: ['Nota di credito', 'Credit note'],
      TD05: ['Nota di debito', 'Debit note'],
      TD06: ['Parcella', 'Professional fee note (parcella)'],
      TD16: ['Integrazione fattura reverse charge interno', 'Domestic reverse-charge integration'],
      TD17: ['Integrazione/autofattura per acquisto servizi dall\'estero', 'Integration/self-invoice for services bought from abroad'],
      TD18: ['Integrazione per acquisto di beni intra-UE', 'Integration for intra-EU purchases of goods'],
      TD19: ['Integrazione/autofattura per acquisto di beni da soggetti non residenti', 'Integration/self-invoice for goods bought from non-resident suppliers'],
      TD20: ['Autofattura per regolarizzazione e integrazione delle fatture', 'Self-invoice to regularise or complete supplier invoices'],
      TD21: ['Autofattura per splafonamento', 'Self-invoice for exceeding the VAT-free purchase ceiling'],
      TD22: ['Estrazione beni da Deposito IVA', 'Extraction of goods from a VAT warehouse'],
      TD23: ['Estrazione beni da Deposito IVA con versamento dell\'IVA', 'Extraction of goods from a VAT warehouse with VAT payment'],
      TD24: ['Fattura differita (beni con documento di trasporto, servizi documentati)', 'Deferred invoice (goods with a transport document, documented services)'],
      TD25: ['Fattura differita (cessioni a terzi tramite il proprio cedente)', 'Deferred invoice (goods sold to a third party through one\'s own supplier)'],
      TD26: ['Cessione di beni ammortizzabili e passaggi interni', 'Sale of depreciable assets and internal transfers'],
      TD27: ['Fattura per autoconsumo o cessioni gratuite senza rivalsa', 'Invoice for self-supply or free supplies without VAT recharge'],
      TD28: ['Acquisti da San Marino con IVA (fattura cartacea)', 'Purchases from San Marino with VAT (paper invoice)'],
      TD29: ['Comunicazione per omessa o irregolare fatturazione', 'Notice of missing or irregular invoicing by the supplier'],
    },
  },
  {
    id: 'natura', name: 'natura', typeName: 'Natura', file: 'natura', xsdType: 'NaturaType',
    fatturapa_element: 'DettaglioLinee/Natura, DatiRiepilogo/Natura, DatiCassaPrevidenziale/Natura', title: ['Natura dell\'operazione', 'Nature of the transaction (non-taxed amounts)'], label_confidence: 'V',
    labels: {
      N1: ['Escluse', 'Excluded from the VAT base'],
      N2: ['Non soggette (codice generico)', 'Not subject to VAT (generic code)'],
      'N2.1': ['Non soggette – mancanza del requisito territoriale', 'Not subject to VAT – outside Italian territorial scope'],
      'N2.2': ['Non soggette – altri casi', 'Not subject to VAT – other cases'],
      N3: ['Non imponibili (codice generico)', 'Zero-rated (generic code)'],
      'N3.1': ['Non imponibili – esportazioni', 'Zero-rated – exports'],
      'N3.2': ['Non imponibili – cessioni intracomunitarie', 'Zero-rated – intra-EU supplies'],
      'N3.3': ['Non imponibili – cessioni verso San Marino', 'Zero-rated – supplies to San Marino'],
      'N3.4': ['Non imponibili – operazioni assimilate alle cessioni all\'esportazione', 'Zero-rated – transactions treated as exports'],
      'N3.5': ['Non imponibili – a seguito di dichiarazioni d\'intento', 'Zero-rated – under a declaration of intent'],
      'N3.6': ['Non imponibili – altre operazioni che non concorrono alla formazione del plafond', 'Zero-rated – other transactions outside the plafond'],
      N4: ['Esenti', 'Exempt'],
      N5: ['Regime del margine / IVA non esposta in fattura', 'Margin scheme / VAT not shown on the invoice'],
      N6: ['Inversione contabile (codice generico)', 'Reverse charge (generic code)'],
      'N6.1': ['Inversione contabile – cessione di rottami e altri materiali di recupero', 'Reverse charge – scrap and other recovered materials'],
      'N6.2': ['Inversione contabile – cessione di oro e argento', 'Reverse charge – gold and silver'],
      'N6.3': ['Inversione contabile – subappalto nel settore edile', 'Reverse charge – construction subcontracting'],
      'N6.4': ['Inversione contabile – cessione di fabbricati', 'Reverse charge – sale of buildings'],
      'N6.5': ['Inversione contabile – cessione di telefoni cellulari', 'Reverse charge – mobile phones'],
      'N6.6': ['Inversione contabile – cessione di prodotti elettronici', 'Reverse charge – electronic products'],
      'N6.7': ['Inversione contabile – prestazioni comparto edile e settori connessi', 'Reverse charge – construction and related services'],
      'N6.8': ['Inversione contabile – operazioni settore energetico', 'Reverse charge – energy sector'],
      'N6.9': ['Inversione contabile – altri casi', 'Reverse charge – other cases'],
      N7: ['IVA assolta in altro Stato UE', 'VAT paid in another EU Member State'],
    },
    retired: { N2: GENERIC_NATURA, N3: GENERIC_NATURA, N6: GENERIC_NATURA },
  },
  {
    id: 'regime_fiscale', name: 'regimeFiscale', typeName: 'RegimeFiscale', file: 'regime-fiscale', xsdType: 'RegimeFiscaleType',
    fatturapa_element: 'CedentePrestatore/DatiAnagrafici/RegimeFiscale', title: ['Regime fiscale', 'Tax regime'], label_confidence: 'V',
    labels: {
      RF01: ['Ordinario', 'Standard regime'],
      RF02: ['Contribuenti minimi', 'Minimum taxpayers scheme (minimi)'],
      RF04: ['Agricoltura e attività connesse e pesca', 'Agriculture, related activities and fishing'],
      RF05: ['Vendita sali e tabacchi', 'Sale of salt and tobacco'],
      RF06: ['Commercio dei fiammiferi', 'Sale of matches'],
      RF07: ['Editoria', 'Publishing'],
      RF08: ['Gestione di servizi di telefonia pubblica', 'Public telephony services'],
      RF09: ['Rivendita di documenti di trasporto pubblico e di sosta', 'Resale of public transport and parking tickets'],
      RF10: ['Intrattenimenti, giochi e altre attività', 'Entertainment, gaming and similar activities'],
      RF11: ['Agenzie di viaggi e turismo', 'Travel and tourism agencies'],
      RF12: ['Agriturismo', 'Farm holidays (agriturismo)'],
      RF13: ['Vendite a domicilio', 'Door-to-door sales'],
      RF14: ['Rivendita di beni usati, oggetti d\'arte, d\'antiquariato o da collezione', 'Resale of second-hand goods, art, antiques or collectors\' items'],
      RF15: ['Agenzie di vendite all\'asta di oggetti d\'arte, antiquariato o da collezione', 'Auction houses for art, antiques or collectors\' items'],
      RF16: ['IVA per cassa P.A.', 'Cash-accounting VAT for public administrations'],
      RF17: ['IVA per cassa', 'Cash-accounting VAT'],
      RF18: ['Altro', 'Other'],
      RF19: ['Regime forfettario', 'Flat-rate scheme (forfettario)'],
      RF20: ['Regime transfrontaliero di franchigia IVA', 'Cross-border VAT franchise scheme'],
    },
    additions: [{
      code: 'RF21',
      label: ['Regime forfetario degli enti del Terzo settore', 'Flat-rate scheme of third-sector entities'],
      xsd_documentation: 'Regime forfetario di cui all’art. 86 del Decreto Legislativo n. 117 del 3 luglio 2017',
      xsd_version_added: XSD_1_2_4.version, source_url: XSD_1_2_4.url, sha256: XSD_1_2_4.sha256,
      available_from: XSD_1_2_4.effective_from, restricted_to: 'third_sector_entity',
      note: ['Solo per enti del Terzo settore (ODV, APS) dall\'11 gennaio 2027. Non è il regime forfettario delle persone fisiche (RF19).', 'Only for third-sector entities (ODV, APS) from 11 January 2027. It is not the flat-rate scheme of individuals (RF19).'],
    }],
    notes: { RF19: ['Per le persone fisiche in regime forfettario resta valido il codice RF19.', 'Individuals in the Italian flat-rate scheme continue to use RF19.'] },
  },
  {
    id: 'tipo_cassa', name: 'tipoCassa', typeName: 'TipoCassa', file: 'tipo-cassa', xsdType: 'TipoCassaType',
    fatturapa_element: 'DatiCassaPrevidenziale/TipoCassa', title: ['Cassa previdenziale', 'Social security or pension fund'], label_confidence: 'V',
    labels: {
      TC01: ['Cassa nazionale previdenza e assistenza avvocati e procuratori legali', 'National pension fund for lawyers'],
      TC02: ['Cassa previdenza dottori commercialisti', 'Pension fund for chartered accountants'],
      TC03: ['Cassa previdenza e assistenza geometri', 'Pension fund for surveyors'],
      TC04: ['Cassa nazionale previdenza e assistenza ingegneri e architetti liberi professionisti', 'Pension fund for self-employed engineers and architects'],
      TC05: ['Cassa nazionale del notariato', 'Notaries\' pension fund'],
      TC06: ['Cassa nazionale previdenza e assistenza ragionieri e periti commerciali', 'Pension fund for accountants and commercial experts'],
      TC07: ['ENASARCO', 'ENASARCO (commercial agents and representatives)'],
      TC08: ['ENPACL', 'ENPACL (labour consultants)'],
      TC09: ['ENPAM', 'ENPAM (doctors and dentists)'],
      TC10: ['ENPAF', 'ENPAF (pharmacists)'],
      TC11: ['ENPAV', 'ENPAV (veterinarians)'],
      TC12: ['ENPAIA', 'ENPAIA (agricultural employees, agrotecnici and periti agrari)'],
      TC13: ['Fondo previdenza impiegati imprese di spedizione e agenzie marittime', 'Pension fund for employees of shipping firms and maritime agencies'],
      TC14: ['INPGI', 'INPGI (journalists)'],
      TC15: ['ONAOSI', 'ONAOSI (orphans of healthcare workers)'],
      TC16: ['CASAGIT', 'CASAGIT (journalists\' supplementary health fund)'],
      TC17: ['EPPI', 'EPPI (industrial technicians)'],
      TC18: ['EPAP', 'EPAP (agronomists and foresters, actuaries, chemists, geologists)'],
      TC19: ['ENPAB', 'ENPAB (biologists)'],
      TC20: ['ENPAPI', 'ENPAPI (nurses)'],
      TC21: ['ENPAP', 'ENPAP (psychologists)'],
      TC22: ['INPS', 'INPS (National Social Security Institute)'],
    },
    notes: {
      TC07: ['Il contributo ENASARCO va in AltriDatiGestionali (TipoDato CASSA-PREV), non in DatiCassaPrevidenziale (FAQ AdE n. 50).', 'The ENASARCO contribution goes in AltriDatiGestionali (TipoDato CASSA-PREV), not in DatiCassaPrevidenziale (AdE FAQ 50).'],
      TC22: ['Usata per la rivalsa INPS 4% della Gestione separata.', 'Used for the 4% INPS Gestione separata recharge.'],
    },
  },
  {
    id: 'tipo_ritenuta', name: 'tipoRitenuta', typeName: 'TipoRitenuta', file: 'tipo-ritenuta', xsdType: 'TipoRitenutaType',
    fatturapa_element: 'DatiRitenuta/TipoRitenuta', title: ['Tipo ritenuta', 'Withholding type'], label_confidence: 'V',
    labels: {
      RT01: ['Ritenuta d\'acconto persone fisiche', 'Withholding tax – natural persons'],
      RT02: ['Ritenuta d\'acconto persone giuridiche', 'Withholding tax – legal entities'],
      RT03: ['Contributo INPS', 'INPS contribution'],
      RT04: ['Contributo ENASARCO', 'ENASARCO contribution'],
      RT05: ['Contributo ENPAM', 'ENPAM contribution'],
      RT06: ['Altro contributo previdenziale', 'Other social security contribution'],
    },
  },
  {
    id: 'causale_pagamento', name: 'causalePagamento', typeName: 'CausalePagamento', file: 'causale-pagamento', xsdType: 'CausalePagamentoType',
    fatturapa_element: 'DatiRitenuta/CausalePagamento', title: ['Causale pagamento (Certificazione Unica)', 'Payment reason (Certificazione Unica code)'], label_confidence: 'U',
    label_note: ['Codici dalla XSD; descrizioni sintetiche dalle istruzioni del modello CU, da verificare sull\'edizione in vigore.', 'Codes from the XSD; short descriptions from the CU form instructions, to be checked against the current edition.'],
    labels: {
      A: ['Lavoro autonomo abituale (arte o professione)', 'Regular self-employment (arts or professions)'],
      B: ['Utilizzazione economica di opere dell\'ingegno o brevetti da parte dell\'autore', 'Exploitation of intellectual works or patents by the author'],
      C: ['Utili da associazione in partecipazione con apporto di solo lavoro', 'Profits from profit-sharing agreements with work-only contribution'],
      D: ['Utili dei soci promotori e fondatori di società di capitali', 'Profits of promoters and founders of companies'],
      E: ['Levata di protesti cambiari da parte dei segretari comunali', 'Protests of bills of exchange by municipal secretaries'],
      G: ['Indennità per cessazione di attività sportiva professionale', 'Severance for ending a professional sports career'],
      H: ['Indennità per cessazione di rapporti di agenzia', 'Severance for ending agency relationships'],
      I: ['Indennità per cessazione da funzioni notarili', 'Severance for ending notarial functions'],
      L: ['Utilizzazione economica di opere dell\'ingegno o brevetti da parte di aventi causa a titolo gratuito', 'Exploitation of intellectual works or patents by gratuitous successors'],
      M: ['Lavoro autonomo occasionale', 'Occasional self-employment'],
      N: ['Compensi per attività sportive dilettantistiche', 'Fees for amateur sports activities'],
      O: ['Lavoro autonomo occasionale senza obbligo di iscrizione alla Gestione separata', 'Occasional self-employment without Gestione separata registration'],
      P: ['Compensi a non residenti per l\'uso di attrezzature industriali, commerciali o scientifiche', 'Fees to non-residents for the use of industrial, commercial or scientific equipment'],
      Q: ['Provvigioni ad agente o rappresentante monomandatario', 'Commissions to single-mandate agents'],
      R: ['Provvigioni ad agente o rappresentante plurimandatario', 'Commissions to multi-mandate agents'],
      S: ['Provvigioni a commissionario', 'Commissions to commission agents'],
      T: ['Provvigioni a mediatore', 'Commissions to brokers'],
      U: ['Provvigioni da procacciamento di affari', 'Commissions for business introductions'],
      V: ['Provvigioni per vendita a domicilio', 'Commissions on door-to-door sales'],
      W: ['Corrispettivi per contratti d\'appalto soggetti a ritenuta', 'Payments under procurement contracts subject to withholding'],
      X: ['Canoni corrisposti nel 2004 a società di altri Stati UE', 'Royalties paid in 2004 to companies of other EU States'],
      Y: ['Canoni corrisposti nel 2005 a società di altri Stati UE', 'Royalties paid in 2005 to companies of other EU States'],
      Z: ['Titolo diverso dai precedenti (fino al 2020)', 'Other reason (until 2020)'],
      L1: ['Utilizzazione economica di opere dell\'ingegno o brevetti da parte di aventi causa a titolo oneroso', 'Exploitation of intellectual works or patents by purchasers of the rights'],
      M1: ['Obblighi di fare, non fare o permettere', 'Obligations to do, not to do or to allow'],
      M2: ['Lavoro autonomo occasionale con obbligo di iscrizione alla Gestione separata ENPAPI', 'Occasional self-employment with ENPAPI separate-fund registration'],
      O1: ['Obblighi di fare, non fare o permettere, senza obbligo di iscrizione alla Gestione separata', 'Obligations to do, not to do or to allow, without Gestione separata registration'],
      V1: ['Redditi da attività commerciali non esercitate abitualmente', 'Income from occasional commercial activities'],
      ZO: ['Titolo diverso dai precedenti', 'Other reason'],
    },
    retired: {
      Z: { since: '2021-01-01', reason: ['Valido solo per le fatture emesse fino al 31 dicembre 2020: usare ZO.', 'Valid only for invoices issued until 31 December 2020: use ZO.'], source_url: ALLEGATO_A_1_10_URL },
    },
  },
  {
    id: 'modalita_pagamento', name: 'modalitaPagamento', typeName: 'ModalitaPagamento', file: 'modalita-pagamento', xsdType: 'ModalitaPagamentoType',
    fatturapa_element: 'DettaglioPagamento/ModalitaPagamento', title: ['Modalità di pagamento', 'Payment method'], label_confidence: 'V',
    labels: {
      MP01: ['Contanti', 'Cash'],
      MP02: ['Assegno', 'Cheque'],
      MP03: ['Assegno circolare', 'Banker\'s draft'],
      MP04: ['Contanti presso Tesoreria', 'Cash at the Treasury'],
      MP05: ['Bonifico', 'Bank transfer'],
      MP06: ['Vaglia cambiario', 'Promissory note'],
      MP07: ['Bollettino bancario', 'Bank payment slip'],
      MP08: ['Carta di pagamento', 'Payment card'],
      MP09: ['RID', 'Direct debit (RID)'],
      MP10: ['RID utenze', 'Utility direct debit (RID utenze)'],
      MP11: ['RID veloce', 'Fast direct debit (RID veloce)'],
      MP12: ['RIBA', 'Bank receipt (RiBa)'],
      MP13: ['MAV', 'Payment notice (MAV)'],
      MP14: ['Quietanza erario', 'Treasury receipt'],
      MP15: ['Giroconto su conti di contabilità speciale', 'Transfer to special accounting accounts'],
      MP16: ['Domiciliazione bancaria', 'Bank direct debit (domiciliazione bancaria)'],
      MP17: ['Domiciliazione postale', 'Postal direct debit (domiciliazione postale)'],
      MP18: ['Bollettino di c/c postale', 'Postal current-account slip'],
      MP19: ['SEPA Direct Debit', 'SEPA Direct Debit'],
      MP20: ['SEPA Direct Debit CORE', 'SEPA Direct Debit CORE'],
      MP21: ['SEPA Direct Debit B2B', 'SEPA Direct Debit B2B'],
      MP22: ['Trattenuta su somme già riscosse', 'Deduction from amounts already collected'],
      MP23: ['PagoPA', 'PagoPA'],
    },
  },
  {
    id: 'condizioni_pagamento', name: 'condizioniPagamento', typeName: 'CondizioniPagamento', file: 'condizioni-pagamento', xsdType: 'CondizioniPagamentoType',
    fatturapa_element: 'DatiPagamento/CondizioniPagamento', title: ['Condizioni di pagamento', 'Payment terms'], label_confidence: 'V',
    labels: { TP01: ['Pagamento a rate', 'Payment in instalments'], TP02: ['Pagamento completo', 'Payment in full'], TP03: ['Anticipo', 'Advance payment'] },
  },
  {
    id: 'esigibilita_iva', name: 'esigibilitaIva', typeName: 'EsigibilitaIva', file: 'esigibilita-iva', xsdType: 'EsigibilitaIVAType',
    fatturapa_element: 'DatiRiepilogo/EsigibilitaIVA', title: ['Esigibilità IVA', 'VAT chargeability'], label_confidence: 'V',
    labels: { D: ['Esigibilità differita', 'Deferred chargeability'], I: ['Esigibilità immediata', 'Immediate chargeability'], S: ['Scissione dei pagamenti', 'Split payment'] },
    notes: { S: ['Non compatibile con Natura N6.x (errore 00420).', 'Not compatible with Natura N6.x (error 00420).'] },
  },
  {
    id: 'socio_unico', name: 'socioUnico', typeName: 'SocioUnico', file: 'socio-unico', xsdType: 'SocioUnicoType',
    fatturapa_element: 'IscrizioneREA/SocioUnico', title: ['Socio unico', 'Single shareholder'], label_confidence: 'V',
    labels: { SU: ['Socio unico', 'Single shareholder'], SM: ['Più soci', 'Multiple shareholders'] },
  },
  {
    id: 'stato_liquidazione', name: 'statoLiquidazione', typeName: 'StatoLiquidazione', file: 'stato-liquidazione', xsdType: 'StatoLiquidazioneType',
    fatturapa_element: 'IscrizioneREA/StatoLiquidazione', title: ['Stato di liquidazione', 'Liquidation status'], label_confidence: 'V',
    labels: { LS: ['In liquidazione', 'In liquidation'], LN: ['Non in liquidazione', 'Not in liquidation'] },
  },
  {
    id: 'altri_dati_gestionali', name: 'altriDatiGestionali', typeName: 'AltriDatiGestionaliTipoDato', file: 'altri-dati-gestionali',
    fatturapa_element: 'DettaglioLinee/AltriDatiGestionali/TipoDato', title: ['Altri dati gestionali: tipi con significato normativo', 'Other management data: types with a legal meaning'], label_confidence: 'V',
    label_note: ['TipoDato è un testo libero di 10 caratteri: questi valori hanno un significato definito dalle specifiche AdE; altri valori restano ammessi.', 'TipoDato is free text of up to 10 characters: these values have a meaning defined by the AdE specification; other values remain allowed.'],
    specification: [
      { document: 'Agenzia delle Entrate, Allegato A – Specifiche tecniche v1.10, AltriDatiGestionali', source_url: ALLEGATO_A_1_10_URL },
      { document: 'Agenzia delle Entrate, FAQ fatturazione elettronica n. 50 (CASSA-PREV)', source_url: ADE_FAQ_FE_URL },
    ],
    codePattern: { xsdType: 'String10Type', pattern: /^[\x20-\x7e]{1,10}$/ },
    labels: {
      TARGA: ['Targa del veicolo rifornito', 'Plate of the refuelled vehicle'],
      'N.DOC.COMM': ['Riferimento a scontrino o documento commerciale', 'Reference to a receipt or commercial document'],
      INVCONT: ['Operazioni verso soggetti passivi UE debitori dell\'imposta', 'Supplies to EU taxable persons liable for the VAT'],
      INTENTO: ['Dichiarazione d\'intento dell\'esportatore abituale', 'Declaration of intent of a habitual exporter'],
      F24: ['Imposta regolarizzata con F24 nella liquidazione periodica', 'VAT regularised via F24 in the periodic settlement'],
      NellAnno: ['Estrazione da deposito IVA nello stesso periodo d\'imposta', 'VAT warehouse extraction in the same tax period'],
      AnniPreced: ['Estrazione da deposito IVA in un periodo d\'imposta successivo', 'VAT warehouse extraction in a later tax period'],
      NB1: ['Bollo non dovuto: documenti assicurativi', 'Stamp duty not due: insurance documents'],
      NB2: ['Bollo non dovuto: soggetti del Terzo settore', 'Stamp duty not due: third-sector issuers'],
      NB3: ['Bollo non dovuto: documenti tra banca e correntista', 'Stamp duty not due: bank and account-holder documents'],
      'ALI-COMP': ['Produttori agricoli: prodotti con percentuale di compensazione', 'Farmers\' special scheme: products with a compensation percentage'],
      'NO-COMP': ['Produttori agricoli: prodotti senza compensazione', 'Farmers\' special scheme: products without compensation'],
      OCC34BIS: ['Produttori agricoli: operazioni occasionali', 'Farmers\' special scheme: occasional transactions'],
      ESENZSPORT: ['Compensi da lavoro sportivo dilettantistico esenti fino a 15.000 €', 'Amateur sports work fees exempt up to €15,000'],
      'CASSA-PREV': ['Contributo previdenziale fuori da DatiCassaPrevidenziale (es. ENASARCO)', 'Pension contribution outside DatiCassaPrevidenziale (e.g. ENASARCO)'],
    },
    notes: {
      INTENTO: ['RiferimentoTesto = protocollo e progressivo della dichiarazione; dichiarazione invalidata → errore 00477.', 'RiferimentoTesto = protocol and sequence number of the declaration; an invalidated declaration → error 00477.'],
      'ALI-COMP': ['Richiede RiferimentoNumero con la percentuale di compensazione.', 'Requires RiferimentoNumero with the compensation percentage.'],
      ESENZSPORT: ['Introdotto dalle specifiche 1.9.1 (dal 15 maggio 2026).', 'Introduced by specification 1.9.1 (from 15 May 2026).'],
      'CASSA-PREV': ['RiferimentoTesto = "ENASARCO TC07", RiferimentoNumero = importo del contributo.', 'RiferimentoTesto = "ENASARCO TC07", RiferimentoNumero = contribution amount.'],
    },
  },
];

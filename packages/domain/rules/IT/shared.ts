/**
 * Sources and data shared by the Italian rule packs. Every URL is a citation only: the domain
 * package never fetches anything.
 */
import type { BilingualText } from '../../src/codes/code-list.js';
import { deepFreeze } from '../../src/deep-freeze.js';
import type { CoefficientGroup, SdiRuleSet } from '../../src/rule-pack.js';

export const SOURCES = deepFreeze({
  L_190_2014: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2014-12-23;190',
  TUIR_2026: 'https://www.normattiva.it/eli/id/2026/07/03/26G00131/ORIGINAL',
  DLGS_127_2015_ART_1: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2015-08-05;127~art1',
  TU_IVA_2026: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2026-01-19;10',
  REDDITI_PF_2026_LM: 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/pf3_istruzioni_2026_agg-13-05-2026',
  CIRC_32E_2023: 'https://www.agenziaentrate.gov.it/portale/documents/20143/5718712/Circolare_n_32_Regime+forfetario_05_12_2023.pdf/23d1370d-6bba-0eb7-70b8-d1d24d5a1c0f',
  RIS_93E_2019: 'https://agenziaentrate.gov.it/portale/documents/20143/2152057/082_Com.+st.+Risoluzione+rate+acconti+12.11.19/4d231aca-dab4-4315-0941-c465302cd66e',
  DEFERRAL_2026: 'https://www.informazionefiscale.it/forfettari-scadenza-flat-tax-saldo-acconto-2026-imposta-sostitutiva',
  INPS_GS_2026: 'https://www.inps.it/it/it/inps-comunica/notizie/dettaglio-news-page.news.2026.02.gestione-separata-le-aliquote-contributive-per-il-2026.html',
  INPS_AC_2026: 'https://www.inps.it/it/it/inps-comunica/notizie/dettaglio-news-page.news.2026.02.gestioni-artigiani-e-commercianti-i-contributi-per-il-2026.html',
  L_662_1996_ART_1: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1996-12-23;662~art1',
  DLGS_81_2025_ART_6: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2025-06-12;81~art6',
  GUIDA_FE: 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/guida_fattura_elettronica_dicembre_2025',
  GUIDA_COMP: 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/guida_compilazione-fe-esterometro-v1-10_aprile_2025',
  GUIDA_BOLLO: 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/l-imposta_di_bollo_sulle_fatture_elettronichegiugno2026',
  DPR_642_1972: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;642',
  DPR_633_1972_ART_15: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art15',
  DPR_633_1972_ART_16: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art16',
  DPR_633_1972_ART_7_TER: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art7ter',
  DPR_633_1972_ART_17: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art17',
  DPR_633_1972_ART_21: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1972-10-26;633~art21',
  SDI_1_8_4: 'https://www.fatturapa.gov.it/export/documenti/Specifiche-tecniche-relative-al-Sistema-di-Interscambio-versione-1.8.4.pdf',
  SDI_1_8_5: 'https://www.fatturapa.gov.it/export/documenti/Specifiche-tecniche-relative-al-Sistema-di-Interscambio-versione-1.8.5.pdf',
  ARUBA_SLA: 'https://fatturazioneelettronica.aruba.it/apidoc/v2/docs_EN.html',
  DL_70_2011_ART_7: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legge:2011-05-13;70~art7',
  DL_223_2006_ART_37: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legge:2006-07-04;223~art37',
  DDL_BILANCIO_2027: 'https://www.fiscoetasse.com/new-rassegna-stampa/4729-regime-forfettario-2027-tutte-le-novita.html',
});

/** The date the packs were last reviewed against the research reports. */
export const LAST_REVIEWED = '2026-11-30' as const;

const t = (it: string, en: string): BilingualText => Object.freeze({ it, en });
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => String(from + index).padStart(2, '0'));

/**
 * The coefficient groups of Allegato 4 L. 190/2014 (as replaced by Allegato 2 L. 145/2018), keyed on
 * ATECO 2007 [V: R:forfettario §4.2]. They stay on ATECO 2007 in 2027 too (TUIR art. 235 c. 6).
 */
export const COEFFICIENT_GROUPS: readonly CoefficientGroup[] = deepFreeze([
  { id: 'food_industry', label: t('Industrie alimentari e delle bevande', 'Food and beverage industries'), coefficient: '40.00', ateco_2007_prefixes: ['10', '11'] },
  { id: 'trade', label: t('Commercio all\'ingrosso e al dettaglio', 'Wholesale and retail trade'), coefficient: '40.00', ateco_2007_prefixes: ['45', '46.2', '46.3', '46.4', '46.5', '46.6', '46.7', '46.8', '46.9', '47.1', '47.2', '47.3', '47.4', '47.5', '47.6', '47.7', '47.9'] },
  { id: 'street_trade_food', label: t('Commercio ambulante di prodotti alimentari e bevande', 'Street trade in food and beverages'), coefficient: '40.00', ateco_2007_prefixes: ['47.81'] },
  { id: 'street_trade_other', label: t('Commercio ambulante di altri prodotti', 'Street trade in other goods'), coefficient: '54.00', ateco_2007_prefixes: ['47.82', '47.89'] },
  { id: 'construction_real_estate', label: t('Costruzioni e attività immobiliari', 'Construction and real estate'), coefficient: '86.00', ateco_2007_prefixes: ['41', '42', '43', '68'] },
  { id: 'trade_intermediaries', label: t('Intermediari del commercio', 'Trade intermediaries'), coefficient: '62.00', ateco_2007_prefixes: ['46.1'] },
  { id: 'accommodation_food_services', label: t('Attività dei servizi di alloggio e di ristorazione', 'Accommodation and food services'), coefficient: '40.00', ateco_2007_prefixes: ['55', '56'] },
  { id: 'professional', label: t('Attività professionali, scientifiche, tecniche, sanitarie, di istruzione, servizi finanziari e assicurativi', 'Professional, scientific, technical, health, education, financial and insurance activities'), coefficient: '78.00', ateco_2007_prefixes: ['64', '65', '66', ...range(69, 75), '85', '86', '87', '88'] },
  { id: 'other', label: t('Altre attività economiche', 'All other activities'), coefficient: '67.00', ateco_2007_prefixes: [...range(1, 3), ...range(5, 9), ...range(12, 33), '35', ...range(36, 39), ...range(49, 53), ...range(58, 63), ...range(77, 82), '84', ...range(90, 99)] },
]);

/** SdI rule sets and XSD by reception date [V: R:fatturapa-sdi-rules §1]. */
export const SDI_RULE_SETS: readonly SdiRuleSet[] = deepFreeze([
  { id: 'sdi-1.8.4', xsd_version: '1.2.3', from: '2026-05-15', to: '2027-01-10', source_url: SOURCES.SDI_1_8_4 },
  { id: 'sdi-1.8.5', xsd_version: '1.2.4', from: '2027-01-11', source_url: SOURCES.SDI_1_8_5 },
] as const);

/** The AdE wording printed on forfettario invoices dated up to 2026-12-31 [V: GUIDA-FE p. 12-13]. */
export const WORDING_2026 = Object.freeze({
  regime: 'Operazione effettuata in regime forfettario ai sensi dell\'articolo 1, commi da 54 a 89, della Legge n. 190/2014 e successive modificazioni',
  no_withholding_c67: 'Operazione non soggetta a ritenuta alla fonte a titolo di acconto ai sensi dell\'articolo 1, comma 67, Legge n. 190 del 2014 e successive modificazioni',
  /** A recommended DatiRiepilogo/RiferimentoNormativo (≤ 100 characters), not AdE text [S: R:forfettario §7.1]. */
  riferimento_normativo: 'Art. 1 c.54-89 L.190/2014 - regime forfettario',
});

/**
 * Option (b) of U-01: a dual citation of the new TUIR (D.Lgs. 117/2026) and the old references. This
 * is our own drafting, not AdE text, so it is never the default. Spelling stays "forfettario".
 */
export const WORDING_2027_DUAL_CITATION = Object.freeze({
  regime: 'Operazione effettuata in regime forfettario ai sensi degli articoli da 232 a 243 del TUIR (D.Lgs. 117/2026), già articolo 1, commi da 54 a 89, della Legge n. 190/2014',
  no_withholding_c67: 'Operazione non soggetta a ritenuta alla fonte a titolo di acconto ai sensi dell\'articolo 235, comma 4, del TUIR (D.Lgs. 117/2026), già articolo 1, comma 67, Legge n. 190/2014',
  riferimento_normativo: 'Artt. 232-243 TUIR (D.Lgs. 117/2026), già art. 1 c.54-89 L.190/2014 - regime forfettario',
});

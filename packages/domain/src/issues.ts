/**
 * Bilingual messages for the issue codes of parties, fiscal profiles and the sanitiser (plan §3.5:
 * every rule has a stable ID and IT/EN messages). Zod issues carry the code as `message`; the
 * problem+json mapper and the web app look the text up here.
 */
import type { BilingualText, Locale } from './codes/code-list.js';

export interface DomainIssueDefinition {
  readonly message: BilingualText;
  /** The rule's legal or technical source, for fiscal rules. */
  readonly source_url?: string;
  /** The SdI error the rule prevents, where there is one. */
  readonly sdi_code?: string;
}

const XSD = 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.4/Schema_VFPR12_v1.2.3.xsd';
const ALLEGATO_A = 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_';
const DPR_600_ART_25 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1973-09-29;600~art25';
const L_190_2014 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2014-12-23;190';

const issue = (it: string, en: string, extra: Omit<DomainIssueDefinition, 'message'> = {}): DomainIssueDefinition => Object.freeze({ message: Object.freeze({ it, en }), ...extra });

export const DOMAIN_ISSUES = Object.freeze({
  // Text and identifiers (parties, profiles, the sanitiser)
  invalid_text: issue('Il valore deve essere un testo.', 'The value must be text.'),
  text_empty: issue('Il campo è vuoto, oppure contiene solo caratteri che la fattura elettronica non accetta.', 'The field is empty, or holds only characters that e-invoices do not accept.', { source_url: XSD, sdi_code: '00200' }),
  text_too_long: issue('Il testo è troppo lungo per la fattura elettronica. Accorcialo: non lo tagliamo senza la tua conferma.', 'The text is too long for the e-invoice. Shorten it: we never cut it without your confirmation.', { source_url: XSD, sdi_code: '00200' }),
  text_too_short: issue('Il testo è troppo corto per questo campo della fattura elettronica.', 'The text is too short for this e-invoice field.', { source_url: XSD, sdi_code: '00200' }),
  identifier_invalid_characters: issue('Il codice contiene caratteri non ammessi (solo lettere e cifre senza accenti).', 'The code contains characters that are not allowed (only unaccented letters and digits).', { source_url: XSD, sdi_code: '00200' }),
  identifier_too_long: issue('Il codice è troppo lungo. I codici non vengono mai accorciati: controlla il valore.', 'The code is too long. Codes are never shortened: check the value.', { source_url: XSD, sdi_code: '00200' }),
  invalid_vat_number: issue('Partita IVA non valida: servono 11 cifre senza il prefisso IT, con la cifra di controllo corretta.', 'Invalid VAT number: use 11 digits without the IT prefix, with a correct check digit.', { sdi_code: '00305' }),
  invalid_tax_code: issue('Codice fiscale non valido: 16 caratteri per una persona fisica, 11 cifre per società ed enti.', 'Invalid codice fiscale: 16 characters for an individual, 11 digits for companies and entities.', { sdi_code: '00306' }),
  invalid_recipient_code: issue('Codice destinatario non valido: servono 7 caratteri. Se il cliente non ne ha uno, lascia vuoto o indica la PEC.', 'Invalid recipient code: it has 7 characters. If the customer has none, leave it empty or give a PEC.', { source_url: ALLEGATO_A, sdi_code: '00311' }),
  invalid_pec: issue('Indirizzo PEC non valido. Le caselle del Sistema di Interscambio (sdiXX@pec.fatturapa.it) non sono ammesse.', 'Invalid PEC address. The SdI mailboxes (sdiXX@pec.fatturapa.it) are not allowed.', { source_url: ALLEGATO_A, sdi_code: '00330' }),
  invalid_email: issue('Indirizzo email non valido.', 'Invalid email address.'),
  invalid_country: issue('Codice paese non valido: servono due lettere (ISO 3166), diverse da IT per un soggetto estero.', 'Invalid country code: use two letters (ISO 3166), other than IT for a foreign party.', { sdi_code: '00313' }),
  invalid_tax_id: issue('Identificativo fiscale estero non valido: al massimo 28 caratteri, senza spazi.', 'Invalid foreign tax ID: at most 28 characters, without spaces.'),
  invalid_postal_code: issue('CAP non valido: per l\'Italia servono 5 cifre.', 'Invalid postal code: Italian postal codes have 5 digits.'),
  invalid_province: issue('Sigla della provincia non valida: servono due lettere.', 'Invalid province code: use two letters.'),
  invalid_office_code: issue('Codice univoco ufficio non valido: servono 6 caratteri.', 'Invalid office code: it has 6 characters.', { sdi_code: '00427' }),
  invalid_cig: issue('CIG non valido.', 'Invalid CIG.'),
  invalid_cup: issue('CUP non valido.', 'Invalid CUP.'),
  invalid_delivery: issue('Indica un solo canale di recapito: codice destinatario, PEC oppure nessuno.', 'Give one delivery channel: recipient code, PEC, or none.'),
  invalid_iban: issue('IBAN non valido.', 'Invalid IBAN.'),
  invalid_bic: issue('BIC non valido.', 'Invalid BIC.'),
  invalid_phone: issue('Telefono non valido: da 5 a 12 caratteri, senza spazi.', 'Invalid phone number: 5 to 12 characters, without spaces.', { source_url: XSD }),
  invalid_rea_number: issue('Numero REA non valido: al massimo 20 caratteri.', 'Invalid REA number: at most 20 characters.', { source_url: XSD }),
  invalid_ateco_code: issue('Codice ATECO non valido: usa il formato 00.00.00.', 'Invalid ATECO code: use the format 00.00.00.'),
  invalid_amount_negative: issue('L\'importo non può essere negativo.', 'The amount cannot be negative.'),
  invalid_rate_zero: issue('L\'aliquota deve essere maggiore di zero.', 'The rate must be greater than zero.'),

  // Fiscal-profile rules (segment invariants, UX-03, FISC-03)
  'regime.rf02.not_supported': issue('Il regime dei contribuenti minimi (RF02) non è ancora supportato. Puoi iscriverti alla lista d\'attesa.', 'The minimum taxpayers scheme (RF02) is not supported yet. You can join the waiting list.'),
  'regime.not_supported': issue('Questo regime fiscale non è ancora supportato: OpenFatture gestisce il regime forfettario (RF19) e il regime ordinario (RF01).', 'This tax regime is not supported yet: OpenFatture handles the flat-rate scheme (RF19) and the standard regime (RF01).'),
  'profile.segment.regime_mismatch': issue('Il regime fiscale non corrisponde al profilo scelto: il forfettario usa RF19, ordinario e società usano RF01.', 'The tax regime does not match the chosen profile: forfettario uses RF19, ordinario and società use RF01.', { source_url: L_190_2014 }),
  'profile.segment.requires_individual': issue('Il regime forfettario e la ditta individuale o il professionista sono per le persone fisiche: scegli la forma giuridica Persona fisica.', 'The forfettario and sole trader or professional profiles are for individuals: choose the legal form Individual.'),
  'profile.segment.requires_legal_entity': issue('Per una persona fisica scegli Partita IVA forfettaria oppure Ditta individuale o professionista.', 'For an individual, choose the flat-rate or the sole trader or professional profile.'),
  'profile.identity.person_name_required': issue('Una persona fisica fattura con nome e cognome, non con una denominazione.', 'An individual invoices with first and last name, not with a company name.'),
  'profile.identity.denomination_required': issue('Una società o un ente fattura con la denominazione, non con nome e cognome.', 'A company or entity invoices with its company name, not with a first and last name.'),
  'profile.identity.tax_code_kind': issue('Il codice fiscale non corrisponde alla forma giuridica: 16 caratteri per una persona fisica, 11 cifre per società ed enti.', 'The codice fiscale does not match the legal form: 16 characters for an individual, 11 digits for companies and entities.'),
  'profile.activity_kind.studio_associato_is_professional': issue('Uno studio associato svolge attività professionale: scegli Professionista.', 'A studio associato carries on professional work: choose Professional.'),
  'profile.activity_kind.professional_not_allowed': issue('Questa forma giuridica produce reddito d\'impresa: scegli Impresa. Per uno studio di professionisti scegli Studio associato.', 'This legal form earns business income: choose Business. For a partnership of professionals, choose Studio associato.'),
  'profile.rea.required': issue('Per le società iscritte al Registro delle Imprese servono i dati REA: ufficio, numero e stato di liquidazione.', 'Companies registered in the Registro delle Imprese need their REA details: office, number and liquidation status.', { source_url: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1942-03-16;262~art2250' }),
  'profile.contacts.pec_required': issue('Per le società iscritte al Registro delle Imprese serve l\'indirizzo PEC.', 'Companies registered in the Registro delle Imprese need a PEC address.', { source_url: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legge:2008-11-29;185~art16' }),
  'profile.social_security.required': issue('Indica la gestione previdenziale. Puoi rispondere Non lo so e completarla dopo.', 'Choose the social security scheme. You can answer I don\'t know and complete it later.'),
  'profile.social_security.cassa_required': issue('Scegli la cassa professionale.', 'Choose the professional pension fund (cassa).'),
  'profile.social_security.cassa_not_applicable': issue('La cassa si indica solo con la gestione Cassa professionale.', 'A cassa is set only with the professional pension fund scheme.'),
  'profile.social_security.cassa_invalid': issue('TC22 (INPS) corrisponde alla Gestione separata, e il contributo ENASARCO (TC07) non va nel blocco cassa ma in AltriDatiGestionali.', 'TC22 (INPS) means Gestione separata, and the ENASARCO contribution (TC07) goes in AltriDatiGestionali, not in a cassa block.', { source_url: 'https://www.agenziaentrate.gov.it/portale/documents/20143/287582/FAQ%20pubblicate%20il%2019%20luglio%202019_2.pdf/ba418b4a-9056-491a-b73f-9b47750b93a9' }),
  'profile.forfettario.required': issue('Il regime forfettario richiede le sue impostazioni: rivalsa, bollo e diciture.', 'The flat-rate profile needs its settings: recharge, stamp duty and wording.'),
  'profile.forfettario.not_applicable': issue('Le impostazioni del forfettario valgono solo per il regime forfettario.', 'Flat-rate settings apply only to the flat-rate profile.'),
  'profile.forfettario.inps_recharge_requires_gestione_separata': issue('La rivalsa INPS del 4% è possibile solo con la Gestione separata.', 'The 4% INPS recharge is possible only with Gestione separata.', { source_url: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1996-12-23;662~art1' }),
  'profile.forfettario.cassa_mismatch': issue('Il contributo integrativo richiede la gestione Cassa professionale, con la stessa cassa.', 'The cassa contribution needs the professional pension fund scheme, with the same cassa.'),
  'profile.ordinario.required': issue('Il regime ordinario richiede le impostazioni IVA: aliquota ed esigibilità predefinite.', 'The standard regime needs its VAT settings: the default rate and VAT chargeability.'),
  'profile.ordinario.not_applicable': issue('Le impostazioni IVA del regime ordinario non valgono per il regime forfettario.', 'Standard-regime VAT settings do not apply to the flat-rate profile.'),
  'profile.withholding.requires_professional': issue('La ritenuta d\'acconto riguarda solo i professionisti (lavoro autonomo), non le imprese.', 'Withholding tax applies only to professionals (self-employed work), not to businesses.', { source_url: DPR_600_ART_25 }),
  'profile.cassa.requires_professional': issue('Il blocco cassa previdenziale riguarda solo i professionisti.', 'A pension fund block applies only to professionals.'),
  'profile.cassa.scheme_mismatch': issue('Il tipo di cassa non corrisponde alla gestione previdenziale: TC22 per la Gestione separata, la tua cassa per la Cassa professionale.', 'The cassa type does not match the social security scheme: TC22 for Gestione separata, your own cassa for the professional pension fund.'),
  'profile.bank_accounts.single_default': issue('Indica esattamente un conto come predefinito.', 'Mark exactly one bank account as the default.'),
} satisfies Record<string, DomainIssueDefinition>);

export type DomainIssueCode = keyof typeof DOMAIN_ISSUES;

export function isDomainIssueCode(code: string): code is DomainIssueCode {
  return Object.hasOwn(DOMAIN_ISSUES, code);
}

/** The message for `code` in `locale`, or `undefined` for a code outside this catalogue. */
export function domainIssueMessage(code: string, locale: Locale): string | undefined {
  return isDomainIssueCode(code) ? DOMAIN_ISSUES[code].message[locale] : undefined;
}

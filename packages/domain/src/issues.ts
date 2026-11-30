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
}

const XSD = 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.4/Schema_VFPR12_v1.2.3.xsd';
const ALLEGATO_A = 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_';
const DPR_600_ART_25 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1973-09-29;600~art25';
const L_190_2014 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:2014-12-23;190';
const L_662_1996_ART_1 = 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:legge:1996-12-23;662~art1';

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

/**
 * The FatturaPA renderer (plan §3.7): a derived `Invoice` (`@openfatture/domain` `derive()`), the
 * issuer's fiscal profile and the allocated number become an `FPR12` document, through the element
 * model and the safe writer of `xml.ts`. Root `p:FatturaElettronica`, namespace `…/fatture/v1.2`,
 * `versione="FPR12"`, `SistemaEmittente="OPENFATT"` (FPA12 is model-only in v1).
 *
 * - **Never emitted invalid.** Every text goes through the domain sanitiser for its element (Latin-1 or
 *   BasicLatin, `’`→`'`, `€`→`EUR`, `–`→`-`); what the sanitiser cannot fix (too long, empty, letters
 *   with no Latin form) and every identifier or amount that does not fit its XSD type is an **error with
 *   a pointer** (into the invoice or the issuer profile) and the FatturaPA path, and nothing is rendered.
 *   The sanitiser's changes are returned for the preview. Text is never truncated here. Errors never echo
 *   the rejected value: the pointer says where it is.
 * - **Pointers** (plan §3.5): a successful render also returns `pointers`, the JSON pointer of every element
 *   it wrote, by FatturaPA path, so `validateInvoiceXml(xml, { pointers })` can point L0/L1/L2 issues back
 *   at the invoice or profile field.
 * - **DatiTrasmissione** comes from the transmission profile (`transmission-profile.ts`; default: the
 *   adapter-neutral profile of the canonical artifact). ContattiTrasmittente is never written.
 * - **Test mode** (SEC-02, `test-mode.ts`): unless the mode is exactly `live`, the first Causale is the
 *   marker `TEST_MODE_CAUSALE`; a mode other than `test` or `live` is refused. The marker labels the file
 *   and stops every live path inside OpenFatture; SdI itself does not check it.
 * - The document-level `altri_dati_gestionali` go on line 1, the line AltriDatiGestionali being the only
 *   place the schema has for them, except the line-specific types: `INTENTO` goes on every N3.5 line and
 *   `INVCONT` on every N2.1 line, where SdI reads them (Elenco controlli 2.1, 00477); without such a line
 *   they are refused. `fatturapa_overrides` blocks are refused until they are typed.
 * - A `paper_health` document (outside SdI) and a public-administration customer (FPA12, v1.1) are refused.
 */
import {
  checkOperationRegime, deliveryReferenceProblem, DOMAIN_ISSUES, FATTURAPA_TEXT_FIELDS, isInvoiceRegimeAllowed, sanitizeText, summaryReferenceKey, type RegimeProfile,
  type BilingualText, type DomainIssueCode, type Invoice, type InvoiceCriticalProfile, type Party, type SanitizeChange, type TextFieldSpec,
} from '@openfatture/domain';
import { TEST_MODE_CAUSALE } from './test-mode.js';
import { TransmissionProfileError, transmitterElements, transmitterFor, type TransmissionFailure, type TransmissionProfile } from './transmission-profile.js';
import { el, opt, serializeXml, type XmlElement } from './xml.js';

export const FATTURAPA_NAMESPACE = 'http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2';
export const SISTEMA_EMITTENTE = 'OPENFATT';

export type RenderIssueCode =
  | 'render.sdi_blocked' | 'render.public_administration' | 'render.overrides_pending' | 'render.number_invalid' | 'render.mode_invalid'
  | 'render.delivery_notes' | 'render.regime_mismatch' | 'render.transmission_invalid' | 'render.value_out_of_range' | 'render.payment_omitted' | 'render.altri_dati_line_specific';

const XSD_URL = 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Schema_VFPR12_v1.2.4.xsd';
const ELENCO_CONTROLLI_URL = 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Elenco-Controlli-versione-2.1.pdf';

interface RenderIssueText { readonly message: BilingualText; readonly sdi_code?: string; readonly source_url?: string }
export interface RenderIssueDefinition extends RenderIssueText {
  /** A more precise message (and SdI code) for some values of `params.reason`. */
  readonly reasons?: Readonly<Record<string, RenderIssueText>>;
}
const text = (it: string, en: string, extra: { sdi_code?: string; source_url?: string } = {}): RenderIssueText => Object.freeze({ message: Object.freeze({ it, en }), ...extra });
const msg = (it: string, en: string, extra: { sdi_code?: string; source_url?: string; reasons?: Record<string, RenderIssueText> } = {}): RenderIssueDefinition => Object.freeze({ message: Object.freeze({ it, en }), ...extra });

/** IT/EN messages of the renderer's own issues; the sanitiser's and the identifier issues use `DOMAIN_ISSUES`. */
export const RENDER_ISSUES: Readonly<Record<RenderIssueCode, RenderIssueDefinition>> = Object.freeze({
  'render.delivery_notes': { message: DOMAIN_ISSUES.invalid_delivery_notes.message },
  'render.sdi_blocked': msg('Questo documento non passa dallo SdI (prestazione sanitaria a un privato): si emette solo in PDF.', 'This document does not go through SdI (a health service to a private person): it is issued as a PDF only.'),
  'render.public_administration': msg('Le fatture verso la pubblica amministrazione (FPA12) non sono ancora disponibili.', 'Invoices to public administrations (FPA12) are not available yet.'),
  'render.overrides_pending': msg('I blocchi FatturaPA personalizzati (fatturapa_overrides) non sono ancora supportati: toglili.', 'Custom FatturaPA blocks (fatturapa_overrides) are not supported yet: remove them.'),
  'render.number_invalid': msg('Numero non valido: da 1 a 20 caratteri senza accenti né spazi all\'inizio o alla fine, con almeno una cifra.', 'Invalid number: 1 to 20 characters without accents or spaces at the start or end, with at least one digit.', {
    sdi_code: '00200', source_url: XSD_URL,
    reasons: {
      format: text('Numero non valido: da 1 a 20 caratteri senza accenti né spazi all\'inizio o alla fine.', 'Invalid number: 1 to 20 characters without accents or spaces at the start or end.', { sdi_code: '00200', source_url: XSD_URL }),
      no_digit: text('Il numero della fattura deve contenere almeno una cifra.', 'The invoice number must contain at least one digit.', { sdi_code: '00425', source_url: ELENCO_CONTROLLI_URL }),
    },
  }),
  'render.mode_invalid': msg('Modalità non valida: deve essere "test" oppure "live".', 'Invalid mode: it must be "test" or "live".'),
  'render.regime_mismatch': msg('Il regime fiscale non è abilitato o non è coerente con la fattura. Ricalcola la fattura.', 'The tax regime is disabled or inconsistent with the invoice. Derive the invoice again.'),
  'render.transmission_invalid': msg('Dati di trasmissione non validi.', 'Invalid transmission data.', {
    reasons: {
      issuer_tax_code: text('Codice fiscale dell\'emittente non valido (è anche il codice del trasmittente): scrivilo senza spazi, in maiuscolo, con il carattere di controllo corretto.', 'The issuer\'s codice fiscale is invalid (it is also the transmitter\'s code): write it without spaces, in capitals, with the correct check character.', { sdi_code: '00302', source_url: ELENCO_CONTROLLI_URL }),
      transmitter_tax_code: text('Codice fiscale del trasmittente non valido: scrivilo senza spazi, in maiuscolo, con il carattere di controllo corretto.', 'Invalid transmitter codice fiscale: write it without spaces, in capitals, with the correct check character.', { sdi_code: '00300', source_url: ELENCO_CONTROLLI_URL }),
      progressivo_invio: text('Il progressivo di invio deve avere da 1 a 10 caratteri senza spazi.', 'ProgressivoInvio must be 1 to 10 characters without spaces.', { sdi_code: '00200', source_url: XSD_URL }),
      test_mode: text('Un documento di prova non può avere i dati di trasmissione di un canale reale (Aruba o invio diretto): usa il profilo neutro.', 'A test document cannot carry the transmission data of a live channel (Aruba or direct sending): use the neutral profile.'),
    },
  }),
  'render.value_out_of_range': msg('Un importo, una quantità o un\'aliquota non rientra nel formato della fattura elettronica.', 'An amount, quantity or rate does not fit the e-invoice format.', { sdi_code: '00200', source_url: XSD_URL }),
  'render.payment_omitted': msg('Senza modalità di pagamento i dati di pagamento non vengono inseriti nella fattura.', 'Without a payment method, the payment data is left out of the invoice.'),
  'render.altri_dati_line_specific': msg(
    'Questo tipo dato riguarda righe precise: INTENTO va sulle righe con natura N3.5, INVCONT su quelle con natura N2.1, e la fattura non ne ha. Correggi la natura delle righe oppure togli il dato.',
    'This data type belongs to specific lines: INTENTO goes on the lines with nature N3.5, INVCONT on those with nature N2.1, and the invoice has none. Fix the lines\' nature, or remove the data.',
    { source_url: ELENCO_CONTROLLI_URL },
  ),
});

export type RenderTarget = 'invoice' | 'issuer' | 'render';

/** Where an element's value came from: the derived invoice, the issuer's fiscal profile, or the render input. */
export interface RenderPointer {
  readonly target: RenderTarget;
  readonly pointer: string;
}

export interface RenderIssue {
  readonly code: RenderIssueCode | DomainIssueCode;
  readonly severity: 'error' | 'warning';
  /** What `pointer` points into: the derived invoice, the issuer's fiscal profile, or the render input. */
  readonly target: RenderTarget;
  readonly pointer: string;
  readonly fatturapa_path?: string;
  readonly message: BilingualText;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly sdi_code?: string;
  readonly source_url?: string;
}

export interface RenderChange extends SanitizeChange {
  readonly target: RenderTarget;
  readonly fatturapa_path: string;
}

/** The issuer data the renderer reads: the fiscal profile of the mode. */
export type RenderIssuer = Pick<InvoiceCriticalProfile, 'identity' | 'seat' | 'rea'> & RegimeProfile;

export interface RenderInput {
  readonly invoice: Invoice;
  readonly issuer: RenderIssuer;
  /** Numero, allocated at finalize. */
  readonly number: string;
  /** `live` renders a real document; anything else is treated as test (the marker is added) and refused unless it is `test`. */
  readonly mode: 'test' | 'live';
  /** DatiTrasmissione; default `{ kind: 'neutral' }` (the canonical artifact). */
  readonly transmission?: TransmissionProfile;
}

/** The JSON pointer of each element the renderer wrote, by FatturaPA path (`/FatturaElettronica/…/DettaglioLinee[2]/PrezzoTotale`). */
export type RenderPointers = Readonly<Record<string, RenderPointer>>;

export type RenderResult =
  | { readonly ok: true; readonly xml: string; readonly tree: XmlElement; readonly pointers: RenderPointers; readonly warnings: readonly RenderIssue[]; readonly changes: readonly RenderChange[] }
  | { readonly ok: false; readonly errors: readonly RenderIssue[]; readonly warnings: readonly RenderIssue[]; readonly changes: readonly RenderChange[] };

const PATTERNS = {
  amount2: /^-?\d{1,11}\.\d{2}$/,
  amount8: /^-?\d{1,11}\.\d{2,8}$/,
  quantity: /^\d{1,12}\.\d{2,8}$/,
  rate: /^\d{1,3}\.\d{2}$/,
} as const;
const NUMERO = /^[\x21-\x7E](?:[\x20-\x7E]{0,18}[\x21-\x7E])?$/;
interface CodeSpec { readonly pattern: RegExp; readonly issue: DomainIssueCode }
/** The XSD patterns of the code elements, each with the domain issue that explains it to the user. */
const CODES = {
  codice_fiscale: { pattern: /^[A-Z0-9]{11,16}$/, issue: 'invalid_tax_code' },
  country: { pattern: /^[A-Z]{2}$/, issue: 'invalid_country' },
  cap: { pattern: /^\d{5}$/, issue: 'invalid_postal_code' },
  province: { pattern: /^[A-Z]{2}$/, issue: 'invalid_province' },
  recipient: { pattern: /^[A-Z0-9]{6,7}$/, issue: 'invalid_recipient_code' },
} as const satisfies Record<string, CodeSpec>;
/** AltriDatiGestionali types that SdI reads on the lines of one nature only [R:fatturapa-sdi-rules §4.5; Elenco controlli 2.1, 00477]. */
const LINE_SPECIFIC_TYPES: Readonly<Record<string, string>> = Object.freeze({ INTENTO: 'N3.5', INVCONT: 'N2.1' });
const TEXT_SPECS = {
  unita_misura: { element: 'UnitaMisura', charset: 'basic_latin', max_length: 10 },
  riferimento_testo: { element: 'RiferimentoTesto', charset: 'latin1', max_length: 60 },
  codice_valore: { element: 'CodiceValore', charset: 'latin1', max_length: 35 },
  tipo_dato: { element: 'TipoDato', charset: 'basic_latin', max_length: 10 },
} as const satisfies Record<string, TextFieldSpec>;

/** At least two decimals, as the FatturaPA decimal types require ("1" → "1.00", "1.5" → "1.50"). */
const twoDecimals = (value: string) => (!value.includes('.') ? `${value}.00` : value.split('.')[1]!.length < 2 ? `${value}0` : value);

class Renderer {
  readonly errors: RenderIssue[] = [];
  readonly warnings: RenderIssue[] = [];
  readonly changes: RenderChange[] = [];
  readonly pointers: Record<string, RenderPointer> = {};

  /** Records where the element at `path` came from. */
  map(path: string, target: RenderTarget, pointer: string) {
    this.pointers[path] ??= Object.freeze({ target, pointer });
  }

  issue(code: RenderIssueCode, severity: 'error' | 'warning', target: RenderTarget, pointer: string, fatturapa_path?: string, params?: Record<string, unknown>) {
    const definition = RENDER_ISSUES[code];
    const reason = typeof params?.reason === 'string' ? definition.reasons?.[params.reason] : undefined;
    const sdi_code = reason ? reason.sdi_code : definition.sdi_code;
    const source_url = reason ? reason.source_url : definition.source_url;
    (severity === 'error' ? this.errors : this.warnings).push({
      code, severity, target, pointer, ...(fatturapa_path ? { fatturapa_path } : {}), message: (reason ?? definition).message, ...(params ? { params } : {}),
      ...(sdi_code ? { sdi_code } : {}), ...(source_url ? { source_url } : {}),
    });
  }

  /** Sanitised text for an element; an error with a pointer when it cannot fit. */
  text(value: string, spec: TextFieldSpec, target: RenderTarget, pointer: string, path: string): string {
    this.map(path, target, pointer);
    const result = sanitizeText(value, spec, { pointer });
    for (const change of result.changes) this.changes.push({ ...change, target, fatturapa_path: path });
    for (const issue of result.issues) {
      const { pointer: _pointer, code, ...params } = issue;
      const definition = DOMAIN_ISSUES[code];
      this.errors.push({ code, severity: 'error', target, pointer, fatturapa_path: path, message: definition.message, params, ...(definition.sdi_code ? { sdi_code: definition.sdi_code } : {}), ...(definition.source_url ? { source_url: definition.source_url } : {}) });
    }
    return result.value;
  }

  /**
   * A code in its XSD pattern (CodiceFiscale, IdPaese, CAP, Provincia, CodiceDestinatario), or the field's own
   * domain issue (`invalid_postal_code`, …). SdI would refuse the file with 00200, the schema error. The value
   * is never echoed back: the pointer says where it is.
   */
  code(value: string, spec: CodeSpec, target: RenderTarget, pointer: string, path: string): string {
    this.map(path, target, pointer);
    if (!spec.pattern.test(value)) this.errors.push({ code: spec.issue, severity: 'error', target, pointer, fatturapa_path: path, message: DOMAIN_ISSUES[spec.issue].message, sdi_code: '00200', source_url: XSD_URL });
    return value;
  }

  /** A decimal in its XSD form, or an error (with the decimal type, never the value). */
  decimal(value: string, kind: keyof typeof PATTERNS, target: RenderTarget, pointer: string, path: string): string {
    this.map(path, target, pointer);
    const formatted = twoDecimals(value);
    if (!PATTERNS[kind].test(formatted) || (kind === 'rate' && Number(formatted) > 100)) this.issue('render.value_out_of_range', 'error', target, pointer, path, { type: kind });
    return formatted;
  }

  /** A leaf copied from the model as it is (a date, a code from a closed list), with its pointer. */
  leaf(name: string, value: string, target: RenderTarget, pointer: string, path: string): XmlElement {
    this.map(path, target, pointer);
    return el(name, value);
  }

  /** An optional leaf copied from the model, with its pointer. */
  optLeaf(name: string, value: string | undefined, target: RenderTarget, pointer: string, path: string): XmlElement | undefined {
    return value === undefined ? undefined : this.leaf(name, value, target, pointer, path);
  }
}


const H = '/FatturaElettronica/FatturaElettronicaHeader';
const B = '/FatturaElettronica/FatturaElettronicaBody[1]';

function address(r: Renderer, value: Party['address'] | RenderIssuer['seat'], target: RenderTarget, pointer: string, path: string): XmlElement {
  const italian = value.country === 'IT';
  r.map(path, target, pointer);
  return el('Sede', [
    el('Indirizzo', r.text(value.street, FATTURAPA_TEXT_FIELDS.indirizzo, target, `${pointer}/street`, `${path}/Indirizzo`)),
    value.street_number === undefined ? undefined : el('NumeroCivico', r.text(value.street_number, FATTURAPA_TEXT_FIELDS.numero_civico, target, `${pointer}/street_number`, `${path}/NumeroCivico`)),
    // A foreign address has CAP 00000 and no Provincia [R:fatturapa-sdi-rules §12].
    italian && value.postal_code ? el('CAP', r.code(value.postal_code, CODES.cap, target, `${pointer}/postal_code`, `${path}/CAP`)) : r.leaf('CAP', '00000', target, `${pointer}/postal_code`, `${path}/CAP`),
    el('Comune', r.text(value.city, FATTURAPA_TEXT_FIELDS.comune, target, `${pointer}/city`, `${path}/Comune`)),
    italian && 'province' in value ? el('Provincia', r.code(value.province, CODES.province, target, `${pointer}/province`, `${path}/Provincia`)) : undefined,
    el('Nazione', r.code(value.country, CODES.country, target, `${pointer}/country`, `${path}/Nazione`)),
  ]);
}

function anagrafica(r: Renderer, name: { denomination: string } | { first_name: string; last_name: string; title?: string }, target: RenderTarget, pointer: string, path: string, keys = { denomination: 'denomination', first_name: 'first_name', last_name: 'last_name' }): XmlElement {
  r.map(path, target, pointer);
  if ('denomination' in name) return el('Anagrafica', [el('Denominazione', r.text(name.denomination, FATTURAPA_TEXT_FIELDS.denominazione, target, `${pointer}/${keys.denomination}`, `${path}/Denominazione`))]);
  return el('Anagrafica', [
    el('Nome', r.text(name.first_name, FATTURAPA_TEXT_FIELDS.nome, target, `${pointer}/${keys.first_name}`, `${path}/Nome`)),
    el('Cognome', r.text(name.last_name, FATTURAPA_TEXT_FIELDS.cognome, target, `${pointer}/${keys.last_name}`, `${path}/Cognome`)),
    name.title === undefined ? undefined : el('Titolo', r.text(name.title, FATTURAPA_TEXT_FIELDS.titolo, target, `${pointer}/title`, `${path}/Titolo`)),
  ]);
}

function identifier(r: Renderer, value: string, target: RenderTarget, pointer: string, path: string) {
  return r.text(value, FATTURAPA_TEXT_FIELDS.id_codice, target, pointer, path);
}

function cedente(r: Renderer, issuer: RenderIssuer, invoice: Invoice): XmlElement {
  const path = `${H}/CedentePrestatore`;
  const { identity, rea } = issuer;
  r.map(path, 'issuer', '/identity');
  r.map(`${path}/DatiAnagrafici`, 'issuer', '/identity');
  r.map(`${path}/DatiAnagrafici/IdFiscaleIVA`, 'issuer', '/identity/vat_number');
  return el('CedentePrestatore', [
    el('DatiAnagrafici', [
      el('IdFiscaleIVA', [r.leaf('IdPaese', identity.country, 'issuer', '/identity/country', `${path}/DatiAnagrafici/IdFiscaleIVA/IdPaese`), el('IdCodice', identifier(r, identity.vat_number, 'issuer', '/identity/vat_number', `${path}/DatiAnagrafici/IdFiscaleIVA/IdCodice`))]),
      el('CodiceFiscale', r.code(identity.tax_code, CODES.codice_fiscale, 'issuer', '/identity/tax_code', `${path}/DatiAnagrafici/CodiceFiscale`)),
      anagrafica(r, identity.name, 'issuer', '/identity/name', `${path}/DatiAnagrafici/Anagrafica`),
      invoice.operation_regime
        ? r.leaf('RegimeFiscale', invoice.tax_regime, 'invoice', '/operation_regime', `${path}/DatiAnagrafici/RegimeFiscale`)
        : r.leaf('RegimeFiscale', invoice.tax_regime, 'issuer', '/tax_regime', `${path}/DatiAnagrafici/RegimeFiscale`),
    ]),
    address(r, issuer.seat, 'issuer', '/seat', `${path}/Sede`),
    rea === undefined ? undefined : el('IscrizioneREA', [
      r.leaf('Ufficio', rea.office, 'issuer', '/rea/office', `${path}/IscrizioneREA/Ufficio`),
      el('NumeroREA', r.text(rea.number, FATTURAPA_TEXT_FIELDS.numero_rea, 'issuer', '/rea/number', `${path}/IscrizioneREA/NumeroREA`)),
      rea.share_capital === undefined ? undefined : el('CapitaleSociale', r.decimal(rea.share_capital, 'amount2', 'issuer', '/rea/share_capital', `${path}/IscrizioneREA/CapitaleSociale`)),
      r.optLeaf('SocioUnico', rea.sole_shareholder, 'issuer', '/rea/sole_shareholder', `${path}/IscrizioneREA/SocioUnico`),
      r.leaf('StatoLiquidazione', rea.liquidation_status, 'issuer', '/rea/liquidation_status', `${path}/IscrizioneREA/StatoLiquidazione`),
    ]),
  ]);
}

function cessionario(r: Renderer, invoice: Invoice): XmlElement {
  const path = `${H}/CessionarioCommittente`;
  const party = invoice.customer_details;
  const ids = invoice.customer_tax_ids;
  const name = 'name' in party ? { denomination: party.name } : { first_name: party.first_name, last_name: party.last_name };
  r.map(path, 'invoice', '/customer_details');
  r.map(`${path}/DatiAnagrafici`, 'invoice', '/customer_tax_ids');
  r.map(`${path}/DatiAnagrafici/IdFiscaleIVA`, 'invoice', '/customer_tax_ids/vat');
  return el('CessionarioCommittente', [
    el('DatiAnagrafici', [
      ids.vat === undefined ? undefined : el('IdFiscaleIVA', [el('IdPaese', r.code(ids.vat.country, CODES.country, 'invoice', '/customer_tax_ids/vat/country', `${path}/DatiAnagrafici/IdFiscaleIVA/IdPaese`)), el('IdCodice', identifier(r, ids.vat.id, 'invoice', '/customer_tax_ids/vat/id', `${path}/DatiAnagrafici/IdFiscaleIVA/IdCodice`))]),
      ids.tax_code === undefined ? undefined : el('CodiceFiscale', r.code(ids.tax_code, CODES.codice_fiscale, 'invoice', '/customer_tax_ids/tax_code', `${path}/DatiAnagrafici/CodiceFiscale`)),
      anagrafica(r, name, 'invoice', '/customer_details', `${path}/DatiAnagrafici/Anagrafica`, { denomination: 'name', first_name: 'first_name', last_name: 'last_name' }),
    ]),
    address(r, party.address, 'invoice', '/customer_details/address', `${path}/Sede`),
  ]);
}

function datiGeneraliDocumento(r: Renderer, invoice: Invoice, number: string, mode: RenderInput['mode']): XmlElement {
  const path = `${B}/DatiGenerali/DatiGeneraliDocumento`;
  r.map(`${B}/DatiGenerali`, 'invoice', '');
  r.map(path, 'invoice', '');
  // Fail closed (SEC-02): anything but exactly `live` carries the marker.
  const marker = mode !== 'live';
  if (marker) r.map(`${path}/Causale[1]`, 'render', '/mode');
  let causaleIndex = marker ? 1 : 0;
  const causali = [
    ...(marker ? [TEST_MODE_CAUSALE] : []),
    ...invoice.notes.flatMap((note, n) => note.causale.map((causale, c) => r.text(causale, FATTURAPA_TEXT_FIELDS.causale, 'invoice', `/notes/${n}/causale/${c}`, `${path}/Causale[${++causaleIndex}]`))),
  ];
  const stamp = invoice.stamp_duty;
  return el('DatiGeneraliDocumento', [
    r.leaf('TipoDocumento', invoice.document_type, 'invoice', '/document_type', `${path}/TipoDocumento`),
    el('Divisa', 'EUR'),
    r.leaf('Data', invoice.date, 'invoice', '/date', `${path}/Data`),
    r.leaf('Numero', number, 'render', '/number', `${path}/Numero`),
    invoice.withholding_taxes.map((entry, index) => {
      const at = `${path}/DatiRitenuta[${index + 1}]`;
      const pointer = `/withholding_taxes/${index}`;
      r.map(at, 'invoice', pointer);
      return el('DatiRitenuta', [
        r.leaf('TipoRitenuta', entry.type, 'invoice', `${pointer}/type`, `${at}/TipoRitenuta`),
        el('ImportoRitenuta', r.decimal(entry.amount, 'amount2', 'invoice', `${pointer}/amount`, `${at}/ImportoRitenuta`)),
        el('AliquotaRitenuta', r.decimal(entry.rate, 'rate', 'invoice', `${pointer}/rate`, `${at}/AliquotaRitenuta`)),
        r.leaf('CausalePagamento', entry.causale, 'invoice', `${pointer}/causale`, `${at}/CausalePagamento`),
      ]);
    }),
    stamp.applies && stamp.virtual ? el('DatiBollo', [el('BolloVirtuale', 'SI'), el('ImportoBollo', r.decimal(stamp.amount, 'amount2', 'invoice', '/stamp_duty/amount', `${path}/DatiBollo/ImportoBollo`))]) : undefined,
    invoice.social_security.flatMap((entry, position) => (entry.encoding === 'cassa_block' ? [{ entry, position }] : [])).map(({ entry, position }, index) => {
      const at = `${path}/DatiCassaPrevidenziale[${index + 1}]`;
      const pointer = `/social_security/${position}`;
      r.map(at, 'invoice', pointer);
      return el('DatiCassaPrevidenziale', [
        r.leaf('TipoCassa', entry.type, 'invoice', `${pointer}/type`, `${at}/TipoCassa`),
        el('AlCassa', r.decimal(entry.rate, 'rate', 'invoice', `${pointer}/rate`, `${at}/AlCassa`)),
        el('ImportoContributoCassa', r.decimal(entry.amount, 'amount2', 'invoice', `${pointer}/amount`, `${at}/ImportoContributoCassa`)),
        el('ImponibileCassa', r.decimal(entry.base, 'amount2', 'invoice', `${pointer}/base`, `${at}/ImponibileCassa`)),
        el('AliquotaIVA', r.decimal(entry.vat.rate, 'rate', 'invoice', `${pointer}/vat/rate`, `${at}/AliquotaIVA`)),
        entry.withholding ? r.leaf('Ritenuta', 'SI', 'invoice', `${pointer}/withholding`, `${at}/Ritenuta`) : undefined,
        r.optLeaf('Natura', entry.vat.nature, 'invoice', `${pointer}/vat/nature`, `${at}/Natura`),
      ]);
    }),
    el('ImportoTotaleDocumento', r.decimal(invoice.totals.document_total, 'amount2', 'invoice', '/totals/document_total', `${path}/ImportoTotaleDocumento`)),
    causali.map(causale => el('Causale', causale)),
  ]);
}

function documentReference(r: Renderer, name: string, key: string, reference: { id: string; date?: string; cig?: string; cup?: string }): XmlElement {
  const path = `${B}/DatiGenerali/${name}[1]`;
  const pointer = `/references/${key}`;
  r.map(path, 'invoice', pointer);
  return el(name, [
    r.leaf('IdDocumento', reference.id, 'invoice', `${pointer}/id`, `${path}/IdDocumento`),
    r.optLeaf('Data', reference.date, 'invoice', `${pointer}/date`, `${path}/Data`),
    r.optLeaf('CodiceCUP', reference.cup, 'invoice', `${pointer}/cup`, `${path}/CodiceCUP`),
    r.optLeaf('CodiceCIG', reference.cig, 'invoice', `${pointer}/cig`, `${path}/CodiceCIG`),
  ]);
}

function deliveryReferences(r: Renderer, invoice: Invoice): XmlElement[] {
  const notes = invoice.references?.delivery_notes;
  const invalid = deliveryReferenceProblem(notes, invoice.document_type, invoice.date, invoice.lines);
  if (invalid) {
    r.issue('render.delivery_notes', 'error', 'invoice', invalid, `${B}/DatiGenerali/DatiDDT`);
    return [];
  }
  return (notes ?? []).map((note, i) => {
    const path = `${B}/DatiGenerali/DatiDDT[${i + 1}]`;
    const pointer = `/references/delivery_notes/${i}`;
    r.map(path, 'invoice', pointer);
    return el('DatiDDT', [
      r.leaf('NumeroDDT', note.number, 'invoice', `${pointer}/number`, `${path}/NumeroDDT`),
      r.leaf('DataDDT', note.date, 'invoice', `${pointer}/date`, `${path}/DataDDT`),
      // Per FatturaPA 2.1.8.3 omit these elements when the DDT covers the entire invoice.
      note.lines.length === invoice.lines.length ? [] : note.lines.map((value, j) =>
        r.leaf('RiferimentoNumeroLinea', String(value), 'invoice', `${pointer}/lines/${j}`, `${path}/RiferimentoNumeroLinea[${j + 1}]`)),
    ]);
  });
}

type AltroDato = NonNullable<Invoice['altri_dati_gestionali']>[number];

/** The document-level AltriDatiGestionali of line `index`: the line-specific types on their lines, the others on line 1. */
function extrasFor(invoice: Invoice, index: number): Array<{ readonly extra: AltroDato; readonly position: number }> {
  const nature = invoice.lines[index]!.vat.nature;
  return (invoice.altri_dati_gestionali ?? []).flatMap((extra, position) => {
    const required = LINE_SPECIFIC_TYPES[extra.type];
    return (required === undefined ? index === 0 : nature === required) ? [{ extra, position }] : [];
  });
}

function lineElement(r: Renderer, invoice: Invoice, index: number): XmlElement {
  const line = invoice.lines[index]!;
  const path = `${B}/DatiBeniServizi/DettaglioLinee[${index + 1}]`;
  const pointer = `/lines/${index}`;
  r.map(path, 'invoice', pointer);
  return el('DettaglioLinee', [
    r.leaf('NumeroLinea', String(line.number), 'invoice', pointer, `${path}/NumeroLinea`),
    line.item_code === undefined ? undefined : el('CodiceArticolo', [el('CodiceTipo', 'INTERNO'), el('CodiceValore', r.text(line.item_code, TEXT_SPECS.codice_valore, 'invoice', `${pointer}/item_code`, `${path}/CodiceArticolo[1]/CodiceValore`))]),
    el('Descrizione', r.text(line.description, FATTURAPA_TEXT_FIELDS.descrizione, 'invoice', `${pointer}/description`, `${path}/Descrizione`)),
    line.quantity === undefined ? undefined : el('Quantita', r.decimal(line.quantity, 'quantity', 'invoice', `${pointer}/quantity`, `${path}/Quantita`)),
    line.unit === undefined ? undefined : el('UnitaMisura', r.text(line.unit, TEXT_SPECS.unita_misura, 'invoice', `${pointer}/unit`, `${path}/UnitaMisura`)),
    r.optLeaf('DataInizioPeriodo', line.period?.from, 'invoice', `${pointer}/period/from`, `${path}/DataInizioPeriodo`),
    r.optLeaf('DataFinePeriodo', line.period?.to, 'invoice', `${pointer}/period/to`, `${path}/DataFinePeriodo`),
    el('PrezzoUnitario', r.decimal(line.unit_price, 'amount8', 'invoice', `${pointer}/unit_price`, `${path}/PrezzoUnitario`)),
    (line.discounts ?? []).map((discount, d) => {
      const at = `${path}/ScontoMaggiorazione[${d + 1}]`;
      r.map(at, 'invoice', `${pointer}/discounts/${d}`);
      return el('ScontoMaggiorazione', [
        el('Tipo', 'SC'),
        discount.percent === undefined ? undefined : el('Percentuale', r.decimal(discount.percent, 'rate', 'invoice', `${pointer}/discounts/${d}/percent`, `${at}/Percentuale`)),
        discount.amount === undefined ? undefined : el('Importo', r.decimal(discount.amount, 'amount8', 'invoice', `${pointer}/discounts/${d}/amount`, `${at}/Importo`)),
      ]);
    }),
    el('PrezzoTotale', r.decimal(line.amount, 'amount8', 'invoice', `${pointer}/amount`, `${path}/PrezzoTotale`)),
    el('AliquotaIVA', r.decimal(line.vat.rate, 'rate', 'invoice', `${pointer}/vat/rate`, `${path}/AliquotaIVA`)),
    // A fee in the withholding base (00411 requires DatiRitenuta, which derive() adds with it).
    line.withholding ? r.leaf('Ritenuta', 'SI', 'invoice', `${pointer}/withholding`, `${path}/Ritenuta`) : undefined,
    r.optLeaf('Natura', line.vat.nature, 'invoice', `${pointer}/vat/nature`, `${path}/Natura`),
    extrasFor(invoice, index).map(({ extra, position }, e) => {
      const at = `${path}/AltriDatiGestionali[${e + 1}]`;
      const from = `/altri_dati_gestionali/${position}`;
      r.map(at, 'invoice', from);
      return el('AltriDatiGestionali', [
        el('TipoDato', r.text(extra.type, TEXT_SPECS.tipo_dato, 'invoice', `${from}/type`, `${at}/TipoDato`)),
        extra.text === undefined ? undefined : el('RiferimentoTesto', r.text(extra.text, TEXT_SPECS.riferimento_testo, 'invoice', `${from}/text`, `${at}/RiferimentoTesto`)),
        extra.number === undefined ? undefined : el('RiferimentoNumero', r.decimal(extra.number, 'amount8', 'invoice', `${from}/number`, `${at}/RiferimentoNumero`)),
        r.optLeaf('RiferimentoData', extra.date, 'invoice', `${from}/date`, `${at}/RiferimentoData`),
      ]);
    }),
  ]);
}

function riepilogo(r: Renderer, invoice: Invoice): XmlElement[] {
  return invoice.vat_summary.map((entry, index) => {
    const path = `${B}/DatiBeniServizi/DatiRiepilogo[${index + 1}]`;
    const pointer = `/vat_summary/${index}`;
    r.map(path, 'invoice', pointer);
    return el('DatiRiepilogo', [
      el('AliquotaIVA', r.decimal(entry.rate, 'rate', 'invoice', `${pointer}/rate`, `${path}/AliquotaIVA`)),
      r.optLeaf('Natura', entry.nature, 'invoice', `${pointer}/nature`, `${path}/Natura`),
      el('ImponibileImporto', r.decimal(entry.taxable_amount, 'amount2', 'invoice', `${pointer}/taxable_amount`, `${path}/ImponibileImporto`)),
      el('Imposta', r.decimal(entry.vat_amount, 'amount2', 'invoice', `${pointer}/vat_amount`, `${path}/Imposta`)),
      r.optLeaf('EsigibilitaIVA', entry.esigibilita, 'invoice', `${pointer}/esigibilita`, `${path}/EsigibilitaIVA`),
      entry.legal_reference === undefined ? undefined : el('RiferimentoNormativo', r.text(entry.legal_reference, FATTURAPA_TEXT_FIELDS.riferimento_normativo, 'invoice', `${pointer}/legal_reference`, `${path}/RiferimentoNormativo`)),
    ]);
  });
}

function pagamento(r: Renderer, invoice: Invoice): XmlElement | undefined {
  const payment = invoice.payment;
  if (!payment) return undefined;
  const path = `${B}/DatiPagamento[1]`;
  if (payment.method === undefined) {
    r.issue('render.payment_omitted', 'warning', 'invoice', '/payment', path);
    return undefined;
  }
  r.map(path, 'invoice', '/payment');
  const detail = `${path}/DettaglioPagamento[1]`;
  r.map(detail, 'invoice', '/payment');
  return el('DatiPagamento', [
    // One instalment for the whole amount is TP02 (pagamento completo).
    r.leaf('CondizioniPagamento', payment.terms ?? 'TP02', 'invoice', '/payment/terms', `${path}/CondizioniPagamento`),
    el('DettaglioPagamento', [
      r.leaf('ModalitaPagamento', payment.method, 'invoice', '/payment/method', `${detail}/ModalitaPagamento`),
      r.optLeaf('DataScadenzaPagamento', payment.due_date, 'invoice', '/payment/due_date', `${detail}/DataScadenzaPagamento`),
      el('ImportoPagamento', r.decimal(payment.amount, 'amount2', 'invoice', '/payment/amount', `${detail}/ImportoPagamento`)),
      r.optLeaf('IBAN', payment.iban, 'invoice', '/payment/iban', `${detail}/IBAN`),
    ]),
  ]);
}

/** Where a transmission-profile failure points, by reason. */
const TRANSMISSION_POINTERS: Readonly<Record<TransmissionFailure, RenderPointer & { readonly path: string }>> = Object.freeze({
  issuer_tax_code: { target: 'issuer', pointer: '/identity/tax_code', path: `${H}/DatiTrasmissione/IdTrasmittente/IdCodice` },
  transmitter_tax_code: { target: 'render', pointer: '/transmission/transmitter_tax_code', path: `${H}/DatiTrasmissione/IdTrasmittente/IdCodice` },
  progressivo_invio: { target: 'render', pointer: '/transmission/progressivo_invio', path: `${H}/DatiTrasmissione/ProgressivoInvio` },
  test_mode: { target: 'render', pointer: '/mode', path: `${H}/DatiTrasmissione` },
});

function datiTrasmissione(r: Renderer, input: RenderInput): XmlElement {
  const { invoice, issuer, number } = input;
  const profile = input.transmission ?? { kind: 'neutral' as const };
  const path = `${H}/DatiTrasmissione`;
  r.map(path, 'render', '/transmission');
  let transmitter: XmlElement[] = [];
  try {
    // A test document never gets a live channel's transmitter (SEC-02), as `prepareXml` refuses it too.
    if (input.mode !== 'live' && profile.kind !== 'neutral') throw new TransmissionProfileError('test_mode');
    transmitter = transmitterElements(transmitterFor(profile, { issuer_tax_code: issuer.identity.tax_code, number }));
    const id = profile.kind === 'neutral' ? TRANSMISSION_POINTERS.issuer_tax_code : profile.kind === 'self' ? TRANSMISSION_POINTERS.transmitter_tax_code : { target: 'render' as const, pointer: '/transmission' };
    r.map(`${path}/IdTrasmittente`, id.target, id.pointer);
    r.map(`${path}/IdTrasmittente/IdCodice`, id.target, id.pointer);
    r.map(`${path}/ProgressivoInvio`, 'render', profile.kind === 'neutral' ? '/number' : '/transmission/progressivo_invio');
  } catch (error) {
    if (!(error instanceof TransmissionProfileError)) throw error;
    const at = TRANSMISSION_POINTERS[error.reason];
    // An issuer codice fiscale outside its XSD pattern is already reported once, on CedentePrestatore.
    if (!(error.reason === 'issuer_tax_code' && !CODES.codice_fiscale.pattern.test(issuer.identity.tax_code))) r.issue('render.transmission_invalid', 'error', at.target, at.pointer, at.path, { reason: error.reason });
  }
  const delivery = invoice.delivery;
  return el('DatiTrasmissione', [
    transmitter,
    el('FormatoTrasmissione', 'FPR12'),
    el('CodiceDestinatario', r.code(delivery.recipient_code, CODES.recipient, 'invoice', '/delivery/recipient_code', `${path}/CodiceDestinatario`)),
    r.optLeaf('PECDestinatario', delivery.pec, 'invoice', '/delivery/pec', `${path}/PECDestinatario`),
  ]);
}

/** The line-specific AltriDatiGestionali (INTENTO, INVCONT) need a line of their nature: otherwise they are refused, never misplaced. */
function checkLineSpecificData(r: Renderer, invoice: Invoice) {
  for (const [position, extra] of (invoice.altri_dati_gestionali ?? []).entries()) {
    const required = LINE_SPECIFIC_TYPES[extra.type];
    if (required !== undefined && !invoice.lines.some(line => line.vat.nature === required)) r.issue('render.altri_dati_line_specific', 'error', 'invoice', `/altri_dati_gestionali/${position}/type`, undefined, { type: extra.type, nature: required });
  }
}

/** A special activity can only add one derived line, a separately requested N1 stamp recharge. */
function operationStampMatches(invoice: Invoice, duty?: boolean): boolean {
  const { stamp_duty: stamp } = invoice;
  if (duty !== undefined && stamp.applies !== duty) return false;
  if (stamp.virtual !== stamp.applies || stamp.included_in_total !== stamp.charged_to_customer) return false;
  const derived = invoice.lines.filter(line => line.derived);
  if (!stamp.charged_to_customer) return derived.length === 0;
  const line = derived[0];
  return stamp.applies && derived.length === 1 && line?.kind === 'stamp_duty_recharge'
    && line.amount === stamp.amount && line.vat.nature === 'N1' && line.vat.rate === '0.00';
}

/** Match each explicit norm to its zero-rate summary using the same sanitisation as derive(). */
function operationSummariesMatch(invoice: Invoice): boolean {
  const key = (vat: { nature?: string; legal_reference?: string }) => JSON.stringify([vat.nature, summaryReferenceKey(vat.legal_reference)]);
  const norms = new Set(invoice.lines.filter(line => !line.derived).map(line => key(line.vat)));
  const summaries = new Set<string>();
  let hasN1 = false;
  let separateRecharge = false;
  for (const group of invoice.vat_summary) {
    if (group.vat_amount !== '0.00' || !/^0+\.00$/.test(group.rate) || !group.legal_reference) return false;
    const norm = key(group);
    if (summaries.has(norm)) return false;
    summaries.add(norm);
    if (group.nature === 'N1') hasN1 = true;
    if (!norms.delete(norm)) {
      if (group.nature !== 'N1' || separateRecharge || !invoice.stamp_duty.charged_to_customer) return false;
      separateRecharge = true;
    }
  }
  return norms.size === 0 && (!invoice.stamp_duty.charged_to_customer || hasN1);
}

/** The current issuer must still allow the exact activity selected when the invoice was derived. */
function checkRegime(r: Renderer, issuer: RenderIssuer, invoice: Invoice): void {
  const mismatch = () => r.issue('render.regime_mismatch', 'error', 'invoice', '/tax_regime',
    `${H}/CedentePrestatore/DatiAnagrafici/RegimeFiscale`, { invoice: invoice.tax_regime, profile: issuer.tax_regime });
  if (!isInvoiceRegimeAllowed(issuer, invoice)) return mismatch();
  const lines = invoice.lines.filter(line => !line.derived);
  const decision = checkOperationRegime(issuer, { ...invoice, lines }, invoice.document_type, i => `/lines/${lines[i]!.number - 1}`);
  for (const error of decision.errors) r.errors.push({ ...error, target: 'invoice' });
  if (!invoice.operation_regime || decision.errors.length) return;

  const hasWording = invoice.notes.some(note => note.derived && note.derived_by === 'regime_wording' && note.causale.includes(note.text));
  if (!lines.length || !hasWording || !operationStampMatches(invoice, decision.duty) || !operationSummariesMatch(invoice)) mismatch();
}

/** Renders a derived invoice as FatturaPA FPR12. Fails with pointed errors rather than emit an invalid document. */
export function renderInvoice(input: RenderInput): RenderResult {
  const r = new Renderer();
  const { invoice, issuer, number } = input;
  if (input.mode !== 'live' && input.mode !== 'test') r.issue('render.mode_invalid', 'error', 'render', '/mode');
  if (invoice.sdi_blocked || invoice.document_channel !== 'sdi') r.issue('render.sdi_blocked', 'error', 'invoice', '/document_channel');
  if (invoice.customer_details.type === 'public_administration') r.issue('render.public_administration', 'error', 'invoice', '/customer_details/type');
  for (const key of Object.keys(invoice.fatturapa_overrides ?? {})) r.issue('render.overrides_pending', 'error', 'invoice', `/fatturapa_overrides/${key}`);
  if (!NUMERO.test(number) || !/\d/.test(number)) r.issue('render.number_invalid', 'error', 'render', '/number', `${B}/DatiGenerali/DatiGeneraliDocumento/Numero`, { reason: NUMERO.test(number) ? 'no_digit' : 'format' });
  checkRegime(r, issuer, invoice);
  checkLineSpecificData(r, invoice);

  r.map(`${B}/DatiBeniServizi`, 'invoice', '/lines');
  const tree = el('p:FatturaElettronica', [
    el('FatturaElettronicaHeader', [datiTrasmissione(r, input), cedente(r, issuer, invoice), cessionario(r, invoice)]),
    el('FatturaElettronicaBody', [
      el('DatiGenerali', [
        datiGeneraliDocumento(r, invoice, number, input.mode),
        invoice.references?.purchase_order ? documentReference(r, 'DatiOrdineAcquisto', 'purchase_order', invoice.references.purchase_order) : undefined,
        invoice.references?.contract ? documentReference(r, 'DatiContratto', 'contract', invoice.references.contract) : undefined,
        invoice.references?.agreement ? documentReference(r, 'DatiConvenzione', 'agreement', invoice.references.agreement) : undefined,
        invoice.related_document ? el('DatiFattureCollegate', [
          r.leaf('IdDocumento', invoice.related_document.number, 'invoice', '/related_document/number', `${B}/DatiGenerali/DatiFattureCollegate[1]/IdDocumento`),
          r.leaf('Data', invoice.related_document.date, 'invoice', '/related_document/date', `${B}/DatiGenerali/DatiFattureCollegate[1]/Data`),
        ]) : undefined,
        deliveryReferences(r, invoice),
      ]),
      el('DatiBeniServizi', [invoice.lines.map((_line, index) => lineElement(r, invoice, index)), riepilogo(r, invoice)]),
      pagamento(r, invoice),
    ]),
  ], { 'xmlns:p': FATTURAPA_NAMESPACE, versione: 'FPR12', SistemaEmittente: SISTEMA_EMITTENTE });

  if (r.errors.length > 0) return { ok: false, errors: r.errors, warnings: r.warnings, changes: r.changes };
  return { ok: true, xml: serializeXml(tree), tree, pointers: Object.freeze(r.pointers), warnings: r.warnings, changes: r.changes };
}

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
 *   The sanitiser's changes are returned for the preview. Text is never truncated here.
 * - **DatiTrasmissione** comes from the transmission profile (`transmission-profile.ts`; default: the
 *   adapter-neutral profile of the canonical artifact). ContattiTrasmittente is never written.
 * - **Test mode** (SEC-02): the first Causale is the marker `TEST_MODE_CAUSALE`, so a test file can never
 *   pass for a real one. A live render never carries it (`hasTestModeMarker`).
 * - The document-level `altri_dati_gestionali` go on line 1, the line AltriDatiGestionali being the only
 *   place the schema has for them. `fatturapa_overrides` blocks are refused until they are typed.
 * - A `paper_health` document (outside SdI) and a public-administration customer (FPA12, v1.1) are refused.
 */
import {
  DOMAIN_ISSUES, FATTURAPA_TEXT_FIELDS, sanitizeText,
  type BilingualText, type Invoice, type InvoiceCriticalProfile, type Party, type SanitizeChange, type SanitizeIssueCode, type TextFieldSpec,
} from '@openfatture/domain';
import { TransmissionProfileError, transmitterElements, transmitterFor, type TransmissionProfile } from './transmission-profile.js';
import { el, opt, serializeXml, type XmlElement } from './xml.js';

export const FATTURAPA_NAMESPACE = 'http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2';
export const SISTEMA_EMITTENTE = 'OPENFATT';
/** The test-mode Causale marker (SEC-02): Latin-1, under 200 characters. */
export const TEST_MODE_CAUSALE = 'TEST - documento di prova generato da OpenFatture in modalità test, non valido ai fini fiscali e da non trasmettere allo SdI';

export type RenderIssueCode =
  | 'render.sdi_blocked' | 'render.public_administration' | 'render.overrides_pending' | 'render.number_invalid'
  | 'render.regime_mismatch' | 'render.transmission_invalid' | 'render.value_out_of_range' | 'render.payment_omitted';

const XSD_URL = 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.5/Schema_VFPR12_v1.2.4.xsd';
const msg = (it: string, en: string, extra: { sdi_code?: string; source_url?: string } = {}) => Object.freeze({ message: Object.freeze({ it, en }), ...extra });

/** IT/EN messages of the renderer's own issues; the sanitiser's issues use `DOMAIN_ISSUES`. */
export const RENDER_ISSUES: Readonly<Record<RenderIssueCode, { readonly message: BilingualText; readonly sdi_code?: string; readonly source_url?: string }>> = Object.freeze({
  'render.sdi_blocked': msg('Questo documento non passa dallo SdI (prestazione sanitaria a un privato): si emette solo in PDF.', 'This document does not go through SdI (a health service to a private person): it is issued as a PDF only.'),
  'render.public_administration': msg('Le fatture verso la pubblica amministrazione (FPA12) non sono ancora disponibili.', 'Invoices to public administrations (FPA12) are not available yet.'),
  'render.overrides_pending': msg('I blocchi FatturaPA personalizzati (fatturapa_overrides) non sono ancora supportati: toglili.', 'Custom FatturaPA blocks (fatturapa_overrides) are not supported yet: remove them.'),
  'render.number_invalid': msg('Numero non valido: da 1 a 20 caratteri senza accenti né spazi iniziali, con almeno una cifra.', 'Invalid number: 1 to 20 characters without accents or leading spaces, with at least one digit.', { sdi_code: '00425', source_url: XSD_URL }),
  'render.regime_mismatch': msg('Il regime fiscale della fattura non corrisponde a quello del profilo: ricalcola la fattura.', 'The invoice\'s tax regime differs from the profile\'s: derive the invoice again.'),
  'render.transmission_invalid': msg('Dati di trasmissione non validi: controlla il codice fiscale del trasmittente e il progressivo di invio.', 'Invalid transmission data: check the transmitter\'s codice fiscale and the sending progressive.', { sdi_code: '00300' }),
  'render.value_out_of_range': msg('Un importo, una quantità o un\'aliquota non rientra nel formato della fattura elettronica.', 'An amount, quantity or rate does not fit the e-invoice format.', { sdi_code: '00200', source_url: XSD_URL }),
  'render.payment_omitted': msg('Senza modalità di pagamento i dati di pagamento non vengono inseriti nella fattura.', 'Without a payment method, the payment data is left out of the invoice.'),
});

export type RenderTarget = 'invoice' | 'issuer' | 'render';

export interface RenderIssue {
  readonly code: RenderIssueCode | SanitizeIssueCode;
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
export type RenderIssuer = Pick<InvoiceCriticalProfile, 'identity' | 'seat' | 'rea' | 'tax_regime'>;

export interface RenderInput {
  readonly invoice: Invoice;
  readonly issuer: RenderIssuer;
  /** Numero, allocated at finalize. */
  readonly number: string;
  readonly mode: 'test' | 'live';
  /** DatiTrasmissione; default `{ kind: 'neutral' }` (the canonical artifact). */
  readonly transmission?: TransmissionProfile;
}

export type RenderResult =
  | { readonly ok: true; readonly xml: string; readonly tree: XmlElement; readonly warnings: readonly RenderIssue[]; readonly changes: readonly RenderChange[] }
  | { readonly ok: false; readonly errors: readonly RenderIssue[]; readonly warnings: readonly RenderIssue[]; readonly changes: readonly RenderChange[] };

const PATTERNS = {
  amount2: /^-?\d{1,11}\.\d{2}$/,
  amount8: /^-?\d{1,11}\.\d{2,8}$/,
  quantity: /^\d{1,12}\.\d{2,8}$/,
  rate: /^\d{1,3}\.\d{2}$/,
} as const;
const NUMERO = /^[\x21-\x7E](?:[\x20-\x7E]{0,18}[\x21-\x7E])?$/;
const CODES = {
  codice_fiscale: /^[A-Z0-9]{11,16}$/,
  country: /^[A-Z]{2}$/,
  cap: /^\d{5}$/,
  province: /^[A-Z]{2}$/,
  recipient: /^[A-Z0-9]{6,7}$/,
} as const;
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

  issue(code: RenderIssueCode, severity: 'error' | 'warning', target: RenderTarget, pointer: string, fatturapa_path?: string, params?: Record<string, unknown>) {
    const definition = RENDER_ISSUES[code];
    (severity === 'error' ? this.errors : this.warnings).push({
      code, severity, target, pointer, ...(fatturapa_path ? { fatturapa_path } : {}), message: definition.message, ...(params ? { params } : {}),
      ...(definition.sdi_code ? { sdi_code: definition.sdi_code } : {}), ...(definition.source_url ? { source_url: definition.source_url } : {}),
    });
  }

  /** Sanitised text for an element; an error with a pointer when it cannot fit. */
  text(value: string, spec: TextFieldSpec, target: RenderTarget, pointer: string, path: string): string {
    const result = sanitizeText(value, spec, { pointer });
    for (const change of result.changes) this.changes.push({ ...change, target, fatturapa_path: path });
    for (const issue of result.issues) {
      const { pointer: _pointer, code, ...params } = issue;
      const definition = DOMAIN_ISSUES[code];
      this.errors.push({ code, severity: 'error', target, pointer, fatturapa_path: path, message: definition.message, params, ...(definition.sdi_code ? { sdi_code: definition.sdi_code } : {}), ...(definition.source_url ? { source_url: definition.source_url } : {}) });
    }
    return result.value;
  }

  /** A code in its XSD pattern (CodiceFiscale, IdPaese, CAP, Provincia, CodiceDestinatario), or an error. */
  code(value: string, pattern: RegExp, target: RenderTarget, pointer: string, path: string): string {
    if (!pattern.test(value)) this.issue('render.value_out_of_range', 'error', target, pointer, path, { value, type: 'code' });
    return value;
  }

  /** A decimal in its XSD form, or an error. */
  decimal(value: string, kind: keyof typeof PATTERNS, target: RenderTarget, pointer: string, path: string): string {
    const formatted = twoDecimals(value);
    if (!PATTERNS[kind].test(formatted) || (kind === 'rate' && Number(formatted) > 100)) this.issue('render.value_out_of_range', 'error', target, pointer, path, { value, type: kind });
    return formatted;
  }
}

const H = '/FatturaElettronica/FatturaElettronicaHeader';
const B = '/FatturaElettronica/FatturaElettronicaBody[1]';

function address(r: Renderer, value: Party['address'] | RenderIssuer['seat'], target: RenderTarget, pointer: string, path: string): XmlElement {
  const italian = value.country === 'IT';
  return el('Sede', [
    el('Indirizzo', r.text(value.street, FATTURAPA_TEXT_FIELDS.indirizzo, target, `${pointer}/street`, `${path}/Indirizzo`)),
    value.street_number === undefined ? undefined : el('NumeroCivico', r.text(value.street_number, FATTURAPA_TEXT_FIELDS.numero_civico, target, `${pointer}/street_number`, `${path}/NumeroCivico`)),
    // A foreign address has CAP 00000 and no Provincia [R:fatturapa-sdi-rules §12].
    el('CAP', italian && value.postal_code ? r.code(value.postal_code, CODES.cap, target, `${pointer}/postal_code`, `${path}/CAP`) : '00000'),
    el('Comune', r.text(value.city, FATTURAPA_TEXT_FIELDS.comune, target, `${pointer}/city`, `${path}/Comune`)),
    italian && 'province' in value ? el('Provincia', r.code(value.province, CODES.province, target, `${pointer}/province`, `${path}/Provincia`)) : undefined,
    el('Nazione', r.code(value.country, CODES.country, target, `${pointer}/country`, `${path}/Nazione`)),
  ]);
}

function anagrafica(r: Renderer, name: { denomination: string } | { first_name: string; last_name: string; title?: string }, target: RenderTarget, pointer: string, path: string, keys = { denomination: 'denomination', first_name: 'first_name', last_name: 'last_name' }): XmlElement {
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

function cedente(r: Renderer, issuer: RenderIssuer, regime: string): XmlElement {
  const path = `${H}/CedentePrestatore`;
  const { identity, rea } = issuer;
  return el('CedentePrestatore', [
    el('DatiAnagrafici', [
      el('IdFiscaleIVA', [el('IdPaese', identity.country), el('IdCodice', identifier(r, identity.vat_number, 'issuer', '/identity/vat_number', `${path}/DatiAnagrafici/IdFiscaleIVA/IdCodice`))]),
      el('CodiceFiscale', r.code(identity.tax_code, CODES.codice_fiscale, 'issuer', '/identity/tax_code', `${path}/DatiAnagrafici/CodiceFiscale`)),
      anagrafica(r, identity.name, 'issuer', '/identity/name', `${path}/DatiAnagrafici/Anagrafica`),
      el('RegimeFiscale', regime),
    ]),
    address(r, issuer.seat, 'issuer', '/seat', `${path}/Sede`),
    rea === undefined ? undefined : el('IscrizioneREA', [
      el('Ufficio', rea.office),
      el('NumeroREA', r.text(rea.number, FATTURAPA_TEXT_FIELDS.numero_rea, 'issuer', '/rea/number', `${path}/IscrizioneREA/NumeroREA`)),
      rea.share_capital === undefined ? undefined : el('CapitaleSociale', r.decimal(rea.share_capital, 'amount2', 'issuer', '/rea/share_capital', `${path}/IscrizioneREA/CapitaleSociale`)),
      opt('SocioUnico', rea.sole_shareholder),
      el('StatoLiquidazione', rea.liquidation_status),
    ]),
  ]);
}

function cessionario(r: Renderer, invoice: Invoice): XmlElement {
  const path = `${H}/CessionarioCommittente`;
  const party = invoice.customer_details;
  const ids = invoice.customer_tax_ids;
  const name = 'name' in party ? { denomination: party.name } : { first_name: party.first_name, last_name: party.last_name };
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
  const causali = [
    ...(mode === 'test' ? [TEST_MODE_CAUSALE] : []),
    ...invoice.notes.flatMap((note, n) => note.causale.map((causale, c) => r.text(causale, FATTURAPA_TEXT_FIELDS.causale, 'invoice', `/notes/${n}/causale/${c}`, `${path}/Causale`))),
  ];
  const stamp = invoice.stamp_duty;
  return el('DatiGeneraliDocumento', [
    el('TipoDocumento', invoice.document_type),
    el('Divisa', 'EUR'),
    el('Data', invoice.date),
    el('Numero', number),
    invoice.withholding_taxes.map((entry, index) => el('DatiRitenuta', [
      el('TipoRitenuta', entry.type),
      el('ImportoRitenuta', r.decimal(entry.amount, 'amount2', 'invoice', `/withholding_taxes/${index}/amount`, `${path}/DatiRitenuta[${index + 1}]/ImportoRitenuta`)),
      el('AliquotaRitenuta', r.decimal(entry.rate, 'rate', 'invoice', `/withholding_taxes/${index}/rate`, `${path}/DatiRitenuta[${index + 1}]/AliquotaRitenuta`)),
      el('CausalePagamento', entry.causale),
    ])),
    stamp.applies && stamp.virtual ? el('DatiBollo', [el('BolloVirtuale', 'SI'), el('ImportoBollo', r.decimal(stamp.amount, 'amount2', 'invoice', '/stamp_duty/amount', `${path}/DatiBollo/ImportoBollo`))]) : undefined,
    invoice.social_security.filter(entry => entry.encoding === 'cassa_block').map((entry, index) => {
      const at = `${path}/DatiCassaPrevidenziale[${index + 1}]`;
      const pointer = `/social_security/${invoice.social_security.indexOf(entry)}`;
      return el('DatiCassaPrevidenziale', [
        el('TipoCassa', entry.type),
        el('AlCassa', r.decimal(entry.rate, 'rate', 'invoice', `${pointer}/rate`, `${at}/AlCassa`)),
        el('ImportoContributoCassa', r.decimal(entry.amount, 'amount2', 'invoice', `${pointer}/amount`, `${at}/ImportoContributoCassa`)),
        el('ImponibileCassa', r.decimal(entry.base, 'amount2', 'invoice', `${pointer}/base`, `${at}/ImponibileCassa`)),
        el('AliquotaIVA', r.decimal(entry.vat.rate, 'rate', 'invoice', `${pointer}/vat/rate`, `${at}/AliquotaIVA`)),
        entry.withholding ? el('Ritenuta', 'SI') : undefined,
        opt('Natura', entry.vat.nature),
      ]);
    }),
    el('ImportoTotaleDocumento', r.decimal(invoice.totals.document_total, 'amount2', 'invoice', '/totals/document_total', `${path}/ImportoTotaleDocumento`)),
    causali.map(causale => el('Causale', causale)),
  ]);
}

function documentReference(name: string, reference: { id: string; date?: string; cig?: string; cup?: string }): XmlElement {
  return el(name, [el('IdDocumento', reference.id), opt('Data', reference.date), opt('CodiceCUP', reference.cup), opt('CodiceCIG', reference.cig)]);
}

function lineElement(r: Renderer, invoice: Invoice, index: number): XmlElement {
  const line = invoice.lines[index]!;
  const path = `${B}/DatiBeniServizi/DettaglioLinee[${index + 1}]`;
  const pointer = `/lines/${index}`;
  const extras = index === 0 ? invoice.altri_dati_gestionali ?? [] : [];
  return el('DettaglioLinee', [
    el('NumeroLinea', String(line.number)),
    line.item_code === undefined ? undefined : el('CodiceArticolo', [el('CodiceTipo', 'INTERNO'), el('CodiceValore', r.text(line.item_code, TEXT_SPECS.codice_valore, 'invoice', `${pointer}/item_code`, `${path}/CodiceArticolo[1]/CodiceValore`))]),
    el('Descrizione', r.text(line.description, FATTURAPA_TEXT_FIELDS.descrizione, 'invoice', `${pointer}/description`, `${path}/Descrizione`)),
    line.quantity === undefined ? undefined : el('Quantita', r.decimal(line.quantity, 'quantity', 'invoice', `${pointer}/quantity`, `${path}/Quantita`)),
    line.unit === undefined ? undefined : el('UnitaMisura', r.text(line.unit, TEXT_SPECS.unita_misura, 'invoice', `${pointer}/unit`, `${path}/UnitaMisura`)),
    opt('DataInizioPeriodo', line.period?.from),
    opt('DataFinePeriodo', line.period?.to),
    el('PrezzoUnitario', r.decimal(line.unit_price, 'amount8', 'invoice', `${pointer}/unit_price`, `${path}/PrezzoUnitario`)),
    (line.discounts ?? []).map((discount, d) => el('ScontoMaggiorazione', [
      el('Tipo', 'SC'),
      discount.percent === undefined ? undefined : el('Percentuale', r.decimal(discount.percent, 'rate', 'invoice', `${pointer}/discounts/${d}/percent`, `${path}/ScontoMaggiorazione[${d + 1}]/Percentuale`)),
      discount.amount === undefined ? undefined : el('Importo', r.decimal(discount.amount, 'amount8', 'invoice', `${pointer}/discounts/${d}/amount`, `${path}/ScontoMaggiorazione[${d + 1}]/Importo`)),
    ])),
    el('PrezzoTotale', r.decimal(line.amount, 'amount8', 'invoice', `${pointer}/amount`, `${path}/PrezzoTotale`)),
    el('AliquotaIVA', r.decimal(line.vat.rate, 'rate', 'invoice', `${pointer}/vat/rate`, `${path}/AliquotaIVA`)),
    opt('Natura', line.vat.nature),
    extras.map((extra, e) => el('AltriDatiGestionali', [
      el('TipoDato', r.text(extra.type, TEXT_SPECS.tipo_dato, 'invoice', `/altri_dati_gestionali/${e}/type`, `${path}/AltriDatiGestionali[${e + 1}]/TipoDato`)),
      extra.text === undefined ? undefined : el('RiferimentoTesto', r.text(extra.text, TEXT_SPECS.riferimento_testo, 'invoice', `/altri_dati_gestionali/${e}/text`, `${path}/AltriDatiGestionali[${e + 1}]/RiferimentoTesto`)),
      extra.number === undefined ? undefined : el('RiferimentoNumero', r.decimal(extra.number, 'amount8', 'invoice', `/altri_dati_gestionali/${e}/number`, `${path}/AltriDatiGestionali[${e + 1}]/RiferimentoNumero`)),
      opt('RiferimentoData', extra.date),
    ])),
  ]);
}

function riepilogo(r: Renderer, invoice: Invoice): XmlElement[] {
  return invoice.vat_summary.map((entry, index) => {
    const path = `${B}/DatiBeniServizi/DatiRiepilogo[${index + 1}]`;
    const pointer = `/vat_summary/${index}`;
    return el('DatiRiepilogo', [
      el('AliquotaIVA', r.decimal(entry.rate, 'rate', 'invoice', `${pointer}/rate`, `${path}/AliquotaIVA`)),
      opt('Natura', entry.nature),
      el('ImponibileImporto', r.decimal(entry.taxable_amount, 'amount2', 'invoice', `${pointer}/taxable_amount`, `${path}/ImponibileImporto`)),
      el('Imposta', r.decimal(entry.vat_amount, 'amount2', 'invoice', `${pointer}/vat_amount`, `${path}/Imposta`)),
      opt('EsigibilitaIVA', entry.esigibilita),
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
  return el('DatiPagamento', [
    // One instalment for the whole amount is TP02 (pagamento completo).
    el('CondizioniPagamento', payment.terms ?? 'TP02'),
    el('DettaglioPagamento', [
      el('ModalitaPagamento', payment.method),
      opt('DataScadenzaPagamento', payment.due_date),
      el('ImportoPagamento', r.decimal(payment.amount, 'amount2', 'invoice', '/payment/amount', `${path}/DettaglioPagamento[1]/ImportoPagamento`)),
      opt('IBAN', payment.iban),
    ]),
  ]);
}

/** Renders a derived invoice as FatturaPA FPR12. Fails with pointed errors rather than emit an invalid document. */
export function renderInvoice(input: RenderInput): RenderResult {
  const r = new Renderer();
  const { invoice, issuer, number } = input;
  if (invoice.sdi_blocked || invoice.document_channel !== 'sdi') r.issue('render.sdi_blocked', 'error', 'invoice', '/document_channel');
  if (invoice.customer_details.type === 'public_administration') r.issue('render.public_administration', 'error', 'invoice', '/customer_details/type');
  for (const key of Object.keys(invoice.fatturapa_overrides ?? {})) r.issue('render.overrides_pending', 'error', 'invoice', `/fatturapa_overrides/${key}`);
  if (!NUMERO.test(number) || !/\d/.test(number)) r.issue('render.number_invalid', 'error', 'render', '/number', `${B}/DatiGenerali/DatiGeneraliDocumento/Numero`);
  if (invoice.tax_regime !== issuer.tax_regime) r.issue('render.regime_mismatch', 'error', 'invoice', '/tax_regime', `${H}/CedentePrestatore/DatiAnagrafici/RegimeFiscale`, { invoice: invoice.tax_regime, profile: issuer.tax_regime });

  let transmitter: XmlElement[] = [];
  try {
    transmitter = transmitterElements(transmitterFor(input.transmission ?? { kind: 'neutral' }, { issuer_tax_code: issuer.identity.tax_code, number }));
  } catch (error) {
    if (!(error instanceof TransmissionProfileError)) throw error;
    r.issue('render.transmission_invalid', 'error', 'render', '/transmission', `${H}/DatiTrasmissione`, { reason: error.reason });
  }
  const delivery = invoice.delivery;
  const tree = el('p:FatturaElettronica', [
    el('FatturaElettronicaHeader', [
      el('DatiTrasmissione', [
        transmitter,
        el('FormatoTrasmissione', 'FPR12'),
        el('CodiceDestinatario', r.code(delivery.recipient_code, CODES.recipient, 'invoice', '/delivery/recipient_code', `${H}/DatiTrasmissione/CodiceDestinatario`)),
        opt('PECDestinatario', delivery.pec),
      ]),
      cedente(r, issuer, invoice.tax_regime),
      cessionario(r, invoice),
    ]),
    el('FatturaElettronicaBody', [
      el('DatiGenerali', [
        datiGeneraliDocumento(r, invoice, number, input.mode),
        invoice.references?.purchase_order ? documentReference('DatiOrdineAcquisto', invoice.references.purchase_order) : undefined,
        invoice.references?.contract ? documentReference('DatiContratto', invoice.references.contract) : undefined,
        invoice.references?.agreement ? documentReference('DatiConvenzione', invoice.references.agreement) : undefined,
        invoice.related_document ? el('DatiFattureCollegate', [el('IdDocumento', invoice.related_document.number), el('Data', invoice.related_document.date)]) : undefined,
      ]),
      el('DatiBeniServizi', [invoice.lines.map((_line, index) => lineElement(r, invoice, index)), riepilogo(r, invoice)]),
      pagamento(r, invoice),
    ]),
  ], { 'xmlns:p': FATTURAPA_NAMESPACE, versione: 'FPR12', SistemaEmittente: SISTEMA_EMITTENTE });

  if (r.errors.length > 0) return { ok: false, errors: r.errors, warnings: r.warnings, changes: r.changes };
  return { ok: true, xml: serializeXml(tree), tree, warnings: r.warnings, changes: r.changes };
}

/** True when a document carries the test-mode Causale marker (for the last-line invariant of a live send, plan §3.4). */
export function hasTestModeMarker(root: XmlElement): boolean {
  const visit = (node: XmlElement): boolean => (node.name === 'Causale' && node.text === TEST_MODE_CAUSALE) || (node.children ?? []).some(visit);
  return visit(root);
}

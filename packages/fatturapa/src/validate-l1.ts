/**
 * L1, the SdI-equivalent content checks, and L2, the identifier checksums (plan §3.5): every check of
 * the Elenco controlli 2.1 and Allegato A 1.10 that needs no AdE database [R:fatturapa-sdi-rules §7].
 *
 * - The rule ID is the SdI error code (`code` and `sdi_code` are equal); each issue carries the IT/EN
 *   description and hint of the rule (`SDI_RULES`), the FatturaPA path of the element with the index of
 *   repeated elements, and, when the caller passes the renderer's `pointers`, the JSON pointer of the field.
 * - L2 checks the identifier **as written**: a valid number with spaces or lower-case letters fails, since
 *   SdI looks the literal value up in the tax registry.
 * - The arithmetic checks mirror SdI's algorithms and tolerances exactly: 00423 and 00421 pass when the
 *   difference from the exact value is under 0.01, 00422 when it is under 1.00 per VAT rate. They compare
 *   with the exact (unrounded) value, in BigInt fixed point. OpenFatture **generates** with zero tolerance.
 * - 00471 uses the broader document-type list of Allegato A (plan §3.5), and checks what the file says:
 *   SdI also derives the customer's VAT number from the tax registry when only a codice fiscale is given.
 * - 00002 and 00404 need the files and invoices already sent: the caller passes its own registry. The 00404
 *   key is the supplier's, or the customer's for SoggettoEmittente CC and for TD16–TD20, TD22, TD23, TD28 and
 *   TD29 (ordinary invoices), as Allegato A 1.10 §2.4 says.
 * - It reads ordinary (FPR12, FPA12) and simplified (FSM10) documents, and never throws on a document
 *   that fails the schema: a missing or unreadable element simply skips the checks that need it, so a
 *   schema error never produces a second, arithmetic one.
 * - Every check is linear in the size of the document (the pipeline runs L1 on content the schema check may
 *   not have covered), and numbers are read only in their XSD decimal shape.
 */
import { todayInRome, validateCodiceFiscale, validatePartitaIva, type BilingualText, type CivilDate, type IdentifierCheck } from '@openfatture/domain';
import { parseFileName } from './filename.js';
import { MAX_INVOICE_FILE_BYTES } from './libxml.js';
import type { RenderTarget } from './render.js';
import { ruleSourceOn, sdiRule, type RuleLayer } from './rules.js';
import { childAt, childrenOf, located, localName, textAt, type Located, type XmlElement } from './xml.js';

/**
 * One finding of L0, L1 or L2. Field names follow `RenderIssue` and the problem+json `errors[]` of the API
 * (plan §2.2): `pointer`, `code`, `sdi_code`, `fatturapa_path`, `hint`.
 */
export interface ValidationIssue {
  /** The rule ID: the SdI error code, equal to `sdi_code`. */
  readonly code: string;
  readonly sdi_code: string;
  readonly layer: RuleLayer;
  readonly severity: 'error';
  /**
   * The FatturaPA path of the element (`/FatturaElettronica/FatturaElettronicaBody[1]/DatiBeniServizi/DettaglioLinee[2]/PrezzoTotale`),
   * indexed on every repeatable element. Absent for a file-level issue (00001–00003, a file that cannot be parsed).
   */
  readonly fatturapa_path?: string;
  /** The JSON pointer of the field, when the caller passed the renderer's `pointers`; `target` says what it points into. */
  readonly pointer?: string;
  readonly target?: RenderTarget;
  readonly message: BilingualText;
  /** For a schema error, what exactly is wrong (`XSD_REASONS`), in IT and EN. */
  readonly detail?: BilingualText;
  readonly hint: BilingualText;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly source_url: string;
}

/**
 * The uniqueness key of 00404: the party that owns the numbering (supplier, or customer for CC and the
 * self-invoice types), number and year (or date with Art73), and the document type.
 */
export interface InvoiceKey {
  /** IdPaese + IdCodice of the party that owns the numbering. */
  readonly supplier: string;
  readonly number: string;
  readonly year: number;
  /** Set when Art73 = SI: the full date takes the place of the year. */
  readonly date?: string;
  readonly document_type: string;
  /** A credit note (TD04, or TD08 in a simplified invoice) collides only with a document of its own type. */
  readonly credit_note: boolean;
}

export interface L1Context {
  /** The (expected) SdI reception date, Europe/Rome, for 00403. Default: today. */
  readonly reception_date?: CivilDate;
  /** The file as it will be sent, for 00001 and 00003. */
  readonly file?: { readonly name?: string; readonly size?: number; readonly max_bytes?: number };
  /** True when a file with this name was already sent (00002), from the caller's own registry. */
  readonly file_name_used?: (name: string) => boolean;
  /** True when a document with this key was already sent and not rejected (00404), from the caller's own registry. */
  readonly invoice_registered?: (key: InvoiceKey) => boolean;
}

export function validationIssue(code: string, path: string | undefined, params?: Record<string, unknown>, detail?: BilingualText, reception?: CivilDate): ValidationIssue {
  const definition = sdiRule(code);
  return {
    code, sdi_code: code, layer: definition.layer, severity: 'error', ...(path ? { fatturapa_path: path } : {}), message: definition.description, ...(detail ? { detail } : {}),
    hint: definition.fix, ...(params ? { params } : {}), source_url: reception ? ruleSourceOn(definition.source_url, reception) : definition.source_url,
  };
}

// ---------------------------------------------------------------------------------------------
// Fixed-point decimals: 24 decimal places, exact for every FatturaPA value (at most 8 decimals)
// ---------------------------------------------------------------------------------------------

const SCALE = 10n ** 24n;
const CENT = SCALE / 100n;
const EURO = SCALE;
const HUNDRED = 100n * SCALE;

/** A decimal in the XSD shape of the FatturaPA amounts, quantities and rates (at most 12 integer digits and 8 decimals), or `undefined`. */
function fixed(value: string | undefined): bigint | undefined {
  const match = value === undefined || value.length > 64 ? null : /^\s*([-+]?)(\d{1,12})(?:\.(\d{1,8}))?\s*$/.exec(value);
  if (!match) return undefined;
  const units = BigInt(match[2]!) * SCALE + BigInt((match[3] ?? '').padEnd(24, '0'));
  return match[1] === '-' ? -units : units;
}
const mul = (a: bigint, b: bigint) => (a * b) / SCALE;
const abs = (value: bigint) => (value < 0n ? -value : value);
const show = (value: bigint) => {
  const sign = value < 0n ? '-' : '';
  const units = abs(value);
  return `${sign}${units / SCALE}.${(units % SCALE).toString().padStart(24, '0').slice(0, 8).replace(/0{1,6}$/, '')}`;
};

// ---------------------------------------------------------------------------------------------
// Document-type lists [R:fatturapa-sdi-rules §7, Appendix A]
// ---------------------------------------------------------------------------------------------

/** 00471, the broader Allegato A list (plus TD07 for simplified invoices). */
const MUST_DIFFER = new Set(['TD01', 'TD02', 'TD03', 'TD06', 'TD07', 'TD16', 'TD17', 'TD18', 'TD19', 'TD20', 'TD24', 'TD25', 'TD28', 'TD29']);
const MUST_EQUAL = new Set(['TD21', 'TD27']);
const FOREIGN_SUPPLIER_ONLY = new Set(['TD17', 'TD18', 'TD19', 'TD28']);
const CUSTOMER_VAT_REQUIRED = new Set(['TD16', 'TD17', 'TD18', 'TD19', 'TD20', 'TD22', 'TD23', 'TD28', 'TD29']);
/** 00404 is keyed on the customer for these types (ordinary invoices only) [Allegato A 1.10 §2.4]. */
const CUSTOMER_KEYED = CUSTOMER_VAT_REQUIRED;
const GENERIC_NATURES = new Set(['N2', 'N3', 'N6']);
const GENERIC_NATURES_SIMPLIFIED = new Set(['N2', 'N3']);
const SDI_MAILBOX = /^sdi\d{2}@pec\.fatturapa\.it\.?$/i;
/** 00460: the simplified-invoice ceiling, and the regimes exempt from it. */
const SIMPLIFIED_CEILING = 400n * SCALE;
const SIMPLIFIED_CEILING_EXEMPT = new Set(['RF19', 'RF20']);

interface Party {
  readonly vat?: { readonly country?: string; readonly id?: string; readonly at: Located };
  readonly tax_code?: { readonly value: string; readonly at: Located };
  readonly at?: Located;
}

function identity(anagrafici: Located | undefined, vatHolder = anagrafici): Party {
  const vat = childAt(vatHolder, 'IdFiscaleIVA');
  const taxCode = childAt(anagrafici, 'CodiceFiscale');
  return {
    ...(vat ? { vat: { country: textAt(vat, 'IdPaese'), id: textAt(vat, 'IdCodice'), at: vat } } : {}),
    ...(taxCode?.node.text !== undefined ? { tax_code: { value: taxCode.node.text, at: taxCode } } : {}),
    ...(anagrafici ? { at: anagrafici } : {}),
  };
}
const vatKey = (party: Party) => (party.vat?.country && party.vat.id ? `${party.vat.country}${party.vat.id}` : undefined);

/** L2: the identifier as written. A valid number with spaces or lower-case letters fails (`not_normalized`). */
function identifierFailure(check: IdentifierCheck, raw: string | undefined): string | undefined {
  if (!check.valid) return check.reason;
  return check.normalized === raw ? undefined : 'not_normalized';
}
const vatFailure = (raw: string | undefined) => identifierFailure(validatePartitaIva(raw), raw);
const taxCodeFailure = (raw: string | undefined) => identifierFailure(validateCodiceFiscale(raw), raw);

/** Runs L1 and L2 on a FatturaPA document (`FatturaElettronica` or `FatturaElettronicaSemplificata`). */
export function validateL1(root: XmlElement, context: L1Context = {}): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const doc = located(root);
  const simplified = localName(root.name) === 'FatturaElettronicaSemplificata';
  const reception = context.reception_date ?? todayInRome();
  const add = (code: string, path: string, params?: Record<string, unknown>) => issues.push(validationIssue(code, path, params, undefined, reception));

  // L0: the file (00001, 00002, 00003)
  // The file name carries the transmitter's codice fiscale: only the reason is reported, never the name.
  if (context.file?.name !== undefined) {
    const parsed = parseFileName(context.file.name);
    if (!parsed.valid) add('00001', '', { reason: parsed.reason });
    else if (context.file_name_used?.(context.file.name)) add('00002', '');
  }
  if (context.file?.size !== undefined && context.file.size > (context.file.max_bytes ?? MAX_INVOICE_FILE_BYTES)) add('00003', '', { size: context.file.size, max_bytes: context.file.max_bytes ?? MAX_INVOICE_FILE_BYTES });

  // Header
  const header = childAt(doc, 'FatturaElettronicaHeader');
  const transmission = childAt(header, 'DatiTrasmissione');
  const format = textAt(transmission, 'FormatoTrasmissione');
  const version = root.attributes?.versione;
  const formatAt = childAt(transmission, 'FormatoTrasmissione');
  if (format !== undefined && version !== undefined && format !== version) add('00428', formatAt!.path, { versione: version, formato: format });
  const recipient = childAt(transmission, 'CodiceDestinatario');
  const recipientCode = recipient?.node.text;
  if (recipient && recipientCode !== undefined && format !== undefined && (format === 'FPA12' ? recipientCode.length === 7 : recipientCode.length === 6)) add('00427', recipient.path, { formato: format, length: recipientCode.length });
  const pec = childAt(transmission, 'PECDestinatario');
  if (pec?.node.text !== undefined && SDI_MAILBOX.test(pec.node.text.trim())) add('00330', pec.path);
  const transmitter = childAt(transmission, 'IdTrasmittente');
  const transmitterFailure = textAt(transmitter, 'IdPaese') === 'IT' ? taxCodeFailure(textAt(transmitter, 'IdCodice')) : undefined;
  if (transmitterFailure) add('00300', `${transmitter!.path}/IdCodice`, { reason: transmitterFailure });

  const supplierNode = childAt(header, 'CedentePrestatore');
  const supplier = simplified ? identity(supplierNode) : identity(childAt(supplierNode, 'DatiAnagrafici'));
  const customerNode = childAt(header, 'CessionarioCommittente');
  const customer = simplified ? identity(childAt(customerNode, 'IdentificativiFiscali')) : identity(childAt(customerNode, 'DatiAnagrafici'));
  const regime = simplified ? textAt(supplierNode, 'RegimeFiscale') : textAt(supplierNode, 'DatiAnagrafici', 'RegimeFiscale');

  // L2: identifier checksums (00301-00306), on the value as written; SdI also checks the tax registry
  const l2 = (code: string, path: string, failure: string | undefined) => { if (failure) add(code, path, { reason: failure }); };
  if (supplier.vat?.country === 'IT') l2('00301', `${supplier.vat.at.path}/IdCodice`, vatFailure(supplier.vat.id));
  if (supplier.tax_code) l2('00302', supplier.tax_code.at.path, taxCodeFailure(supplier.tax_code.value));
  const representative = simplified ? childAt(supplierNode, 'RappresentanteFiscale') : childAt(header, 'RappresentanteFiscale', 'DatiAnagrafici');
  const representativeVat = childAt(representative, 'IdFiscaleIVA');
  if (textAt(representativeVat, 'IdPaese') === 'IT') l2('00303', `${representativeVat!.path}/IdCodice`, vatFailure(textAt(representativeVat, 'IdCodice')));
  const customerRepresentativeVat = childAt(customerNode, simplified ? 'AltriDatiIdentificativi' : 'RappresentanteFiscale', ...(simplified ? ['RappresentanteFiscale', 'IdFiscaleIVA'] : ['IdFiscaleIVA']));
  if (textAt(customerRepresentativeVat, 'IdPaese') === 'IT') l2('00303', `${customerRepresentativeVat!.path}/IdCodice`, vatFailure(textAt(customerRepresentativeVat, 'IdCodice')));
  const representativeTaxCode = childAt(representative, 'CodiceFiscale');
  if (representativeTaxCode?.node.text !== undefined) l2('00304', representativeTaxCode.path, taxCodeFailure(representativeTaxCode.node.text));
  if (customer.vat?.country === 'IT') l2('00305', `${customer.vat.at.path}/IdCodice`, vatFailure(customer.vat.id));
  if (!customer.vat && customer.tax_code) l2('00306', customer.tax_code.at.path, taxCodeFailure(customer.tax_code.value));

  // L1: parties
  if (customer.at && !customer.vat && !customer.tax_code) add('00417', customer.at.path);
  if (!simplified && format === 'FPR12' && recipient && recipientCode === 'XXXXXXX' && !(customer.vat?.country && customer.vat.country !== 'IT')) add('00313', recipient.path);
  if (supplier.vat?.country && supplier.vat.country !== 'IT' && customer.vat?.country && customer.vat.country !== 'IT') add('00476', `${customer.vat.at.path}/IdPaese`);

  const bodies = childrenOf(doc, 'FatturaElettronicaBody');
  const issuedByCustomer = textAt(header, 'SoggettoEmittente') === 'CC';
  const batch = new BatchKeys();
  for (const body of bodies) {
    const general = childAt(body, 'DatiGenerali', 'DatiGeneraliDocumento');
    const type = textAt(general, 'TipoDocumento') ?? '';
    const date = textAt(general, 'Data');
    const numberAt = childAt(general, 'Numero');
    const number = numberAt?.node.text;
    if (date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(date) && date > reception) add('00403', childAt(general, 'Data')!.path, { date, reception_date: reception });
    if (number !== undefined && !/\d/.test(number)) add('00425', numberAt!.path);
    // 00404 is keyed on whoever owns the numbering: the customer for CC and the self-invoice types [Allegato A 1.10 §2.4].
    const owner = issuedByCustomer || (!simplified && CUSTOMER_KEYED.has(type)) ? customer : supplier;
    if (number !== undefined && date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const art73 = !simplified && textAt(general, 'Art73') === 'SI';
      const key: InvoiceKey = { supplier: vatKey(owner) ?? '', number, year: Number(date.slice(0, 4)), ...(art73 ? { date } : {}), document_type: type, credit_note: type === (simplified ? 'TD08' : 'TD04') };
      if (batch.duplicate(key)) add('00409', numberAt!.path, { number });
      if (context.invoice_registered?.(key)) add('00404', numberAt!.path, { number, year: key.year });
    }

    // Parties by document type
    const supplierId = vatKey(supplier);
    const customerIds = [vatKey(customer), customer.tax_code?.value].filter((value): value is string => value !== undefined);
    const sameParty = supplierId !== undefined && (customerIds.includes(supplierId) || (supplier.vat?.id !== undefined && supplier.vat.country === 'IT' && customerIds.includes(supplier.vat.id)) || (supplier.tax_code !== undefined && customer.tax_code?.value === supplier.tax_code.value));
    const typeAt = childAt(general, 'TipoDocumento')?.path ?? body.path;
    if (MUST_DIFFER.has(type) && sameParty) add('00471', typeAt, { document_type: type });
    if (!simplified && MUST_EQUAL.has(type) && supplierId !== undefined && vatKey(customer) !== supplierId) add('00472', typeAt, { document_type: type });
    if (!simplified && supplier.vat?.country && ((FOREIGN_SUPPLIER_ONLY.has(type) && supplier.vat.country === 'IT') || (type === 'TD29' && supplier.vat.country !== 'IT'))) add('00473', `${supplier.vat.at.path}/IdPaese`, { document_type: type });
    if (!simplified && CUSTOMER_VAT_REQUIRED.has(type) && !customer.vat) add('00475', customer.at?.path ?? typeAt, { document_type: type });

    if (simplified) checkSimplifiedBody(body, general, regime, add);
    else checkOrdinaryBody(body, general, type, add);
  }
  return issues;
}

type Add = (code: string, path: string, params?: Record<string, unknown>) => void;

/**
 * 00409, duplicates inside the batch, in one pass (Elenco controlli 2.1): two documents collide on the same
 * number and year, or on the same number and date when **both** have Art73 = SI (a document without Art73 is
 * always compared by year); a credit note (TD04, TD08 in a simplified invoice) collides only with its own type.
 */
class BatchKeys {
  private readonly byYear = new Map<string, { readonly withoutArt73: boolean }>();
  private readonly byDate = new Set<string>();

  /** True when `key` collides with a document seen before; then records it. */
  duplicate(key: InvoiceKey): boolean {
    const group = `${key.credit_note ? key.document_type : '*'}|${key.number}`;
    const yearKey = `${group}|${key.year}`;
    const art73 = key.date !== undefined;
    const before = this.byYear.get(yearKey);
    const duplicate = (before !== undefined && (!art73 || before.withoutArt73)) || (art73 && this.byDate.has(`${group}|${key.date}`));
    this.byYear.set(yearKey, { withoutArt73: (before?.withoutArt73 ?? false) || !art73 });
    if (art73) this.byDate.add(`${group}|${key.date}`);
    return duplicate;
  }
}

function checkSimplifiedBody(body: Located, general: Located | undefined, regime: string | undefined, add: Add) {
  let total = 0n;
  let readable = true;
  for (const item of childrenOf(body, 'DatiBeniServizi')) {
    const amount = fixed(textAt(item, 'Importo'));
    if (amount === undefined) readable = false;
    else total += amount;
    const nature = childAt(item, 'Natura');
    if (nature?.node.text !== undefined && GENERIC_NATURES_SIMPLIFIED.has(nature.node.text)) add('00445', nature.path, { natura: nature.node.text });
  }
  // 00418: dated before the invoice it corrects (2.1.2.2 DataFR) [Allegato A 1.10]
  const date = textAt(general, 'Data');
  const correctedDate = childAt(body, 'DatiGenerali', 'DatiFatturaRettificata', 'DataFR');
  if (date !== undefined && correctedDate?.node.text !== undefined && date < correctedDate.node.text) add('00418', correctedDate.path, { date, related_date: correctedDate.node.text });
  const corrected = childAt(body, 'DatiGenerali', 'DatiFatturaRettificata') !== undefined;
  if (readable && total > SIMPLIFIED_CEILING && !corrected && !SIMPLIFIED_CEILING_EXEMPT.has(regime ?? '')) add('00460', body.path, { total: show(total) });
}

interface RateEntry { readonly rate?: bigint; readonly nature?: string; readonly at: Located }

function checkOrdinaryBody(body: Located, general: Located | undefined, type: string, add: Add) {
  const date = textAt(general, 'Data');
  const td16 = type === 'TD16';

  // 00418: a credit note dated before the invoice it corrects
  if (type === 'TD04' && date !== undefined) {
    for (const related of childrenOf(childAt(body, 'DatiGenerali'), 'DatiFattureCollegate')) {
      const relatedDate = childAt(related, 'Data');
      if (relatedDate?.node.text !== undefined && date < relatedDate.node.text) add('00418', relatedDate.path, { date, related_date: relatedDate.node.text });
    }
  }

  // Withholding (00411, 00415) and discounts (00437, 00438)
  const hasWithholding = childrenOf(general, 'DatiRitenuta').length > 0;
  for (const discount of childrenOf(general, 'ScontoMaggiorazione')) if (childAt(discount, 'Tipo') && !childAt(discount, 'Percentuale') && !childAt(discount, 'Importo')) add('00437', discount.path);

  const goods = childAt(body, 'DatiBeniServizi');
  const lines = childrenOf(goods, 'DettaglioLinee');
  const cassa = childrenOf(general, 'DatiCassaPrevidenziale');
  const summaries = childrenOf(goods, 'DatiRiepilogo');
  const entry = (node: Located): RateEntry => {
    const nature = textAt(node, 'Natura');
    const rate = fixed(textAt(node, 'AliquotaIVA'));
    return { ...(rate !== undefined ? { rate } : {}), ...(nature !== undefined ? { nature } : {}), at: node };
  };
  const natureCheck = (item: RateEntry, missing: string, present: string, allowNonZero = false) => {
    if (item.rate === undefined) return;
    if (item.rate === 0n && item.nature === undefined) add(missing, `${item.at.path}/AliquotaIVA`);
    if (item.rate !== 0n && item.nature !== undefined && !allowNonZero) add(present, `${item.at.path}/Natura`, { natura: item.nature });
  };
  const rateCheck = (item: RateEntry) => { if (item.rate !== undefined && item.rate !== 0n && item.rate < EURO) add('00424', `${item.at.path}/AliquotaIVA`, { aliquota: show(item.rate) }); };
  const genericCheck = (item: RateEntry) => { if (item.nature !== undefined && GENERIC_NATURES.has(item.nature)) add('00445', `${item.at.path}/Natura`, { natura: item.nature }); };

  const cassaEntries = cassa.map(entry);
  for (const [index, item] of cassaEntries.entries()) {
    natureCheck(item, '00413', '00414');
    rateCheck(item);
    genericCheck(item);
    if (textAt(cassa[index], 'Ritenuta') === 'SI' && !hasWithholding) add('00415', `${cassa[index]!.path}/Ritenuta`);
  }
  const lineEntries = lines.map(entry);
  for (const [index, item] of lineEntries.entries()) {
    const line = lines[index]!;
    natureCheck(item, '00400', '00401', td16);
    rateCheck(item);
    genericCheck(item);
    if (textAt(line, 'Ritenuta') === 'SI' && !hasWithholding) add('00411', `${line.path}/Ritenuta`);
    if (type === 'TD21' && item.rate === 0n) add('00474', `${line.path}/AliquotaIVA`);
    for (const discount of childrenOf(line, 'ScontoMaggiorazione')) if (childAt(discount, 'Tipo') && !childAt(discount, 'Percentuale') && !childAt(discount, 'Importo')) add('00438', discount.path);
    checkLineTotal(line, add);
  }
  const summaryEntries = summaries.map(entry);
  for (const [index, item] of summaryEntries.entries()) {
    natureCheck(item, '00429', '00430', td16);
    rateCheck(item);
    genericCheck(item);
    if (textAt(summaries[index], 'EsigibilitaIVA') === 'S' && item.nature?.startsWith('N6')) add('00420', `${item.at.path}/Natura`, { natura: item.nature });
    // 00421: Imposta = rate × ImponibileImporto / 100, within 0.01 of the exact value
    const taxable = fixed(textAt(summaries[index], 'ImponibileImporto'));
    const tax = fixed(textAt(summaries[index], 'Imposta'));
    if (item.rate !== undefined && taxable !== undefined && tax !== undefined) {
      const expected = (item.rate * taxable) / HUNDRED;
      if (abs(tax - expected) >= CENT) add('00421', `${item.at.path}/Imposta`, { expected: show(expected), found: show(tax) });
    }
  }

  // Summary coverage: 00419, 00443, 00444
  const used = [...cassaEntries, ...lineEntries];
  const distinctRates = new Set(used.flatMap(item => (item.rate === undefined ? [] : [item.rate])));
  const summaryRates = new Set(summaryEntries.flatMap(item => (item.rate === undefined ? [] : [item.rate])));
  const summaryNatures = new Set(summaryEntries.flatMap(item => (item.nature === undefined ? [] : [item.nature])));
  if (goods && summaries.length < distinctRates.size) add('00419', goods.path, { rates: distinctRates.size, summaries: summaries.length });
  for (const item of used) {
    if (item.rate !== undefined && !summaryRates.has(item.rate)) add('00443', `${item.at.path}/AliquotaIVA`, { aliquota: show(item.rate) });
    if (item.nature !== undefined && !summaryNatures.has(item.nature)) add('00444', `${item.at.path}/Natura`, { natura: item.nature });
  }

  // 00422: per distinct rate of the lines and the contributions, within 1.00, in one pass over each list.
  // A rate with an unreadable operand is skipped: the schema error already reports it.
  const totals = new Map<bigint, { declared: bigint; expected: bigint; unreadable: boolean; first?: Located }>();
  for (const rate of distinctRates) totals.set(rate, { declared: 0n, expected: 0n, unreadable: false });
  const accumulate = (nodes: readonly Located[], entries: readonly RateEntry[], element: string, into: 'declared' | 'expected', optional = false) => {
    for (const [index, item] of entries.entries()) {
      const bucket = item.rate === undefined ? undefined : totals.get(item.rate);
      if (!bucket) continue;
      const raw = textAt(nodes[index], element);
      if (raw === undefined && optional) continue;
      const value = fixed(raw);
      if (value === undefined) bucket.unreadable = true;
      else bucket[into] += value;
    }
  };
  accumulate(lines, lineEntries, 'PrezzoTotale', 'expected');
  accumulate(cassa, cassaEntries, 'ImportoContributoCassa', 'expected');
  accumulate(summaries, summaryEntries, 'Arrotondamento', 'expected', true);
  accumulate(summaries, summaryEntries, 'ImponibileImporto', 'declared');
  for (const item of summaryEntries) {
    const bucket = item.rate === undefined ? undefined : totals.get(item.rate);
    if (bucket && !bucket.first) bucket.first = item.at;
  }
  for (const [rate, bucket] of totals) {
    if (bucket.unreadable || abs(bucket.declared - bucket.expected) < EURO) continue;
    add('00422', bucket.first ? `${bucket.first.path}/ImponibileImporto` : goods!.path, { aliquota: show(rate), expected: show(bucket.expected), found: show(bucket.declared) });
  }
}

/** 00423: (PrezzoUnitario ± discounts and surcharges in cascade) × Quantita, within 0.01 of the exact value. */
function checkLineTotal(line: Located, add: Add) {
  const unitPrice = fixed(textAt(line, 'PrezzoUnitario'));
  const total = fixed(textAt(line, 'PrezzoTotale'));
  if (unitPrice === undefined || total === undefined) return;
  const quantityText = textAt(line, 'Quantita');
  const quantity = quantityText === undefined ? SCALE : fixed(quantityText);
  if (quantity === undefined) return;
  let price = unitPrice;
  for (const block of childrenOf(line, 'ScontoMaggiorazione')) {
    const kind = textAt(block, 'Tipo');
    const amountText = textAt(block, 'Importo');
    const percentText = textAt(block, 'Percentuale');
    const amount = fixed(amountText);
    const percent = fixed(percentText);
    // An unreadable discount: the schema error reports it, and the expected total cannot be known.
    if ((amountText !== undefined && amount === undefined) || (percentText !== undefined && percent === undefined)) return;
    // With both an amount and a percentage, only the amount counts.
    const change = amount !== undefined ? amount : percent !== undefined ? (price * percent) / HUNDRED : 0n;
    if (kind === 'SC') price -= change;
    else if (kind === 'MG') price += change;
  }
  const expected = mul(price, quantity);
  if (abs(total - expected) >= CENT) add('00423', `${line.path}/PrezzoTotale`, { expected: show(expected), found: show(total) });
}

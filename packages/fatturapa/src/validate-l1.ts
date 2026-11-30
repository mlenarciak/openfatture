/**
 * L1, the SdI-equivalent content checks, and L2, the identifier checksums (plan §3.5): every check of
 * the Elenco controlli 2.1 and Allegato A 1.10 that needs no AdE database [R:fatturapa-sdi-rules §7].
 *
 * - The rule ID is the SdI error code; each issue carries the IT/EN description and fix of the rule
 *   (`SDI_RULES`) and the FatturaPA path of the element, with the index of repeated elements.
 * - The arithmetic checks mirror SdI's algorithms and tolerances exactly: 00423 and 00421 pass when the
 *   difference from the exact value is under 0.01, 00422 when it is under 1.00 per VAT rate. They compare
 *   with the exact (unrounded) value, in BigInt fixed point. OpenFatture **generates** with zero tolerance.
 * - 00471 uses the broader document-type list of Allegato A (plan §3.5), and checks what the file says:
 *   SdI also derives the customer's VAT number from the tax registry when only a codice fiscale is given.
 * - 00002 and 00404 need the files and invoices already sent: the caller passes its own registry.
 * - It reads ordinary (FPR12, FPA12) and simplified (FSM10) documents, and never throws on a document
 *   that fails the schema: a missing element simply skips the checks that need it.
 */
import { todayInRome, validateCodiceFiscale, validatePartitaIva, type BilingualText, type CivilDate } from '@openfatture/domain';
import { parseFileName } from './filename.js';
import { MAX_INVOICE_FILE_BYTES } from './libxml.js';
import { sdiRule, type RuleLayer } from './rules.js';
import { childAt, childrenOf, located, localName, textAt, type Located, type XmlElement } from './xml.js';

export interface ValidationIssue {
  /** The SdI error code. */
  readonly code: string;
  readonly layer: RuleLayer;
  readonly severity: 'error';
  /** The FatturaPA path of the element (`/FatturaElettronica/FatturaElettronicaBody[1]/DatiBeniServizi/DettaglioLinee[2]/PrezzoTotale`). */
  readonly path: string;
  readonly message: BilingualText;
  readonly fix: BilingualText;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly source_url: string;
}

/** The uniqueness key of 00404: supplier, number and year (or date with Art73), and whether it is a TD04. */
export interface InvoiceKey {
  readonly supplier: string;
  readonly number: string;
  readonly year: number;
  /** Set when Art73 = SI: the full date takes the place of the year. */
  readonly date?: string;
  readonly document_type: string;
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

export function validationIssue(code: string, path: string, params?: Record<string, unknown>): ValidationIssue {
  const definition = sdiRule(code);
  return { code, layer: definition.layer, severity: 'error', path, message: definition.description, fix: definition.fix, ...(params ? { params } : {}), source_url: definition.source_url };
}

// ---------------------------------------------------------------------------------------------
// Fixed-point decimals: 24 decimal places, exact for every FatturaPA value (at most 8 decimals)
// ---------------------------------------------------------------------------------------------

const SCALE = 10n ** 24n;
const CENT = SCALE / 100n;
const EURO = SCALE;
const HUNDRED = 100n * SCALE;

function fixed(value: string | undefined): bigint | undefined {
  const match = value === undefined ? null : /^\s*([-+]?)(\d+)(?:\.(\d+))?\s*$/.exec(value);
  if (!match) return undefined;
  const units = BigInt(match[2]!) * SCALE + BigInt((match[3] ?? '').slice(0, 24).padEnd(24, '0'));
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

/** Runs L1 and L2 on a FatturaPA document (`FatturaElettronica` or `FatturaElettronicaSemplificata`). */
export function validateL1(root: XmlElement, context: L1Context = {}): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (code: string, path: string, params?: Record<string, unknown>) => issues.push(validationIssue(code, path, params));
  const doc = located(root);
  const simplified = localName(root.name) === 'FatturaElettronicaSemplificata';
  const reception = context.reception_date ?? todayInRome();

  // L0: the file (00001, 00002, 00003)
  if (context.file?.name !== undefined) {
    const parsed = parseFileName(context.file.name);
    if (!parsed.valid) add('00001', '', { file_name: context.file.name, reason: parsed.reason });
    else if (context.file_name_used?.(context.file.name)) add('00002', '', { file_name: context.file.name });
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
  if (textAt(transmitter, 'IdPaese') === 'IT' && !validateCodiceFiscale(textAt(transmitter, 'IdCodice')).valid) add('00300', `${transmitter!.path}/IdCodice`);

  const supplierNode = childAt(header, 'CedentePrestatore');
  const supplier = simplified ? identity(supplierNode) : identity(childAt(supplierNode, 'DatiAnagrafici'));
  const customerNode = childAt(header, 'CessionarioCommittente');
  const customer = simplified ? identity(childAt(customerNode, 'IdentificativiFiscali')) : identity(childAt(customerNode, 'DatiAnagrafici'));
  const regime = simplified ? textAt(supplierNode, 'RegimeFiscale') : textAt(supplierNode, 'DatiAnagrafici', 'RegimeFiscale');

  // L2: identifier checksums (00301-00306); SdI also checks the tax registry
  if (supplier.vat?.country === 'IT' && !validatePartitaIva(supplier.vat.id).valid) add('00301', `${supplier.vat.at.path}/IdCodice`);
  if (supplier.tax_code && !validateCodiceFiscale(supplier.tax_code.value).valid) add('00302', supplier.tax_code.at.path);
  const representative = simplified ? childAt(supplierNode, 'RappresentanteFiscale') : childAt(header, 'RappresentanteFiscale', 'DatiAnagrafici');
  const representativeVat = childAt(representative, 'IdFiscaleIVA');
  if (textAt(representativeVat, 'IdPaese') === 'IT' && !validatePartitaIva(textAt(representativeVat, 'IdCodice')).valid) add('00303', `${representativeVat!.path}/IdCodice`);
  const customerRepresentativeVat = childAt(customerNode, simplified ? 'AltriDatiIdentificativi' : 'RappresentanteFiscale', ...(simplified ? ['RappresentanteFiscale', 'IdFiscaleIVA'] : ['IdFiscaleIVA']));
  if (textAt(customerRepresentativeVat, 'IdPaese') === 'IT' && !validatePartitaIva(textAt(customerRepresentativeVat, 'IdCodice')).valid) add('00303', `${customerRepresentativeVat!.path}/IdCodice`);
  const representativeTaxCode = childAt(representative, 'CodiceFiscale');
  if (representativeTaxCode?.node.text !== undefined && !validateCodiceFiscale(representativeTaxCode.node.text).valid) add('00304', representativeTaxCode.path);
  if (customer.vat?.country === 'IT' && !validatePartitaIva(customer.vat.id).valid) add('00305', `${customer.vat.at.path}/IdCodice`);
  if (!customer.vat && customer.tax_code && !validateCodiceFiscale(customer.tax_code.value).valid) add('00306', customer.tax_code.at.path);

  // L1: parties
  if (customer.at && !customer.vat && !customer.tax_code) add('00417', customer.at.path);
  if (!simplified && format === 'FPR12' && recipient && recipientCode === 'XXXXXXX' && !(customer.vat?.country && customer.vat.country !== 'IT')) add('00313', recipient.path);
  if (supplier.vat?.country && supplier.vat.country !== 'IT' && customer.vat?.country && customer.vat.country !== 'IT') add('00476', `${customer.vat.at.path}/IdPaese`);

  const bodies = childrenOf(doc, 'FatturaElettronicaBody');
  const keys: Array<InvoiceKey & { at: Located }> = [];
  for (const body of bodies) {
    const general = childAt(body, 'DatiGenerali', 'DatiGeneraliDocumento');
    const type = textAt(general, 'TipoDocumento') ?? '';
    const date = textAt(general, 'Data');
    const numberAt = childAt(general, 'Numero');
    const number = numberAt?.node.text;
    if (date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(date) && date > reception) add('00403', childAt(general, 'Data')!.path, { date, reception_date: reception });
    if (number !== undefined && !/\d/.test(number)) add('00425', numberAt!.path);
    const supplierKey = vatKey(textAt(header, 'SoggettoEmittente') === 'CC' ? customer : supplier);
    if (number !== undefined && date !== undefined && /^\d{4}/.test(date)) {
      const key: InvoiceKey = { supplier: supplierKey ?? '', number, year: Number(date.slice(0, 4)), ...(textAt(general, 'Art73') === 'SI' ? { date } : {}), document_type: type };
      keys.push({ ...key, at: numberAt! });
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

    if (simplified) checkSimplifiedBody(body, regime, add);
    else checkOrdinaryBody(body, general, type, add);
  }

  // 00409: duplicates inside the batch (TD04 only collides with TD04)
  for (let i = 0; i < keys.length; i++) {
    for (let j = 0; j < i; j++) {
      const [a, b] = [keys[i]!, keys[j]!];
      const sameYearOrDate = a.date !== undefined || b.date !== undefined ? a.date === b.date : a.year === b.year;
      const td04 = a.document_type === 'TD04' || b.document_type === 'TD04';
      if (a.number === b.number && sameYearOrDate && (!td04 || a.document_type === b.document_type)) { add('00409', a.at.path, { number: a.number }); break; }
    }
  }
  return issues;
}

type Add = (code: string, path: string, params?: Record<string, unknown>) => void;

function checkSimplifiedBody(body: Located, regime: string | undefined, add: Add) {
  let total = 0n;
  for (const item of childrenOf(body, 'DatiBeniServizi')) {
    total += fixed(textAt(item, 'Importo')) ?? 0n;
    const nature = childAt(item, 'Natura');
    if (nature?.node.text !== undefined && GENERIC_NATURES_SIMPLIFIED.has(nature.node.text)) add('00445', nature.path, { natura: nature.node.text });
  }
  const corrected = childAt(body, 'DatiGenerali', 'DatiFatturaRettificata') !== undefined;
  if (total > SIMPLIFIED_CEILING && !corrected && !SIMPLIFIED_CEILING_EXEMPT.has(regime ?? '')) add('00460', body.path, { total: show(total) });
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
  const distinctRates = [...new Set(used.flatMap(item => (item.rate === undefined ? [] : [item.rate])))];
  const summaryRates = new Set(summaryEntries.flatMap(item => (item.rate === undefined ? [] : [item.rate])));
  const summaryNatures = new Set(summaryEntries.flatMap(item => (item.nature === undefined ? [] : [item.nature])));
  if (goods && summaries.length < distinctRates.length) add('00419', goods.path, { rates: distinctRates.length, summaries: summaries.length });
  for (const item of used) {
    if (item.rate !== undefined && !summaryRates.has(item.rate)) add('00443', `${item.at.path}/AliquotaIVA`, { aliquota: show(item.rate) });
    if (item.nature !== undefined && !summaryNatures.has(item.nature)) add('00444', `${item.at.path}/Natura`, { natura: item.nature });
  }

  // 00422: per distinct rate of the lines and the contributions, within 1.00
  for (const rate of distinctRates) {
    const sumOf = (nodes: readonly Located[], entries: readonly RateEntry[], element: string) => entries.reduce((sum, item, index) => (item.rate === rate ? sum + (fixed(textAt(nodes[index], element)) ?? 0n) : sum), 0n);
    const declared = sumOf(summaries, summaryEntries, 'ImponibileImporto');
    const expected = sumOf(lines, lineEntries, 'PrezzoTotale') + sumOf(cassa, cassaEntries, 'ImportoContributoCassa') + sumOf(summaries, summaryEntries, 'Arrotondamento');
    if (abs(declared - expected) >= EURO) {
      const first = summaryEntries.find(item => item.rate === rate);
      add('00422', first ? `${first.at.path}/ImponibileImporto` : goods!.path, { aliquota: show(rate), expected: show(expected), found: show(declared) });
    }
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
    const amount = fixed(textAt(block, 'Importo'));
    const percent = fixed(textAt(block, 'Percentuale'));
    // With both an amount and a percentage, only the amount counts.
    const change = amount !== undefined ? amount : percent !== undefined ? (price * percent) / HUNDRED : 0n;
    if (kind === 'SC') price -= change;
    else if (kind === 'MG') price += change;
  }
  const expected = mul(price, quantity);
  if (abs(total - expected) >= CENT) add('00423', `${line.path}/PrezzoTotale`, { expected: show(expected), found: show(total) });
}

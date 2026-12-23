import { canonicalizeDecimal, decimalToUnits, isValidDecimal, sumAmounts } from '@openfatture/domain';
import {
  childAt, childrenOf, hasTestModeMarker, localName, located, parseXml, textAt, XmlInputError, type Located, type XmlElement,
} from '@openfatture/fatturapa';
import type { FileBody, FileInspection, FileParty } from './contract.js';

/** The isolated parser returns bounded metadata only. Never return free-text notes, addresses, attachments or XML. */
const leaf = (node: Located | undefined, ...path: string[]) => {
  const text = textAt(node, ...path);
  return text && text.length <= 160 ? text : null;
};
function party(header: Located | undefined, name: string): FileParty {
  const root = childAt(header, name);
  const identity = childAt(root, 'DatiAnagrafici');
  const person = childAt(identity, 'Anagrafica');
  return {
    country: leaf(root, 'Sede', 'Nazione'),
    vat_country: leaf(identity, 'IdFiscaleIVA', 'IdPaese'), vat_number: leaf(identity, 'IdFiscaleIVA', 'IdCodice'),
    tax_code: leaf(identity, 'CodiceFiscale'),
    name: leaf(person, 'Denominazione') ?? ([leaf(person, 'Nome'), leaf(person, 'Cognome')].filter(Boolean).join(' ').slice(0, 160) || null),
  };
}
function signed(node: XmlElement): boolean {
  return localName(node.name) === 'Signature' || !!node.children?.some(signed);
}

function amount(node: Located | undefined, name: string) {
  const source = leaf(node, name);
  return isValidDecimal(source, 'amount') ? canonicalizeDecimal(source, 'amount') : null;
}
function sum(values: (string | null)[]) {
  if (!values.length || values.includes(null)) return null;
  try { return sumAmounts(values); } catch { return null; }
}

/** Narrow positive VAT profile for corrections of an outside sale. A summary is eligible
 * only when all lines match it exactly and its own VAT rounds to the printed amount. */
function ordinaryVat(body: Located, doc: Located | undefined, summaries: Located[]): boolean {
  const special = (node: Located | undefined, ...names: string[]) => names.some(name => !!childAt(node, name));
  const lines = childrenOf(childAt(body, 'DatiBeniServizi'), 'DettaglioLinee');
  if (special(doc, 'DatiBollo', 'Arrotondamento', 'DatiRitenuta', 'ScontoMaggiorazione', 'DatiCassaPrevidenziale', 'Art73') ||
      !lines.length || !summaries.length || summaries.length > 4) return false;
  const totals = new Map<string, bigint>();
  for (const line of lines) {
    const rate = leaf(line, 'AliquotaIVA');
    const net = amount(line, 'PrezzoTotale');
    if (!rate || !['4.00', '5.00', '10.00', '22.00'].includes(rate) ||
        special(line, 'ScontoMaggiorazione', 'TipoCessionePrestazione', 'Ritenuta', 'Natura') ||
        !net || decimalToUnits(net, 'amount') <= 0n) return false;
    totals.set(rate, (totals.get(rate) ?? 0n) + decimalToUnits(net, 'amount'));
  }
  for (const row of summaries) {
    const rate = leaf(row, 'AliquotaIVA');
    const base = amount(row, 'ImponibileImporto');
    const tax = amount(row, 'Imposta');
    if (!rate || !base || !tax || special(row, 'Natura', 'SpeseAccessorie', 'Arrotondamento') ||
        (leaf(row, 'EsigibilitaIVA') ?? 'I') !== 'I') return false;
    const net = decimalToUnits(base, 'amount');
    if (totals.get(rate) !== net || (net * decimalToUnits(rate, 'percentage') + 5000n) / 10000n !== decimalToUnits(tax, 'amount')) return false;
    totals.delete(rate);
  }
  return !totals.size;
}

const BODY_LIMIT = 50;
const TAX_LIMIT = 100;
export async function inspectDocument(xml: string | Uint8Array): Promise<FileInspection | null> {
  let parsed: XmlElement;
  try { parsed = await parseXml(xml); }
  catch (error) {
    if (error instanceof XmlInputError) return null;
    throw error;
  }
  const root = located(parsed);
  const h = childAt(root, 'FatturaElettronicaHeader');
  const bodies = childrenOf(root, 'FatturaElettronicaBody');
  let truncated = bodies.length > BODY_LIMIT;
  const summaries = bodies.slice(0, BODY_LIMIT).map((body, index): FileBody => {
    const doc = childAt(body, 'DatiGenerali', 'DatiGeneraliDocumento');
    const related = childrenOf(childAt(body, 'DatiGenerali'), 'DatiFattureCollegate');
    if (related.length > 10) truncated = true;
    const details = childrenOf(childAt(body, 'DatiBeniServizi'), 'DatiRiepilogo');
    const payments = childrenOf(body, 'DatiPagamento').flatMap(p => childrenOf(p, 'DettaglioPagamento'));
    const due = payments.map(p => leaf(p, 'DataScadenzaPagamento')).filter(value => !!value).sort();
    if (details.length > TAX_LIMIT) truncated = true;
    const rows = details.slice(0, TAX_LIMIT).map(row => ({
      rate: leaf(row, 'AliquotaIVA'), nature: leaf(row, 'Natura'), taxable: amount(row, 'ImponibileImporto'), tax: amount(row, 'Imposta'),
    }));
    const taxable = sum(rows.map(row => row.taxable));
    const tax = sum(rows.map(row => row.tax));
    return {
      index: index + 1, document_type: leaf(doc, 'TipoDocumento'), currency: leaf(doc, 'Divisa'),
      date: leaf(doc, 'Data'), number: leaf(doc, 'Numero'), document_total: amount(doc, 'ImportoTotaleDocumento'),
      taxable, tax, summary_total: sum([taxable, tax]), rounding: amount(doc, 'Arrotondamento'),
      payment_count: payments.length, payable: sum(payments.map(p => amount(p, 'ImportoPagamento'))), due_date: due[0] ?? null,
      attachment_count: childrenOf(body, 'Allegati').length, has_withholding: !!childAt(doc, 'DatiRitenuta'),
      referenced_invoices: related.slice(0, 10).map(row => ({ number: leaf(row, 'IdDocumento'), date: leaf(row, 'Data') })),
      has_discount: !!childAt(doc, 'ScontoMaggiorazione'), tax_rows: rows, ordinary_vat: ordinaryVat(body, doc, details),
    };
  });
  return {
    root: localName(parsed.name).slice(0, 80), format: parsed.attributes?.versione?.slice(0, 10) ?? null,
    signed: signed(parsed), test_marker: hasTestModeMarker(parsed), issuer_role: leaf(h, 'SoggettoEmittente'),
    supplier: party(h, 'CedentePrestatore'), buyer: party(h, 'CessionarioCommittente'),
    tax_regime: leaf(h, 'CedentePrestatore', 'DatiAnagrafici', 'RegimeFiscale'),
    transmitter: leaf(h, 'DatiTrasmissione', 'IdTrasmittente', 'IdCodice'),
    recipient_code: leaf(h, 'DatiTrasmissione', 'CodiceDestinatario'),
    body_count: bodies.length, bodies: summaries, truncated,
  };
}

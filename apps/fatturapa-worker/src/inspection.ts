import { canonicalizeDecimal, isValidDecimal, sumAmounts } from '@openfatture/domain';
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
      has_discount: !!childAt(doc, 'ScontoMaggiorazione'), tax_rows: rows,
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

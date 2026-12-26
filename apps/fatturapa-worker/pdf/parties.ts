import { childAt, childrenOf, hasTestModeMarker, located, parseXml, textAt, type Located } from '@openfatture/fatturapa';
import type { PdfRequest } from '../src/contract.js';

export interface PartyCard {
  name: string;
  address: string;
  town: string;
  vat?: string;
  tax?: string;
  rea?: { office: string; number: string; capital?: string; sole?: string; liquidation: string };
}

function join(...parts: (string | undefined)[]) { return parts.filter(Boolean).join(' '); }
function address(value: { street: string; street_number?: string; postal_code?: string; city: string; province?: string; country: string }) {
  return { address: join(value.street, value.street_number), town: join(value.postal_code, value.city, value.province, value.country) };
}

/** For an already numbered document the issuer may since have moved or changed name.
 * Resolve the original from the exact stored XML, never from current company settings. */
function fromHeader(party: Located, seller: boolean): PartyCard {
  const personal = childAt(party, 'DatiAnagrafici');
  const name = childAt(personal, 'Anagrafica');
  const seat = childAt(party, 'Sede');
  const vat = childAt(personal, 'IdFiscaleIVA');
  const rea = childAt(party, 'IscrizioneREA');
  const card = {
    name: textAt(name, 'Denominazione') || join(textAt(name, 'Titolo'), textAt(name, 'Nome'), textAt(name, 'Cognome')),
    address: join(textAt(seat, 'Indirizzo'), textAt(seat, 'NumeroCivico')),
    town: join(textAt(seat, 'CAP'), textAt(seat, 'Comune'), textAt(seat, 'Provincia'), textAt(seat, 'Nazione')),
    vat: vat ? join(textAt(vat, 'IdPaese'), textAt(vat, 'IdCodice')) : undefined,
    tax: textAt(personal, 'CodiceFiscale'),
    rea: rea ? { office: textAt(rea, 'Ufficio')!, number: textAt(rea, 'NumeroREA')!, capital: textAt(rea, 'CapitaleSociale'),
      sole: textAt(rea, 'SocioUnico'), liquidation: textAt(rea, 'StatoLiquidazione')! } : undefined,
  };
  if (!card.name || !card.address || !card.town || (seller && (!card.vat || !card.tax))) throw new Error('Missing PDF party');
  return card;
}

export async function parties(input: PdfRequest): Promise<{ seller: PartyCard; buyer: PartyCard }> {
  const { invoice } = input;
  const customer = invoice.customer_details;
  if (input.status === 'draft' || input.status === 'quote') {
    const { identity, seat, rea } = input.issuer;
    const name = identity.name;
    return {
      seller: {
        name: 'denomination' in name ? name.denomination : join(name.title, name.first_name, name.last_name),
        vat: join(identity.country, identity.vat_number), tax: identity.tax_code, ...address(seat),
        rea: rea ? { office: rea.office, number: rea.number, capital: rea.share_capital,
          sole: rea.sole_shareholder, liquidation: rea.liquidation_status } : undefined,
      },
      buyer: {
        name: 'name' in customer ? customer.name : join(customer.first_name, customer.last_name),
        ...address(customer.address), tax: invoice.customer_tax_ids.tax_code,
        vat: 'vat_number' in customer ? 'IT ' + customer.vat_number :
          ('tax_id' in customer && customer.tax_id ? join(customer.country, customer.tax_id) : undefined),
      },
    };
  }
  const root = located(await parseXml(input.xml));
  const header = childAt(root, 'FatturaElettronicaHeader');
  const seller = childAt(header, 'CedentePrestatore');
  const buyer = childAt(header, 'CessionarioCommittente');
  const bodies = childrenOf(root, 'FatturaElettronicaBody');
  const doc = childAt(bodies[0], 'DatiGenerali', 'DatiGeneraliDocumento');
  const mismatch = new Error('Inconsistent canonical PDF source');
  if (hasTestModeMarker(root.node) !== (input.mode === 'test') || !seller || !buyer || bodies.length !== 1 || textAt(doc, 'Numero') !== input.number ||
      textAt(doc, 'Data') !== invoice.date || textAt(doc, 'TipoDocumento') !== invoice.document_type ||
      textAt(doc, 'ImportoTotaleDocumento') !== invoice.totals.document_total ||
      textAt(seller, 'DatiAnagrafici', 'RegimeFiscale') !== invoice.tax_regime ||
      childrenOf(childAt(bodies[0], 'DatiBeniServizi'), 'DettaglioLinee').length !== invoice.lines.length) throw mismatch;
  const recipient = fromHeader(buyer, false);
  // A foreign XML can carry a placeholder tax ID and 00000 CAP. Print the actual saved details instead.
  if ('country' in customer) {
    Object.assign(recipient, address(customer.address));
    recipient.vat = customer.tax_id ? join(customer.country, customer.tax_id) : undefined;
  }
  return { seller: fromHeader(seller, true), buyer: recipient };
}

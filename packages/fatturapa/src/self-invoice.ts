/** Marked FPR12 specimen for reviewing foreign purchases. No live rendering option,
 * channel, signature, production number, sale or payment. Recompute from the original
 * input on every render, including when a previously saved draft is supplied. */
import {
  companyFiscalProfileSchema, reviewForeignPurchase, sanitizeProfileText,
  type CivilDate, type ForeignAddress, type ItalianAddress,
} from '@openfatture/domain';
import { FATTURAPA_NAMESPACE, SISTEMA_EMITTENTE } from './render.js';
import { TEST_MODE_CAUSALE } from './test-mode.js';
import { transmitterElements, transmitterFor } from './transmission-profile.js';
import { el, opt, serializeXml } from './xml.js';

function seat(address: ForeignAddress | ItalianAddress) {
  return el('Sede', [
    el('Indirizzo', address.street), opt('NumeroCivico', address.street_number),
    el('CAP', 'province' in address ? address.postal_code : '00000'), el('Comune', address.city),
    'province' in address ? el('Provincia', address.province) : undefined, el('Nazione', address.country),
  ]);
}
const vat = (country: string, id: string) => el('IdFiscaleIVA', [el('IdPaese', country), el('IdCodice', id)]);

export function renderSelfInvoiceExample(input: { purchase: unknown; buyer: unknown; as_of: CivilDate; test_sequence?: number }) {
  const review = reviewForeignPurchase(input.purchase, input.as_of);
  const { assessment, purchase } = review;
  const { supplier, original, lines } = purchase;
  const { document_type, document_date, document_total } = assessment;
  if (!document_type || !document_date || !document_total) throw new RangeError('outside_reporting');
  const customer = sanitizeProfileText(companyFiscalProfileSchema.parse(input.buyer));
  if (customer.changed || customer.issues.length) throw new RangeError('review_buyer_text');
  const { identity, seat: address } = customer.value;
  const { name, tax_code, vat_number } = identity;
  if (identity.country !== 'IT' || !tax_code || !vat_number) throw new RangeError('italian_buyer');
  const sequence = input.test_sequence;
  if (sequence !== undefined && (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 999999999)) throw new RangeError('test_sequence');
  // A review number also needs a digit (00425). Zero is reserved for previews.
  const number = 'TEST-AF/' + (sequence ?? 0);
  const transmitter = transmitterFor({ kind: 'neutral' }, { issuer_tax_code: tax_code, number });
  const header = el('FatturaElettronicaHeader', [
    el('DatiTrasmissione', [
      transmitterElements(transmitter), el('FormatoTrasmissione', 'FPR12'), el('CodiceDestinatario', '0000000'),
    ]),
    el('CedentePrestatore', [
      el('DatiAnagrafici', [
        vat(supplier.address.country, supplier.tax_id),
        el('Anagrafica', [el('Denominazione', supplier.name)]), el('RegimeFiscale', supplier.tax_regime),
      ]),
      seat(supplier.address),
    ]),
    el('CessionarioCommittente', [
      el('DatiAnagrafici', [
        vat('IT', vat_number), el('CodiceFiscale', tax_code),
        el('Anagrafica', 'denomination' in name ? [el('Denominazione', name.denomination)]
          : [el('Nome', name.first_name), el('Cognome', name.last_name), opt('Titolo', name.title)]),
      ]),
      seat(address),
    ]),
    el('SoggettoEmittente', 'CC'),
  ]);
  const body = el('FatturaElettronicaBody', [
    el('DatiGenerali', [
      el('DatiGeneraliDocumento', [
        el('TipoDocumento', document_type), el('Divisa', 'EUR'), el('Data', document_date), el('Numero', number),
        el('ImportoTotaleDocumento', document_total), el('Causale', TEST_MODE_CAUSALE),
      ]),
      el('DatiFattureCollegate', [el('IdDocumento', original.number), el('Data', original.date)]),
    ]),
    el('DatiBeniServizi', [
      lines.map((line, index) => el('DettaglioLinee', [
        el('NumeroLinea', String(index + 1)), el('Descrizione', line.description),
        el('PrezzoUnitario', line.amount), el('PrezzoTotale', line.amount), el('AliquotaIVA', line.vat_rate),
        line.vat_rate === '0.00' ? el('Natura', 'N2.2') : undefined,
      ])),
      assessment.summaries.map(item => el('DatiRiepilogo', [
        el('AliquotaIVA', item.vat_rate), opt('Natura', item.nature ?? undefined),
        el('ImponibileImporto', item.amount), el('Imposta', item.tax),
      ])),
    ]),
  ]);
  const tree = el('p:FatturaElettronica', [header, body], {
    'xmlns:p': FATTURAPA_NAMESPACE, versione: 'FPR12', SistemaEmittente: SISTEMA_EMITTENTE,
  });
  return { xml: serializeXml(tree), tree, number, review };
}

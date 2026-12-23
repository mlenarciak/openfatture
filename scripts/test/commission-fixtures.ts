import { createHash } from 'node:crypto';
import { createSyntheticIdentifiers } from '@openfatture/domain';
import { encodeCommissionDelivery, type CommissionBatch, type CommissionCase, type CommissionReview } from '../migration/commission.js';

export const pin = (bytes: Uint8Array) => ({ sha256: createHash('sha256').update(bytes).digest('hex'), byte_length: bytes.length });
const ids = createSyntheticIdentifiers(384);
export const customer = ids.partitaIva();
export const supplier = ids.partitaIva();
export const other = ids.partitaIva();
const transmitter = ids.partitaIva();
const scope = {
  account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD', mode: 'live' as const,
  source: 'old_channel', year: 2026, customer_vat: customer,
};

export function sampleBatch(count = 1): CommissionBatch {
  return {
    object: 'cc_register_review_v1', scope: { ...scope }, customer: { vat: customer, tax_code: null, denomination: 'Organizzatore Sandbox SRL' },
    occupied_numbers: [], case_count: count, prepared_by: 'operator1', reviewed_by: 'operator2', reviewed_at: '2026-12-03T11:00:00.000Z',
  };
}

interface Options {
  seq?: number;
  type?: 'RC' | 'MC';
  party?: string;
  stamp?: 'none' | 'absorbed' | 'recharged';
  xml?: (xml: string) => string;
  receipt?: (xml: string) => string;
}

/** All parties use the synthetic office. The signature below is only a schema fixture. */
export function sampleCase(options: Options = {}): CommissionCase {
  const { seq = 1, type = 'RC', party = supplier, stamp = 'none' } = options;
  const number = String(seq).padStart(4, '0') + '/04';
  const date = '2026-12-01';
  const sdi_id = '4210101010' + String(seq).padStart(2, '0');
  const progress = 'OLD' + seq;
  const filename = 'IT' + transmitter + '_Z' + String(seq).padStart(4, '0') + '.xml';
  const role_evidence = Buffer.from('Synthetic role document for ' + party);
  const channel = { transmitter, progressivo_invio: progress, recipient_code: 'SBX0011', delivered_to: type === 'RC' ? 'SBX0012' : null };
  const total = stamp === 'none' ? '122.00' : stamp === 'recharged' ? '102.00' : '100.00';
  const bands: CommissionReview['document']['vat_bands'] = stamp === 'none'
    ? [{ rate: '22.00', nature: null, taxable_amount: '100.00', vat_amount: '22.00', legal_reference: null, esigibilita: 'I' }]
    : [{ rate: '0.00', nature: 'N3.6', taxable_amount: '100.00', vat_amount: '0.00', legal_reference: 'Riferimento sintetico', esigibilita: 'I' }];
  if (stamp === 'recharged') bands.push({
    rate: '0.00', nature: 'N1', taxable_amount: '2.00', vat_amount: '0.00', legal_reference: 'Riferimento sintetico bollo', esigibilita: 'I',
  });
  const vat = (b: typeof bands[number]) => `<AliquotaIVA>${b.rate}</AliquotaIVA>${b.nature ? '<Natura>' + b.nature + '</Natura>' : ''}`;
  const address = '<Sede><Indirizzo>Via di Prova</Indirizzo><CAP>00100</CAP><Comune>Roma</Comune><Provincia>RM</Provincia><Nazione>IT</Nazione></Sede>';
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<p:FatturaElettronica xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2" versione="FPR12">
  <FatturaElettronicaHeader>
    <DatiTrasmissione>
      <IdTrasmittente><IdPaese>IT</IdPaese><IdCodice>${transmitter}</IdCodice></IdTrasmittente>
      <ProgressivoInvio>${progress}</ProgressivoInvio><FormatoTrasmissione>FPR12</FormatoTrasmissione>
      <CodiceDestinatario>${channel.recipient_code}</CodiceDestinatario>
    </DatiTrasmissione>
    <CedentePrestatore>
      <DatiAnagrafici>
        <IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>${party}</IdCodice></IdFiscaleIVA>
        <CodiceFiscale>${party}</CodiceFiscale>
        <Anagrafica><Denominazione>Agenzia Sandbox SRL</Denominazione></Anagrafica>
        <RegimeFiscale>RF18</RegimeFiscale>
      </DatiAnagrafici>${address}
    </CedentePrestatore>
    <CessionarioCommittente>
      <DatiAnagrafici>
        <IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>${customer}</IdCodice></IdFiscaleIVA>
        <Anagrafica><Denominazione>Organizzatore Sandbox SRL</Denominazione></Anagrafica>
      </DatiAnagrafici>${address}
    </CessionarioCommittente>
    <SoggettoEmittente>CC</SoggettoEmittente>
  </FatturaElettronicaHeader>
  <FatturaElettronicaBody>
    <DatiGenerali><DatiGeneraliDocumento>
      <TipoDocumento>TD01</TipoDocumento><Divisa>EUR</Divisa><Data>${date}</Data><Numero>${number}</Numero>
      ${stamp !== 'none' ? '<DatiBollo><BolloVirtuale>SI</BolloVirtuale><ImportoBollo>2.00</ImportoBollo></DatiBollo>' : ''}
      <ImportoTotaleDocumento>${total}</ImportoTotaleDocumento>
    </DatiGeneraliDocumento></DatiGenerali>
    <DatiBeniServizi>
      ${bands.map((b, i) => `<DettaglioLinee>
        <NumeroLinea>${i + 1}</NumeroLinea><Descrizione>${i === 0 ? 'Commissione di prova' : 'Bollo di prova'}</Descrizione>
        <Quantita>1.00</Quantita><PrezzoUnitario>${b.taxable_amount}</PrezzoUnitario>
        <PrezzoTotale>${b.taxable_amount}</PrezzoTotale>${vat(b)}
      </DettaglioLinee>`).join('')}
      ${bands.map(b => `<DatiRiepilogo>
        ${vat(b)}<ImponibileImporto>${b.taxable_amount}</ImponibileImporto><Imposta>${b.vat_amount}</Imposta>
        <EsigibilitaIVA>I</EsigibilitaIVA>${b.legal_reference ? '<RiferimentoNormativo>' + b.legal_reference + '</RiferimentoNormativo>' : ''}
      </DatiRiepilogo>`).join('')}
    </DatiBeniServizi>
    <DatiPagamento><CondizioniPagamento>TP02</CondizioniPagamento><DettaglioPagamento>
      <ModalitaPagamento>MP05</ModalitaPagamento><ImportoPagamento>${total}</ImportoPagamento>
    </DettaglioPagamento></DatiPagamento>
  </FatturaElettronicaBody>
</p:FatturaElettronica>`;
  const invoice = Buffer.from(options.xml?.(xml) ?? xml);
  const invoiceFile = { file_name: filename, ...pin(invoice) };
  const title = type === 'RC' ? 'RicevutaConsegna' : 'RicevutaImpossibilitaRecapito';
  const outcome = type === 'RC'
    ? `<DataOraConsegna>2026-12-02T11:15:00+01:00</DataOraConsegna><Destinatario><Codice>${channel.delivered_to}</Codice></Destinatario>`
    : '<DataMessaADisposizione>2026-12-02</DataMessaADisposizione>';
  const raw = `<m:${title} versione="1.0" xmlns:m="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fattura/messaggi/v1.0" xmlns:ds="http://www.w3.org/2000/09/xmldsig#">
  <IdentificativoSdI>${sdi_id}</IdentificativoSdI><NomeFile>${filename}</NomeFile><Hash>${invoiceFile.sha256}</Hash>
  <DataOraRicezione>2026-12-02T11:00:00+01:00</DataOraRicezione>${outcome}<MessageId>123456789</MessageId>
  <ds:Signature><ds:SignedInfo><ds:CanonicalizationMethod Algorithm="urn:fixture"/>
  <ds:SignatureMethod Algorithm="urn:fixture"/><ds:Reference URI=""><ds:DigestMethod Algorithm="urn:fixture"/>
  <ds:DigestValue>VEVTVA==</ds:DigestValue></ds:Reference></ds:SignedInfo>
  <ds:SignatureValue>VEVTVA==</ds:SignatureValue><ds:KeyInfo><ds:X509Data><ds:X509Certificate>VEVTVA==</ds:X509Certificate>
  </ds:X509Data></ds:KeyInfo></ds:Signature></m:${title}>`;
  const receipt = Buffer.from(options.receipt?.(raw) ?? raw);
  const receiptFile = { type, file_name: filename.slice(0, -4) + '_' + type + '_001.xml', ...pin(receipt) };
  const delivery = {
    scope: { ...scope }, source_record: 'case_' + seq, issued_by: 'CC' as const, supplier_vat: party,
    sdi_id, invoice: invoiceFile, receipt: receiptFile,
  };
  const provider = encodeCommissionDelivery({
    object: 'cc_delivery_v1', ...delivery, sdi_received_at: '2026-12-02T10:00:00.000Z', body_count: 1,
  });
  const review: CommissionReview = {
    object: 'cc_travel_commission_v1', ...delivery, supplier: { vat: party, tax_code: party, denomination: 'Agenzia Sandbox SRL' },
    supplier_regime: 'RF18', channel, provider: pin(provider), receipt_observed_at: '2026-12-02T10:30:00.000Z',
    role_evidence: { ...pin(role_evidence), purpose: 'travel_commission', customer_vat: customer, supplier_vat: party,
      valid_from: '2026-01-01', valid_through: '2026-12-31' },
    document: { type: 'TD01', date, number, series: '04', currency: 'EUR', total, stamp, vat_bands: bands },
  };
  return { review, invoice, provider, role_evidence, receipt };
}

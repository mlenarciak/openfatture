import { TEST_MODE_CAUSALE } from '@openfatture/fatturapa/test-mode';
import { ProblemError } from './errors/problem.js';

/** Test only. No names, addresses, contact fields or bank details from the profile. */
export function sampleInvoice(vat: string | undefined, id: string) {
  if (!vat || !/^\d{11}$/.test(vat) || !/^[1-9]\d{0,11}$/.test(id)) throw new ProblemError('validation_failed');
  const seller = vat === '20150261996' ? '73635221994' : '20150261996';
  const address = '<Sede><Indirizzo>Via di Prova</Indirizzo><CAP>00100</CAP><Comune>Roma</Comune><Provincia>RM</Provincia><Nazione>IT</Nazione></Sede>';
  const party = (code: string, name: string, supplier = false) => `<DatiAnagrafici>
    <IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>${code}</IdCodice></IdFiscaleIVA>
    <Anagrafica><Denominazione>${name}</Denominazione></Anagrafica>
    ${supplier ? '<RegimeFiscale>RF01</RegimeFiscale>' : ''}
  </DatiAnagrafici>${address}`;
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<p:FatturaElettronica xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2" versione="FPR12">
  <FatturaElettronicaHeader>
    <DatiTrasmissione>
      <IdTrasmittente><IdPaese>IT</IdPaese><IdCodice>${seller}</IdCodice></IdTrasmittente>
      <ProgressivoInvio>${id.slice(-10)}</ProgressivoInvio><FormatoTrasmissione>FPR12</FormatoTrasmissione>
      <CodiceDestinatario>TEST000</CodiceDestinatario>
    </DatiTrasmissione>
    <CedentePrestatore>${party(seller, 'Fornitore di prova SRL', true)}</CedentePrestatore>
    <CessionarioCommittente>${party(vat, 'Cliente di prova')}</CessionarioCommittente>
  </FatturaElettronicaHeader>
  <FatturaElettronicaBody>
    <DatiGenerali><DatiGeneraliDocumento>
      <TipoDocumento>TD01</TipoDocumento><Divisa>EUR</Divisa><Data>2026-12-01</Data><Numero>TEST-${id}</Numero>
      <ImportoTotaleDocumento>122.00</ImportoTotaleDocumento><Causale>${TEST_MODE_CAUSALE}</Causale>
    </DatiGeneraliDocumento></DatiGenerali>
    <DatiBeniServizi>
      <DettaglioLinee><NumeroLinea>1</NumeroLinea><Descrizione>Servizio di prova</Descrizione>
        <PrezzoUnitario>100.00</PrezzoUnitario><PrezzoTotale>100.00</PrezzoTotale><AliquotaIVA>22.00</AliquotaIVA></DettaglioLinee>
      <DatiRiepilogo><AliquotaIVA>22.00</AliquotaIVA><ImponibileImporto>100.00</ImponibileImporto><Imposta>22.00</Imposta></DatiRiepilogo>
    </DatiBeniServizi>
  </FatturaElettronicaBody>
</p:FatturaElettronica>`);
}

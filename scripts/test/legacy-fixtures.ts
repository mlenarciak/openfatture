import { readFileSync } from 'node:fs';
import { canonical, digest, type LegacyApproval, type LegacyFiles, type LegacyProvider, type LegacyRegister, type ReceiptLog } from '../migration/legacy-model.js';

export const golden = (name = 'srl-22') => readFileSync(new URL('../../packages/fatturapa/test/fixtures/golden/' + name + '.xml', import.meta.url), 'utf8');
export const pin = (bytes: Uint8Array) => ({ sha256: digest(bytes), byte_length: bytes.length });
export const encoded = (value: unknown) => Buffer.from(canonical(value));
const scope = {
  account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD', mode: 'live' as const,
  source: 'old_inbox', source_record: 'sale_101', issuer_vat: '20150261996', issuer_tax_code: '20150261996', year: 2026,
};
const sdi_id = '421010101012';
const sdi_received_at = '2026-12-01T10:00:00.000Z';
const file_name = 'IT01234567897_Z0001.xml';

export function sample(type: 'RC' | 'MC' = 'RC', xml = golden(), mutateReceipt?: (raw: string) => string) {
  const invoice = Buffer.from(xml);
  const original = { file_name, ...pin(invoice) };
  const root = type === 'RC' ? 'RicevutaConsegna' : 'RicevutaImpossibilitaRecapito';
  const date = type === 'RC'
    ? '<DataOraConsegna>2026-12-01T11:15:00+01:00</DataOraConsegna><Destinatario><Codice>SBX0000</Codice></Destinatario>'
    : '<DataMessaADisposizione>2026-12-01</DataMessaADisposizione>';
  // Deliberately non-cryptographic, XSD-shaped test bytes. Only the test-double port accepts them.
  const text = `<m:${root} versione="1.0" xmlns:m="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fattura/messaggi/v1.0" xmlns:ds="http://www.w3.org/2000/09/xmldsig#">
  <IdentificativoSdI>${sdi_id}</IdentificativoSdI><NomeFile>${file_name}</NomeFile><Hash>${original.sha256}</Hash>
  <DataOraRicezione>2026-12-01T11:00:00+01:00</DataOraRicezione>${date}<MessageId>123456789</MessageId>
  <ds:Signature><ds:SignedInfo><ds:CanonicalizationMethod Algorithm="urn:fixture"/>
  <ds:SignatureMethod Algorithm="urn:fixture"/><ds:Reference URI=""><ds:DigestMethod Algorithm="urn:fixture"/>
  <ds:DigestValue>VEVTVA==</ds:DigestValue></ds:Reference></ds:SignedInfo>
  <ds:SignatureValue>VEVTVA==</ds:SignatureValue><ds:KeyInfo><ds:X509Data><ds:X509Certificate>VEVTVA==</ds:X509Certificate>
  </ds:X509Data></ds:KeyInfo></ds:Signature></m:${root}>`;
  const receipt = Buffer.from(mutateReceipt ? mutateReceipt(text) : text);
  const outcome = { file_name: file_name.slice(0, -4) + '_' + type + '_001.xml', ...pin(receipt), type };
  const register: LegacyRegister = {
    object: 'legacy_sales_register_v1', scope: { ...scope }, sdi_id, body_count: 1, issued_by: 'supplier', invoice: { ...original },
    sale: {
      buyer: { type: 'it_business', vat_number: '73635221994' },
      tax_regime: 'RF01', date: '2026-12-01', number: 'FV-12/2026', document_type: 'TD01', currency: 'EUR',
      document_total: '1878.80', stamp_amount: null,
      vat_bands: [{ rate: '22.00', esigibilita: 'I', taxable_amount: '1540.00', vat_amount: '338.80' }],
    },
  };
  const provider: LegacyProvider = {
    object: 'legacy_provider_delivery_v1', scope: { ...scope }, sdi_id, body_count: 1, issued_by: 'supplier',
    invoice: { ...original }, receipt: { ...outcome }, sdi_received_at,
  };
  const log: ReceiptLog = {
    object: 'legacy_receipt_archive_v1', scope: { ...scope }, sdi_id, receipt: { ...outcome }, observed_at: '2026-12-01T10:45:00.000Z',
  };
  function seal() {
    const files: LegacyFiles = { register: encoded(register), provider: encoded(provider), receipt_log: encoded(log), invoice, receipt };
    const approval: LegacyApproval = {
      object: 'approved_legacy_pair_v1', scope: { ...scope }, approval_id: 'pair_101',
      prepared_by: 'preparer', reviewed_by: 'reviewer', approved_at: '2026-12-02T10:00:00.000Z',
      register: pin(files.register), provider: pin(files.provider), receipt_log: pin(files.receipt_log),
    };
    return { approval, files };
  }
  return { register, provider, log, seal };
}

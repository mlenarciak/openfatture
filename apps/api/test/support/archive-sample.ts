import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createPresetProfile } from '@openfatture/domain';
import { buildReceipt } from '@openfatture/providers/sandbox';

const NOW = new Date('2026-12-07T10:00:00.000Z');
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const vat = createPresetProfile('srl').identity.vat_number;
export const xml = readFileSync(new URL('../../../../packages/fatturapa/test/fixtures/golden/srl-22.xml', import.meta.url), 'utf8')
  .replaceAll('20150261996', vat);
export const base64 = (bytes: string) => Buffer.from(bytes).toString('base64');
export const ref = '<DatiFattureCollegate><IdDocumento>FV-12/2026</IdDocumento><Data>2026-12-01</Data></DatiFattureCollegate>';
export function correction(number = 'CN-1', link = ref) {
  return xml.replace('TD01', 'TD04').replace('FV-12/2026', number)
    .replace('</DatiGenerali>', link + '</DatiGenerali>')
    .replace('1878.80', '122.00').replace('1540.00', '100.00').replace('338.80', '22.00')
    .replace(/<DettaglioLinee>[\s\S]+?<\/DettaglioLinee>/, '').replaceAll('85.00', '25.00').replace('340.00', '100.00');
}
export function archived(content = xml, sdi_id = '18200', type: 'RC' | 'MC' = 'RC', issuer = vat) {
  content = content.replaceAll(vat, issuer);
  const file_name = 'IT' + issuer + '_' + sdi_id + '.xml';
  const hash = sha256(content);
  const receipt = buildReceipt({ type, sdi_id, invoice_file_name: file_name, hash, received_at: NOW, outcome_at: NOW, recipient_code: 'SBX0000' });
  return {
    source: 'aruba', reference: 'sale:' + sdi_id, direction: 'outbound', company_vat_number: issuer,
    file_name, content_base64: base64(content), sha256: hash, sdi_id,
    attempts: [{ reference: 'a', sdi_id, file_sha256: hash, status: type === 'RC' ? 'delivered' : 'not_delivered' }],
    evidence: [{ kind: 'notice', file_name: receipt.file_name, attempt: 'a', content_base64: base64(receipt.xml) }],
    expected: [{ body_index: 1, number: /<Numero>(.*?)<\/Numero>/.exec(content)![1]!, date: '2026-12-01',
      document_total: /<ImportoTotaleDocumento>(.*?)<\/ImportoTotaleDocumento>/.exec(content)![1]! }],
  };
}

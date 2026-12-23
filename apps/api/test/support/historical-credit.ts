import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { createPresetProfile } from '@openfatture/domain';
import { buildReceipt } from '@openfatture/providers';
import { basis, type Basis } from '../../src/v1/historical-credit-schema.js';
import { sha256 } from '../../src/v1/invoice-files.js';
import { NOW } from './companies.js';
import type { books } from './books.js';

export const vat = createPresetProfile('srl').identity.vat_number;
export const xml = readFileSync(new URL('../../../../packages/fatturapa/test/fixtures/golden/srl-22.xml', import.meta.url), 'utf8')
  .replaceAll('20150261996', vat);
export const base64 = (bytes: string) => Buffer.from(bytes).toString('base64');
export const legacy = '/v1/invoice_imports';
export const lookup = (id: string) => legacy + '/' + id + '/credit_basis';
export const reviews = (id: string) => legacy + '/' + id + '/credit_reviews';
export type Books = Awaited<ReturnType<typeof books>>;
export const ref = '<DatiFattureCollegate><IdDocumento>FV-12/2026</IdDocumento><Data>2026-12-01</Data></DatiFattureCollegate>';
export function correction(number = 'CN-1', link = ref) {
  return xml.replace('TD01', 'TD04').replace('FV-12/2026', number)
    .replace('</DatiGenerali>', link + '</DatiGenerali>')
    .replace('1878.80', '122.00').replace('1540.00', '100.00').replace('338.80', '22.00')
    .replace(/<DettaglioLinee>[\s\S]+?<\/DettaglioLinee>/, '').replaceAll('85.00', '25.00').replace('340.00', '100.00');
}
export function archived(content = xml, sdi_id = '18200', type: 'RC' | 'MC' = 'RC') {
  const file_name = 'IT' + vat + '_' + sdi_id + '.xml';
  const hash = sha256(content);
  const receipt = buildReceipt({ type, sdi_id, invoice_file_name: file_name, hash, received_at: NOW, outcome_at: NOW, recipient_code: 'SBX0000' });
  return {
    source: 'aruba', reference: 'sale:' + sdi_id, direction: 'outbound', company_vat_number: vat,
    file_name, content_base64: base64(content), sha256: hash, sdi_id,
    attempts: [{ reference: 'a', sdi_id, file_sha256: hash, status: type === 'RC' ? 'delivered' : 'not_delivered' }],
    evidence: [{ kind: 'notice', file_name: receipt.file_name, attempt: 'a', content_base64: base64(receipt.xml) }],
    expected: [{ body_index: 1, number: /<Numero>(.*?)<\/Numero>/.exec(content)![1]!, date: '2026-12-01',
      document_total: /<ImportoTotaleDocumento>(.*?)<\/ImportoTotaleDocumento>/.exec(content)![1]! }],
  };
}
export async function upload(t: Books, input: object = archived()) {
  const result = await t.post(legacy, input);
  expect(result.statusCode, result.body).toBe(201);
  return result.json().id as string;
}
export async function inspect(t: Books, id: string) {
  const response = await t.get(lookup(id));
  expect(response.statusCode, response.body).toBe(200);
  return basis.parse(response.json());
}
export function decide(data: Basis) {
  return { action: 'approve', review_token: data.review_token, original_sha256: data.original_sha256, evidence_sha256: '3'.repeat(64),
    expected_prior_credits: data.prior_credits.map(row => row.source), originals_and_receipts_checked: true,
    full_credit_register_reconciled: true, previous_writer_stopped: true };
}
export async function approve(t: Books, id: string) {
  const result = await t.post(reviews(id), decide(await inspect(t, id)));
  expect(result.statusCode, result.body).toBe(201);
  return result.json();
}

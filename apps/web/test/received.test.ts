import { describe, expect, it } from 'vitest';
import { archiveUrl, receivedFile, receiptFile, transmittedFile, type Received, type SdIFile } from '../src/features/invoices/received-file';
import { directKeys, keys, type Transmission } from '../src/features/invoices/model';

const now = Date.parse('2026-12-21T11:36:00Z');
const company = 'cmp_01JZ8X2Q4M7N3P5R6S7T8V9W0X';
const row: Received = {
  object: 'received_invoice', livemode: true, id: 'rin_01JZ8X2Q4M7N3P5R6S7T8V9W0X', file_name: 'IT01234567897_L1.xml',
  received_at: '2026-12-20T23:15:00Z', sdi_id: '003333', sha256: 'a'.repeat(64),
};
const entry: SdIFile = { kind: 'received', row };
const base = 'https://test-archive.s3.eu-south-1.amazonaws.com';
const params = new URLSearchParams({
  'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Signature': 'c'.repeat(64), 'X-Amz-Expires': '300',
  'response-content-type': 'application/octet-stream', 'response-cache-control': 'private, no-store',
  'response-content-disposition': 'attachment; filename="' + row.file_name + '"',
});
const link = {
  object: 'artifact_link' as const, file_name: row.file_name, sha256: row.sha256, artifact: 'received' as const,
  expires_at: new Date(now + 300_000).toISOString(), url: base + '/sdi/received/' + company + '/' + row.sha256 + '.xml?' + params,
};
const attempt = {
  object: 'transmission', number: 2, livemode: true, adapter: 'sdi-direct', invoice: 'inv_01JZ8X2Q4M7N3P5R6S7T8V9W0X',
  state: 'delivered', file_name: 'IT01234567897_A.xml', prepared: { sha256: 'f'.repeat(64), bytes: 3900 }, hash_mismatch: false,
  notifications: [{ type: 'RC', file_name: row.file_name }], operator_alarm: false,
} as Transmission;

describe('direct owner evidence', () => {
  it('scopes the list to a live company and rejects invalid delivery metadata', () => {
    expect(directKeys.received(company)).not.toEqual(keys.received(company));
    expect(directKeys.received(company)).not.toEqual(directKeys.received('another'));
    expect(receivedFile(row)).toBe(true);
    for (const bad of [{ livemode: false }, { id: 'rin_../escape' }, { received_at: 'later' }, { sdi_id: '' }, { sha256: 'x' }]) {
      expect(receivedFile({ ...row, ...bad } as Received)).toBe(false);
    }
  });
  it('requires an exact attachment for the selected business and time window', () => {
    expect(archiveUrl(company, entry, link, now)?.href).toBe(link.url);
    expect(archiveUrl('other', entry, link, now)).toBeUndefined();
    expect(archiveUrl(company, entry, link, now + 300_000)).toBeUndefined();
    for (const bad of [{ object: 'other' }, { file_name: 'other.xml' }, { artifact: 'rejected' }, { sha256: 'd'.repeat(64) },
      { expires_at: 'invalid' }, { expires_at: new Date(now + 700_000).toISOString() }]) {
      expect(archiveUrl(company, entry, { ...link, ...bad } as typeof link, now)).toBeUndefined();
    }
  });
  it('rejects a foreign origin, path, digest, redirect or changed signed attachment headers', () => {
    for (const url of [link.url + '#x', link.url + '&X-Amz-Expires=300', link.url.replace(base, ''), link.url.replace(base, 'https://openfatture.invalid'),
      link.url.replace(base, base + '.example.invalid'), link.url.replace('https:', 'http:'), link.url.replace('https://', 'https://user@'),
      link.url.replace(base, base + ':8443'), link.url.replace('received', 'issued'), link.url.replace(row.sha256, '0'.repeat(64)),
      link.url.replace('attachment', 'inline'), link.url.replace('octet-stream', 'xml'), link.url.replace('no-store', 'private'),
      link.url.replace('X-Amz-Signature', 'other'), link.url.replace('300', '600'), link.url.replace('AWS4-HMAC-SHA256', 'other')]) {
      expect(archiveUrl(company, entry, { ...link, url }, now)).toBeUndefined();
    }
  });
  it.each([['delivered', 'RC'], ['not_delivered', 'MC'], ['rejected', 'NS']] as const)('only offers the signed %s notice on a matching direct attempt', (state, type) => {
    const file = receiptFile({ ...attempt, state, notifications: [{ type, file_name: row.file_name }] });
    expect(file?.kind).toBe('receipt');
    const receipt = { ...link, artifact: 'receipt' as const, url: link.url.replace('/received/', '/receipts/') };
    expect(archiveUrl(company, file!, receipt, now)?.href).toBe(receipt.url);
    expect(archiveUrl(company, file!, link, now)).toBeUndefined();
  });
  it('never promotes a simulation, unresolved attempt or conflicting receipt to live evidence', () => {
    for (const overrides of [{ livemode: false }, { state: 'queued' }, { state: 'reconciling' }, { adapter: 'simulator' },
      { prepared: null }, { notifications: [] }, { state: 'rejected' }, { hash_mismatch: true }, { operator_alarm: true }, { number: 0 }]) {
      expect(receiptFile({ ...attempt, ...overrides } as Transmission)).toBeUndefined();
    }
  });
});
describe('reconciled archive pair', () => {
  const name = 'IT01234567897_A.xml';
  for (const [state, type] of [['delivered', 'RC'], ['not_delivered', 'MC'], ['rejected', 'NS']] as const) {
    const file_name = 'IT01234567897_A_' + type + '_001.xml';
    const invoice = { artifact: state === 'rejected' ? 'rejected' as const : 'fiscal_original' as const, file_name: name, ...attempt.prepared! };
    const notice = { artifact: 'receipt' as const, file_name, bytes: 5092, sha256: row.sha256 };
    const evidence = { dispatch_started_at: null, provider_accepted_at: null, sdi_acknowledged_at: null,
      outcome_observed_at: null, files: { invoice, receipt: notice } };
    const current: Transmission = { ...attempt, state, sdi_id: '98', file_name: name, notifications: [{ type, file_name }], evidence };
    it('matches the exact archived original and receipt for ' + type, () => {
      const file = transmittedFile(current)!;
      expect(file.kind).toBe('invoice');
      const folder = state === 'rejected' ? 'rejected' : 'issued';
      const original = { ...link, ...invoice, url: link.url.replace('/received/', '/' + folder + '/')
        .replace(row.sha256, invoice.sha256).replace(row.file_name, name) };
      const receipt = { ...link, ...notice, url: link.url.replace('/received/', '/receipts/').replace(row.file_name, file_name) };
      expect(archiveUrl(company, file, original, now)?.href).toBe(original.url);
      expect(archiveUrl(company, receiptFile(current)!, receipt, now)?.href).toBe(receipt.url);
      expect(archiveUrl(company, file, receipt, now)).toBeUndefined();
      expect(archiveUrl(company, file, { ...original, artifact: 'receipt' }, now)).toBeUndefined();
      const different = '9'.repeat(64);
      expect(archiveUrl(company, file, { ...original, url: original.url.replace(invoice.sha256, different), sha256: different }, now)).toBeUndefined();
      expect(archiveUrl(company, receiptFile(current)!, { ...receipt, url: receipt.url.replace(notice.sha256, different), sha256: different }, now)).toBeUndefined();
      for (const altered of [{ files: null }, { files: { invoice: { ...invoice, bytes: 123 }, receipt: notice } },
        { files: { invoice, receipt: { ...notice, file_name: 'another.xml' } } }]) {
        expect(transmittedFile({ ...current, evidence: { ...evidence, ...altered } })).toBeUndefined();
      }
      expect(transmittedFile(attempt)).toBeUndefined();
    });
  }
});

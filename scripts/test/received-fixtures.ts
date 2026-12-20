import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createPresetProfile } from '@openfatture/domain';
import { generateApiKey } from '../../apps/api/src/v1/api-key-format.js';
import type { Evidence, ReceiptScope, ReviewOptions } from '../migration/received.js';

const sample = readFileSync(new URL('../../packages/fatturapa/test/fixtures/golden/srl-22.xml', import.meta.url), 'utf8');
export const expected: ReceiptScope = {
  account: 'acct_01JF9B6Z3V8Q4W2N7R5T0YXKCA', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD', mode: 'live',
  // The same fictional checksum fixture used by the direct-SdI in-memory API tests.
  buyer_vat: '01234567897', buyer_tax_code: '01234567897',
  from: '2026-12-01T00:00:00.000Z', until: '2026-12-07T10:00:00.000Z',
};
export const now = () => Date.parse('2026-12-07T10:00:00.000Z');
export const archiveOrigin = 'https://storage.example.invalid';
export const apiKey = generateApiKey('live', () => 11);
export const scopes = ['company:read', 'received_invoices:read'];
export const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const original = sample.replace('73635221994', expected.buyer_vat);
export const other = createPresetProfile('srl', { seed: 171 }).identity.vat_number;

export function fixture(suffix = 1, xml = original) {
  const bytes = Buffer.from(xml);
  const item = {
    object: 'received_invoice' as const, id: 'rin_' + String(suffix).padStart(26, '0'), livemode: true,
    sdi_id: String(420000000000 + suffix), received_at: '2026-12-06T09:18:00.000Z',
    file_name: 'IT01234567897_Z' + suffix + '.xml', sha256: digest(bytes),
  };
  const row: Evidence = {
    sdi_id: item.sdi_id, received_at: item.received_at, sha256: item.sha256, byte_length: bytes.length,
    body_index: 1, body_count: 1, format: 'FPR12', container: 'xml', issued_by: 'supplier',
    buyer_vat: expected.buyer_vat, supplier_country: 'IT', supplier_vat: '20150261996',
    document_type: 'TD01', date: '2026-12-01', number: 'FV-12/2026',
  };
  const link = {
    object: 'artifact_link', artifact: 'received', sha256: row.sha256, file_name: item.file_name,
    url: archiveOrigin + '/private/' + suffix + '?signature=temporary-secret', expires_at: '2026-12-07T10:05:00.000Z',
  };
  return { bytes, item, row, link };
}
export type Fixture = ReturnType<typeof fixture>;
export const manifest = (source: 'former_provider' | 'accounting', rows: unknown[], scope = expected) =>
  ({ source, scope, complete: true, rows, row_count: rows.length });
export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'OpenFatture-Version': '2026-12-01' } });
export const me = () => ({ object: 'me', credential: {
  type: 'api_key', kind: 'operational', scopes, account: expected.account, company: expected.company, livemode: true, expires_at: null,
} });
export const company = () => ({
  object: 'company', account: expected.account, id: expected.company, live_status: 'active', sandbox_only: false,
  vat_verification: { state: 'verified' }, live_adapter: 'sdi-direct',
});
export const profile = () => ({
  object: 'fiscal_profile', company: expected.company, livemode: true, version: 1,
  profile: { identity: { country: 'IT', vat_number: expected.buyer_vat, tax_code: expected.buyer_tax_code } },
});
export const page = (data: unknown[], next_cursor: string | null = null) => ({ object: 'list', data, next_cursor, has_more: next_cursor !== null });
type Hook = (url: URL, init: RequestInit) => Response | undefined;
export function scenario(items: Fixture[] = [fixture()], hook?: Hook) {
  const requests: { url: URL; init: RequestInit }[] = [];
  const options: ReviewOptions = {
    expected, apiKey, archiveOrigin, now,
    formerProvider: manifest('former_provider', []),
    accounting: manifest('accounting', items.map(entry => entry.row)),
    readFormerXml: async () => { throw new Error('former artifacts are not available'); },
    fetch: async (target, init) => {
      const url = new URL(target);
      requests.push({ url, init });
      const response = hook?.(url, init);
      if (response) return response;
      if (url.origin === archiveOrigin) {
        const original = items.find(row => row.link.url === target)!;
        return new Response(new Uint8Array(original.bytes), { headers: { 'Content-Length': String(original.bytes.length) } });
      }
      switch (url.pathname) {
        case '/v1/me': return json(me());
        case '/v1/company': return json(company());
        case '/v1/company/profile': return json(profile());
        case '/v1/received_invoices': return json(page(items.map(row => row.item)));
        default: {
          const match = items.find(row => url.pathname === '/v1/received_invoices/' + row.item.id + '/xml');
          return match ? json(match.link) : json({}, 404);
        }
      }
    },
  };
  return { options, requests };
}

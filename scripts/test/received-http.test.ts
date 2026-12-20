import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPresetProfile } from '@openfatture/domain';
import type { FastifyInstance } from 'fastify';
import type { MemoryKV } from '@openfatture/storage';
import { tenantScope, type Repository } from '../../apps/api/src/repo/index.js';
import { changeDirectBinding } from '../../apps/api/src/repo/sdi-binding.js';
import { SdiLedger } from '../../apps/api/src/repo/sdi-direct.js';
import { reviewReceived } from '../migration/received.js';
import { archiveOrigin, expected, fixture, manifest, now, scopes } from './received-fixtures.js';

test('polls the real /v1 routes on MemoryKV with a synthetic company and a separate in-memory object store', async t => {
  const { bytes, row, item } = fixture();
  // The Fastify test harness is compiled with the API's bundler settings, including its JSON imports.
  // Cross that boundary at runtime so the NodeNext scripts project stays independent of the API build.
  const { harness, NOW } = await import(new URL('../../apps/api/test/support/companies.ts', import.meta.url).href);
  const api: {
    app: FastifyInstance; repository: Repository; kv: MemoryKV;
    create(sub: string, input: unknown): Promise<{ id: string; account: string }>;
    key(owner: { account: string; company: string }, mode: 'live', scopes: string[]): string;
  } = harness(undefined, {
    directSdi: true, fiscalArchive: {
      exists: async () => true,
      downloadUrl: async (key: string) => archiveOrigin + '/' + key + '?signature=temporary-secret',
    },
  });
  t.after(() => api.app.close());
  const profile = createPresetProfile('srl');
  const buyer = await api.create('buyer', {
    profile: { ...profile, identity: { ...profile.identity, vat_number: expected.buyer_vat, tax_code: expected.buyer_tax_code } },
  });
  const control = { ...expected, account: buyer.account, company: buyer.id };
  const tenant = tenantScope({ account: buyer.account, company: buyer.id, mode: 'live' });
  await changeDirectBinding(api.repository, tenant, {
    action: 'activate', vat: expected.buyer_vat, taxCode: expected.buyer_tax_code, evidenceSha256: 'b'.repeat(64),
    companyVersion: 1, profileVersion: 1,
  }, NOW);
  const ref = { key: 'synthetic-inbox/file.xml', sha256: item.sha256, bytes: bytes.length, content_type: 'application/xml' };
  const ledger = new SdiLedger(api.kv);
  assert.equal(await ledger.receive({
    vat: expected.buyer_vat, sdiId: item.sdi_id, receivedAt: item.received_at, fileName: item.file_name,
    file: ref, metadata: { ...ref, key: 'synthetic-inbox/metadata.xml', sha256: 'd'.repeat(64) },
  }), 'received');

  const paths: string[] = [];
  const result = await reviewReceived({
    expected: control, archiveOrigin, now,
    formerProvider: manifest('former_provider', [], control), accounting: manifest('accounting', [row], control),
    readFormerXml: async () => { throw new Error('No former files'); },
    apiKey: api.key({ account: buyer.account, company: buyer.id }, 'live', scopes),
    fetch: async (target, init) => {
      const url = new URL(target);
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      const headers = new Headers(init.headers);
      if (url.origin === archiveOrigin) {
        assert.equal(headers.has('authorization'), false);
        assert.equal(url.pathname, '/sdi/received/' + buyer.id + '/' + item.sha256 + '.xml');
        return new Response(new Uint8Array(bytes), { headers: { 'Content-Length': String(bytes.length) } });
      }
      assert.equal(url.origin, 'https://api.openfatture.com');
      paths.push(url.pathname);
      const response = await api.app.inject({ method: 'GET', url: url.pathname + url.search, headers: Object.fromEntries(headers) });
      return new Response(response.body, {
        status: response.statusCode,
        headers: { 'OpenFatture-Version': String(response.headers['openfatture-version']) },
      });
    },
  });
  assert.equal(result.status, 'matched', JSON.stringify(result.findings));
  assert.equal(result.matched, 1);
  assert.deepEqual(paths.slice(0, 4), ['/v1/me', '/v1/company', '/v1/company/profile', '/v1/received_invoices']);
  assert.match(paths[4]!, /^\/v1\/received_invoices\/rin_[A-Z0-9]{26}\/xml$/);
});

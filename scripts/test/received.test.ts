import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TEST_MODE_CAUSALE } from '@openfatture/fatturapa';
import { reviewReceived, type ReviewOptions } from '../migration/received.js';
import type { Reason } from '../migration/received-evidence.js';
import {
  apiKey, archiveOrigin, company, expected, fixture, json, manifest, me, original, other, page, profile, scenario,
} from './received-fixtures.js';

const isArtifact = (url: URL) => url.origin === archiveOrigin;
const isLink = (url: URL) => url.pathname.endsWith('/xml');
const isList = (url: URL) => url.pathname === '/v1/received_invoices';
const hold = async (options: ReviewOptions, reason: Reason) => {
  const report = await reviewReceived(options);
  assert.equal(report.status, 'hold');
  assert.ok(report.findings.some(f => f.reason === reason), JSON.stringify({ reason, findings: report.findings }));
  return report;
};

test('reconciles an offline former delivery and paginated originals across suppliers, years and full series', async () => {
  const old = fixture(1);
  const supplier = fixture(2, original.replaceAll('20150261996', other));
  supplier.row.supplier_vat = other;
  const priorYear = fixture(3, original.replace('2026-12-01', '2025-12-01'));
  priorYear.row.date = '2025-12-01';
  const series = fixture(4, original.replace('FV-12/2026', 'FV-12/0026'));
  series.row.number = 'FV-12/0026';
  const skipped = { ...fixture(5).item, received_at: expected.until };
  const subset = [supplier, priorYear, series];
  const { options, requests } = scenario(subset, url => {
    if (!isList(url)) return;
    if (!url.searchParams.has('cursor')) return json(page([skipped, series.item], 'opaque+/='));
    return url.searchParams.get('cursor') === 'opaque+/=' ? json(page([priorYear.item, supplier.item])) : json({}, 400);
  });
  const result = await reviewReceived({
    ...options, formerProvider: manifest('former_provider', [old.row]),
    readFormerXml: async index => { assert.equal(index, 1); return old.bytes; },
    accounting: manifest('accounting', [old.row, ...subset.map(item => item.row)]),
  });
  assert.deepEqual(result, { status: 'matched', matched: 4, examined: { former_provider: 1, accounting: 4, openfatture: 3 }, findings: [] });
  assert.equal(requests.filter(({ url }) => isArtifact(url)).length, 3);
  assert.equal(requests.filter(({ url }) => isList(url)).length, 2);
  for (const { url, init } of requests) {
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.referrerPolicy, 'no-referrer');
    const headers = new Headers(init.headers);
    if (isArtifact(url)) {
      assert.deepEqual([...headers.keys()], ['accept-encoding']);
      assert.equal(headers.get('accept-encoding'), 'identity');
    } else {
      assert.equal(url.origin, 'https://api.openfatture.com');
      assert.equal(headers.get('authorization'), 'Bearer ' + apiKey);
      assert.equal(headers.get('openfatture-mode'), 'live');
      assert.equal(headers.get('openfatture-company'), expected.company);
    }
  }
});

test('rejects duplicate delivery IDs, inbox overlap, same-supplier same-year repeats and incomplete register coverage', async () => {
  const first = fixture(1);
  const second = fixture(2);
  const { options } = scenario([first]);
  await hold(scenario([first, first]).options, 'duplicate_delivery');
  await hold(scenario([first, second]).options, 'duplicate_invoice');
  second.item.sdi_id = first.item.sdi_id;
  await hold(scenario([first, second]).options, 'duplicate_delivery');
  const overlap = await hold({
    ...options, formerProvider: manifest('former_provider', [first.row]), readFormerXml: async () => first.bytes,
  }, 'duplicate_delivery');
  assert.equal(overlap.matched, 0);
  const third = fixture(3, original.replace('FV-12/2026', 'FV-13/2026'));
  third.row.number = 'FV-13/2026';
  const collision = await hold({
    ...scenario([first, third]).options,
    accounting: manifest('accounting', [first.row, third.row, { ...third.row, sdi_id: first.row.sdi_id }]),
  }, 'duplicate_invoice');
  assert.equal(collision.matched, 0);
  await hold({ ...options, accounting: manifest('accounting', [first.row, first.row]) }, 'duplicate_delivery');
  await hold({ ...options, accounting: manifest('accounting', []) }, 'missing_register');
  await hold({ ...scenario([]).options, accounting: options.accounting }, 'missing_delivery');
  await hold(scenario([]).options, 'missing_evidence');
});

test('checks manifest completeness, fixed scope, document identity and independent byte evidence', async () => {
  const { options, requests } = scenario();
  const { row } = fixture();
  const ledger = manifest('accounting', [row]);
  for (const change of [{ complete: false }, { row_count: 2 }, { source: 'former_provider' }]) {
    await hold({ ...options, accounting: { ...ledger, ...change } }, 'incomplete_ledger');
  }
  await hold({ ...options, expected: { ...expected, from: expected.until } }, 'invalid_scope');
  await hold({ ...options, accounting: { ...ledger, scope: { ...expected, buyer_vat: other } } }, 'invalid_scope');
  assert.equal(requests.length, 0);
  for (const [change, reason] of [
    [{ sdi_id: '' }, 'missing_evidence'], [{ body_count: 2 }, 'multi_body'], [{ body_index: 2 }, 'multi_body'],
    [{ buyer_vat: other }, 'buyer_mismatch'], [{ issued_by: 'PP' }, 'pp'], [{ issued_by: 'CC' }, 'unsupported_role'],
    [{ received_at: expected.until }, 'outside_window'], [{ number: '12' }, 'evidence_mismatch'],
    [{ document_type: 'TD04' }, 'evidence_mismatch'], [{ date: '2025-12-01' }, 'evidence_mismatch'],
    [{ supplier_vat: other }, 'evidence_mismatch'], [{ sha256: '0'.repeat(64) }, 'digest_mismatch'],
    [{ byte_length: row.byte_length + 1 }, 'length_mismatch'], [{ container: 'zip' }, 'unsupported_container'],
  ] as const) {
    await hold({ ...options, accounting: manifest('accounting', [{ ...row, ...change }]) }, reason);
  }
  const offline = { ...scenario([]).options, formerProvider: manifest('former_provider', [row]), accounting: ledger };
  await hold(offline, 'artifact_unavailable');
  await hold({ ...offline, readFormerXml: async () => Buffer.alloc(row.byte_length) }, 'digest_mismatch');
  await hold({ ...offline, readFormerXml: async () => Buffer.alloc(row.byte_length - 1) }, 'length_mismatch');
});

test('verifies the live operational key, account, company, profile, VAT and CF before reading the inbox', async () => {
  const local = scenario();
  await hold({ ...local.options, apiKey: 'of_test_invalid' }, 'invalid_credential');
  await hold({ ...local.options, archiveOrigin: 'https://api.openfatture.com' }, 'untrusted_origin');
  assert.equal(local.requests.length, 0);
  for (const [path, response, reason] of [
    ['/v1/me', { ...me(), credential: { ...me().credential, livemode: false } }, 'invalid_credential'],
    ['/v1/me', { ...me(), credential: { ...me().credential, account: 'different' } }, 'company_mismatch'],
    ['/v1/me', { ...me(), credential: { ...me().credential, scopes: ['company:read'] } }, 'invalid_credential'],
    ['/v1/me', { ...me(), credential: { ...me().credential, scopes: [...me().credential.scopes, 'invoices:write'] } }, 'invalid_credential'],
    ['/v1/me', { ...me(), credential: { ...me().credential, expires_at: expected.from } }, 'invalid_credential'],
    ['/v1/company', { ...company(), vat_verification: { state: 'pending' } }, 'company_mismatch'],
    ['/v1/company', { ...company(), sandbox_only: true }, 'company_mismatch'],
    ['/v1/company', { ...company(), id: 'different' }, 'company_mismatch'],
    ['/v1/company/profile', { ...profile(), livemode: false }, 'company_mismatch'],
    ['/v1/company/profile', { ...profile(), profile: { identity: { ...profile().profile.identity, tax_code: other } } }, 'buyer_mismatch'],
    ['/v1/company/profile', { ...profile(), profile: { identity: { ...profile().profile.identity, vat_number: other } } }, 'buyer_mismatch'],
  ] as const) {
    const { options, requests } = scenario(undefined, url => url.pathname === path ? json(response) : undefined);
    await hold(options, reason);
    assert.ok(!requests.some(({ url }) => isList(url)));
  }
  let version = 0;
  const changed = scenario(undefined, url => url.pathname.endsWith('/profile') ? json({ ...profile(), version: ++version }) : undefined);
  await hold(changed.options, 'buyer_changed');
});

test('bounds pagination and rejects looping, malformed and cross-mode pages', async () => {
  const { item } = fixture();
  const looping = scenario(undefined, url => isList(url) ? json(page([item], 'cycle')) : undefined);
  await hold(looping.options, 'cursor_loop');
  assert.equal(looping.requests.filter(({ url }) => isList(url)).length, 2);
  await hold({ ...looping.options, maxPages: 1 }, 'page_limit');
  for (const invalid of [
    { ...page([item]), has_more: true }, { ...page([item], 'x'), has_more: false }, page([], 'again'),
    page([{ ...item, livemode: false }]), page([{ ...item, sdi_id: '0' }]), page([{ ...item, id: '../other' }]),
  ]) {
    await hold(scenario(undefined, url => isList(url) ? json(invalid) : undefined).options, 'invalid_page');
  }
});

test('renews a stale or expired artifact capability once, never forwards API credentials and refuses redirects', async () => {
  const { link } = fixture();
  for (const firstFailure of ['stale', 'forbidden']) {
    let calls = 0;
    const { options, requests } = scenario(undefined, url => {
      if (isLink(url) && ++calls === 1 && firstFailure === 'stale') return json({ ...link, expires_at: expected.from });
      if (isArtifact(url) && calls === 1 && firstFailure === 'forbidden') return new Response(null, { status: 403 });
    });
    assert.equal((await reviewReceived(options)).status, 'matched');
    assert.equal(calls, 2);
    for (const request of requests.filter(row => isArtifact(row.url))) assert.equal(new Headers(request.init.headers).has('Authorization'), false);
  }
  const expired = scenario(undefined, url => isLink(url) ? json({ ...link, expires_at: expected.until }) : undefined);
  await hold(expired.options, 'expired_link');
  assert.equal(expired.requests.filter(({ url }) => isLink(url)).length, 2);
  assert.ok(!expired.requests.some(({ url }) => isArtifact(url)));
  for (const predicate of [isList, isLink, isArtifact]) {
    const { options, requests } = scenario(undefined, url => predicate(url) ? Response.redirect('https://elsewhere.invalid/', 302) : undefined);
    await hold(options, 'redirect');
    assert.ok(!requests.some(({ url }) => url.hostname === 'elsewhere.invalid'));
  }
  for (const url of ['https://elsewhere.invalid/', 'http://storage.example.invalid/', 'https://user@storage.example.invalid/']) {
    const blocked = scenario(undefined, target => isLink(target) ? json({ ...link, url }) : undefined);
    await hold(blocked.options, 'untrusted_origin');
    assert.ok(!blocked.requests.some(row => row.url.origin !== 'https://api.openfatture.com'));
  }
});

test('requires a received artifact matching its list entry, exact raw digest and bounded complete length', async () => {
  const { link, bytes } = fixture();
  for (const mutation of [{ artifact: 'receipt' }, { file_name: 'different.xml' }, { sha256: '0'.repeat(64) }]) {
    const { options, requests } = scenario(undefined, target => isLink(target) ? json({ ...link, ...mutation }) : undefined);
    await hold(options, 'sha256' in mutation ? 'digest_mismatch' : 'invalid_link');
    assert.ok(!requests.some(({ url }) => isArtifact(url)));
  }
  const n = bytes.length;
  for (const size of [undefined, '000', '0', String(n + 1), String(n - 1), String(6 * 1024 * 1024)]) {
    const { options } = scenario(undefined, url => isArtifact(url)
      ? new Response(new Uint8Array(bytes), { headers: size === undefined ? {} : { 'Content-Length': size } }) : undefined);
    await hold(options, 'length_mismatch');
  }
  for (const [key, value] of [['Content-Encoding', 'gzip'], ['Content-Range', 'bytes 1-3/10'], ['Transfer-Encoding', 'chunked']]) {
    const { options } = scenario(undefined, url => isArtifact(url)
      ? new Response(new Uint8Array(bytes), { headers: { 'Content-Length': String(n), [key]: value } }) : undefined);
    await hold(options, 'length_mismatch');
  }
  const changed = scenario(undefined, url => isArtifact(url) ? new Response(new Uint8Array(n), { headers: { 'Content-Length': String(n) } }) : undefined);
  await hold(changed.options, 'digest_mismatch');
});

test('holds wrong buyer, PP, non-supplier issuing roles, multiple bodies, unsupported formats and untrusted XML', async () => {
  const body = original.match(/<FatturaElettronicaBody>[\s\S]*?<\/FatturaElettronicaBody>/)![0];
  const buyerVatTag = '<IdCodice>' + expected.buyer_vat + '</IdCodice>';
  for (const [xml, reason] of [
    [original.replace(expected.buyer_vat, other), 'buyer_mismatch'],
    [original.replace(buyerVatTag, buyerVatTag + '</IdFiscaleIVA><CodiceFiscale>' + other + '</CodiceFiscale>').replace('</CodiceFiscale>\n        </IdFiscaleIVA>', '</CodiceFiscale>'), 'buyer_mismatch'],
    [original.replace('FV-12/2026', '12/PP'), 'pp'],
    [original.replace('TD01', 'TD06'), 'unsupported_type'],
    [original.replace('</FatturaElettronicaHeader>', '<SoggettoEmittente>CC</SoggettoEmittente></FatturaElettronicaHeader>'), 'unsupported_role'],
    [original.replace(body, body + body), 'multi_body'],
    [original.replace('versione="FPR12"', 'versione="FPA12"'), 'unsupported_format'],
    [original.replace('</DatiGeneraliDocumento>', '<Causale>' + TEST_MODE_CAUSALE + '</Causale></DatiGeneraliDocumento>'), 'test_document'],
    [original.replace('<p:FatturaElettronica ', '<!DOCTYPE xml><p:FatturaElettronica '), 'invalid_xml'],
  ] as const) {
    await hold(scenario([fixture(1, xml)]).options, reason);
  }
  for (const extension of ['.p7m', '.zip']) {
    const sample = fixture();
    sample.item.file_name += extension;
    const { options, requests } = scenario([sample]);
    await hold(options, 'unsupported_container');
    assert.ok(!requests.some(({ url }) => isLink(url)));
  }
});

test('keeps reports free of IDs, supplier names, numbers, digests, URLs, credentials and raw exception text', async () => {
  const { link, row, item } = fixture();
  const secret = [apiKey, link.url, row.sha256, row.sdi_id, row.number, item.file_name, item.id, expected.account, expected.company,
    expected.buyer_vat, row.supplier_vat, 'Sandbox Esempio SRL', 'temporary-secret'];
  const { options } = scenario(undefined, url => {
    if (isArtifact(url)) throw new Error(secret.join(' '));
    return undefined;
  });
  const report = await hold(options, 'artifact_unavailable');
  for (const value of secret) assert.ok(!JSON.stringify(report).includes(value));
});

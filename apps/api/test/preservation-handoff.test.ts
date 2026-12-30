import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { generateApiKey } from '../src/v1/api-key-format.js';
import { sha256 } from '../src/v1/invoice-files.js';
import { checksum } from '../src/v1/numbering-report.js';

const { run } = await import(new URL('../../docs/public/examples/preservation-handoff.mjs', import.meta.url).href);
const source = 'inv_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCB';
const xml = '<example>synthetic</example>\r\n';
const original = sha256(xml);
const file = {
  file_name: 'example.xml', bytes: Buffer.byteLength(xml), sdi_id: '18200',
  download_path: '/v1/invoices/' + source + '/transmissions/2/files/invoice', response: 'artifact_link',
  provider_reference: 'contract-1', agreement_sha256: '6'.repeat(64),
  deduplication_key: checksum(['preservation_handoff.v1', company, true, 'issued', original]),
};
const context = {
  OF_COMPANY: company, OF_API_KEY: generateApiKey('live'), OF_MODE: 'live', OF_ARCHIVE_ORIGIN: 'https://storage.example.invalid',
  OF_PROVIDER_REFERENCE: file.provider_reference, OF_AGREEMENT_SHA256: file.agreement_sha256,
};
const plan = {
  object: 'preservation_handoff', source, company, direction: 'issued', source_date: '2026-12-07', date_basis: 'document',
  provider: 'external', policy_sequence: 4, item_token: 'a'.repeat(64), coverage: 'included', livemode: true, preservation_verified: false,
  original_sha256: original, next_action: 'prepare_external', transfer: file,
};
const selected = {
  object: 'artifact_link', artifact: 'fiscal_original', file_name: file.file_name, url: context.OF_ARCHIVE_ORIGIN + '/private.xml',
  expires_at: '2099-12-31T23:59:59Z', sha256: original,
};
const api = 'https://api.openfatture.com';
const manifest = api + '/v1/preservation/items/' + source + '/handoff';
const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true });
});

type Fixture = { first?: typeof plan; second?: typeof plan; link?: typeof selected; bytes?: string };
async function connector({ first = plan, second = first, link = selected, bytes = xml }: Fixture = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'openfatture-provider-'));
  directories.push(dir);
  const calls: string[] = [];
  let reads = 0;
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit) => {
    const url = input.toString();
    calls.push(url);
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' });
    if (url === selected.url) {
      expect(init.headers).toBeUndefined();
      expect(init.credentials).toBe('omit');
      return new Response(bytes);
    }
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer ' + context.OF_API_KEY);
    if (url === manifest) return Response.json(reads++ ? second : first);
    if (url === api + file.download_path) return Response.json(link);
    throw new Error('Unexpected request');
  });
  const prepare = (env = {}, path?: string) => run(['prepare', source, 'generic', dir, ...(path ? [path] : [])], { ...context, ...env });
  return { dir, calls, prepare };
}

it('reads only a pinned temporary fiscal original, without forwarding credentials, and rechecks before writing', async () => {
  const { dir, calls, prepare } = await connector();
  const results = await Promise.allSettled([prepare(), prepare()]);
  expect(results.map(x => x.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(calls.filter(url => url === manifest)).toHaveLength(4);
  expect(calls.filter(url => url === selected.url)).toHaveLength(2);
  const name = file.deduplication_key + '.json';
  expect(await readdir(dir)).toEqual([name]);
  const text = await readFile(join(dir, name), 'utf8');
  expect(JSON.parse(text)).toMatchObject({ format: 'generic', livemode: true, preservation_verified: false,
    file: { content_base64: Buffer.from(xml).toString('base64'), sdi_id: file.sdi_id, file_name: file.file_name } });
  expect(text).not.toContain(context.OF_API_KEY);
  expect(text).not.toContain(selected.url);
});

it('blocks unexpected contexts, unpinned origins, working copies and existing observations before storage access', async () => {
  for (const first of [
    { ...plan, company: 'other' }, { ...plan, livemode: false }, { ...plan, provider: 'agenzia_entrate' },
    { ...plan, next_action: 'review_existing' }, { ...plan, coverage: 'outside' }, { ...plan, preservation_verified: true },
    { ...plan, transfer: { ...file, download_path: '/v1/invoices/' + source + '/xml' } },
  ]) {
    const { dir, calls, prepare } = await connector({ first });
    await expect(prepare()).rejects.toThrow();
    expect(calls).toEqual([manifest]);
    expect(await readdir(dir)).toEqual([]);
  }
  for (const change of [{ url: 'https://other.invalid/file' }, { expires_at: '2000-01-01T00:00:00Z' }, { artifact: 'rejected' }]) {
    const { dir, calls, prepare } = await connector({ link: { ...selected, ...change } });
    await expect(prepare()).rejects.toThrow('pin');
    expect(calls).toEqual([manifest, api + file.download_path]);
    expect(await readdir(dir)).toEqual([]);
  }
});

it('stops on different original bytes, a changed plan, wrong key mode or a non-production origin for live data', async () => {
  const { prepare, dir, calls } = await connector({ bytes: xml.replace('example', 'Example') });
  await expect(prepare({ OF_MODE: 'test' })).rejects.toThrow('matching');
  await expect(prepare({ OF_ORIGIN: 'http://127.0.0.1:1111' })).rejects.toThrow('origin');
  expect(calls).toEqual([]);
  await expect(prepare()).rejects.toThrow('differs');
  expect(await readdir(dir)).toEqual([]);
  const changed = await connector({ second: { ...plan, item_token: '7'.repeat(64) } });
  const path = join(changed.dir, 'offline.xml');
  await writeFile(path, xml);
  await expect(changed.prepare({}, path)).rejects.toThrow('changed');
  expect(changed.calls).toEqual([manifest, manifest]);
  expect(await readdir(changed.dir)).toEqual(['offline.xml']);
});

it('requires the complete independent agreement and rejects missing provider details before accessing an original', async () => {
  const { dir, calls, prepare } = await connector();
  await expect(prepare({ OF_AGREEMENT_SHA256: '0'.repeat(64) })).rejects.toThrow('agreement');
  await expect(prepare({ OF_PROVIDER_REFERENCE: undefined })).rejects.toThrow('agreement');
  expect(calls).toEqual([manifest, manifest]);
  expect(await readdir(dir)).toEqual([]);
  for (const field of ['sdi_id', 'file_name', 'provider_reference', 'agreement_sha256']) {
    const partial = await connector({ first: { ...plan, transfer: { ...file, [field]: undefined } } });
    await expect(partial.prepare({ OF_PROVIDER_REFERENCE: undefined })).rejects.toThrow('transfer');
    expect(partial.calls).toEqual([manifest]);
    expect(await readdir(partial.dir)).toEqual([]);
  }
});

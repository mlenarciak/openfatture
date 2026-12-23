// Run with Node 22+. No packages. No transmission, invoice, key-management or correction endpoints.
// Keep private directories, the checkpoint and all bytes in independent custody.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = /^[a-f0-9]{64}$/;
const companyId = /^cmp_[0-9A-HJKMNP-TV-Z]{26}$/;
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object'
    ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
    : JSON.stringify(value);
class Failure extends Error {}
function check(ok, message) { if (!ok) throw new Failure(message); }

async function local(path, action) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    check((await file.stat()).isFile(), 'Expected a regular file');
    return await action(file);
  } finally { await file.close(); }
}
const read = (path, max) => local(path, async file => {
  check((await file.stat()).size <= max, 'File exceeds the expected size');
  return file.readFile();
});
const write = (path, value) => writeFile(path, value, { flag: 'wx', mode: 0o600 });
async function lines(path, visit) {
  await local(path, async file => {
    let line = 0;
    for await (const text of file.readLines()) {
      check(text.length && Buffer.byteLength(text) <= 5.5 * 1024 * 1024, 'Invalid line length');
      await visit(JSON.parse(text), ++line);
    }
    return line;
  });
}
async function client(action) {
  const { OF_ORIGIN, OF_API_KEY, OF_COMPANY, OF_MODE } = process.env;
  check(OF_ORIGIN && OF_API_KEY && companyId.test(OF_COMPANY) && ['test', 'live'].includes(OF_MODE), 'Set OF_ORIGIN, OF_API_KEY, OF_COMPANY and OF_MODE');
  const origin = new URL(OF_ORIGIN);
  const localTest = origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && OF_MODE === 'test';
  check(origin.origin === OF_ORIGIN && (localTest || origin.origin === 'https://api.openfatture.com'), 'Use the hosted origin or HTTP loopback in test');
  check(OF_API_KEY.startsWith('of_' + OF_MODE + '_'), 'Wrong key mode');
  async function call(path, body) {
    for (let retry = 0; ; retry++) {
      const response = await fetch(origin.origin + '/v1' + path, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(35_000),
        headers: { Authorization: 'Bearer ' + OF_API_KEY, 'OpenFatture-Version': '2026-12-01',
          ...(body && { 'Content-Type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }),
      });
      if ([429, 503].includes(response.status) && retry < 4 && (!body || path === '/invoice_imports')) {
        await response.body?.cancel();
        const delay = Number(response.headers.get('retry-after')) || 2 ** (retry + 1);
        await wait(Math.max(1, Math.min(120, delay)) * 1000);
        continue;
      }
      check(response.ok, 'HTTP ' + response.status);
      return response.json();
    }
  }
  const { credential } = await call('/me');
  check(credential.type === 'api_key' && credential.kind === 'operational' && credential.company === OF_COMPANY &&
    credential.livemode === (OF_MODE === 'live') && !credential.agent && credential.scopes?.includes('exports:read') &&
    (action !== 'import' || credential.scopes.includes('invoice_imports:write')), 'Check the company, mode and key permissions');
  return { call, matches: row => row.company === OF_COMPANY && row.livemode === credential.livemode };
}

async function ingest(path) {
  const { call, matches } = await client('import');
  let done = 0;
  let findings = 0;
  try {
    await lines(path, async payload => {
      check(digest.test(payload.sha256) && sha(Buffer.from(payload.content_base64, 'base64')) === payload.sha256,
        'Pin the exact original using sha256 on each row');
      const record = await call('/invoice_imports', payload);
      check(matches(record) && record.dispatch_allowed === false && record.files[0].sha256 === payload.sha256 &&
        record.reference === payload.reference && record.source === payload.source, 'Response differs from input');
      done++;
      if (record.findings.length) findings++;
      console.log(JSON.stringify({ line: done, id: record.id, sequence: record.sequence, findings: record.findings }));
    });
    check(done > 0, 'Empty input');
  } catch (error) {
    console.error('Stopped at input line ' + (done + 1) + '. Exact repeats are safe.');
    throw error;
  }
  console.log(JSON.stringify({ processed: done, with_findings: findings }));
}

async function download(dir) {
  const { call, matches } = await client('export');
  await mkdir(dir, { mode: 0o700 });
  await mkdir(join(dir, 'files'), { mode: 0o700 });
  const snapshot = await call('/exports', { kind: 'invoice_imports' });
  check(matches(snapshot) && /^exp_[0-9A-HJKMNP-TV-Z]{26}$/.test(snapshot.id) &&
    digest.test(snapshot.root_sha256) && Number.isSafeInteger(snapshot.entries), 'Unexpected export');
  console.log(JSON.stringify({ snapshot: snapshot.id, pinned_root: snapshot.root_sha256, entries: snapshot.entries }));
  await write(join(dir, 'snapshot.json'), JSON.stringify(snapshot) + '\n');
  const stream = await open(join(dir, 'journal.ndjson'), 'wx', 0o600);
  const files = new Set();
  const unavailable = [];
  let after = 0;
  try {
    for (;;) {
      const page = await call('/exports/' + snapshot.id + '?after=' + after);
      check(canonical(page.snapshot) === canonical(snapshot), 'Changed export');
      unavailable.push(...page.unavailable);
      for (const row of page.data) {
        check(matches(row) && row.sequence === ++after && /^imp_[0-9A-HJKMNP-TV-Z]{26}$/.test(row.id), 'Unexpected record');
        await stream.writeFile(JSON.stringify(row) + '\n');
        for (const [index, file] of row.files.entries()) {
          check(file.index === index && digest.test(file.sha256), 'Unexpected file');
          if (files.has(file.sha256) || page.unavailable.some(item => item.id === row.id && item.index === index)) continue;
          const part = await call('/invoice_imports/' + row.id + '/files/' + index);
          check(part.id === row.id && canonical(part.file) === canonical(file), 'Mismatched file metadata');
          const bytes = Buffer.from(part.content_base64, 'base64');
          check(bytes.length === file.bytes && sha(bytes) === file.sha256, 'File check failed');
          await write(join(dir, 'files', file.sha256 + '.bin'), bytes);
          files.add(file.sha256);
        }
      }
      if (!page.has_more) break;
      check(page.data.length && page.next_after === after && after < snapshot.entries, 'Invalid continuation');
    }
  } finally { await stream.close(); }
  await write(join(dir, 'unavailable.json'), JSON.stringify(unavailable) + '\n');
  check(!unavailable.length, 'Incomplete archive. See unavailable.json and recover the originals.');
  const report = await verify(dir, snapshot.root_sha256);
  await write(join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ verified_files: files.size, current_records: report.current_records, with_findings: report.with_findings }));
}

async function verify(dir, expected) {
  check(digest.test(expected), 'Provide the independent export root SHA-256');
  check((await lstat(dir)).isDirectory() && (await lstat(join(dir, 'files'))).isDirectory(), 'Expected real directories');
  const snapshot = JSON.parse((await read(join(dir, 'snapshot.json'), 64 * 1024)).toString());
  check(snapshot.kind === 'invoice_imports' && snapshot.version === 1 && companyId.test(snapshot.company) &&
    snapshot.root_sha256 === expected && typeof snapshot.livemode === 'boolean', 'Wrong checkpoint');
  let prior = '0'.repeat(64);
  let entries = 0;
  const current = new Map();
  const files = new Set();
  await lines(join(dir, 'journal.ndjson'), async row => {
    const { record_sha256, ...fields } = row;
    check(row.company === snapshot.company && row.livemode === snapshot.livemode && row.sequence === ++entries &&
      row.previous_sha256 === prior && sha(canonical(fields)) === record_sha256, 'Broken journal at entry ' + entries);
    prior = record_sha256;
    const key = canonical([row.direction, row.source, row.reference]);
    const old = current.get(key);
    check((old?.id ?? null) === row.revises && (old?.revision ?? 0) + 1 === row.revision, 'Broken revision chain');
    current.set(key, row);
    for (const [index, file] of row.files.entries()) {
      check(file.index === index && digest.test(file.sha256), 'Invalid index or digest');
      const bytes = await read(join(dir, 'files', file.sha256 + '.bin'), 4 * 1024 * 1024);
      check(bytes.length === file.bytes && sha(bytes) === file.sha256, 'File check failed at entry ' + entries);
      files.add(file.sha256);
    }
  });
  check(entries === snapshot.entries && prior === expected, 'Incomplete journal or incorrect root');
  const sums = new Map();
  let unresolved = 0;
  let incomplete = 0;
  for (const row of current.values()) {
    if (row.findings.length) unresolved++;
    if (row.body_count !== row.documents.length || !row.body_count) incomplete++;
    for (const doc of row.documents) {
      const group = [row.direction, doc.date?.slice(0, 7) ?? 'unknown', doc.document_type, doc.currency];
      const key = canonical(group);
      if (!sums.has(key)) sums.set(key, { group, bodies: 0, missing: 0, document_total: 0n, taxable: 0n, tax: 0n });
      const sum = sums.get(key);
      sum.bodies++;
      for (const field of ['document_total', 'taxable', 'tax']) {
        if (typeof doc[field] !== 'string' || !/^-?[0-9]+\.[0-9]{2}$/.test(doc[field])) { sum.missing++; continue; }
        sum[field] += BigInt(doc[field].replace('.', ''));
      }
    }
  }
  return {
    entries, current_records: current.size, with_findings: unresolved, files: files.size, incomplete_body_sets: incomplete,
    basis: 'Latest revision only. Source amounts in minor units grouped by direction, month, type and currency. No netting or inferred outcomes.',
    totals: [...sums.values()].map(({ group, bodies, missing, document_total, taxable, tax }) => ({
      group, bodies, missing_fields: missing, document_total: String(document_total), taxable: String(taxable), tax: String(tax),
    })),
  };
}

try {
  const [action, path, root, ...extra] = process.argv.slice(2);
  check(path && !extra.length && (action === 'verify' || !root), 'Use import FILE.ndjson, export NEW_DIRECTORY or verify DIRECTORY ROOT_SHA256');
  if (action === 'import') await ingest(path);
  else if (action === 'export') await download(path);
  else if (action === 'verify') console.log(JSON.stringify(await verify(path, root)));
  else throw new Failure('Choose import, export or verify');
} catch (error) {
  console.error(error instanceof Failure ? error.message : 'Archive operation failed. Check input, permissions, storage and connectivity.');
  process.exitCode = 1;
}

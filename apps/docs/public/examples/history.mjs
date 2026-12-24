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
async function lines(path, visit, fingerprint) {
  await local(path, async file => {
    let line = 0;
    for await (const text of file.readLines()) {
      check(text.length && Buffer.byteLength(text) <= 5.5 * 1024 * 1024, 'Invalid line length');
      fingerprint?.update(text).update('\n');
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

async function verify(dir, expected, controls) {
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
  if (controls) return reconcile(snapshot, current, ...controls);
  const sums = new Map();
  let unresolved = 0;
  let incomplete = 0;
  for (const row of current.values()) {
    if (row.findings.length) unresolved++;
    if (row.body_count !== row.documents.length || !row.body_count) incomplete++;
    for (const doc of row.documents) addBody(sums, row.direction, doc);
  }
  return {
    entries, current_records: current.size, with_findings: unresolved, files: files.size, incomplete_body_sets: incomplete,
    basis: 'Latest revision only. Source amounts in minor units grouped by direction, month, type and currency. No netting or inferred outcomes.',
    totals: totals(sums),
  };
}

function addBody(sums, direction, doc) {
  const group = [direction, doc.date?.slice(0, 7) ?? 'unknown', doc.document_type, doc.currency];
  const key = canonical(group);
  if (!sums.has(key)) sums.set(key, { group, bodies: 0, missing: 0, document_total: 0n, taxable: 0n, tax: 0n });
  const sum = sums.get(key);
  sum.bodies++;
  for (const field of ['document_total', 'taxable', 'tax']) {
    if (typeof doc[field] !== 'string' || !/^-?[0-9]+\.[0-9]{2}$/.test(doc[field])) { sum.missing++; continue; }
    sum[field] += BigInt(doc[field].replace('.', ''));
  }
}
function totals(sums) {
  return [...sums.values()].map(({ group, bodies, missing, document_total, taxable, tax }) => ({
    group, bodies, missing_fields: missing, document_total: String(document_total), taxable: String(taxable), tax: String(tax),
  }));
}

// Independently supplied register and source bundles. The journal and all bytes must already have
// passed verify(), including earlier revisions, other providers and months outside this selection.
const isText = (value, pattern) => typeof value === 'string' && pattern.test(value);
const month = value => isText(value, /^[0-9]{4}-(0[1-9]|1[0-2])$/);
const date = value => isText(value, /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const exactKeys = (value, required, optional = []) => value && typeof value === 'object' && !Array.isArray(value) &&
  required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const recordKey = row => canonical([row.direction, row.reference]);
const bodyKey = (row, index) => canonical([row.direction, row.reference, index]);
const identity = party => party?.vat_country && party.vat_number ? 'VAT:' + party.vat_country + ':' + party.vat_number
  : !party?.vat_number && party?.tax_code ? 'CF:' + party.tax_code : null;
const detail = ['number', 'date', 'document_type', 'currency', 'document_total', 'taxable', 'tax'];
const recordFields = ['direction', 'reference'];
const validKey = row => ['inbound', 'outbound'].includes(row.direction) && isText(row.reference, /^[A-Za-z0-9][A-Za-z0-9_:.+/=-]{0,127}$/);
const inRange = (value, scope) => value.slice(0, 7) >= scope.from_month && value.slice(0, 7) <= scope.through_month;
const counts = ['records', 'attempts', 'files', 'bodies'];

function scopeOf(row, snapshot) {
  check(exactKeys(row, ['object', 'company', 'livemode', 'company_vat_number', 'source', 'from_month', 'through_month', ...counts]) &&
    row.object === 'history_register.v1' && row.company === snapshot.company && row.livemode === snapshot.livemode &&
    isText(row.company_vat_number, /^[0-9]{11}$/) && isText(row.source, /^[a-z0-9][a-z0-9_-]{0,31}$/) &&
    month(row.from_month) && month(row.through_month) && row.from_month <= row.through_month &&
    row.from_month.slice(0, 4) === row.through_month.slice(0, 4) &&
    counts.every(key => Number.isSafeInteger(row[key]) && row[key] >= 0) && row.records > 0 &&
    row.files >= row.records && row.bodies >= row.records, 'Invalid register header or wrong company or mode');
  return row;
}
function registerBody(row, scope, line) {
  const validParty = value => isText(value, /^(VAT:[A-Z]{2}:[A-Za-z0-9]{1,28}|CF:[A-Za-z0-9]{1,28})$/);
  check(exactKeys(row, [...recordFields, 'body_index', 'supplier_id', 'buyer_id', ...detail]) && validKey(row) &&
    Number.isInteger(row.body_index) && row.body_index >= 1 && row.body_index <= 50 &&
    validParty(row.supplier_id) && validParty(row.buyer_id) && isText(row.number, /^.{1,20}$/u) &&
    date(row.date) && inRange(row.date, scope) && isText(row.currency, /^[A-Z]{3}$/) && isText(row.document_type, /^TD[0-9]{2}$/) &&
    ['document_total', 'taxable', 'tax'].every(key => isText(row[key], /^-?[0-9]{1,18}\.[0-9]{2}$/)),
    'Invalid or out-of-period register body at line ' + line);
}
function sourceFiles(row, scope, line) {
  const invalid = 'Invalid provider bundle at line ' + line;
  check(exactKeys(row, [...recordFields, 'source', 'company_vat_number', 'file_name', 'content_base64', 'sha256'],
    ['evidence', 'attempts', 'sdi_id', 'expected', 'revises', 'allow_unreadable']) &&
    validKey(row) && row.source === scope.source && row.company_vat_number === scope.company_vat_number &&
    (row.allow_unreadable === undefined || typeof row.allow_unreadable === 'boolean') &&
    isText(row.sha256, digest) && (row.attempts === undefined || (Array.isArray(row.attempts) && row.attempts.length <= 16)) &&
    (row.evidence === undefined || (Array.isArray(row.evidence) && row.evidence.length <= 15)), invalid);
  let length = 0;
  return [row, ...(row.evidence ?? [])].map((file, index) => {
    check(!index || exactKeys(file, ['kind', 'file_name', 'content_base64'], ['sha256', 'attempt']), invalid);
    check(typeof file.content_base64 === 'string', invalid);
    const bytes = Buffer.from(file.content_base64, 'base64');
    length += bytes.length;
    const hash = sha(bytes);
    check(bytes.length && length <= 4 * 1024 * 1024 && bytes.toString('base64') === file.content_base64 &&
      (file.sha256 === undefined || file.sha256 === hash), 'Invalid bytes or digest at provider line ' + line);
    return { index, kind: index ? file.kind : 'original', file_name: file.file_name, bytes: bytes.length,
      sha256: hash, attempt: file.attempt ?? null };
  });
}

async function reconcile(snapshot, current, provider, register) {
  const issues = [];
  let differences = 0;
  function flag(code, where = {}) {
    differences++;
    if (issues.length < 50) issues.push({ code, ...where });
  }
  const registerHash = createHash('sha256');
  const providerHash = createHash('sha256');
  let scope;
  const book = new Map();
  const accounts = new Map();
  await lines(register, async (row, line) => {
    if (line === 1) { scope = scopeOf(row, snapshot); return; }
    registerBody(row, scope, line);
    const key = bodyKey(row, row.body_index);
    if (book.has(key)) flag('duplicate_register_body', { register_line: line });
    else book.set(key, { row, line });
    addBody(accounts, row.direction, row);
  }, registerHash);
  check(scope, 'Missing register header');

  const saved = new Map();
  const selected = new Map();
  const observed = { records: 0, attempts: 0, files: 0, bodies: 0 };
  const matched = { records: 0, attempts: 0, files: 0, bodies: 0 };
  for (const row of current.values()) {
    if (row.source !== scope.source) continue;
    const sequence = row.sequence;
    const unknown = !row.body_count || row.body_count !== row.documents.length || row.documents.some(doc => !date(doc.date));
    if (unknown) flag('unknown_period', { sequence });
    const included = row.documents.filter(doc => date(doc.date) && inRange(doc.date, scope));
    if (!included.length && !unknown) continue;
    check(row.company_vat_number === scope.company_vat_number && row.dispatch_allowed === false && row.credit_allowed === false &&
      row.outcome_verified === false && row.preservation_verified === false, 'Wrong VAT or unexpected journal role at entry ' + sequence);
    selected.set(recordKey(row), row);
    observed.records++;
    observed.files += row.files.length;
    observed.attempts += row.attempts.length;
    for (const finding of row.findings) flag('review_' + finding, { sequence });
    for (const doc of included) {
      observed.bodies++;
      const key = bodyKey(row, doc.index);
      const entry = book.get(key);
      const where = { sequence, body_index: doc.index };
      if (isText(doc.document_type, /^TD[0-9]{2}$/) && isText(doc.currency, /^[A-Z]{3}$/)) addBody(saved, row.direction, doc);
      else flag('invalid_group', where);
      if (!entry) { flag('missing_register_body', where); continue; }
      book.delete(key);
      const fields = detail.filter(field => doc[field] !== entry.row[field]);
      if (entry.row.supplier_id !== identity(row.supplier)) fields.push('supplier_id');
      if (entry.row.buyer_id !== identity(row.buyer)) fields.push('buyer_id');
      if (fields.length) flag('register_difference', { ...where, register_line: entry.line, fields });
      else matched.bodies++;
    }
  }
  for (const entry of book.values()) flag('extra_register_body', { register_line: entry.line });
  for (const field of counts) if (scope[field] !== observed[field]) flag('control_count', { field });
  const seen = new Set();
  await lines(provider, async (input, line) => {
    const key = recordKey(input);
    const files = sourceFiles(input, scope, line);
    if (seen.has(key)) { flag('duplicate_provider_record', { provider_line: line }); return; }
    seen.add(key);
    const row = selected.get(key);
    if (!row) { flag('extra_provider_record', { provider_line: line }); return; }
    selected.delete(key);
    const where = { provider_line: line, sequence: row.sequence };
    const before = differences;
    if (canonical(files) !== canonical(row.files)) flag('file_difference', where);
    else matched.files += files.length;
    if (canonical(input.attempts ?? []) !== canonical(row.attempts)) flag('attempt_difference', where);
    else matched.attempts += row.attempts.length;
    if ((input.sdi_id ?? null) !== row.sdi_id || (input.revises ?? null) !== row.revises ||
        canonical(input.expected ?? []) !== canonical(row.expected)) flag('provider_difference', where);
    if (differences === before) matched.records++;
  }, providerHash);
  for (const row of selected.values()) flag('missing_provider_record', { sequence: row.sequence });
  const ordered = sums => totals(new Map([...sums.keys()].sort().map(key => [key, sums.get(key)])));
  return {
    object: 'history_reconciliation.v1', status: differences ? 'needs_review' : 'matched',
    root_sha256: snapshot.root_sha256, verified_entries: snapshot.entries, livemode: scope.livemode,
    from_month: scope.from_month, through_month: scope.through_month, observed, matched,
    provider_sha256: providerHash.digest('hex'), register_sha256: registerHash.digest('hex'),
    basis: 'Current evidence per record, bodies by document month. Minor units by direction, month, type and currency. No netting.',
    journal_totals: ordered(saved), register_totals: ordered(accounts), differences, issues, omitted: differences - issues.length,
    dispatch_allowed: false, credit_allowed: false, outcome_verified: false, preservation_verified: false,
  };
}

try {
  const [action, path, root, ...extra] = process.argv.slice(2);
  check(path && ((action === 'reconcile' && extra.length === 2) ||
    (!extra.length && (action === 'verify' || root === undefined))), 'Use import FILE.ndjson, export NEW_DIRECTORY, verify DIRECTORY ROOT_SHA256 or reconcile DIRECTORY ROOT_SHA256 PROVIDER.ndjson REGISTER.ndjson');
  if (action === 'import') await ingest(path);
  else if (action === 'export') await download(path);
  else if (action === 'verify') console.log(JSON.stringify(await verify(path, root)));
  else if (action === 'reconcile') {
    const report = await verify(path, root, extra);
    console.log(JSON.stringify(report));
    if (report.differences) process.exitCode = 2;
  } else throw new Failure('Choose import, export, verify or reconcile');
} catch (error) {
  console.error(error instanceof Failure ? error.message : 'Archive operation failed. Check input, permissions, storage and connectivity.');
  process.exitCode = 1;
}

// Node 22+. Read-only export and offline checks. Does not call a preservation provider or extract packages.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

class Failure extends Error {}
function check(ok, message) { if (!ok) throw new Failure(message); }
const digest = /^[0-9a-f]{64}$/;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = x => Array.isArray(x) ? '[' + x.map(canonical).join(',') + ']'
  : x && typeof x === 'object' ? '{' + Object.keys(x).sort().map(key => JSON.stringify(key) + ':' + canonical(x[key])).join(',') + '}'
    : JSON.stringify(x);
const company = /^cmp_[0-9A-HJKMNP-TV-Z]{26}$/;
const source = /^(inv|imp|rin)_[0-9A-HJKMNP-TV-Z]{26}$/;
const max = 64 * 1024 * 1024;
const zero = '0'.repeat(64);

async function local(path, action) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    check(stat.isFile() && stat.size > 0, 'Expected a non-empty local file');
    return await action(file, stat.size);
  } finally { await file.close(); }
}
async function load(path) {
  return local(path, async (file, bytes) => {
    check(bytes <= max, 'Local report exceeds 64 MiB');
    return JSON.parse(await file.readFile('utf8'));
  });
}
async function hashFile(path) {
  return local(path, async (file, bytes) => {
    const hash = createHash('sha256');
    let read = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      read += chunk.length;
      hash.update(chunk);
    }
    check(read === bytes, 'File changed during verification');
    return hash.digest('hex');
  });
}

function transitions(previous, policy, observation) {
  if (previous === 'submitted') return ['rejected', 'receipt', 'disputed'];
  if (['receipt', 'retrieved', 'retrieval_failed'].includes(previous)) return ['retrieved', 'retrieval_failed', 'disputed'];
  if (!previous && policy.provider === 'agenzia_entrate' &&
      [observation.direction, 'both'].includes(policy.direction) &&
      observation.source_date >= (policy.backfill_from ?? policy.coverage_from) &&
      (!policy.coverage_through || observation.source_date <= policy.coverage_through) &&
      observation.observed_on >= observation.source_date && observation.observed_on >= policy.coverage_from &&
      observation.evidence_sha256 !== policy.agreement_sha256 && observation.evidence_sha256 !== observation.original_sha256) {
    return ['submitted', 'receipt', 'retrieved', 'retrieval_failed'];
  }
  return ['submitted', 'receipt'];
}

function verify({ head, records }, expected) {
  check(digest.test(expected) && head?.object === 'preservation' && head.preservation_verified === false &&
    company.test(head.company) && typeof head.livemode === 'boolean' && head.root_sha256 === expected, 'Unexpected journal head');
  check(Array.isArray(records) && head.sequence === records.length, 'Incomplete journal');
  let previous = zero, sequence = 0, policy = null;
  const documents = new Map(), files = new Map();
  for (const entry of [...records].reverse()) {
    const { record_sha256, ...data } = entry;
    check(data.object === 'preservation_record' && data.preservation_verified === false && data.sequence === ++sequence &&
      data.company === head.company && data.livemode === head.livemode && data.previous_sha256 === previous &&
      record_sha256 === sha(canonical(data)), 'Incorrect journal link or digest');
    previous = record_sha256;
    if (data.kind === 'policy') {
      policy = data.policy;
      check(!data.observation && policy.sequence === sequence && digest.test(policy.agreement_sha256) &&
        policy.responsibility_reviewed === true, 'Invalid agreement record');
      files.set(policy.agreement_sha256 + '.bin', policy.agreement_sha256);
      continue;
    }
    const o = data.observation;
    check(policy && !data.policy && data.kind === 'observation' && source.test(o.source) && o.evidence_reviewed === true &&
      digest.test(o.original_sha256) && digest.test(o.evidence_sha256), 'Invalid evidence entry');
    const prior = documents.get(o.source);
    const old = prior?.observation;
    const continuing = old && !['rejected', 'disputed'].includes(old.action);
    check(o.prior_observation === (prior?.sequence ?? null) && transitions(old?.action, policy, o).includes(o.action) &&
      o.policy_sequence === (continuing ? old.policy_sequence : policy.sequence) &&
      (!continuing || o.deposit_reference === old.deposit_reference) && (!old || old.original_sha256 === o.original_sha256) &&
      (o.action === 'retrieved' ? o.retrieved_original_sha256 === o.original_sha256 : o.retrieved_original_sha256 === null),
      'Inconsistent file or provider history');
    files.set(o.evidence_sha256 + '.bin', o.evidence_sha256);
    if (o.action === 'retrieved') files.set(String(sequence) + '.original', o.original_sha256);
    documents.set(o.source, entry);
  }
  check(previous === expected && canonical(policy) === canonical(head.policy), 'Journal head does not match entries');
  return { files, documents, counts: {
    root_sha256: expected, records: sequence, distinct_sources: documents.size, livemode: head.livemode, preservation_verified: false,
  } };
}

async function download(path) {
  const { OF_API_KEY, OF_COMPANY, OF_MODE, OF_ORIGIN = 'https://api.openfatture.com' } = process.env;
  const origin = new URL(OF_ORIGIN);
  const localTest = origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && OF_MODE === 'test';
  check(origin.origin === OF_ORIGIN && (localTest || origin.origin === 'https://api.openfatture.com'), 'Unexpected origin');
  check(['live', 'test'].includes(OF_MODE) && company.test(OF_COMPANY) &&
    new RegExp('^of_' + OF_MODE + '_[A-Za-z0-9]{38}$').test(OF_API_KEY), 'Provide OF_COMPANY, OF_MODE and a matching OF_API_KEY');
  async function get(suffix) {
    const result = await fetch(origin.origin + '/v1/preservation' + suffix, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30000), headers: {
        Authorization: 'Bearer ' + OF_API_KEY, 'OpenFatture-Company': OF_COMPANY, 'OpenFatture-Mode': OF_MODE, 'OpenFatture-Version': '2026-12-01',
      },
    });
    check(result.ok, 'API read failed');
    return result.json();
  }
  const head = await get('');
  check(head.company === OF_COMPANY && head.livemode === (OF_MODE === 'live'), 'Unexpected company or mode');
  const records = [];
  let cursor = null, size = 0;
  do {
    const page = await get('/records?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    check(Array.isArray(page.data) && page.has_more === !!page.next_cursor && (!page.has_more || page.data.length), 'Incomplete page');
    size += Buffer.byteLength(JSON.stringify(page.data));
    records.push(...page.data);
    check(size < max && records.length <= head.sequence, 'Export too large or changed during read');
    cursor = page.next_cursor;
  } while (cursor);
  const latest = await get('');
  check(latest.root_sha256 === head.root_sha256 && latest.policy_token === head.policy_token, 'Journal changed during read');
  const result = { head, records };
  const { counts } = verify(result, head.root_sha256);
  const bytes = JSON.stringify(result);
  check(Buffer.byteLength(bytes) <= max, 'Export too large');
  await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  return counts;
}

function reconcile(journal, expected, wrapper, expectedReport) {
  const { documents, counts } = verify(journal, expected);
  const r = wrapper.report;
  check(digest.test(expectedReport) && expectedReport === wrapper.sha256 && sha(canonical(r)) === expectedReport &&
    r.object === 'period_report.v1' && r.company === journal.head.company && r.livemode === journal.head.livemode,
    'Wrong monthly report or workspace');
  const totals = { missing: 0, pending: 0, review: 0, receipt: 0, retrieved: 0 };
  function add(id, hash) {
    const entry = documents.get(id)?.observation;
    if (!hash) return totals.review++;
    if (!entry) return totals.missing++;
    check(entry.original_sha256 === hash, 'Original differs from the period export');
    if (entry.action === 'submitted') totals.pending++;
    else if (['receipt', 'retrieved'].includes(entry.action)) totals[entry.action]++;
    else totals.review++;
  }
  const legs = new Map(r.attempts.map(row => [row.invoice, row]));
  for (const doc of r.documents) if (doc.side === 'receivable') {
    const leg = legs.get(doc.id);
    add(doc.id, leg?.sdi_id === doc.sdi_id && leg?.state === doc.delivery ? leg?.prepared_sha256 : null);
  }
  for (const file of r.received) add(file.id, file.sha256);
  return { ...counts, through: r.through, operating_originals: totals, separate_history_entries: r.history.entries };
}

async function main([action, path, expected, extra, reportDigest, ...rest]) {
  check(path && !rest.length, 'Choose export, verify or reconcile');
  if (action === 'export' && !expected) return download(path);
  if (action === 'reconcile' && extra && reportDigest) return reconcile(await load(path), expected, await load(extra), reportDigest);
  check(action === 'verify' && !reportDigest, 'Use verify JOURNAL ROOT_SHA256 [PROOF_DIRECTORY]');
  const { files, counts } = verify(await load(path), expected);
  if (!extra) return counts;
  const directory = await lstat(extra);
  check(directory.isDirectory() && !(directory.mode & 0o077), 'Use a private evidence directory');
  for (const [name, hash] of files) check(await hashFile(join(extra, name)) === hash, 'Local evidence digest differs');
  return { ...counts, checked_local_files: files.size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error instanceof Failure ? error.message : 'Unable to verify private files or read the API');
    process.exitCode = 1;
  });
}

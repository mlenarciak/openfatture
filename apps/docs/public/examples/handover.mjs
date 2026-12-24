// Node 22+, with period-close.mjs in the same folder. GET only. Never fetch the working sales
// XML: the first handout of that file can mark a live number as issued.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { canonical, verify as verifyBooks } from './period-close.mjs';

const MiB = 1024 * 1024;
const hash = data => createHash('sha256').update(data).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const company = /^cmp_[0-9A-HJKMNP-TV-Z]{26}$/;
const reportId = /^pex_[0-9A-HJKMNP-TV-Z]{26}$/;
const scopes = ['exports:read', 'invoices:read', 'received_invoices:read', 'collections:read'];
class Failure extends Error {}
function check(ok, reason) { if (!ok) throw new Failure(reason); }

function plan(header, pin) {
  check(digest(pin) && reportId.test(header.id) && company.test(header.company) && typeof header.livemode === 'boolean',
    'Check the report identity and digest');
  try { verifyBooks(header, pin); }
  catch { throw new Failure('The report failed its digest or accounting checks'); }
  const r = header.report;
  const items = [];
  const attempts = new Map();
  for (const leg of r.attempts) {
    const { invoice, attempt, state, prepared_sha256, notifications } = leg;
    const previous = attempts.get(invoice);
    check(/^inv_[0-9A-HJKMNP-TV-Z]{26}$/.test(invoice) && attempt === (previous?.attempt ?? 0) + 1,
      'Check the sequence of transmission attempts');
    attempts.set(invoice, leg);
    const type = state === 'delivered' ? 'RC' : state === 'not_delivered' ? 'MC' : state === 'rejected' ? 'NS' : null;
    const result = notifications[0];
    const reason = !r.livemode ? 'sandbox_attempt' : !type ? 'no_final_outcome' :
      !leg.file_name || !leg.sdi_id || !digest(prepared_sha256) || notifications.length !== 1 ||
      result.type !== type || !digest(result.sha256) ? 'no_reconciled_pair' : null;
    if (reason) { items.push({ invoice, attempt, kind: 'pair', reason }); continue; }
    items.push({ invoice, attempt, kind: 'invoice', sha256: prepared_sha256 },
      { invoice, attempt, kind: 'receipt', sha256: result.sha256 });
  }
  for (const doc of r.documents) {
    if (doc.kind === 'purchase') continue;
    const last = attempts.get(doc.id);
    if (!last || !doc.sdi_id || doc.sdi_id !== last.sdi_id || doc.delivery !== last.state) {
      items.push({ invoice: doc.id, kind: 'sale', reason: 'no_matching_attempt' });
    }
  }
  for (const file of r.received) {
    const received = file.id;
    check(/^rin_[0-9A-HJKMNP-TV-Z]{26}$/.test(received) && digest(file.sha256), 'Check incoming records');
    items.push({ received, kind: 'original', sha256: file.sha256 });
    if (digest(file.metadata_sha256)) items.push({ received, kind: 'metadata', sha256: file.metadata_sha256 });
    else items.push({ received, kind: 'metadata', reason: 'missing_metadata' });
  }
  return items;
}

async function bounded(response, max) {
  check(response.status === 200 && response.body && Number(response.headers.get('content-length')) <= max,
    'Missing or oversized response');
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    check(length <= max, 'Response exceeds the size limit');
    chunks.push(chunk);
  }
  check(length, 'Empty response');
  return Buffer.concat(chunks, length);
}

async function client(env, request) {
  const { OF_ORIGIN, OF_API_KEY, OF_MODE, OF_COMPANY } = env;
  check(OF_API_KEY && company.test(OF_COMPANY) && ['test', 'live'].includes(OF_MODE) &&
    OF_API_KEY.startsWith('of_' + OF_MODE + '_'), 'Set company, mode and a matching company key');
  const origin = new URL(OF_ORIGIN);
  check(origin.origin === OF_ORIGIN && (origin.origin === 'https://api.openfatture.com' ||
    (OF_MODE === 'test' && origin.protocol === 'http:' && origin.hostname === '127.0.0.1')), 'Check API origin');
  const options = () => ({ method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(45_000) });
  async function get(path, file = false) {
    for (let retry = 0; ; retry++) {
      const response = await request(origin.origin + '/v1' + path, { ...options(),
        headers: { Authorization: 'Bearer ' + OF_API_KEY, 'OpenFatture-Version': '2026-12-01' } });
      if ([429, 503].includes(response.status) && retry < 4) {
        await response.body?.cancel();
        const delay = Number(response.headers.get('retry-after')) || 2 ** (retry + 1);
        await wait(Math.max(1, Math.min(120, delay)) * 1000);
        continue;
      }
      if (file && [404, 410, 413].includes(response.status)) {
        await response.body?.cancel();
        return null;
      }
      check(response.status === 200, 'API request failed with status ' + response.status);
      return JSON.parse((await bounded(response, 8 * MiB)).toString());
    }
  }
  const { credential } = await get('/me');
  const live = OF_MODE === 'live';
  check(credential.type === 'api_key' && credential.kind === 'operational' && credential.company === OF_COMPANY &&
    credential.livemode === live && credential.agent === false && !credential.installation &&
    credential.scopes?.length === scopes.length && scopes.every(scope => credential.scopes.includes(scope)),
    'Use a customer-controlled company key with exactly the four read permissions');

  async function archived(link, item, folder, artifact, name) {
    if (!link) return null;
    const url = new URL(link.url);
    check(live && link.object === 'artifact_link' && link.artifact === artifact && link.sha256 === item.sha256 &&
      (!name || link.file_name === name) && url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash &&
      /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\.s3\.eu-south-1\.amazonaws\.com$/.test(url.hostname) &&
      url.pathname === '/sdi/' + folder + '/' + OF_COMPANY + '/' + item.sha256 + '.xml', 'Unexpected archive reference');
    // Never forward the company key to object storage, log this address or follow a redirect.
    const response = await request(url.href, options());
    return bounded(response, 64 * MiB);
  }
  async function fetchPart(item, leg) {
    if (item.received) {
      const path = '/received_invoices/' + item.received;
      if (live && item.kind === 'original') return archived(await get(path + '/xml', true), item, 'received', 'received');
      const body = await get(path + '/files/' + item.kind, true);
      if (!body) return null;
      const bytes = Buffer.from(body.content_base64, 'base64');
      check(body.object === 'received_file' && body.received_invoice === item.received && body.livemode === live &&
        body.kind === item.kind && body.sha256 === item.sha256 && bytes.length === body.bytes &&
        bytes.toString('base64') === body.content_base64, 'Unexpected incoming evidence');
      return bytes;
    }
    const link = await get('/invoices/' + item.invoice + '/transmissions/' + item.attempt + '/files/' + item.kind, true);
    if (item.kind === 'receipt') return archived(link, item, 'receipts', 'receipt', leg.notifications[0].file_name);
    return leg.state === 'rejected' ? archived(link, item, 'rejected', 'rejected', leg.file_name) :
      archived(link, item, 'issued', 'fiscal_original', leg.file_name);
  }
  return { get, live, company: OF_COMPANY, fetchPart };
}

const write = (file, value) => writeFile(file, value, { flag: 'wx', mode: 0o600 });
async function read(path, max) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    check(stat.isFile() && !(stat.mode & 0o077) && stat.nlink === 1 && stat.size > 0 && stat.size <= max, 'Check private file and size');
    return await file.readFile();
  } finally { await file.close(); }
}
async function directory(path) {
  const stat = await lstat(path);
  check(stat.isDirectory() && !(stat.mode & 0o077), 'Use a private directory');
  return readdir(path);
}

export async function collect(dir, id, pin, env = process.env, request = fetch) {
  check(reportId.test(id) && digest(pin), 'Provide a report ID and independently retained report digest');
  const api = await client(env, request);
  const header = await api.get('/period_exports/' + id);
  check(header.id === id && header.company === api.company && header.livemode === api.live, 'Report is outside the requested scope');
  const items = plan(header, pin);
  const attempts = new Map(header.report.attempts.map(row => [row.invoice + ':' + row.attempt, row]));
  const report = JSON.stringify(header) + '\n';
  const manifest = { object: 'customer_handover.v1', report_id: id, report_sha256: pin,
    report_file_sha256: hash(report), items };
  const saved = new Set();
  await mkdir(dir, { mode: 0o700 });
  await mkdir(join(dir, 'files'), { mode: 0o700 });
  await write(join(dir, 'report.json'), report);
  for (const item of items) {
    if (item.reason) continue;
    const bytes = await api.fetchPart(item, attempts.get(item.invoice + ':' + item.attempt));
    if (!bytes) { item.reason = 'unavailable'; continue; }
    check(bytes.length && hash(bytes) === item.sha256, 'Retrieved bytes differ from the frozen report');
    item.bytes = bytes.length;
    if (saved.has(item.sha256)) continue;
    await write(join(dir, 'files', item.sha256 + '.bin'), bytes);
    saved.add(item.sha256);
  }
  // An interrupted download has no manifest and cannot be mistaken for a verified package.
  const body = JSON.stringify(manifest) + '\n';
  await write(join(dir, 'manifest.json'), body);
  return verify(dir, pin, hash(body));
}

export async function verify(dir, pin, manifestPin) {
  check(digest(pin) && digest(manifestPin), 'Provide both independently retained digests');
  const list = await directory(dir);
  check(list.sort().join('/') === 'files/manifest.json/report.json', 'Check the package contents');
  const files = new Set(await directory(join(dir, 'files')));
  const body = await read(join(dir, 'manifest.json'), 16 * MiB);
  check(hash(body) === manifestPin, 'Manifest digest mismatch');
  const manifest = JSON.parse(body.toString());
  const report = await read(join(dir, 'report.json'), 8 * MiB);
  check(hash(report) === manifest.report_file_sha256, 'Report file digest mismatch');
  const header = JSON.parse(report.toString());
  const items = plan(header, pin);
  check(manifest.object === 'customer_handover.v1' && manifest.report_id === header.id && manifest.report_sha256 === pin &&
    Array.isArray(manifest.items) && manifest.items.length === items.length, 'Manifest coverage differs from the report');
  const saved = new Map();
  const gaps = {};
  let verified = 0;
  let missing = 0;
  for (const [index, item] of items.entries()) {
    const row = manifest.items[index];
    const expected = { ...item };
    if (!item.reason) {
      if (row.reason === 'unavailable') expected.reason = row.reason;
      else {
        const name = item.sha256 + '.bin';
        if (!saved.has(name)) {
          check(files.delete(name), 'A referenced file is missing');
          const bytes = await read(join(dir, 'files', name), 64 * MiB);
          check(hash(bytes) === item.sha256, 'File digest mismatch');
          saved.set(name, bytes.length);
        }
        expected.bytes = saved.get(name);
      }
    }
    check(JSON.stringify(row) === JSON.stringify(expected), 'Unexpected entry at position ' + (index + 1));
    if (expected.reason) {
      gaps[expected.reason] = (gaps[expected.reason] ?? 0) + 1;
      missing++;
    } else verified++;
  }
  check(!files.size, 'The package contains unreferenced files');
  const r = header.report;
  const needsReview = !verified || missing || r.exceptions.length || r.history.entries;
  return { object: 'customer_handover_check.v1', status: needsReview ? 'needs_review' : 'matched',
    report_sha256: pin, manifest_sha256: manifestPin, livemode: header.livemode, period: header.period, through: header.through,
    verified_references: verified, distinct_files: saved.size, gaps, exceptions: r.exceptions.length,
    separate_history_entries: r.history.entries, preservation_verified: false };
}

// Compare just one delegated app. An enabled destination may have lost its grant. Conversely,
// a paused destination with a valid grant is still authority that needs review.
async function access(path, pin, id) {
  const { sha256, ...snapshot } = JSON.parse((await read(path, 4 * MiB)).toString());
  check(digest(pin) && sha256 === pin && hash(canonical(snapshot)) === pin && snapshot.object === 'access_report' &&
    company.test(snapshot.company) && Number.isFinite(Date.parse(snapshot.as_of)), 'Invalid access report or digest');
  const index = rows => {
    const map = new Map(rows.map(row => [row.id, row]));
    check(rows.length === map.size, 'Repeated grant identifier');
    return map;
  };
  const app = index(snapshot.installations).get(id);
  check(app && ['test', 'live'].includes(app.mode) && snapshot.coverage.modes.includes(app.mode),
    'Installation is outside the reviewed scope');
  return { snapshot, app, keys: index(snapshot.keys), hooks: index(snapshot.webhooks) };
}

export async function compareAccess(id, beforePath, beforePin, afterPath, afterPin) {
  check(/^ins_[0-9A-HJKMNP-TV-Z]{26}$/.test(id), 'Provide a single installation ID');
  const before = await access(beforePath, beforePin, id);
  const after = await access(afterPath, afterPin, id);
  const a = before.snapshot;
  const b = after.snapshot;
  check(a.company === b.company && a.account === b.account && canonical(a.coverage) === canonical(b.coverage) &&
    Date.parse(b.as_of) >= Date.parse(a.as_of) && before.app.version === 1 && !before.app.revoked_at &&
    ['mode', 'created', 'created_by', 'expires_at', 'scopes'].every(field => canonical(before.app[field]) === canonical(after.app[field])),
    'Require comparable before and after reports for one grant');
  const revoked = Date.parse(after.app.revoked_at);
  const stopped = after.app.status === 'revoked' && after.app.version === 2 &&
    revoked >= Date.parse(a.as_of) && revoked <= Date.parse(b.as_of);
  const related = (maps, predicate) => new Set(maps.flatMap(map => [...map.values()].filter(predicate).map(row => row.id)));
  const keys = related([before.keys, after.keys], row => row.installation === id);
  const owns = row => row.owner.type === 'api_key' && keys.has(row.owner.id);
  const hooks = related([before.hooks, after.hooks], row => row.installation === id || owns(row));
  const pendingKeys = [...keys].filter(key => {
    const row = after.keys.get(key);
    return row?.installation !== id || row.mode !== after.app.mode || row.kind !== 'operational' ||
      !['disabled', 'expired', 'revoked'].includes(row.status);
  });
  const pendingHooks = [...hooks].filter(key => {
    const row = after.hooks.get(key);
    return row?.installation !== id || row.mode !== after.app.mode || !owns(row) || row.grant_active !== false;
  });
  const complete = stopped && !pendingKeys.length && !pendingHooks.length && b.coverage.account_keys === 'included';
  return { object: 'installation_exit_check.v1', status: complete ? 'matched' : 'needs_review', mode: after.app.mode,
    installation_sha256: hash(id), before_sha256: beforePin, after_sha256: afterPin, installation_revoked: stopped,
    account_keys_included: b.coverage.account_keys === 'included', covered_modes: b.coverage.modes,
    linked_keys: keys.size, linked_webhooks: hooks.size, keys_to_check: pendingKeys.length, webhooks_to_check: pendingHooks.length,
    review_separately: {
      people: b.people.length, pending_invitations: b.invitations.length,
      other_active_installations: b.installations.filter(row => row.id !== id && row.status === 'active').length,
      other_active_keys: b.keys.filter(row => !keys.has(row.id) && row.status === 'active').length,
      other_authorized_webhooks: b.webhooks.filter(row => !hooks.has(row.id) && row.grant_active).length,
    } };
}

async function main([action, dir, first, second, ...extra]) {
  if (action === 'check-access') {
    check(extra.length === 2, 'Use check-access INSTALLATION_ID BEFORE_JSON BEFORE_SHA256 AFTER_JSON AFTER_SHA256');
    return compareAccess(dir, first, second, ...extra);
  }
  check(dir && first && second && !extra.length && ['collect', 'verify'].includes(action),
    'Use collect NEW_DIRECTORY REPORT_ID REPORT_SHA256 or verify DIRECTORY REPORT_SHA256 MANIFEST_SHA256');
  return (action === 'collect' ? collect : verify)(dir, first, second);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await main(process.argv.slice(2));
    console.log(JSON.stringify(result));
    if (result.status !== 'matched') process.exitCode = 2;
  } catch (error) {
    console.error(error instanceof Failure ? error.message : 'Handover failed. Check permission, input, connectivity and storage.');
    process.exitCode = 1;
  }
}

// Node 22+. GET only. Prepare a private local file for review. Never call a provider or issue an invoice.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

class Stop extends Error {}
function check(ok, message) { if (!ok) throw new Stop(message); }
const digest = /^[0-9a-f]{64}$/;
const sha = value => createHash('sha256').update(value).digest('hex');
const max = 32 * 1024 * 1024;

async function read(response, limit) {
  check(response.status === 200 && response.body, 'Read failed. Check access, source and file availability.');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    check(size <= limit, 'Response too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function local(path, expected) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    check(stat.isFile() && stat.size === expected, 'Unexpected local original');
    const data = Buffer.alloc(expected + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return data.subarray(0, offset);
  } finally { await file.close(); }
}

function validate(plan, source, company, live) {
  check(plan.object === 'preservation_handoff' && plan.source === source && plan.company === company &&
    plan.livemode === live && plan.preservation_verified === false && digest.test(plan.item_token) &&
    digest.test(plan.original_sha256) && ['issued', 'received'].includes(plan.direction), 'Unexpected handoff context');
  if (plan.next_action !== 'prepare_external') {
    check(['review_agreement', 'review_coverage', 'review_existing', 'check_ade', 'manage_in_house', 'review_original'].includes(plan.next_action) &&
      plan.transfer === null, 'Unknown handoff action');
    return;
  }
  const f = plan.transfer;
  const key = sha(JSON.stringify(['preservation_handoff.v1', company, live, plan.direction, plan.original_sha256]));
  check(f && plan.provider === 'external' && ['included', 'backfill'].includes(plan.coverage) &&
    Number.isSafeInteger(plan.policy_sequence) && plan.policy_sequence > 0 && f.deduplication_key === key &&
    Number.isSafeInteger(f.bytes) && f.bytes > 0 && f.bytes <= max &&
    typeof f.sdi_id === 'string' && /^[1-9][0-9]{0,19}$/.test(f.sdi_id) &&
    typeof f.file_name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_. -]{0,176}\.xml$/i.test(f.file_name) &&
    typeof f.provider_reference === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(f.provider_reference) &&
    typeof f.agreement_sha256 === 'string' && digest.test(f.agreement_sha256), 'Unexpected transfer data');
  // Only accept the exact original for this source. In particular never request the invoice’s working XML.
  const path = f.download_path;
  const signed = f.response === 'artifact_link';
  check((signed ? live : f.response === 'base64') && (
    (source.startsWith('rin_') && plan.direction === 'received' && plan.date_basis === 'received' &&
      path === '/v1/received_invoices/' + source + (signed ? '/xml' : '/files/original')) ||
    (source.startsWith('inv_') && signed && plan.direction === 'issued' && plan.date_basis === 'document' &&
      new RegExp('^/v1/invoices/' + source + '/transmissions/[1-9][0-9]*/files/invoice$').test(path)) ||
    (source.startsWith('imp_') && !signed && plan.date_basis === 'imported_document' &&
      path === '/v1/invoice_imports/' + source + '/files/0')
  ), 'Unexpected original selector');
}

async function original(get, plan, path, archiveOrigin) {
  const f = plan.transfer;
  if (path) return local(path, f.bytes);
  const data = await get(f.download_path, 6 * 1024 * 1024);
  if (f.response === 'artifact_link') {
    const url = new URL(data.url);
    check(data.object === 'artifact_link' && data.artifact === (plan.direction === 'issued' ? 'fiscal_original' : 'received') &&
      data.sha256 === plan.original_sha256 && data.file_name === f.file_name &&
      Date.parse(data.expires_at) > Date.now() && url.protocol === 'https:' && url.origin === archiveOrigin &&
      !url.username && !url.password && !url.hash, 'Supply a local original or pin the trusted OF_ARCHIVE_ORIGIN independently.');
    // Separate request, no API key, cookies, referrer or redirects. Never log the signed URL.
    return read(await fetch(url, { method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(30000) }), f.bytes);
  }
  const received = plan.source.startsWith('rin_');
  check(received ? data.object === 'received_file' && data.received_invoice === plan.source &&
    data.livemode === plan.livemode && data.kind === 'original' : data.object === 'import_file' && data.id === plan.source &&
    data.file?.index === 0 && data.file.kind === 'original' && data.file.file_name === f.file_name, 'Unexpected file');
  const identity = received ? data : data.file;
  check(identity.bytes === f.bytes && identity.sha256 === plan.original_sha256, 'Unexpected file identity');
  const bytes = Buffer.from(data.content_base64, 'base64');
  check(bytes.toString('base64') === data.content_base64, 'Invalid file encoding');
  return bytes;
}

async function save(directory, key, bundle) {
  const folder = await lstat(directory);
  check(folder.isDirectory() && (folder.mode & 0o077) === 0 && folder.uid === process.getuid(), 'Use your own private directory (0700).');
  const temp = join(directory, '.' + randomUUID());
  const file = await open(temp, 'wx', 0o600);
  try {
    try { await file.writeFile(JSON.stringify(bundle) + '\n'); await file.sync(); } finally { await file.close(); }
    // Publish only a complete file and do not replace a competing or earlier preparation.
    try { await link(temp, join(directory, key + '.json')); }
    catch (error) {
      if (error.code === 'EEXIST') throw new Stop('Already prepared. Reconcile this original before another attempt.');
      throw error;
    }
  } finally { await unlink(temp); }
}

export async function run(args, env = process.env) {
  const [action, source, format, directory, path] = args;
  check((action === 'inspect' && args.length === 2) ||
    (action === 'prepare' && [4, 5].includes(args.length) && ['generic', 'openapi-com'].includes(format) && directory),
  'Use inspect SOURCE or prepare SOURCE generic|openapi-com PRIVATE_DIRECTORY [ORIGINAL]');
  const { OF_API_KEY, OF_COMPANY, OF_MODE, OF_ORIGIN = 'https://api.openfatture.com' } = env;
  const origin = new URL(OF_ORIGIN);
  const live = OF_MODE === 'live';
  check(origin.origin === OF_ORIGIN && (origin.origin === 'https://api.openfatture.com' ||
    (!live && origin.protocol === 'http:' && origin.hostname === '127.0.0.1')), 'Unexpected API origin');
  check(['live', 'test'].includes(OF_MODE) && /^cmp_[0-9A-HJKMNP-TV-Z]{26}$/.test(OF_COMPANY) &&
    new RegExp('^of_' + OF_MODE + '_[A-Za-z0-9]{38}$').test(OF_API_KEY) &&
    /^(inv|imp|rin)_[0-9A-HJKMNP-TV-Z]{26}$/.test(source), 'Provide a source, OF_COMPANY, OF_MODE and a matching OF_API_KEY.');
  const get = async (suffix, limit = 16384) => {
    const response = await fetch(origin.origin + suffix, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30000), headers: {
        Authorization: 'Bearer ' + OF_API_KEY, 'OpenFatture-Company': OF_COMPANY,
        'OpenFatture-Mode': OF_MODE, 'OpenFatture-Version': '2026-12-01',
      },
    });
    return JSON.parse((await read(response, limit)).toString('utf8'));
  };
  const manifest = async () => {
    const plan = await get('/v1/preservation/items/' + source + '/handoff');
    validate(plan, source, OF_COMPANY, live);
    return plan;
  };
  const plan = await manifest();
  const brief = { next_action: plan.next_action, livemode: live, preservation_verified: false };
  if (action === 'inspect') return brief;
  const f = plan.transfer;
  check(f, 'Stop for review. Use inspect to see the next action.');
  check(env.OF_AGREEMENT_SHA256 === f.agreement_sha256 && env.OF_PROVIDER_REFERENCE === f.provider_reference,
  'Check OF_PROVIDER_REFERENCE and OF_AGREEMENT_SHA256 against an independent agreement.');
  const bytes = await original(get, plan, path, env.OF_ARCHIVE_ORIGIN);
  check(bytes.length === f.bytes && sha(bytes) === plan.original_sha256, 'Original differs from the handoff.');
  const current = await manifest();
  check(isDeepStrictEqual(current, plan), 'Handoff changed. Start over.');
  const content = bytes.toString('base64');
  const issued = plan.direction === 'issued';
  const delivery = format === 'generic' ? { file: { file_name: f.file_name, sdi_id: f.sdi_id, content_base64: content } } : {
    request: {
      method: 'POST', url: (live ? 'https://sdi.openapi.it' : 'https://test.sdi.openapi.it') +
        (issued ? '/customer_invoice_imports_legal_storage' : '/supplier_invoice_imports_legal_storage'),
      content_type: issued ? 'application/json' : 'application/ld+json',
      body: { invoice: content, invoice_file_name: f.file_name, sdi_id: f.sdi_id },
    },
  };
  await save(directory, f.deduplication_key, {
    object: 'preservation_export.v1', format, company: plan.company, source, livemode: live, direction: plan.direction,
    policy_sequence: plan.policy_sequence, item_token: plan.item_token, provider_reference: f.provider_reference,
    agreement_sha256: f.agreement_sha256, original_sha256: plan.original_sha256, deduplication_key: f.deduplication_key,
    preservation_verified: false, ...delivery,
  });
  return { ...brief, prepared: true, submitted: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2)).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error instanceof Stop ? error.message : 'Unable to prepare a private handoff. Check the original and your settings.');
    process.exitCode = 1;
  });
}

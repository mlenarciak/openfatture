// Node 22+, test mode only. No packages, live keys, arbitrary remote destinations or send operation.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

class Failure extends Error {}
function check(ok, message) { if (!ok) throw new Failure(message); }
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = /^[a-f0-9]{64}$/;
const simulation = /^ers_[0-9A-HJKMNP-TV-Z]{26}$/;
const root = '/test_helpers/invoice_submissions';
async function read(path, limit) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    check(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Check file type and size');
    const data = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    check(offset === stat.size, 'File size changed');
    return data.subarray(0, offset);
  } finally { await file.close(); }
}

async function run() {
  const [action, source, terms, confirm, ...extra] = process.argv.slice(2);
  check(source && terms && extra.length === 0 && ((action === 'compare' && confirm === undefined) ||
    (action === 'rehearse' && /^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(confirm))), 'Use compare FILE TERMS or rehearse FILE TERMS CONFIRMATION');
  const { OF_ORIGIN, OF_API_KEY, OF_COMPANY } = process.env;
  const origin = new URL(OF_ORIGIN);
  check(OF_ORIGIN === origin.origin && (origin.origin === 'https://api.openfatture.com' ||
    (origin.protocol === 'http:' && origin.hostname === '127.0.0.1')), 'Use the hosted API or local loopback');
  check(/^of_test_[a-zA-Z0-9]{38}$/.test(OF_API_KEY) && /^cmp_[0-9A-HJKMNP-TV-Z]{26}$/.test(OF_COMPANY), 'Use a company test key');
  const raw = JSON.parse((await read(terms, 4096)).toString('utf8'));
  const { series, client_reference_id, corrects, buyer_vat_number, number, date, document_total, outcome } = raw;
  const input = { series, client_reference_id, corrects, buyer_vat_number, number, date, document_total, outcome };
  check(raw.synthetic === true && raw.not_submitted === true && raw.company === OF_COMPANY &&
    Object.keys(raw).every(key => ['company', 'synthetic', 'not_submitted'].includes(key) || Object.hasOwn(input, key)) &&
    Object.values(input).every(value => value === undefined || typeof value === 'string') &&
    /^[A-Z0-9][A-Z0-9_-]{0,9}$/.test(series) && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,95}$/.test(client_reference_id ?? '') &&
    (!Object.hasOwn(raw, 'corrects') || simulation.test(corrects)) && ['NS', 'RC', 'MC'].includes(outcome) &&
    /^\d{11}$/.test(buyer_vat_number) && /^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d+\.\d{2}$/.test(document_total) &&
    /^\d{1,9}\/[A-Z0-9_-]+$/.test(number) && number.split('/')[1] === series, 'Review synthetic ERP terms and check the company');
  const bytes = await read(source, 4 * 1024 * 1024);
  check(bytes.includes('DOCUMENTO DI PROVA - NON VALIDO AI FINI FISCALI'), 'Use a marked synthetic file');
  const expected = { number, date, document_total, buyer_vat_number, source_sha256: sha(bytes) };
  const confirmation = digest => digest + '.' + sha(JSON.stringify([OF_COMPANY, input, expected, digest]));
  if (confirm) check(confirm === confirmation(confirm.split('.')[0]), 'File or terms changed since comparison');
  async function call(path, body) {
    const response = await fetch(OF_ORIGIN + '/v1' + path, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(35_000),
      headers: { Authorization: 'Bearer ' + OF_API_KEY, 'OpenFatture-Version': '2026-12-01',
        ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    check(response.ok, 'HTTP ' + response.status);
    return response.json();
  }
  const { credential } = await call('/me');
  const scopes = ['invoice_submissions:read', 'invoices:read', ...(confirm ? ['invoices:issue'] : [])];
  check(credential.type === 'api_key' && credential.kind === 'operational' && credential.agent === false &&
    credential.livemode === false && credential.company === OF_COMPANY && Array.isArray(credential.scopes) &&
    scopes.every(scope => credential.scopes.includes(scope)), 'Check the company, mode and key scopes');
  const file = { series, corrects, xml_base64: bytes.toString('base64'), filing_status: 'not_submitted' };
  const matches = data => data.livemode === false && data.company === OF_COMPANY && data.source_sha256 === expected.source_sha256 && data.bytes === bytes.length;
  if (!confirm) {
    const result = await call('/invoice_submissions/preview', { ...file, expected });
    check(matches(result) && result.object === 'invoice_submission_preview' && result.matches && result.test_marker &&
      result.numbering_authority === 'erp' && result.series === series && result.number_reserved === false &&
      result.dispatch_allowed === false && result.corrects === (corrects ?? null) && hash.test(result.review_sha256),
      'No match. Check the comparison, marker and ERP register');
    console.log(JSON.stringify({ matched: true, source_sha256: expected.source_sha256, confirmation: confirmation(result.review_sha256) }));
    return;
  }
  const review_sha256 = confirm.split('.')[0];
  const result = await call(root, { ...file, client_reference_id, outcome, expected: { ...expected, review_sha256 } });
  check(matches(result) && result.object === 'invoice_submission_simulation' && simulation.test(result.id) &&
    result.simulated === true && result.dispatch_allowed === false && result.transformation === 'none' &&
    result.review_sha256 === review_sha256 && result.simulated_file_sha256 === expected.source_sha256 &&
    result.series === series && result.outcome === outcome && result.number === number && result.date === date &&
    result.client_reference_id === client_reference_id && result.corrects === (corrects ?? null) &&
    result.buyer_vat_number === buyer_vat_number && result.document_total === document_total, 'Unexpected ERP test result');
  const copy = await call(root + '/' + result.id + '/file');
  check(matches(copy) && copy.object === 'invoice_submission_file' && copy.id === result.id &&
    copy.simulated_file_sha256 === expected.source_sha256 && copy.content_base64 === file.xml_base64, 'Changed ERP file');
  console.log(JSON.stringify({ id: result.id, outcome, attempt: result.attempt, verified: true, source_sha256: expected.source_sha256 }));
}

run().catch(error => {
  console.error(error instanceof Failure ? error.message : 'Check the private input files and test API. Repeat the same confirmation after an uncertain result.');
  process.exitCode = 1;
});

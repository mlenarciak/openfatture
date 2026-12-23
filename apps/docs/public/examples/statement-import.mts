// Node 22. Keep statement-file.mts beside this file. Preview never opens a connection.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { maxStatementBytes, prepareStatement, StatementFileError, verifyImport, type StatementInput } from './statement-file.mts';

class Stop extends Error {}
function check(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new Stop(detail);
}
async function load(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    check(stat.isFile() && stat.size <= maxStatementBytes, 'Choose a regular file up to 512 KiB.');
    const bytes = new Uint8Array(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    check(offset === stat.size, 'The file changed while reading. Review again.');
    return bytes.subarray(0, offset);
  } finally { await handle.close(); }
}

async function client(company: string, mode: 'live' | 'test') {
  const { OF_ORIGIN = 'https://api.openfatture.com', OF_API_KEY } = process.env;
  const origin = new URL(OF_ORIGIN);
  const local = mode === 'test' && origin.protocol === 'http:' && origin.hostname === '127.0.0.1';
  check(origin.origin === OF_ORIGIN && (local || OF_ORIGIN === 'https://api.openfatture.com'), 'Check the API origin.');
  check(OF_API_KEY && /^of_(test|live)_[a-zA-Z0-9]{38}$/.test(OF_API_KEY) &&
    OF_API_KEY.startsWith('of_' + mode + '_'), 'Set OF_API_KEY to a company key for this mode.');
  async function call(input?: StatementInput) {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(origin.origin + (input ? '/v1/statement_movements' : '/v1/me'), {
        method: input ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(25_000),
        headers: {
          Authorization: 'Bearer ' + OF_API_KEY, 'OpenFatture-Version': '2026-12-01',
          'OpenFatture-Company': company, 'OpenFatture-Mode': mode, Accept: 'application/json',
          ...(input && { 'Content-Type': 'application/json' }),
        },
        ...(input && { body: JSON.stringify(input) }),
      });
      if ((response.status === 429 || response.status === 503) && attempt < 3) {
        const seconds = Number(response.headers.get('retry-after')) || 2 ** (attempt + 1);
        await response.body?.cancel();
        check(seconds > 0 && seconds <= 120, 'Rate limit. Retry later.');
        await pause(seconds * 1000);
        continue;
      }
      check(response.status === 200 || (input && response.status === 201), 'API returned HTTP ' + response.status + '.');
      const data = await response.json() as Record<string, unknown>;
      return { data, created: response.status === 201 };
    }
  }
  const who = (await call()).data.credential as Record<string, unknown>;
  const scopes = who?.scopes;
  check(who?.type === 'api_key' && who.kind === 'operational' && who.agent === false &&
    who.company === company && who.livemode === (mode === 'live') && Array.isArray(scopes) &&
    scopes.includes('statements:write') && scopes.includes('received_invoices:read') &&
    ['collections:read', 'collections:write'].some(x => scopes.includes(x)) &&
    ['invoices:read', 'invoices:write', 'invoices:issue'].some(x => scopes.includes(x)), 'Check company, mode and key permissions.');
  return call;
}

async function main() {
  const [action, account, path, confirmation, ...extra] = process.argv.slice(2);
  check(account && path && !extra.length && ((action === 'preview' && confirmation === undefined) || (action === 'import' && confirmation)),
    'Use preview ACCOUNT CSV or import ACCOUNT CSV CONFIRMATION.');
  const { OF_COMPANY: company, OF_MODE: mode } = process.env;
  check(company && (mode === 'test' || mode === 'live'), 'Set OF_COMPANY and OF_MODE.');
  const target = { company, account, livemode: mode === 'live' };
  const prepared = await prepareStatement(await load(path), target);
  if (action === 'preview') {
    console.log(JSON.stringify({ ...prepared.summary, confirmation: prepared.confirmation }));
    return;
  }
  check(prepared.confirmation === confirmation, 'Review the exact file, account, company and mode again.');
  const send = await client(company, mode);
  let inserted = 0;
  let existing = 0;
  let priorEvidence = 0;
  for (const [index, input] of prepared.entries.entries()) {
    try {
      const { data, created } = await send(input);
      const result = await verifyImport(data, input, target, created);
      if (!result.sameEvidence) priorEvidence++;
      if (created) inserted++;
      else existing++;
      console.log(JSON.stringify({ line: index + 2, id: result.id, created, same_evidence: result.sameEvidence }));
    } catch (issue) {
      console.error('Stopped at line ' + (index + 2) + '. Previous successes remain. Check conflicts before replaying the same file.');
      throw issue;
    }
  }
  console.log(JSON.stringify({ verified: inserted + existing, inserted, existing, prior_evidence: priorEvidence }));
}
try { await main(); }
catch (error) {
  console.error(error instanceof StatementFileError ? 'Invalid statement input (' + error.code + ')' + (error.line ? ' on line ' + error.line : '') :
    error instanceof Stop ? error.message : 'Import could not be verified. Check the file, permissions and connection.');
  process.exitCode = 1;
}

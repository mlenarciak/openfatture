/**
 * npm run invite-codes -- --help
 *
 * The operator tool for sign-up invite codes (plan §2.1.1, PR-15; ADR-0019; runbook in infra/README.md#invite-codes).
 * `create` prints each new code once and stores only its sha256 (`INVCODE#<sha256>` / `CODE`) with the uses and the
 * expiry; `status` and `revoke` take a code. It writes to the production Ledger with the caller's AWS credentials, so
 * an operator runs it, never an agent. Codes are never written to a file or a log.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { generateInviteCode, inviteCodeHash, normaliseInviteCode } from '../apps/api/src/identity/invite-codes.js';
import { inviteCodeItem, inviteCodeKey, type InviteCodeItem } from '../apps/api/src/repo/invite-codes.js';
import { PROTECTED_RESOURCES } from '../infra/src/protected.js';
import { awsCli, awsErrorCode, awsReader, type CliRunner } from './deploy/aws.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER = PROTECTED_RESOURCES.find(entry => entry.id === 'Ledger')!.deployedLogicalId!;

export const USAGE = `Usage: npm run invite-codes -- create [--uses <1-100>] [--expires-in-days <1-365>] [--count <1-50>] [--label <label>] [--dry-run]
       npm run invite-codes -- status <code>
       npm run invite-codes -- revoke <code>

Invite codes for UsersV2 sign-up while signupGate=invite (infra/README.md#invite-codes). The production Ledger is found
from infra/deploy/prod.context.json and the Data stack; --table and --region override both (a dev stage).
  create    New codes (default: 1 code, 1 use, 30 days). Each code is printed once: hand it over, do not store it.
            --label is an operator note such as pilot-wave-1, never a name or an address.
  status    Uses left, expiry and last use of a code.
  revoke    Sets the uses left to 0.
  --dry-run Prints the items create would write, without writing.
AWS credentials come from the environment (AWS_PROFILE etc.).
`;

export interface InviteCodesIo {
  run: CliRunner;
  log(line: string): void;
  now(): Date;
  generate?: () => string;
}

const marshal = (item: InviteCodeItem) => Object.fromEntries(Object.entries(item).map(([key, value]) => [key, typeof value === 'number' ? { N: String(value) } : { S: String(value) }]));
const keyJson = (hash: string) => { const key = inviteCodeKey(hash); return JSON.stringify({ pk: { S: key.pk }, sk: { S: key.sk } }); };

function integer(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < min || number > max) throw new Error(`--${name} must be an integer from ${min} to ${max}`);
  return number;
}

/** The Ledger's physical name: --table, or the Data stack's Ledger in the production profile. */
function ledger(run: CliRunner, table: string | undefined, stage: string): string {
  return table ?? awsReader(run).physicalId(`Openfatture-${stage}-Data`, LEDGER);
}

export function inviteCodes(argv: string[], io: InviteCodesIo, profile: { stage: string } = { stage: 'prod' }): number {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, strict: true,
    options: { uses: { type: 'string' }, 'expires-in-days': { type: 'string' }, count: { type: 'string' }, label: { type: 'string' }, 'dry-run': { type: 'boolean' }, table: { type: 'string' }, region: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  const [command, argument] = positionals;
  if (values.help || !command) { io.log(USAGE); return command || values.help ? 0 : 1; }
  if (command === 'create') {
    if (argument !== undefined) throw new Error('create takes no code');
    const uses = integer(values.uses, 1, 1, 100, 'uses'), days = integer(values['expires-in-days'], 30, 1, 365, 'expires-in-days'), count = integer(values.count, 1, 1, 50, 'count');
    const now = io.now();
    const expiresAt = new Date(now.getTime() + days * 86_400_000);
    const table = values['dry-run'] ? undefined : ledger(io.run, values.table, profile.stage);
    for (let index = 0; index < count; index++) {
      const code = (io.generate ?? generateInviteCode)();
      const item = inviteCodeItem({ code, uses, expiresAt, now, ...(values.label !== undefined ? { label: values.label } : {}) });
      if (table) io.run(['dynamodb', 'put-item', '--table-name', table, '--item', JSON.stringify(marshal(item)), '--condition-expression', 'attribute_not_exists(pk)']);
      else io.log(`dry run, item: ${JSON.stringify(item)}`);
      io.log(code);
    }
    io.log(`${count} code(s), ${uses} use(s) each, valid until ${expiresAt.toISOString()}${values.label ? `, label ${values.label}` : ''}${table ? '' : ' (dry run: nothing written)'}.`);
    return 0;
  }
  if (command !== 'status' && command !== 'revoke') throw new Error(`unknown command ${command}. Run npm run invite-codes -- --help`);
  const code = normaliseInviteCode(argument);
  if (!code) throw new Error(`${command} needs a code (XXXX-XXXX-XXXX)`);
  const hash = inviteCodeHash(code);
  const table = ledger(io.run, values.table, profile.stage);
  if (command === 'revoke') {
    try {
      io.run(['dynamodb', 'update-item', '--table-name', table, '--key', keyJson(hash), '--update-expression', 'SET uses_left = :zero', '--condition-expression', 'attribute_exists(pk)', '--expression-attribute-values', JSON.stringify({ ':zero': { N: '0' } })]);
    } catch (error) {
      if (awsErrorCode(error) === 'ConditionalCheckFailedException') { io.log('Unknown code: nothing to revoke.'); return 1; }
      throw error;
    }
    io.log('Revoked: 0 uses left.');
    return 0;
  }
  const item = JSON.parse(io.run(['dynamodb', 'get-item', '--table-name', table, '--key', keyJson(hash), '--consistent-read']) || '{}').Item;
  if (!item) { io.log('Unknown code.'); return 1; }
  const expires = new Date(Number(item.expires_at.N) * 1000);
  const state = Number(item.uses_left.N) < 1 ? 'used up' : expires <= io.now() ? 'expired' : 'valid';
  io.log(`${state}: ${item.uses_left.N} use(s) left, valid until ${expires.toISOString()}${item.last_used_at ? `, last used ${item.last_used_at.S}` : ''}${item.label ? `, label ${item.label.S}` : ''}.`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const raw = JSON.parse(readFileSync(path.join(repoRoot, 'infra/deploy/prod.context.json'), 'utf8'));
    const region = process.argv.includes('--region') ? process.argv[process.argv.indexOf('--region') + 1]! : String(raw.region);
    process.exitCode = inviteCodes(process.argv.slice(2), { run: awsCli(region), log: line => console.log(line), now: () => new Date() }, { stage: String(raw.context.stage) });
  } catch (error) {
    console.error(`invite-codes: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

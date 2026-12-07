/**
 * npm run invite-codes -- --help
 *
 * The operator tool for sign-up invite codes (plan §2.1.1, PR-15; ADR-0019; runbook in infra/README.md#invite-codes).
 * `create` prints each new code once and stores only its sha256 (`INVCODE#<sha256>` / `CODE`) with the uses and the
 * expiry; `status` and `revoke` ask for a code at the terminal. Writes go to the production Ledger with the caller's
 * AWS credentials, so they need an operator at an interactive terminal: an agent or a pipe gets a refusal. A code is
 * never taken from the command line (shell history, npm's debug log) and never written to a file or a log.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { generateInviteCode, inviteCodeHash, normaliseInviteCode } from '../apps/api/src/identity/invite-codes.js';
import { inviteCodeItem, type InviteCodeItem } from '../apps/api/src/repo/invite-codes.js';
import { keys } from '../apps/api/src/repo/keys.js';
import { PROTECTED_RESOURCES } from '../infra/src/protected.js';
import { awsCli, awsErrorCode, awsReader, type CliRunner } from './deploy/aws.js';
import { askTerminal } from './deploy-prod.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER = PROTECTED_RESOURCES.find(entry => entry.id === 'Ledger')!.deployedLogicalId!;

export const USAGE = `Usage: npm run invite-codes -- create [--uses <1-100>] [--expires-in-days <1-365>] [--count <1-50>] [--label <label>] [--dry-run]
       npm run invite-codes -- status
       npm run invite-codes -- revoke

Invite codes for UsersV2 sign-up while signupGate=invite (infra/README.md#invite-codes). The production Ledger is found
from infra/deploy/prod.context.json and the Data stack; --table and --region override both (a dev stage).
  create    New codes (default: 1 code, 1 use, 30 days). Each code is printed once: hand it over, do not store it.
            --label is an operator note such as pilot-wave-1, never a name or an address.
  status    Uses left, expiry, revocation and last use of a code.
  revoke    Sets the uses left to 0 and records the revocation.
  --dry-run Prints the items create would write, without writing.
status and revoke ask for the code at the terminal; create and revoke ask for a typed confirmation, so they need an
interactive terminal. AWS credentials come from the environment (AWS_PROFILE etc.).
`;

export interface InviteCodesIo {
  /** The AWS CLI for a region (undefined: the production profile's). */
  aws(region: string | undefined): CliRunner;
  /** A line typed at an interactive terminal; undefined without one. */
  ask(question: string): string | undefined;
  log(line: string): void;
  now(): Date;
  generate?: () => string;
}

const marshal = (item: InviteCodeItem) => Object.fromEntries(Object.entries(item).map(([key, value]) => [key, typeof value === 'number' ? { N: String(value) } : { S: String(value) }]));
const keyJson = (hash: string) => { const key = keys.inviteCode(hash); return JSON.stringify({ pk: { S: key.pk }, sk: { S: key.sk } }); };

function integer(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < min || number > max) throw new Error(`--${name} must be an integer from ${min} to ${max}`);
  return number;
}

function confirm(io: InviteCodesIo, phrase: string, what: string): void {
  const answer = io.ask(`${what}. Type "${phrase}" to continue: `);
  if (answer === undefined) throw new Error('writing to the Ledger needs an operator at an interactive terminal (infra/README.md#invite-codes)');
  if (answer !== phrase) throw new Error('not confirmed: nothing written');
}

export function inviteCodes(argv: string[], io: InviteCodesIo, profile: { stage: string } = { stage: 'prod' }): number {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, strict: true,
    options: { uses: { type: 'string' }, 'expires-in-days': { type: 'string' }, count: { type: 'string' }, label: { type: 'string' }, 'dry-run': { type: 'boolean' }, table: { type: 'string' }, region: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  const [command, ...rest] = positionals;
  if (values.help || !command) { io.log(USAGE); return command || values.help ? 0 : 1; }
  if (!['create', 'status', 'revoke'].includes(command)) throw new Error(`unknown command ${command}. Run npm run invite-codes -- --help`);
  if (rest.length) throw new Error(`${command} takes no code on the command line (shell history, npm's log): type it at the prompt`);
  // The Ledger's physical name: --table, or the Data stack's Ledger in the production profile.
  const ledger = (runner: CliRunner) => values.table ?? awsReader(runner).physicalId(`Openfatture-${profile.stage}-Data`, LEDGER);

  if (command === 'create') {
    const uses = integer(values.uses, 1, 1, 100, 'uses'), days = integer(values['expires-in-days'], 30, 1, 365, 'expires-in-days'), count = integer(values.count, 1, 1, 50, 'count');
    const now = io.now();
    const expiresAt = new Date(now.getTime() + days * 86_400_000);
    const label = values.label !== undefined ? { label: values.label } : {};
    // Checks the label before anything is asked or written.
    inviteCodeItem({ code: 'K7QF-3MZD-9WXA', uses, expiresAt, now, ...label });
    const runner = values['dry-run'] ? undefined : io.aws(values.region);
    const table = runner && ledger(runner);
    if (table) confirm(io, `create ${count}`, `${count} code(s), ${uses} use(s) each, valid ${days} day(s), into ${table}`);
    for (let index = 0; index < count; index++) {
      const code = (io.generate ?? generateInviteCode)();
      const item = inviteCodeItem({ code, uses, expiresAt, now, ...label });
      if (runner) runner(['dynamodb', 'put-item', '--table-name', table!, '--item', JSON.stringify(marshal(item)), '--condition-expression', 'attribute_not_exists(pk)']);
      else io.log(`dry run, item: ${JSON.stringify(item)}`);
      io.log(code);
    }
    io.log(`${count} code(s), ${uses} use(s) each, valid until ${expiresAt.toISOString()}${values.label ? `, label ${values.label}` : ''}${runner ? '' : ' (dry run: nothing written)'}.`);
    return 0;
  }
  if (values['dry-run'] || values.uses || values['expires-in-days'] || values.count || values.label) throw new Error(`${command} takes only --table and --region`);
  const typed = io.ask('Invite code (XXXX-XXXX-XXXX): ');
  if (typed === undefined) throw new Error(`${command} needs an operator at an interactive terminal to type the code`);
  const code = normaliseInviteCode(typed);
  if (!code) throw new Error('not an invite code (XXXX-XXXX-XXXX)');
  const hash = inviteCodeHash(code);
  const runner = io.aws(values.region);
  const table = ledger(runner);
  if (command === 'revoke') {
    confirm(io, 'revoke', `Revoke this code in ${table}`);
    try {
      runner(['dynamodb', 'update-item', '--table-name', table, '--key', keyJson(hash), '--update-expression', 'SET uses_left = :zero, revoked_at = :now', '--condition-expression', 'attribute_exists(pk)', '--expression-attribute-values', JSON.stringify({ ':zero': { N: '0' }, ':now': { S: io.now().toISOString() } })]);
    } catch (error) {
      if (awsErrorCode(error) === 'ConditionalCheckFailedException') { io.log('Unknown code: nothing to revoke.'); return 1; }
      throw error;
    }
    io.log('Revoked: 0 uses left.');
    return 0;
  }
  const item = JSON.parse(runner(['dynamodb', 'get-item', '--table-name', table, '--key', keyJson(hash), '--consistent-read']) || '{}').Item;
  if (!item) { io.log('Unknown code.'); return 1; }
  const expires = new Date(Number(item.expires_at.N) * 1000);
  const state = item.revoked_at ? `revoked ${item.revoked_at.S}` : Number(item.uses_left.N) < 1 ? 'used up' : expires <= io.now() ? 'expired' : 'valid';
  io.log(`${state}: ${item.uses_left.N} use(s) left, valid until ${expires.toISOString()}${item.last_used_at ? `, last used ${item.last_used_at.S}` : ''}${item.label ? `, label ${item.label.S}` : ''}.`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const raw = JSON.parse(readFileSync(path.join(repoRoot, 'infra/deploy/prod.context.json'), 'utf8'));
    process.exitCode = inviteCodes(process.argv.slice(2), { aws: region => awsCli(region ?? String(raw.region)), ask: askTerminal, log: line => console.log(line), now: () => new Date() }, { stage: String(raw.context.stage) });
  } catch (error) {
    console.error(`invite-codes: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

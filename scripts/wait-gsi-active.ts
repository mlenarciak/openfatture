/**
 * npx tsx scripts/wait-gsi-active.ts <index> [--timeout-minutes 60] [--interval-seconds 15]
 *
 * After the owner deploys a Data stack that adds a Ledger index (roadmap PR-18, PR-26), waits until the stack has
 * settled and every index of the table is ACTIVE, then runs a smoke query on the new one. CloudFormation does not wait
 * for an index it adds, and neither the index nor a further update of the table works before it is ACTIVE, so the next
 * Data deploy and any role that starts querying the index wait for this (deploy gate `indexes-active`).
 * Read-only: sts get-caller-identity, cloudformation describe-stacks/get-template/describe-stack-resource, dynamodb
 * describe-table and one query. It never changes anything, not even a half-created index (infra/README.md#ledger-table).
 * It has no npm script on purpose: the root package.json is part of the SdI gateway image's build context
 * (SDI_IMAGE_CONTEXT), so a new script there would change the SdiTest image and make an index PR an SdiTest deploy too.
 */
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { LEDGER_INDEXES, type IndexName } from '../packages/storage/src/port.js';
import { LEDGER_GSIS } from '../infra/src/ledger-indexes.js';
import { awsCli, awsReader, type AwsReader, type CliRunner } from './deploy/aws.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROFILE = 'infra/deploy/prod.context.json';
/** The Ledger's logical ID in the Data stack (protected: it never changes, infra/src/protected.ts). */
export const LEDGER_LOGICAL_ID = 'LedgerB7379752';
/** A partition value no key builder produces (apps/api/src/repo/keys.ts), so the smoke query must find nothing. */
export const SMOKE_PARTITION = 'SMOKE#wait-gsi-active';
/** 0: ready. 1: stop and ask the owner (re-running will not help). 2: usage. 3: timed out (re-run, perhaps longer). */
export const EXIT = Object.freeze({ ok: 0, stop: 1, usage: 2, timeout: 3 });
export const USAGE = `usage: AWS_PROFILE=dlt npx tsx scripts/wait-gsi-active.ts <${LEDGER_GSIS.join('|')}> [--timeout-minutes 60] [--interval-seconds 15]
Waits, read-only, until the Data stack has settled and every Ledger index is ACTIVE, then smoke-queries the index.
Exit 0 ready; 1 stop and ask the owner; 2 usage; 3 timed out (re-run, perhaps with a longer --timeout-minutes).`;
/** The stack states in which the last change completed: anything else stops the wait. */
const SETTLED = /^(CREATE|UPDATE|IMPORT)_COMPLETE$/;
/** Table states that do not clear by themselves (a revoked key, an archived table). */
const STUCK_TABLE = new Set(['INACCESSIBLE_ENCRYPTION_CREDENTIALS', 'ARCHIVING', 'ARCHIVED', 'DELETING']);

export interface WaitIo {
  run: CliRunner;
  /** Progress and success (stdout). */
  log(line: string): void;
  /** Why it stopped (stderr). */
  error(line: string): void;
  now(): number;
  sleep(ms: number): Promise<void>;
}
export interface WaitOptions { account: string; region: string; stage: string; index: IndexName; timeoutMs: number; intervalMs: number }
export class UsageError extends Error {}
class AwsCliError extends Error {}

const declaredIndexes = (template: any): string[] => (template?.Resources?.[LEDGER_LOGICAL_ID]?.Properties?.GlobalSecondaryIndexes ?? []).map((index: any) => String(index.IndexName));
const phase = (index: { status: string; backfilling?: boolean }) => index.status === 'CREATING' && index.backfilling !== undefined ? ` (${index.backfilling ? 'backfilling' : 'allocating'})` : '';

/** One look at the stack and the table: what they show, and whether to go on (`ready`), `wait`, or stop (a message). */
function poll(aws: AwsReader, stackName: string, wanted: IndexName): { state: string; verdict: string; table?: string } {
  const stack = aws.deployedStack(stackName);
  if (!stack) return { state: `${stackName} absent`, verdict: `${stackName} is not deployed` };
  const table = aws.physicalId(stackName, LEDGER_LOGICAL_ID);
  const live = aws.table(table);
  const declared = declaredIndexes(stack.template);
  const indexes = [...live.indexes.map(index => `${index.name} ${index.status}${phase(index)}`), ...(live.indexes.some(index => index.name === wanted) ? [] : [`${wanted} absent`])];
  const state = `${stackName} ${stack.status}, table ${live.status}, ${indexes.join(', ')}`;
  // CloudFormation waits for neither the index nor its own cleanup: decide only once the stack has settled.
  if (/_IN_PROGRESS$/.test(stack.status)) return { state, verdict: 'wait' };
  if (STUCK_TABLE.has(live.status)) return { state, verdict: `the table is ${live.status}: stop and ask the owner` };
  const deleting = live.indexes.filter(index => index.status === 'DELETING').map(index => index.name);
  if (deleting.length) return { state, verdict: `${deleting.join(', ')} is being deleted: wait until describe-table no longer lists it, then plan the Data deploy again` };
  const undeclared = live.indexes.filter(index => !declared.includes(index.name)).map(index => index.name);
  if (undeclared.length) {
    return { state, verdict: `the table has ${undeclared.join(', ')}, which the deployed template does not declare. A Data deploy that rolls back while adding an index leaves it half-created, and CloudFormation does not remove it: the owner deletes that index by hand once it is ACTIVE or backfilling (DynamoDB refuses while it allocates), then plans the Data deploy again (infra/README.md#ledger-table)` };
  }
  if (/ROLLBACK_COMPLETE$/.test(stack.status)) return { state, verdict: `${stackName} is ${stack.status}: its last change rolled back. Stop and ask the owner, who reads the stack events before the Data deploy is planned again` };
  if (!SETTLED.test(stack.status)) return { state, verdict: `${stackName} is ${stack.status}: stop and ask the owner (the deploy tool refuses a stack in this state)` };
  if (!declared.includes(wanted)) return { state, verdict: `the deployed template does not declare ${wanted}: deploy the Data stack that adds it first` };
  const missing = declared.filter(name => !live.indexes.some(index => index.name === name));
  if (missing.length) return { state, verdict: `the deployed template declares ${missing.join(', ')}, but the table has no such index: stop and ask the owner` };
  if (live.status !== 'ACTIVE' || live.indexes.some(index => index.status !== 'ACTIVE')) return { state, verdict: 'wait' };
  return { state, verdict: 'ready', table };
}

/** Returns the process exit code (EXIT). */
export async function waitForIndex(options: WaitOptions, io: WaitIo): Promise<number> {
  const stop = (message: string) => { io.error(`wait-gsi-active: ${message}`); return EXIT.stop; };
  const run: CliRunner = args => {
    try { return io.run(args); } catch (error) {
      const failure = error as NodeJS.ErrnoException & { stderr?: unknown };
      if (failure.code === 'ENOENT') throw new AwsCliError('the AWS CLI v2 is not on PATH (or set OPENFATTURE_AWS_CLI to it)');
      const detail = String(failure.stderr ?? failure.message).trim().split('\n').find(line => line.trim()) ?? 'no output';
      throw new AwsCliError(`aws ${args.slice(0, 2).join(' ')} failed: ${detail.trim()}. Run it with the owner's credentials for account ${options.account} (AWS_PROFILE=dlt)`);
    }
  };
  try {
    const aws = awsReader(run);
    const caller = aws.caller();
    if (caller.account !== options.account) return stop(`the credentials are for account ${caller.account}, but ${PROFILE} deploys to ${options.account}: run with the owner's profile for that account (AWS_PROFILE=dlt)`);
    const stackName = `Openfatture-${options.stage}-Data`;
    const started = io.now(), deadline = started + options.timeoutMs;
    let shown: string | undefined, pending: string | undefined, table: string | undefined, state = '';
    for (;;) {
      const look = poll(aws, stackName, options.index);
      state = look.state;
      if (look.verdict === 'ready') { table = look.table; break; }
      if (look.verdict !== 'wait') {
        // Stack, template and table are separate reads, and a deploy may start between them: a verdict that asks
        // the owner to act must hold on two consecutive looks.
        if (pending === look.verdict) return stop(`${state}: ${look.verdict}`);
        pending = look.verdict;
      } else pending = undefined;
      if (io.now() >= deadline) {
        const unconfirmed = pending ? `; seen once, not yet confirmed: ${pending}` : '';
        io.error(`wait-gsi-active: timed out after ${Math.round((io.now() - started) / 60_000)} min: ${state}${unconfirmed}. Re-run, with a longer --timeout-minutes if the index is still backfilling`);
        return EXIT.timeout;
      }
      if (state !== shown) { io.log(`[${Math.floor((io.now() - started) / 60_000)} min] ${state}: waiting`); shown = state; }
      // The last look falls on the deadline, never an interval after it.
      await io.sleep(Math.min(options.intervalMs, deadline - io.now()));
    }
    const partition = LEDGER_INDEXES[options.index].pk;
    const smoke = JSON.parse(run(['dynamodb', 'query', '--table-name', table!, '--index-name', options.index, '--key-condition-expression', '#p = :p',
      '--expression-attribute-names', JSON.stringify({ '#p': partition }), '--expression-attribute-values', JSON.stringify({ ':p': { S: SMOKE_PARTITION } }),
      '--select', 'COUNT', '--limit', '1']) || '{}');
    if (smoke.Count !== 0) return stop(`the smoke query on ${options.index} (${partition} = ${SMOKE_PARTITION}) returned ${JSON.stringify(smoke.Count)} items, not 0`);
    io.log(`${state}. ${options.index} is ACTIVE and its smoke query (${partition} = ${SMOKE_PARTITION}) returned 0 items. Next: the PR's App part, if any; then the next Data deploy may go ahead.`);
    return EXIT.ok;
  } catch (error) {
    if (error instanceof AwsCliError) return stop(error.message);
    throw error;
  }
}

/** The options, or null for --help. Throws UsageError. */
export function parseWaitArgs(argv: string[], profileFile = path.join(repoRoot, PROFILE)): WaitOptions | null {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { help: { type: 'boolean', short: 'h' }, 'timeout-minutes': { type: 'string', default: '60' }, 'interval-seconds': { type: 'string', default: '15' } } });
  } catch (error) { throw new UsageError(`${(error as Error).message}\n${USAGE}`); }
  const { values, positionals } = parsed;
  if (values.help) return null;
  const index = positionals[0] as IndexName;
  if (positionals.length !== 1 || !LEDGER_GSIS.includes(index)) throw new UsageError(USAGE);
  const minutes = Number(values['timeout-minutes']), seconds = Number(values['interval-seconds']);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 720) throw new UsageError('--timeout-minutes is 1-720');
  if (!Number.isInteger(seconds) || seconds < 5 || seconds > 300) throw new UsageError('--interval-seconds is 5-300');
  const profile = JSON.parse(readFileSync(profileFile, 'utf8'));
  if (!/^\d{12}$/.test(profile.account) || !/^[a-z]{2}-[a-z]+-\d$/.test(profile.region) || !/^(dev|prod)$/.test(profile.context?.stage)) throw new Error(`${profileFile} has no valid account, region and stage`);
  return { account: profile.account, region: profile.region, stage: profile.context.stage, index, timeoutMs: minutes * 60_000, intervalMs: seconds * 1000 };
}

/** True when this file is the process's entry point, also through a symlink (a no-op would read as success). */
const isEntryPoint = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};

if (isEntryPoint()) {
  try {
    const options = parseWaitArgs(process.argv.slice(2));
    if (!options) console.log(USAGE);
    else process.exitCode = await waitForIndex(options, { run: awsCli(options.region), log: line => console.log(line), error: line => console.error(line), now: Date.now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) });
  } catch (error) {
    console.error(`wait-gsi-active: ${(error as Error).message}`);
    process.exitCode = error instanceof UsageError ? EXIT.usage : EXIT.stop;
  }
}

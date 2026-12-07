/**
 * npx tsx scripts/wait-gsi-active.ts <index> [--timeout-minutes 60] [--interval-seconds 15]
 *
 * After the owner deploys a Data stack that adds a Ledger index (roadmap PR-18, PR-26), waits until the index is
 * ACTIVE and runs a smoke query on it. CloudFormation does not wait for an index it adds, and the table takes no
 * other index change until the index is ACTIVE, so the next Data deploy waits for this (deploy gate `indexes-active`).
 * Read-only: sts get-caller-identity, cloudformation describe-stacks/get-template/describe-stack-resource, dynamodb
 * describe-table and one query. It never changes anything, not even a half-created index (infra/README.md#ledger-table).
 * It has no npm script on purpose: the root package.json is part of the SdI gateway image's build context
 * (SDI_IMAGE_CONTEXT), so a new script there would change the SdiTest image and make an index PR an SdiTest deploy too.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { LEDGER_INDEXES, type IndexName } from '../packages/storage/src/port.js';
import { LEDGER_GSIS } from '../infra/src/ledger-indexes.js';
import { awsCli, awsReader, type CliRunner } from './deploy/aws.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The Ledger's logical ID in the Data stack (protected: it never changes, infra/src/protected.ts). */
export const LEDGER_LOGICAL_ID = 'LedgerB7379752';
/** A partition value no key builder produces (apps/api/src/repo/keys.ts), so the smoke query must find nothing. */
export const SMOKE_PARTITION = 'SMOKE#wait-gsi-active';

export interface WaitIo {
  run: CliRunner;
  log(line: string): void;
  now(): number;
  sleep(ms: number): Promise<void>;
}
export interface WaitOptions { account: string; region: string; stage: string; index: IndexName; timeoutMs: number; intervalMs: number }

const indexNames = (template: any): string[] => (template?.Resources?.[LEDGER_LOGICAL_ID]?.Properties?.GlobalSecondaryIndexes ?? []).map((index: any) => String(index.IndexName));

/** Returns the process exit code: 0 once the index is ACTIVE and the smoke query found nothing, 1 otherwise. */
export async function waitForIndex(options: WaitOptions, io: WaitIo): Promise<number> {
  const aws = awsReader(io.run);
  const fail = (message: string) => { io.log(`wait-gsi-active: ${message}`); return 1; };
  const caller = aws.caller();
  if (caller.account !== options.account) return fail(`credentials are for account ${caller.account}, the profile deploys to ${options.account}`);
  const stackName = `Openfatture-${options.stage}-Data`;
  const deadline = io.now() + options.timeoutMs;
  let table: string;
  for (;;) {
    const stack = aws.deployedStack(stackName);
    if (!stack) return fail(`${stackName} is not deployed`);
    table = aws.physicalId(stackName, LEDGER_LOGICAL_ID);
    const live = aws.table(table);
    const index = live.indexes.find(item => item.name === options.index);
    const declared = indexNames(stack.template).includes(options.index);
    const phase = index?.status === 'CREATING' && index.backfilling !== undefined ? ` (${index.backfilling ? 'backfilling' : 'allocating'})` : '';
    const state = `${stackName} ${stack.status}, table ${live.status}, ${options.index} ${index?.status ?? 'absent'}${phase}`;
    if (index?.status === 'DELETING') return fail(`${state}: wait until the index is gone, then plan the Data deploy again`);
    // CloudFormation waits for neither the index nor the stack's own cleanup: decide only on a settled stack.
    if (!/_IN_PROGRESS$/.test(stack.status)) {
      if (index && !declared) {
        return fail(`${state}: the table has an index the deployed template does not declare. A Data deploy that rolls back while adding an index leaves it half-created, and CloudFormation does not remove it: the owner deletes it by hand once it is ACTIVE or backfilling (DynamoDB refuses while it allocates), then plans the Data deploy again (infra/README.md#ledger-table)`);
      }
      if (!declared) return fail(`${state}: the deployed template does not declare ${options.index}; deploy the Data stack that adds it first`);
      if (!index) return fail(`${state}: the deployed template declares ${options.index}, but the table has no such index; stop and ask the owner`);
      if (live.status === 'ACTIVE' && index.status === 'ACTIVE') break;
    }
    if (io.now() >= deadline) return fail(`timed out: ${state}`);
    io.log(`${state}: waiting`);
    await io.sleep(options.intervalMs);
  }
  const partition = LEDGER_INDEXES[options.index].pk;
  const smoke = JSON.parse(io.run(['dynamodb', 'query', '--table-name', table, '--index-name', options.index, '--key-condition-expression', '#p = :p',
    '--expression-attribute-names', JSON.stringify({ '#p': partition }), '--expression-attribute-values', JSON.stringify({ ':p': { S: SMOKE_PARTITION } }),
    '--select', 'COUNT', '--limit', '1']) || '{}');
  if (smoke.Count !== 0) return fail(`the smoke query on ${options.index} (${partition} = ${SMOKE_PARTITION}) returned ${JSON.stringify(smoke.Count)} items, not 0`);
  io.log(`${options.index} on ${table} is ACTIVE; the smoke query (${partition} = ${SMOKE_PARTITION}) returned 0 items. The next Data deploy may go ahead.`);
  return 0;
}

export function parseWaitArgs(argv: string[], profileFile = path.join(repoRoot, 'infra/deploy/prod.context.json')): WaitOptions {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { 'timeout-minutes': { type: 'string', default: '60' }, 'interval-seconds': { type: 'string', default: '15' } } });
  const index = positionals[0] as IndexName;
  if (positionals.length !== 1 || !LEDGER_GSIS.includes(index)) throw new Error(`usage: npx tsx scripts/wait-gsi-active.ts <${LEDGER_GSIS.join('|')}> [--timeout-minutes 60] [--interval-seconds 15]`);
  const minutes = Number(values['timeout-minutes']), seconds = Number(values['interval-seconds']);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 720) throw new Error('--timeout-minutes is 1-720');
  if (!Number.isInteger(seconds) || seconds < 5 || seconds > 300) throw new Error('--interval-seconds is 5-300');
  const profile = JSON.parse(readFileSync(profileFile, 'utf8'));
  if (!/^\d{12}$/.test(profile.account) || !/^[a-z]{2}-[a-z]+-\d$/.test(profile.region) || !/^(dev|prod)$/.test(profile.context?.stage)) throw new Error(`${profileFile} has no valid account, region and stage`);
  return { account: profile.account, region: profile.region, stage: profile.context.stage, index, timeoutMs: minutes * 60_000, intervalMs: seconds * 1000 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseWaitArgs(process.argv.slice(2));
    process.exitCode = await waitForIndex(options, { run: awsCli(options.region), log: line => console.log(line), now: Date.now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) });
  } catch (error) { console.error(`wait-gsi-active: ${(error as Error).message}`); process.exitCode = 1; }
}

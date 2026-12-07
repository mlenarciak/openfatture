import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { LEDGER_GSIS } from '../../infra/src/ledger-indexes.js';
import { EXIT, LEDGER_LOGICAL_ID, parseWaitArgs, SMOKE_PARTITION, UsageError, waitForIndex, type WaitOptions } from '../wait-gsi-active.js';

const PROFILE = path.resolve(import.meta.dirname, '../../infra/deploy/prod.context.json');
const ACCOUNT = JSON.parse(readFileSync(PROFILE, 'utf8')).account as string;
const OPTIONS: WaitOptions = { account: ACCOUNT, region: 'eu-south-1', stage: 'prod', index: 'gsi1', timeoutMs: 60_000, intervalMs: 15_000 };
const TABLE = 'Openfatture-prod-Data-LedgerB7379752-SYNTHETIC';

interface Round { stack: string; declared: string[]; table?: string; indexes: Array<[string, string, boolean?]> }
const template = (declared: string[]) => ({ Resources: { [LEDGER_LOGICAL_ID]: { Type: 'AWS::DynamoDB::Table', Properties: { GlobalSecondaryIndexes: declared.map(IndexName => ({ IndexName })) } } } });
const active = (...names: string[]): Round => ({ stack: 'UPDATE_COMPLETE', declared: names, indexes: names.map(name => [name, 'ACTIVE']) });

/** The AWS CLI in memory: one round of describe answers per look (the last repeats), and the smoke query's output. */
function fake(rounds: Round[], { account = ACCOUNT, smoke = JSON.stringify({ Count: 0, ScannedCount: 0 }), fail }: { account?: string; smoke?: string; fail?: (args: string[]) => Error | undefined } = {}) {
  const calls: string[][] = [], logs: string[] = [], errors: string[] = [];
  let clock = 0, round = -1;
  const current = () => rounds[Math.min(round, rounds.length - 1)]!;
  return {
    calls, logs, errors,
    looks: () => calls.filter(args => args[1] === 'describe-stacks').length,
    io: {
      log: (line: string) => { logs.push(line); },
      error: (line: string) => { errors.push(line); },
      now: () => clock,
      sleep: async (ms: number) => { clock += ms; },
      run(args: string[]) {
        calls.push(args);
        const failure = fail?.(args);
        if (failure) throw failure;
        const [service, command] = args;
        if (service === 'sts') return JSON.stringify({ Account: account, Arn: `arn:aws:iam::${account}:user/synthetic` });
        if (command === 'describe-stacks') { round += 1; return JSON.stringify({ Stacks: [{ StackStatus: current().stack, EnableTerminationProtection: true }] }); }
        if (command === 'get-template') return JSON.stringify({ TemplateBody: template(current().declared) });
        if (command === 'describe-stack-resource') { assert.deepEqual(args.slice(2), ['--stack-name', 'Openfatture-prod-Data', '--logical-resource-id', LEDGER_LOGICAL_ID]); return JSON.stringify({ StackResourceDetail: { PhysicalResourceId: TABLE } }); }
        if (command === 'describe-table') return JSON.stringify({ Table: { TableStatus: current().table ?? 'ACTIVE', GlobalSecondaryIndexes: current().indexes.map(([IndexName, IndexStatus, Backfilling]) => ({ IndexName, IndexStatus, ...(Backfilling === undefined ? {} : { Backfilling }) })) } });
        if (command === 'query') return smoke;
        throw new Error(`unexpected aws ${args.join(' ')}`);
      },
    },
  };
}

test('waits while the stack updates and the index allocates and backfills, then smoke-queries it for a partition nobody writes', async () => {
  const aws = fake([
    { stack: 'UPDATE_IN_PROGRESS', declared: [], indexes: [] },
    { stack: 'UPDATE_COMPLETE', declared: ['gsi1'], table: 'UPDATING', indexes: [['gsi1', 'CREATING', false]] },
    { stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [['gsi1', 'CREATING', true]] },
    { stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [['gsi1', 'CREATING', true]] },
    { stack: 'UPDATE_COMPLETE', declared: ['gsi1'], table: 'UPDATING', indexes: [['gsi1', 'ACTIVE']] },
    active('gsi1'),
  ]);
  assert.equal(await waitForIndex({ ...OPTIONS, timeoutMs: 600_000 }, aws.io), EXIT.ok);
  assert.deepEqual(aws.logs.slice(0, -1), [
    '[0 min] Openfatture-prod-Data UPDATE_IN_PROGRESS, table ACTIVE, gsi1 absent: waiting',
    '[0 min] Openfatture-prod-Data UPDATE_COMPLETE, table UPDATING, gsi1 CREATING (allocating): waiting',
    '[0 min] Openfatture-prod-Data UPDATE_COMPLETE, table ACTIVE, gsi1 CREATING (backfilling): waiting',
    '[1 min] Openfatture-prod-Data UPDATE_COMPLETE, table UPDATING, gsi1 ACTIVE: waiting',
  ], 'a line per change of state, not per look; the table must be ACTIVE too');
  assert.equal(aws.logs.at(-1), `Openfatture-prod-Data UPDATE_COMPLETE, table ACTIVE, gsi1 ACTIVE. gsi1 is ACTIVE and its smoke query (gsi1pk = ${SMOKE_PARTITION}) returned 0 items. Next: the PR's App part, if any; then the next Data deploy may go ahead.`);
  assert.deepEqual(aws.errors, []);
  const query = aws.calls.find(args => args[1] === 'query')!;
  assert.deepEqual(query, ['dynamodb', 'query', '--table-name', TABLE, '--index-name', 'gsi1', '--key-condition-expression', '#p = :p',
    '--expression-attribute-names', '{"#p":"gsi1pk"}', '--expression-attribute-values', `{":p":{"S":"${SMOKE_PARTITION}"}}`, '--select', 'COUNT', '--limit', '1']);
  // Read-only: describe, get and one query, nothing else.
  assert.deepEqual([...new Set(aws.calls.map(args => args.slice(0, 2).join(' ')))].sort(), ['cloudformation describe-stack-resource', 'cloudformation describe-stacks', 'cloudformation get-template', 'dynamodb describe-table', 'dynamodb query', 'sts get-caller-identity']);
});

test('GSI2 (keys only) is waited for the same way; its smoke query names gsi2pk', async () => {
  const aws = fake([active('gsi1', 'gsi2')]);
  assert.equal(await waitForIndex({ ...OPTIONS, index: 'gsi2' }, aws.io), EXIT.ok);
  const query = aws.calls.find(args => args[1] === 'query')!;
  assert.deepEqual([query[5], query[9]], ['gsi2', '{"#p":"gsi2pk"}']);
});

test('ready means the stack completed and every index of the table is declared and ACTIVE, not only the one asked for', async () => {
  const other = fake([{ stack: 'UPDATE_COMPLETE', declared: ['gsi1', 'gsi2'], indexes: [['gsi1', 'ACTIVE'], ['gsi2', 'CREATING', true]] }, active('gsi1', 'gsi2')]);
  assert.equal(await waitForIndex(OPTIONS, other.io), EXIT.ok);
  assert.match(other.logs[0]!, /gsi1 ACTIVE, gsi2 CREATING \(backfilling\): waiting/);
  const stray = fake([{ stack: 'UPDATE_ROLLBACK_COMPLETE', declared: ['gsi1'], indexes: [['gsi1', 'ACTIVE'], ['gsi2', 'ACTIVE']] }]);
  assert.equal(await waitForIndex(OPTIONS, stray.io), EXIT.stop);
  assert.match(stray.errors.at(-1)!, /the table has gsi2, which the deployed template does not declare\..*the owner deletes that index by hand once it is ACTIVE or backfilling/);
});

test('a verdict that asks the owner to act holds on two consecutive looks, and stops without a smoke query', async () => {
  const cases: Array<[Round, RegExp]> = [
    [{ stack: 'UPDATE_COMPLETE', declared: [], indexes: [] }, /does not declare gsi1: deploy the Data stack that adds it first/],
    [{ stack: 'UPDATE_ROLLBACK_COMPLETE', declared: [], indexes: [['gsi1', 'CREATING', false]] }, /gsi1 CREATING \(allocating\): the table has gsi1, which the deployed template does not declare\. A Data deploy that rolls back/],
    [{ stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [['gsi1', 'DELETING']] }, /gsi1 is being deleted: wait until describe-table no longer lists it/],
    [{ stack: 'UPDATE_ROLLBACK_COMPLETE', declared: [], indexes: [['gsi1', 'DELETING']] }, /gsi1 is being deleted: wait until describe-table no longer lists it/],
    [{ stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [] }, /declares gsi1, but the table has no such index: stop and ask the owner/],
    [{ stack: 'UPDATE_COMPLETE', declared: ['gsi1'], table: 'INACCESSIBLE_ENCRYPTION_CREDENTIALS', indexes: [['gsi1', 'ACTIVE']] }, /the table is INACCESSIBLE_ENCRYPTION_CREDENTIALS: stop and ask the owner/],
    ...['UPDATE_ROLLBACK_FAILED', 'UPDATE_FAILED', 'IMPORT_ROLLBACK_FAILED'].map((stack): [Round, RegExp] =>
      [{ stack, declared: ['gsi1'], indexes: [['gsi1', 'ACTIVE']] }, new RegExp(`Openfatture-prod-Data is ${stack}: stop and ask the owner \\(the deploy tool refuses a stack in this state\\)`)]),
    ...['UPDATE_ROLLBACK_COMPLETE', 'ROLLBACK_COMPLETE', 'IMPORT_ROLLBACK_COMPLETE'].map((stack): [Round, RegExp] =>
      [{ stack, declared: ['gsi1'], indexes: [['gsi1', 'ACTIVE']] }, new RegExp(`Openfatture-prod-Data is ${stack}: its last change rolled back\\. Stop and ask the owner`)]),
  ];
  for (const [round, message] of cases) {
    const aws = fake([round]);
    assert.equal(await waitForIndex(OPTIONS, aws.io), EXIT.stop, JSON.stringify(round));
    assert.match(aws.errors.at(-1)!, message);
    assert.equal(aws.looks(), 2, 'confirmed on a second look');
    assert.ok(!aws.calls.some(args => args[1] === 'query'), 'no smoke query on failure');
  }
});

test('a verdict seen once, between the reads of a deploy that has just started, is not reported', async () => {
  // The stack read before CloudFormation called UpdateTable, the table after: the new index looks undeclared once.
  const aws = fake([{ stack: 'UPDATE_COMPLETE', declared: [], indexes: [['gsi1', 'CREATING', false]] }, { stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [['gsi1', 'CREATING', true]] }, active('gsi1')]);
  assert.equal(await waitForIndex(OPTIONS, aws.io), EXIT.ok);
  assert.deepEqual(aws.errors, []);
});

test('a rollback in progress is waited out, whatever its template says, then reported', async () => {
  const aws = fake([{ stack: 'UPDATE_ROLLBACK_IN_PROGRESS', declared: [], indexes: [['gsi1', 'CREATING', true]] }, { stack: 'UPDATE_ROLLBACK_COMPLETE', declared: [], indexes: [['gsi1', 'CREATING', true]] }]);
  assert.equal(await waitForIndex(OPTIONS, aws.io), EXIT.stop);
  assert.match(aws.logs[0]!, /UPDATE_ROLLBACK_IN_PROGRESS.*: waiting/);
  assert.match(aws.errors.at(-1)!, /half-created/);
  assert.equal(aws.looks(), 3);
});

test('times out with exit 3 on an index that stays CREATING; a stop verdict pending at the deadline is reported as one', async () => {
  const slow = fake([{ stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [['gsi1', 'CREATING', true]] }]);
  assert.equal(await waitForIndex(OPTIONS, slow.io), EXIT.timeout);
  assert.match(slow.errors.at(-1)!, /timed out after 1 min: Openfatture-prod-Data UPDATE_COMPLETE, table ACTIVE, gsi1 CREATING \(backfilling\)\. Re-run, with a longer --timeout-minutes/);
  assert.equal(slow.looks(), 5);
  // A stop verdict seen only once by the deadline is no verdict yet: a timeout that names it.
  const late = fake([{ stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [['gsi1', 'CREATING', true]] }, { stack: 'UPDATE_FAILED', declared: ['gsi1'], indexes: [['gsi1', 'ACTIVE']] }]);
  assert.equal(await waitForIndex({ ...OPTIONS, timeoutMs: 15_000 }, late.io), EXIT.timeout);
  assert.match(late.errors.at(-1)!, /seen once, not yet confirmed: Openfatture-prod-Data is UPDATE_FAILED/);
  // The last look falls on the deadline, not an interval after it.
  const long = fake([{ stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [['gsi1', 'CREATING', true]] }]);
  assert.equal(await waitForIndex({ ...OPTIONS, intervalMs: 300_000 }, long.io), EXIT.timeout);
  assert.match(long.errors.at(-1)!, /timed out after 1 min/);
  assert.equal(long.looks(), 2);
});

test('refuses other accounts, fails a smoke query that finds items or returns no count, and explains AWS CLI failures', async () => {
  const other = fake([active('gsi1')], { account: '000000000000' });
  assert.equal(await waitForIndex(OPTIONS, other.io), EXIT.stop);
  assert.match(other.errors[0]!, new RegExp(`credentials are for account 000000000000, but infra/deploy/prod.context.json deploys to ${ACCOUNT}: run with the owner's profile for that account \\(AWS_PROFILE=dlt\\)`));
  assert.equal(other.calls.length, 1);
  for (const [smoke, shown] of [[JSON.stringify({ Count: 1 }), '1'], ['', 'undefined'], ['{}', 'undefined']] as const) {
    const found = fake([active('gsi1')], { smoke });
    assert.equal(await waitForIndex(OPTIONS, found.io), EXIT.stop);
    assert.match(found.errors.at(-1)!, new RegExp(`returned ${shown} items, not 0`));
  }
  const missing = fake([active('gsi1')], { fail: () => Object.assign(new Error('spawnSync aws ENOENT'), { code: 'ENOENT' }) });
  assert.equal(await waitForIndex(OPTIONS, missing.io), EXIT.stop);
  assert.match(missing.errors[0]!, /the AWS CLI v2 is not on PATH/);
  const denied = fake([active('gsi1')], { fail: args => (args[1] === 'describe-table' ? Object.assign(new Error('Command failed'), { stderr: '\nAn error occurred (AccessDeniedException) when calling the DescribeTable operation: synthetic\n' }) : undefined) });
  assert.equal(await waitForIndex(OPTIONS, denied.io), EXIT.stop);
  assert.match(denied.errors[0]!, /aws dynamodb describe-table failed: An error occurred \(AccessDeniedException\) .*Run it with the owner's credentials for account \d{12} \(AWS_PROFILE=dlt\)/);
});

test('arguments: a Ledger index by name, bounded timeout and interval, --help, and the account, Region and stage of the profile', () => {
  assert.deepEqual(parseWaitArgs(['gsi1'], PROFILE), { ...OPTIONS, timeoutMs: 3_600_000 });
  assert.deepEqual(parseWaitArgs(['gsi1', '--timeout-minutes', '720', '--interval-seconds', '300'], PROFILE), { ...OPTIONS, timeoutMs: 43_200_000, intervalMs: 300_000 });
  assert.equal(parseWaitArgs(['--help'], PROFILE), null);
  assert.equal(parseWaitArgs(['-h'], PROFILE), null);
  for (const argv of [[], ['gsi9'], ['gsi1', 'gsi1'], ['gsi1', '--timeout-minutes', '0'], ['gsi1', '--timeout-minutes', '721'], ['gsi1', '--interval-seconds', '4'], ['gsi1', '--interval-seconds', '301'], ['gsi1', '--timeout-minutes', '1.5'], ['gsi1', '--profile', 'x']]) {
    assert.throws(() => parseWaitArgs(argv, PROFILE), (error: Error) => error instanceof UsageError, argv.join(' '));
  }
  assert.deepEqual(LEDGER_GSIS.map(name => parseWaitArgs([name], PROFILE)!.index), [...LEDGER_GSIS]);
  const broken = path.join(mkdtempSync(path.join(os.tmpdir(), 'openfatture-wait-')), 'profile.json');
  writeFileSync(broken, JSON.stringify({ account: ACCOUNT, region: 'eu-south-1', context: { stage: 'staging' } }));
  assert.throws(() => parseWaitArgs(['gsi1'], broken), /no valid account, region and stage/);
});

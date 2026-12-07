import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { LEDGER_GSIS } from '../../infra/src/ledger-indexes.js';
import { LEDGER_LOGICAL_ID, parseWaitArgs, SMOKE_PARTITION, waitForIndex, type WaitOptions } from '../wait-gsi-active.js';

const PROFILE = path.resolve(import.meta.dirname, '../../infra/deploy/prod.context.json');
const ACCOUNT = JSON.parse(readFileSync(PROFILE, 'utf8')).account as string;
const OPTIONS: WaitOptions = { account: ACCOUNT, region: 'eu-south-1', stage: 'prod', index: 'gsi1', timeoutMs: 60_000, intervalMs: 15_000 };
const TABLE = 'Openfatture-prod-Data-LedgerB7379752-SYNTHETIC';

interface Round { stack: string; declared: string[]; table?: string; indexes: Array<[string, string, boolean?]> }
const template = (declared: string[]) => ({ Resources: { [LEDGER_LOGICAL_ID]: { Type: 'AWS::DynamoDB::Table', Properties: { GlobalSecondaryIndexes: declared.map(IndexName => ({ IndexName })) } } } });

/** The AWS CLI in memory: one round of describe answers per poll (the last repeats), and the smoke query's count. */
function fake(rounds: Round[], { account = ACCOUNT, count = 0 } = {}) {
  const calls: string[][] = [], logs: string[] = [];
  let clock = 0, round = -1;
  const current = () => rounds[Math.min(round, rounds.length - 1)]!;
  return {
    calls, logs,
    io: {
      log: (line: string) => { logs.push(line); },
      now: () => clock,
      sleep: async (ms: number) => { clock += ms; },
      run(args: string[]) {
        calls.push(args);
        const [service, command] = args;
        if (service === 'sts') return JSON.stringify({ Account: account, Arn: `arn:aws:iam::${account}:user/synthetic` });
        if (command === 'describe-stacks') { round += 1; return JSON.stringify({ Stacks: [{ StackStatus: current().stack, EnableTerminationProtection: true }] }); }
        if (command === 'get-template') return JSON.stringify({ TemplateBody: template(current().declared) });
        if (command === 'describe-stack-resource') { assert.deepEqual(args.slice(2), ['--stack-name', 'Openfatture-prod-Data', '--logical-resource-id', LEDGER_LOGICAL_ID]); return JSON.stringify({ StackResourceDetail: { PhysicalResourceId: TABLE } }); }
        if (command === 'describe-table') return JSON.stringify({ Table: { TableStatus: current().table ?? 'ACTIVE', GlobalSecondaryIndexes: current().indexes.map(([IndexName, IndexStatus, Backfilling]) => ({ IndexName, IndexStatus, ...(Backfilling === undefined ? {} : { Backfilling }) })) } });
        if (command === 'query') return JSON.stringify({ Count: count, ScannedCount: count });
        throw new Error(`unexpected aws ${args.join(' ')}`);
      },
    },
  };
}

test('waits while the stack updates and the index backfills, then smoke-queries the index for a partition nobody writes', async () => {
  const aws = fake([
    { stack: 'UPDATE_IN_PROGRESS', declared: [], indexes: [] },
    { stack: 'UPDATE_COMPLETE', declared: ['gsi1'], table: 'UPDATING', indexes: [['gsi1', 'CREATING', true]] },
    { stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [['gsi1', 'ACTIVE']] },
  ]);
  assert.equal(await waitForIndex(OPTIONS, aws.io), 0);
  assert.deepEqual(aws.logs.filter(line => line.endsWith(': waiting')), ['Openfatture-prod-Data UPDATE_IN_PROGRESS, table ACTIVE, gsi1 absent: waiting', 'Openfatture-prod-Data UPDATE_COMPLETE, table UPDATING, gsi1 CREATING (backfilling): waiting']);
  assert.match(aws.logs.at(-1)!, /gsi1 on .* is ACTIVE; the smoke query \(gsi1pk = SMOKE#wait-gsi-active\) returned 0 items/);
  const query = aws.calls.find(args => args[1] === 'query')!;
  assert.deepEqual(query, ['dynamodb', 'query', '--table-name', TABLE, '--index-name', 'gsi1', '--key-condition-expression', '#p = :p',
    '--expression-attribute-names', '{"#p":"gsi1pk"}', '--expression-attribute-values', `{":p":{"S":"${SMOKE_PARTITION}"}}`, '--select', 'COUNT', '--limit', '1']);
  // Read-only: describe, get and one query, nothing else.
  assert.deepEqual([...new Set(aws.calls.map(args => args.slice(0, 2).join(' ')))].sort(), ['cloudformation describe-stack-resource', 'cloudformation describe-stacks', 'cloudformation get-template', 'dynamodb describe-table', 'dynamodb query', 'sts get-caller-identity']);
});

test('fails without waiting when the index is not deployed, is half-created by a rollback, is deleting, or is missing from the table', async () => {
  const cases: Array<[Round, RegExp]> = [
    [{ stack: 'UPDATE_COMPLETE', declared: [], indexes: [] }, /does not declare gsi1; deploy the Data stack that adds it first/],
    [{ stack: 'UPDATE_ROLLBACK_COMPLETE', declared: [], indexes: [['gsi1', 'CREATING', false]] }, /gsi1 CREATING \(allocating\): .* leaves it half-created, and CloudFormation does not remove it: the owner deletes it by hand once it is ACTIVE or backfilling/],
    [{ stack: 'UPDATE_ROLLBACK_COMPLETE', declared: [], indexes: [['gsi1', 'ACTIVE']] }, /does not declare\. A Data deploy that rolls back/],
    [{ stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [['gsi1', 'DELETING']] }, /gsi1 DELETING: wait until the index is gone/],
    [{ stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [] }, /declares gsi1, but the table has no such index; stop and ask the owner/],
  ];
  for (const [round, message] of cases) {
    const aws = fake([round]);
    assert.equal(await waitForIndex(OPTIONS, aws.io), 1, JSON.stringify(round));
    assert.match(aws.logs.at(-1)!, message);
    assert.ok(!aws.calls.some(args => args[1] === 'query'), 'no smoke query on failure');
  }
});

test('a rollback in progress is waited out, then reported', async () => {
  const aws = fake([{ stack: 'UPDATE_ROLLBACK_IN_PROGRESS', declared: ['gsi1'], indexes: [['gsi1', 'CREATING']] }, { stack: 'UPDATE_ROLLBACK_COMPLETE', declared: [], indexes: [['gsi1', 'CREATING']] }]);
  assert.equal(await waitForIndex(OPTIONS, aws.io), 1);
  assert.match(aws.logs[0]!, /UPDATE_ROLLBACK_IN_PROGRESS.*: waiting/);
  assert.match(aws.logs.at(-1)!, /half-created/);
});

test('times out on an index that stays CREATING, refuses other accounts, and fails a smoke query that finds items', async () => {
  const slow = fake([{ stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [['gsi1', 'CREATING']] }]);
  assert.equal(await waitForIndex({ ...OPTIONS, timeoutMs: 60_000, intervalMs: 15_000 }, slow.io), 1);
  assert.match(slow.logs.at(-1)!, /timed out: Openfatture-prod-Data UPDATE_COMPLETE, table ACTIVE, gsi1 CREATING/);
  assert.equal(slow.logs.filter(line => line.endsWith(': waiting')).length, 4);
  const other = fake([{ stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [['gsi1', 'ACTIVE']] }], { account: '000000000000' });
  assert.equal(await waitForIndex(OPTIONS, other.io), 1);
  assert.match(other.logs[0]!, /credentials are for account 000000000000/);
  assert.equal(other.calls.length, 1);
  const found = fake([{ stack: 'UPDATE_COMPLETE', declared: ['gsi1'], indexes: [['gsi1', 'ACTIVE']] }], { count: 1 });
  assert.equal(await waitForIndex(OPTIONS, found.io), 1);
  assert.match(found.logs.at(-1)!, /returned 1 items, not 0/);
});

test('arguments: a Ledger index by name, bounded timeout and interval, and the account, Region and stage of the profile', () => {
  assert.deepEqual(parseWaitArgs(['gsi1'], PROFILE), { ...OPTIONS, timeoutMs: 3_600_000 });
  assert.deepEqual(parseWaitArgs(['gsi1', '--timeout-minutes', '5', '--interval-seconds', '30'], PROFILE), { ...OPTIONS, timeoutMs: 300_000, intervalMs: 30_000 });
  for (const argv of [[], ['gsi9'], ['gsi1', 'gsi1'], ['gsi1', '--timeout-minutes', '0'], ['gsi1', '--interval-seconds', '1'], ['gsi1', '--timeout-minutes', '1.5']]) {
    assert.throws(() => parseWaitArgs(argv, PROFILE), /usage|timeout|interval/, argv.join(' '));
  }
  assert.deepEqual(LEDGER_GSIS.map(name => parseWaitArgs([name], PROFILE).index), [...LEDGER_GSIS]);
  const broken = path.join(mkdtempSync(path.join(os.tmpdir(), 'openfatture-wait-')), 'profile.json');
  writeFileSync(broken, JSON.stringify({ account: ACCOUNT, region: 'eu-south-1', context: { stage: 'staging' } }));
  assert.throws(() => parseWaitArgs(['gsi1'], broken), /no valid account, region and stage/);
});

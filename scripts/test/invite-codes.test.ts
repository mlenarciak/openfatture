import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inviteCodeHash } from '../../apps/api/src/identity/invite-codes.js';
import { inviteCodes, USAGE } from '../invite-codes.js';

const NOW = new Date('2026-12-07T10:00:00Z');
const TABLE = 'Openfatture-prod-Data-LedgerB7379752-SYNTHETIC';
const HASH = inviteCodeHash('K7QF3MZD9WXA');

/** The AWS CLI in memory: records every call, answers the Data stack lookup and the given item. */
function fake(options: { item?: Record<string, unknown>; fail?: string } = {}) {
  const calls: string[][] = [];
  const logs: string[] = [];
  const codes = ['K7QF-3MZD-9WXA', 'M2NP-4RST-6VWX'];
  const io = {
    run(args: string[]) {
      calls.push(args);
      if (args[0] === 'cloudformation') return JSON.stringify({ StackResourceDetail: { PhysicalResourceId: TABLE } });
      if (options.fail) throw Object.assign(new Error('Command failed'), { stderr: `An error occurred (${options.fail}) when calling the UpdateItem operation: synthetic` });
      if (args[1] === 'get-item') return JSON.stringify(options.item ? { Item: options.item } : {});
      return '';
    },
    log: (line: string) => logs.push(line), now: () => NOW, generate: () => codes.shift()!,
  };
  return { io, calls, logs };
}

test('create prints each code once and writes only its hash, with uses, expiry, TTL and label, never overwriting', () => {
  const { io, calls, logs } = fake();
  assert.equal(inviteCodes(['create', '--uses', '2', '--expires-in-days', '14', '--count', '2', '--label', 'pilot-wave-1'], io), 0);
  assert.deepEqual(calls[0], ['cloudformation', 'describe-stack-resource', '--stack-name', 'Openfatture-prod-Data', '--logical-resource-id', 'LedgerB7379752']);
  const puts = calls.filter(args => args[1] === 'put-item');
  assert.equal(puts.length, 2);
  const [, , , table, , item, , condition] = puts[0]!;
  assert.deepEqual([table, condition], [TABLE, 'attribute_not_exists(pk)']);
  const expiry = Date.parse('2026-12-21T10:00:00Z') / 1000;
  assert.deepEqual(JSON.parse(item!), {
    pk: { S: `INVCODE#${HASH}` }, sk: { S: 'CODE' }, object: { S: 'invite_code' }, uses_left: { N: '2' },
    expires_at: { N: String(expiry) }, ttl: { N: String(expiry + 30 * 86_400) }, created_at: { S: '2026-12-07T10:00:00.000Z' }, label: { S: 'pilot-wave-1' },
  });
  assert.ok(!JSON.stringify(calls).includes('K7QF'), 'the code itself never reaches AWS');
  assert.deepEqual(logs, ['K7QF-3MZD-9WXA', 'M2NP-4RST-6VWX', '2 code(s), 2 use(s) each, valid until 2026-12-21T10:00:00.000Z, label pilot-wave-1.']);
});

test('create --dry-run writes nothing and needs no AWS call; bad options are refused', () => {
  const { io, calls, logs } = fake();
  assert.equal(inviteCodes(['create', '--dry-run'], io), 0);
  assert.deepEqual(calls, []);
  assert.match(logs[0]!, new RegExp(`^dry run, item: .*INVCODE#${HASH}`));
  assert.match(logs.at(-1)!, /1 code\(s\), 1 use\(s\) each, valid until 2027-01-06T10:00:00.000Z \(dry run: nothing written\)\.$/);
  for (const args of [['create', '--uses', '0'], ['create', '--uses', '101'], ['create', '--expires-in-days', '400'], ['create', '--count', '1.5'], ['create', '--label', 'Mario Rossi', '--dry-run'], ['create', 'K7QF-3MZD-9WXA'], ['status'], ['status', 'nope'], ['delete', 'K7QF-3MZD-9WXA']]) {
    assert.throws(() => inviteCodes(args, fake().io), /--|code|label|unknown command/, args.join(' '));
  }
  assert.throws(() => inviteCodes(['create', '--secret'], fake().io));
});

test('status reads by hash with a consistent read; revoke sets the uses to 0 and only for a known code', () => {
  const later = fake({ item: { uses_left: { N: '1' }, expires_at: { N: String(Date.parse('2026-12-21T10:00:00Z') / 1000) }, last_used_at: { S: '2026-12-08T09:00:00.000Z' }, label: { S: 'pilot-wave-1' } } });
  assert.equal(inviteCodes(['status', 'k7qf 3mzd 9wxa'], later.io), 0);
  assert.deepEqual(later.calls[1], ['dynamodb', 'get-item', '--table-name', TABLE, '--key', JSON.stringify({ pk: { S: `INVCODE#${HASH}` }, sk: { S: 'CODE' } }), '--consistent-read']);
  assert.deepEqual(later.logs, ['valid: 1 use(s) left, valid until 2026-12-21T10:00:00.000Z, last used 2026-12-08T09:00:00.000Z, label pilot-wave-1.']);
  const usedUp = fake({ item: { uses_left: { N: '0' }, expires_at: { N: String(Date.parse('2026-12-21T10:00:00Z') / 1000) } } });
  inviteCodes(['status', 'K7QF-3MZD-9WXA'], usedUp.io);
  assert.match(usedUp.logs[0]!, /^used up: 0 use/);
  const unknown = fake();
  assert.equal(inviteCodes(['status', 'K7QF-3MZD-9WXA', '--table', 'dev-ledger'], unknown.io), 1);
  assert.deepEqual(unknown.calls.map(args => args[0]), ['dynamodb'], '--table skips the stack lookup');
  const revoke = fake();
  assert.equal(inviteCodes(['revoke', 'K7QF-3MZD-9WXA'], revoke.io), 0);
  assert.deepEqual(revoke.calls[1]!.slice(0, 4), ['dynamodb', 'update-item', '--table-name', TABLE]);
  assert.ok(revoke.calls[1]!.includes('SET uses_left = :zero') && revoke.calls[1]!.includes('attribute_exists(pk)'));
  const missing = fake({ fail: 'ConditionalCheckFailedException' });
  assert.equal(inviteCodes(['revoke', 'K7QF-3MZD-9WXA'], missing.io), 1);
  assert.deepEqual(missing.logs, ['Unknown code: nothing to revoke.']);
  assert.throws(() => inviteCodes(['revoke', 'K7QF-3MZD-9WXA'], fake({ fail: 'AccessDeniedException' }).io), /Command failed/);
});

test('help', () => {
  const { io, logs } = fake();
  assert.equal(inviteCodes(['--help'], io), 0);
  assert.equal(inviteCodes([], io), 1);
  assert.deepEqual(logs, [USAGE, USAGE]);
});

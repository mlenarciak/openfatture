import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inviteCodeHash } from '../../apps/api/src/identity/invite-codes.js';
import { inviteCodes, USAGE } from '../invite-codes.js';

const NOW = new Date('2026-12-07T10:00:00Z');
const TABLE = 'Openfatture-prod-Data-LedgerB7379752-SYNTHETIC';
const HASH = inviteCodeHash('K7QF3MZD9WXA');

/**
 * The AWS CLI in memory: records every call and region, answers the Data stack lookup and the given item. `answers`
 * are typed at the terminal in order; none left means no terminal (an agent, a pipe).
 */
function fake(options: { item?: Record<string, unknown>; fail?: string; answers?: string[] } = {}) {
  const calls: string[][] = [];
  const regions: Array<string | undefined> = [];
  const logs: string[] = [];
  const questions: string[] = [];
  const codes = ['K7QF-3MZD-9WXA', 'M2NP-4RST-6VWX'];
  const answers = [...(options.answers ?? [])];
  const io = {
    aws(region: string | undefined) {
      regions.push(region);
      return (args: string[]) => {
        calls.push(args);
        if (args[0] === 'cloudformation') return JSON.stringify({ StackResourceDetail: { PhysicalResourceId: TABLE } });
        if (options.fail) throw Object.assign(new Error('Command failed'), { stderr: `An error occurred (${options.fail}) when calling the UpdateItem operation: synthetic` });
        if (args[1] === 'get-item') return JSON.stringify(options.item ? { Item: options.item } : {});
        return '';
      };
    },
    ask: (question: string) => { questions.push(question); return answers.shift(); },
    log: (line: string) => logs.push(line), now: () => NOW, generate: () => codes.shift()!,
  };
  return { io, calls, regions, logs, questions };
}

test('create asks for a typed confirmation, prints each code once and writes only its hash, never overwriting', () => {
  const { io, calls, logs, questions } = fake({ answers: ['create 2'] });
  assert.equal(inviteCodes(['create', '--uses', '2', '--expires-in-days', '14', '--count', '2', '--label', 'pilot-wave-1'], io), 0);
  assert.deepEqual(questions, [`2 code(s), 2 use(s) each, valid 14 day(s), into ${TABLE}. Type "create 2" to continue: `]);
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

test('without a terminal or the exact confirmation, nothing is written', () => {
  for (const [answers, message] of [[[], /needs an operator at an interactive terminal/], [['yes'], /not confirmed: nothing written/]] as const) {
    const { io, calls } = fake({ answers: [...answers] });
    assert.throws(() => inviteCodes(['create'], io), message);
    assert.ok(!calls.some(args => args[0] === 'dynamodb'));
  }
  const revoke = fake({ answers: ['K7QF-3MZD-9WXA', 'no'] });
  assert.throws(() => inviteCodes(['revoke'], revoke.io), /not confirmed/);
  assert.ok(!revoke.calls.some(args => args[0] === 'dynamodb'));
  assert.throws(() => inviteCodes(['status'], fake().io), /status needs an operator at an interactive terminal to type the code/);
});

test('create --dry-run writes nothing and needs no AWS call; bad options are refused with their reason', () => {
  const { io, calls, logs, regions } = fake();
  assert.equal(inviteCodes(['create', '--dry-run'], io), 0);
  assert.deepEqual([calls, regions], [[], []]);
  assert.match(logs[0]!, new RegExp(`^dry run, item: .*INVCODE#${HASH}`));
  assert.match(logs.at(-1)!, /1 code\(s\), 1 use\(s\) each, valid until 2027-01-06T10:00:00.000Z \(dry run: nothing written\)\.$/);
  for (const [args, message] of [
    [['create', '--uses', '0'], /--uses must be an integer from 1 to 100/],
    [['create', '--uses', '101'], /--uses must be an integer from 1 to 100/],
    [['create', '--expires-in-days', '400'], /--expires-in-days must be an integer from 1 to 365/],
    [['create', '--count', '1.5'], /--count must be an integer from 1 to 50/],
    [['create', '--label', 'Mario Rossi', '--dry-run'], /label must be 1-40 lowercase/],
    [['create', 'K7QF-3MZD-9WXA'], /create takes no code on the command line/],
    [['status', 'K7QF-3MZD-9WXA'], /status takes no code on the command line \(shell history, npm's log\)/],
    [['revoke', '--uses', '2'], /revoke takes only --table and --region/],
    [['delete'], /unknown command delete/],
    [['create', '--secret'], /Unknown option '--secret'/],
  ] as const) {
    assert.throws(() => inviteCodes([...args], fake({ answers: ['create 1'] }).io), message, args.join(' '));
  }
  assert.throws(() => inviteCodes(['status'], fake({ answers: ['nope'] }).io), /not an invite code/);
});

test('status reads by hash with a consistent read; revoke sets the uses to 0, records it, and only for a known code', () => {
  const expiry = { N: String(Date.parse('2026-12-21T10:00:00Z') / 1000) };
  const later = fake({ answers: ['k7qf 3mzd 9wxa'], item: { uses_left: { N: '1' }, expires_at: expiry, last_used_at: { S: '2026-12-08T09:00:00.000Z' }, label: { S: 'pilot-wave-1' } } });
  assert.equal(inviteCodes(['status'], later.io), 0);
  assert.deepEqual(later.questions, ['Invite code (XXXX-XXXX-XXXX): ']);
  assert.deepEqual(later.calls[1], ['dynamodb', 'get-item', '--table-name', TABLE, '--key', JSON.stringify({ pk: { S: `INVCODE#${HASH}` }, sk: { S: 'CODE' } }), '--consistent-read']);
  assert.deepEqual(later.logs, ['valid: 1 use(s) left, valid until 2026-12-21T10:00:00.000Z, last used 2026-12-08T09:00:00.000Z, label pilot-wave-1.']);
  for (const [item, state] of [[{ uses_left: { N: '0' }, expires_at: expiry }, /^used up: 0 use/], [{ uses_left: { N: '1' }, expires_at: { N: String(NOW.getTime() / 1000) } }, /^expired: 1 use/], [{ uses_left: { N: '0' }, expires_at: expiry, revoked_at: { S: '2026-12-07T09:00:00.000Z' } }, /^revoked 2026-12-07T09:00:00.000Z: 0 use/]] as const) {
    const report = fake({ answers: ['K7QF-3MZD-9WXA'], item });
    inviteCodes(['status'], report.io);
    assert.match(report.logs[0]!, state);
  }
  const unknown = fake({ answers: ['K7QF-3MZD-9WXA'] });
  assert.equal(inviteCodes(['status', '--table', 'dev-ledger', '--region=eu-west-1'], unknown.io), 1);
  assert.deepEqual([unknown.calls.map(args => args[0]), unknown.regions], [['dynamodb'], ['eu-west-1']], '--table skips the stack lookup; --region=… is honoured');
  const revoke = fake({ answers: ['K7QF-3MZD-9WXA', 'revoke'] });
  assert.equal(inviteCodes(['revoke'], revoke.io), 0);
  assert.deepEqual(revoke.regions, [undefined]);
  assert.deepEqual(revoke.calls[1]!.slice(0, 4), ['dynamodb', 'update-item', '--table-name', TABLE]);
  assert.ok(revoke.calls[1]!.includes('SET uses_left = :zero, revoked_at = :now') && revoke.calls[1]!.includes('attribute_exists(pk)'));
  assert.deepEqual(JSON.parse(revoke.calls[1]!.at(-1)!), { ':zero': { N: '0' }, ':now': { S: '2026-12-07T10:00:00.000Z' } });
  const missing = fake({ answers: ['K7QF-3MZD-9WXA', 'revoke'], fail: 'ConditionalCheckFailedException' });
  assert.equal(inviteCodes(['revoke'], missing.io), 1);
  assert.deepEqual(missing.logs, ['Unknown code: nothing to revoke.']);
  assert.throws(() => inviteCodes(['revoke'], fake({ answers: ['K7QF-3MZD-9WXA', 'revoke'], fail: 'AccessDeniedException' }).io), /Command failed/);
});

test('help', () => {
  const { io, logs } = fake();
  assert.equal(inviteCodes(['--help'], io), 0);
  assert.equal(inviteCodes([], io), 1);
  assert.deepEqual(logs, [USAGE, USAGE]);
});

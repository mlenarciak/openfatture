import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectInbox, summarize } from '../alarm-inbox.js';
import type { CliRunner } from '../deploy/aws.js';

const account = '111111111111';
const stack = 'Openfatture-prod-App';
const topic = 'arn:aws:sns:eu-south-1:' + account + ':openfatture-prod-alarms';
const queue = (id: string) => {
  const name = stack + '-' + id + 'ABCD1234-example';
  return { url: 'https://sqs.eu-south-1.amazonaws.com/' + account + '/' + name, arn: 'arn:aws:sqs:eu-south-1:' + account + ':' + name };
};
const inbox = queue('AlarmInbox');
const failed = queue('AlarmDeliveryFailures');
const alarm = { AlarmName: 'example-alarm', AlarmArn: 'arn:aws:cloudwatch:eu-south-1:' + account + ':alarm:example-alarm',
  NewStateValue: 'ALARM', NewStateReason: 'sensitive' };
const envelope = { Type: 'Notification', TopicArn: topic, Timestamp: '2026-12-19T00:01:00.123Z', MessageId: '37c1b574-027e-4cf5-92f0-5410413d808a',
  Message: JSON.stringify(alarm), Signature: 'sensitive', UnsubscribeURL: 'https://example.invalid/sensitive' };
const expected = { kind: 'alarm', time: envelope.Timestamp, id: envelope.MessageId, state: 'ALARM', alarm: 'OpsErrors' };
const config = {
  TopicArn: topic, Endpoint: inbox.arn, Protocol: 'sqs', PendingConfirmation: 'false', RawMessageDelivery: 'false',
  RedrivePolicy: JSON.stringify({ deadLetterTargetArn: failed.arn }),
};
function fake(changes: {
  attributes?: Partial<Record<string, string>>; sub?: Partial<Record<string, string>>; url?: string; offline?: boolean;
  messages?: { Body?: string; MessageId?: string }[];
} = {}) {
  const calls: string[][] = [];
  const run: CliRunner = args => {
    calls.push(args);
    const get = (name: string) => args[args.indexOf(name) + 1];
    switch (args.slice(0, 2).join(' ')) {
      case 'sts get-caller-identity': return JSON.stringify({ Account: account });
      case 'cloudformation describe-stacks': return JSON.stringify({ Stacks: [{
        StackName: stack, EnableTerminationProtection: true, StackStatus: 'UPDATE_COMPLETE',
        Outputs: Object.entries({ AlarmTopicArn: topic, AlarmInboxQueueUrl: changes.url ?? inbox.url, AlarmDeliveryFailuresQueueUrl: failed.url })
          .map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue })),
      }] });
      case 'sqs get-queue-attributes': return JSON.stringify({ Attributes: {
        QueueArn: get('--queue-url') === inbox.url ? inbox.arn : failed.arn, SqsManagedSseEnabled: 'true', MessageRetentionPeriod: '1209600',
        ApproximateNumberOfMessages: '1', ApproximateNumberOfMessagesDelayed: '0', ApproximateNumberOfMessagesNotVisible: '0', ...changes.attributes,
      } });
      case 'sns list-subscriptions-by-topic': return JSON.stringify({ Subscriptions: [
        { TopicArn: topic, SubscriptionArn: 'PendingConfirmation', Endpoint: 'private@example.invalid', Protocol: 'email' },
        { TopicArn: topic, SubscriptionArn: changes.offline ? 'Deleted' : topic + ':id', Endpoint: inbox.arn, Protocol: 'sqs' },
      ] });
      case 'sns get-subscription-attributes': return JSON.stringify({ Attributes: { ...config, ...changes.sub } });
      case 'cloudformation list-stack-resources': return JSON.stringify({ StackResourceSummaries: [
        { ResourceType: 'AWS::CloudWatch::Alarm', PhysicalResourceId: alarm.AlarmName, LogicalResourceId: 'OpsErrors' },
      ] });
      case 'sqs receive-message': return JSON.stringify({ Messages: changes.messages ?? [{ ReceiptHandle: 'sensitive', Body: JSON.stringify(envelope) }] });
      default: throw new Error('unexpected AWS call');
    }
  };
  return { run, calls };
}

test('status checks both operator queues and reports the email state separately, without reading messages', () => {
  const { run, calls } = fake();
  const result = inspectInbox([], run, account);
  const counts = { visible: 1, inFlight: 0, delayed: 0 };
  assert.deepEqual(result, { ready: true, inbox: counts, failures: counts, email: { pending: 1, confirmed: 0 } });
  assert.equal(calls.filter(args => args[1] === 'get-queue-attributes').length, 2);
  assert.equal(calls.some(args => args[1] === 'receive-message'), false);
  for (const changes of [{ offline: true }, ...[
    { PendingConfirmation: 'true' }, { RawMessageDelivery: 'true' }, { Endpoint: failed.arn }, { RedrivePolicy: '{}' },
    { FilterPolicy: '{"private":["events"]}' }, { Protocol: 'https' }, { TopicArn: topic + '-other' },
  ].map(sub => ({ sub }))]) {
    const status = inspectInbox(['status'], fake(changes).run, account);
    assert.ok('ready' in status && !status.ready);
  }
});

test('peek and failures make one bounded sample with zero visibility timeout and never return handles', () => {
  for (const [command, url] of [['peek', inbox.url], ['failures', failed.url]]) {
    const { run, calls } = fake({ offline: true });
    const result = inspectInbox([command], run, account);
    assert.ok('sample' in result);
    assert.deepEqual(result.sample, [expected]);
    assert.equal(result.duplicatesSkipped, 0);
    assert.deepEqual(calls.filter(args => args[1] === 'receive-message'), [['sqs', 'receive-message', '--queue-url', url,
      '--visibility-timeout', '0', '--wait-time-seconds', '2', '--max-number-of-messages', '10']]);
    assert.doesNotMatch(JSON.stringify(result), /sensitive|example\.invalid|arn:aws|ReceiptHandle/);
  }
});

test('one SNS notification can fill all ten slots of a zero-visibility sample', () => {
  const messages = Array.from({ length: 10 }, (_, n) => ({ MessageId: 'private-sqs-id-' + n, Body: JSON.stringify(envelope) }));
  for (const command of ['peek', 'failures']) {
    const { run, calls } = fake({ messages });
    const result = inspectInbox([command], run, account);
    assert.ok('sample' in result);
    assert.deepEqual(result.sample, [expected]);
    assert.equal(result.duplicatesSkipped, 9);
    assert.equal(result.visible, 1);
    assert.equal(calls.filter(args => args[1] === 'receive-message').length, 1);
    assert.doesNotMatch(JSON.stringify(result), /private|sensitive|example\.invalid|arn:aws/);
  }
});

test('distinct SNS IDs survive in arrival order, even when the alarm and state match', () => {
  const next = { ...envelope, MessageId: '7b9747b1-b0db-5809-8889-4bf703a54e8f' };
  const messages = [next, envelope, next, envelope].map(event => ({ Body: JSON.stringify(event) }));
  const result = inspectInbox(['peek'], fake({ messages }).run, account);
  assert.ok('sample' in result);
  assert.deepEqual(result.sample, [{ ...expected, id: next.MessageId }, expected]);
  assert.equal(result.duplicatesSkipped, 2);
});

test('malformed or foreign events cannot suppress a valid alert or leak a transport ID', () => {
  const bad = { MessageId: 'private-sqs-id', Body: JSON.stringify({ ...envelope, TopicArn: topic + '-other' }) };
  const messages = [bad, bad, { Body: JSON.stringify(envelope) }, { Body: 'sensitive' }, {}];
  const result = inspectInbox(['failures'], fake({ messages }).run, account);
  assert.ok('sample' in result);
  const unknown = { kind: 'unrecognised' };
  assert.deepEqual(result.sample, [unknown, expected, unknown, unknown]);
  assert.equal(result.duplicatesSkipped, 1);
  assert.doesNotMatch(JSON.stringify(result), /private|sensitive|example\.invalid|arn:aws/);
});

test('arbitrary subjects, other topics, malformed messages and unknown alarm names cannot reach the output', () => {
  const known = new Map([[alarm.AlarmName, 'OpsErrors']]);
  for (const raw of [null, '{}', 'invalid', JSON.stringify({ ...envelope, TopicArn: topic + '-other' })]) {
    assert.deepEqual(summarize(raw, topic, known), { kind: 'unrecognised' });
  }
  for (const item of [{ AlarmName: 'sensitive' }, { AlarmArn: 'sensitive' }, { NewStateValue: 'sensitive' }]) {
    const summary = summarize(JSON.stringify({ ...envelope, Message: JSON.stringify({ ...alarm, ...item }), Subject: 'sensitive' }), topic, known);
    assert.deepEqual(summary, { kind: 'other', id: envelope.MessageId, time: envelope.Timestamp });
  }
  const expiry = { ...envelope, Subject: '[OpenFatture prod] Scadenza/Expiry: sensitive', Message: 'sensitive' };
  assert.deepEqual(summarize(JSON.stringify(expiry), topic, known), { kind: 'expiry', id: envelope.MessageId, time: envelope.Timestamp });
});

test('no target overrides or changes, no samples from a wrong account, unexpected path or weakened queue', () => {
  for (const args of [['--queue-url', inbox.url], ['delete'], ['purge'], ['peek', failed.url]]) {
    const { calls, run } = fake();
    assert.throws(() => inspectInbox(args, run, account), /Usage/);
    assert.equal(calls.length, 0);
  }
  assert.throws(() => inspectInbox(['peek'], fake().run, '222222222222'), /account/);
  for (const changes of [{ url: inbox.url + '/other' }, { url: failed.url }, { url: 'https://example.invalid' },
    { attributes: { SqsManagedSseEnabled: 'false' } }, { attributes: { QueueArn: failed.arn } },
    { attributes: { MessageRetentionPeriod: '5' } }]) {
    const { calls, run } = fake(changes);
    assert.throws(() => inspectInbox(['peek'], run, account), /queue/);
    assert.equal(calls.some(args => args[1] === 'receive-message'), false);
  }
});

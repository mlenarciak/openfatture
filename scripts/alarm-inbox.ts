/** Inspect the production alarms subscription and sample notifications without deleting or hiding them. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { awsCli, awsReader, type CliRunner } from './deploy/aws.js';

const STACK = 'Openfatture-prod-App';
const REGION = 'eu-south-1';
const usage = 'Usage: node --import tsx scripts/alarm-inbox.ts [status | peek | failures]';
const envelope = z.object({
  Type: z.literal('Notification'), TopicArn: z.string(), Timestamp: z.iso.datetime(), MessageId: z.uuid(),
  Subject: z.string().optional(), Message: z.string(),
});
const alarm = z.object({
  AlarmName: z.string(), AlarmArn: z.string(), NewStateValue: z.enum(['ALARM', 'OK', 'INSUFFICIENT_DATA']),
});

class InboxError extends Error {}
function check(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new InboxError(detail);
}
function decode(body: unknown): unknown {
  if (typeof body !== 'string') return;
  try { return JSON.parse(body); } catch { return; }
}

/** Forward no free text, receipt handles, signature metadata, account identifiers or links to the terminal. */
export function summarize(body: unknown, topic: string, known: Map<string, string>) {
  const result = envelope.safeParse(decode(body));
  if (!result.success || result.data.TopicArn !== topic) return { kind: 'unrecognised' };
  const msg = result.data;
  const meta = { id: msg.MessageId, time: msg.Timestamp };
  const event = alarm.safeParse(decode(msg.Message));
  if (event.success) {
    const { AlarmName: name, AlarmArn: arn, NewStateValue: state } = event.data;
    const source = topic.split(':').slice(0, 5);
    source[2] = 'cloudwatch';
    if (known.has(name) && arn === source.join(':') + ':alarm:' + name) {
      return { ...meta, kind: 'alarm', alarm: known.get(name), state };
    }
  }
  if (msg.Subject?.startsWith('[OpenFatture prod] Scadenza/Expiry: ')) return { ...meta, kind: 'expiry' };
  return { ...meta, kind: 'other' };
}

const numbers = ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible', 'ApproximateNumberOfMessagesDelayed'];
export function inspectInbox(args: string[], run: CliRunner, account: string) {
  const [command = 'status'] = args;
  check(args.length < 2 && ['status', 'peek', 'failures'].includes(command), usage);
  check(/^\d{12}$/.test(account) && awsReader(run).caller().account === account, 'Unexpected AWS account');
  const read = (...params: string[]) => JSON.parse(run(params) || '{}');
  const stack = read('cloudformation', 'describe-stacks', '--stack-name', STACK).Stacks?.[0];
  check(stack?.StackName === STACK && stack.EnableTerminationProtection && ['CREATE_COMPLETE', 'UPDATE_COMPLETE'].includes(stack.StackStatus),
    'Expected the stable, protected production App stack');
  const out: Record<string, string> = Object.fromEntries(stack.Outputs.map((o: { OutputKey: string; OutputValue: string }) => [o.OutputKey, o.OutputValue]));
  const topic = out.AlarmTopicArn;
  check(topic === 'arn:aws:sns:' + REGION + ':' + account + ':openfatture-prod-alarms', 'Unexpected alarms topic');
  const queue = (id: 'AlarmInbox' | 'AlarmDeliveryFailures') => {
    const url = out[id + 'QueueUrl'];
    const prefix = 'https://sqs.' + REGION + '.amazonaws.com/' + account + '/';
    check(url?.startsWith(prefix + STACK + '-' + id) && /^[A-Za-z0-9_-]+$/.test(url.slice(prefix.length)), 'Missing or unexpected alarm queue URL');
    const arn = 'arn:aws:sqs:' + REGION + ':' + account + ':' + url.slice(prefix.length);
    const attrs = read('sqs', 'get-queue-attributes', '--queue-url', url, '--attribute-names',
      'QueueArn', 'SqsManagedSseEnabled', 'MessageRetentionPeriod', ...numbers).Attributes;
    check(attrs?.QueueArn === arn && attrs.SqsManagedSseEnabled === 'true' && attrs.MessageRetentionPeriod === '1209600',
      'Unexpected alarm queue identity, encryption or retention');
    const counts = numbers.map(key => Number(attrs[key]));
    check(counts.every(n => Number.isSafeInteger(n) && n >= 0), 'Missing queue counts');
    return { arn, url, counts: { visible: counts[0], inFlight: counts[1], delayed: counts[2] } };
  };
  if (command === 'status') {
    const inbox = queue('AlarmInbox');
    const failures = queue('AlarmDeliveryFailures');
    type Subscription = { Protocol: string; Endpoint: string; TopicArn: string; SubscriptionArn: string };
    const list: Subscription[] = read('sns', 'list-subscriptions-by-topic', '--topic-arn', topic).Subscriptions;
    const confirmed = (item: Subscription) => item.TopicArn === topic && item.SubscriptionArn?.startsWith(topic + ':');
    const queues = list.filter(s => s.Protocol === 'sqs' && s.Endpoint === inbox.arn && confirmed(s));
    const email = list.filter(s => s.Protocol === 'email' && s.TopicArn === topic);
    const sub = queues.length === 1 ? read('sns', 'get-subscription-attributes', '--subscription-arn', queues[0].SubscriptionArn).Attributes : undefined;
    const redrive = z.object({ deadLetterTargetArn: z.literal(failures.arn) }).safeParse(decode(sub?.RedrivePolicy));
    const ready = sub?.TopicArn === topic && sub?.Endpoint === inbox.arn && sub?.Protocol === 'sqs' &&
      sub?.PendingConfirmation === 'false' && sub?.RawMessageDelivery === 'false' && !sub?.FilterPolicy && redrive.success;
    return {
      ready, inbox: inbox.counts, failures: failures.counts,
      email: { confirmed: email.filter(confirmed).length, pending: email.filter(s => s.SubscriptionArn === 'PendingConfirmation').length },
    };
  }
  // Inspect the failure queue even if the primary subscription has disappeared. Never accept a queue from argv.
  const source = queue(command === 'peek' ? 'AlarmInbox' : 'AlarmDeliveryFailures');
  const known = new Map<string, string>();
  for (const name of [STACK, 'Openfatture-prod-Identity']) {
    const resources = read('cloudformation', 'list-stack-resources', '--stack-name', name).StackResourceSummaries;
    for (const r of resources) {
      if (r.ResourceType === 'AWS::CloudWatch::Alarm' && /^[A-Za-z][A-Za-z0-9]+$/.test(r.LogicalResourceId)) {
        known.set(r.PhysicalResourceId, r.LogicalResourceId);
      }
    }
  }
  const messages: { Body?: string; MessageId?: string }[] = read('sqs', 'receive-message', '--queue-url', source.url,
    '--visibility-timeout', '0', '--wait-time-seconds', '2', '--max-number-of-messages', '10').Messages ?? [];
  // Zero visibility can return the same notification several times in one response.
  // Only trust an SNS ID from the expected topic. Keep transport IDs private.
  const seen = new Set<string>();
  const sample: ReturnType<typeof summarize>[] = [];
  for (const item of messages) {
    const summary = summarize(item.Body, topic, known);
    const key = 'id' in summary ? 'sns:' + summary.id : item.MessageId && 'sqs:' + item.MessageId;
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    sample.push(summary);
  }
  return { queue: command === 'peek' ? 'inbox' : 'failures', ...source.counts, sample, duplicatesSkipped: messages.length - sample.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const profile = JSON.parse(readFileSync(new URL('../infra/deploy/prod.context.json', import.meta.url), 'utf8'));
    check(profile.context.stage === 'prod' && profile.region === REGION, 'Use the production profile');
    check(!Object.keys(process.env).some(k => k.startsWith('AWS_ENDPOINT_URL') || k === 'AWS_CA_BUNDLE'), 'Use standard AWS endpoints');
    process.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS = 'true';
    const result = inspectInbox(process.argv.slice(2), awsCli(REGION, 'aws'), profile.account);
    console.log(JSON.stringify(result, null, 2));
    if ('ready' in result && !result.ready) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof InboxError ? error.message : 'Alarm check failed. Check AWS access and the deployed stack.');
    process.exitCode = 1;
  }
}

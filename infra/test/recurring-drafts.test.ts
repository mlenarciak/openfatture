import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvalClass, runPreflight } from '../../scripts/deploy/preflight.js';
import { GATED_CONTEXT_METADATA, OWNER_GATED_CONTEXT_KEYS } from '../src/protected.js';
import { METRIC_NAMESPACE, RESERVED_CONCURRENCY, RESERVED_CONCURRENCY_CEILING } from '../src/operations.js';
import { recurringDraftsFeature } from '../src/features.js';
import { reservedConcurrency, reservedConcurrencyViolations } from './support/reserved-concurrency.js';
import { synthProfile } from './support/synth-profile.js';

const APP = 'Openfatture-prod-App';
const before = synthProfile().templates;
const { templates, profile } = synthProfile(undefined, { context: { recurringDrafts: true } });
const app = templates[APP];
type Resource = { Type: string; Properties: any; DeletionPolicy?: string };
const entries = Object.entries(app.Resources as Record<string, Resource>);
function byId(key: string) {
  const found = entries.filter(([id]) => id.replace(/[A-F0-9]{8}$/, '') === key);
  assert.equal(found.length, 1, key);
  return found[0]!;
}
function policiesOf(role: string) {
  return entries.filter(([, r]) => r.Type === 'AWS::IAM::Policy' && r.Properties.Roles.some((v: any) => v.Ref === role))
    .flatMap(([, r]) => r.Properties.PolicyDocument.Statement as any[]);
}
const [workerId, { Properties: worker }] = byId('RecurringDrafts');
const [, { Properties: tick }] = byId('RecurringDraftsTick');

test('only an explicit and owner-reviewed change to the App profile creates the worker', () => {
  assert.equal(recurringDraftsFeature(undefined), undefined);
  for (const raw of [false, 'false']) assert.equal(recurringDraftsFeature(raw), false);
  for (const raw of [true, 'true']) assert.equal(recurringDraftsFeature(raw), true);
  for (const raw of ['1', null, 0, 'True']) assert.throws(() => recurringDraftsFeature(raw), /recurringDrafts/);
  assert.throws(() => synthProfile(undefined, { context: { recurringDrafts: 'on' } }), /recurringDrafts/);
  assert.doesNotMatch(JSON.stringify(before[APP]), /RECURRING_DRAFTS_ENABLED|RecurringDraftsTick/);
  assert.ok(OWNER_GATED_CONTEXT_KEYS.includes('recurringDrafts'));
  assert.deepEqual(app.Metadata[GATED_CONTEXT_METADATA], { ...before[APP].Metadata[GATED_CONTEXT_METADATA], recurringDrafts: true });
  const result = runPreflight({ domainName: profile.context.domainName, gatedContext: { recurringDrafts: 'true' },
    stacks: Object.keys(before).map(name => ({ name, before: before[name], after: templates[name] })) });
  assert.deepEqual(result.changedStacks, [APP]);
  assert.equal(approvalClass(result), 'owner');
  assert.deepEqual(result.findings.map(f => f.rule).sort(), ['gated-context', 'protected-data-grant']);
  assert.deepEqual(reservedConcurrencyViolations(templates as any, RESERVED_CONCURRENCY_CEILING), []);
  assert.equal(reservedConcurrency(templates as any).total - reservedConcurrency(before as any).total, 1);
});

test('one bounded worker receives only the scheduled timestamp without retrying an old event', () => {
  assert.equal(worker.Runtime, 'nodejs24.x');
  assert.equal(worker.ReservedConcurrentExecutions, RESERVED_CONCURRENCY.recurringDrafts);
  assert.equal(worker.Timeout, 90);
  assert.deepEqual(worker.Environment.Variables, { TABLE_NAME: byId('Api')[1].Properties.Environment.Variables.TABLE_NAME,
    NODE_ENV: 'production', RECURRING_DRAFTS_ENABLED: 'true' });
  assert.equal(byId('Api')[1].Properties.Environment.Variables.RECURRING_DRAFTS_ENABLED, 'true');
  assert.equal(tick.ScheduleExpression, 'rate(15 minutes)');
  assert.equal(tick.FlexibleTimeWindow.Mode, 'OFF');
  assert.equal(tick.State, 'ENABLED');
  assert.deepEqual(tick.Target.Arn, { 'Fn::GetAtt': [workerId, 'Arn'] });
  assert.deepEqual(JSON.parse(tick.Target.Input), { scheduled: '<aws.scheduler.scheduled-time>' });
  assert.deepEqual(tick.Target.RetryPolicy, { MaximumEventAgeInSeconds: 300, MaximumRetryAttempts: 0 });
  const invoke = byId('RecurringDraftsEventInvokeConfig')[1].Properties;
  assert.deepEqual(invoke.FunctionName, { Ref: workerId });
  assert.equal(invoke.MaximumRetryAttempts, 0);
  assert.equal(invoke.MaximumEventAgeInSeconds, 300);
  const role = tick.Target.RoleArn['Fn::GetAtt'][0];
  assert.deepEqual(app.Resources[role].Properties.AssumeRolePolicyDocument.Statement.map((s: any) => s.Principal), [{ Service: 'scheduler.amazonaws.com' }]);
  const invokes = policiesOf(role);
  assert.ok(invokes.length);
  for (const grant of invokes) {
    assert.equal(grant.Action, 'lambda:InvokeFunction');
    for (const resource of [grant.Resource].flat()) assert.ok(JSON.stringify(resource).includes(workerId));
  }
});

test('ledger access is limited to company roots, mode partitions and the four recurrence shards', () => {
  const role = worker.Role['Fn::GetAtt'][0];
  const grants = policiesOf(role);
  const keys = 'dynamodb:LeadingKeys';
  const root = 'CMP#cmp_' + '?'.repeat(26);
  const table = { 'Fn::ImportValue': 'Openfatture-prod-Data:ExportsOutputFnGetAttLedgerB7379752Arn8FB7B3DC' };
  const shared = ['dynamodb:GetItem', 'dynamodb:ConditionCheckItem'];
  const statement = (Resource: unknown, Action: string | string[], partitions: string[]) => ({
    Resource, Action, Effect: 'Allow', Condition: { 'ForAllValues:StringLike': { [keys]: partitions }, Null: { [keys]: 'false' } },
  });
  assert.deepEqual(grants, [
    { Action: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'], Effect: 'Allow', Resource: '*' },
    { Action: 'kms:Decrypt', Effect: 'Allow', Resource: byId('RecurringDraftsLogs')[1].Properties.KmsKeyId,
      Condition: { StringEquals: { 'kms:ViaService': 'dynamodb.' + profile.region + '.amazonaws.com' } } },
    statement(table, shared, [root]),
    statement(table, [...shared, 'dynamodb:Query', 'dynamodb:PutItem'], [root + '#test', root + '#live']),
    statement({ 'Fn::Join': ['', [table, '/index/gsi2']] }, 'dynamodb:Query', ['RECUR#0', 'RECUR#1', 'RECUR#2', 'RECUR#3']),
  ]);
  assert.match(JSON.stringify(byId('RecurringDraftsLogs')[1].Properties.KmsKeyId), /DataKey17AFBB84/);
  const managed = app.Resources[role].Properties.ManagedPolicyArns;
  assert.equal(managed.length, 1);
  assert.match(JSON.stringify(managed), /AWSLambdaBasicExecutionRole/);
});

test('the existing alarm topic covers execution errors, missing ticks and interrupted sweeps', () => {
  const [id, logs] = byId('RecurringDraftsLogs');
  assert.equal(logs.DeletionPolicy, 'Retain');
  assert.equal(logs.Properties.RetentionInDays, 30);
  const topic = byId('Alarms')[0];
  for (const [suffix, metric, period, threshold, missing] of [
    ['Errors', 'Errors', 300, 1, 'notBreaching'],
    ['MissedRun', 'Invocations', 1800, 1, 'breaching'],
    ['Backlog', 'RecurringDraftsStopped', 1800, 2, 'notBreaching'],
  ] as const) {
    const alarm = byId('RecurringDrafts' + suffix)[1].Properties;
    assert.equal(alarm.MetricName, metric);
    assert.equal(alarm.Period, period);
    assert.equal(alarm.Threshold, threshold);
    assert.equal(alarm.TreatMissingData, missing);
    assert.equal(alarm.ComparisonOperator, suffix === 'MissedRun' ? 'LessThanThreshold' : 'GreaterThanOrEqualToThreshold');
    assert.deepEqual(alarm.AlarmActions, [{ Ref: topic }]);
    assert.deepEqual(alarm.OKActions, [{ Ref: topic }]);
    assert.match(alarm.AlarmDescription, /^IT: .+ EN: .+$/);
  }
  for (const tag of ['Stopped', 'Held']) {
    const filter = byId('RecurringDrafts' + tag + 'Filter')[1].Properties;
    assert.deepEqual(filter.LogGroupName, { Ref: id });
    assert.match(filter.FilterPattern, /recurring\.tick/);
    const metric = filter.MetricTransformations[0];
    assert.equal(metric.MetricName, 'RecurringDrafts' + tag);
    assert.equal(metric.MetricNamespace, METRIC_NAMESPACE + '/prod');
    assert.equal(metric.MetricValue, tag === 'Stopped' ? '1' : '$.held');
  }
});

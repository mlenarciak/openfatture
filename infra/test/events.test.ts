import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AUDIT_ARCHIVE_PREFIX, AUDIT_MIN_RETENTION_DAYS, PROVIDER_WORKER, PROVIDER_WORKER_READ_PREFIXES, PROVIDER_WORKER_TABLE_ACTIONS, PROVIDER_WORKER_WRITE_PREFIXES, ROUTER_WRITE_PARTITIONS, SCHEDULER, SCHEDULER_READ_ACTIONS, SCHEDULER_WRITE_PARTITIONS, STREAM_ROUTER } from '../src/events.js';
import { METRIC_NAMESPACE, RESERVED_CONCURRENCY } from '../src/operations.js';
import { STREAM_ROUTER_FILTER } from '../../apps/api/src/repo/stream-filter.js';
import { synthProfile } from './support/synth-profile.js';

// PR-21 (plan §4.4, ADR-0028): the router's mapping (filter, bisection, retries, record age, on-failure queue), the
// queues, the every-minute scheduler, least-privilege roles and the alarms, on the production profile's synth.
type Resource = { Type: string; Properties?: any; DeletionPolicy?: string; UpdateReplacePolicy?: string };
const APP = 'Openfatture-prod-App';
const { templates } = synthProfile();
const app = (templates[APP] as { Resources: Record<string, Resource> }).Resources;
const ofType = (type: string) => Object.entries(app).filter(([, resource]) => resource.Type === type);
const byPrefix = (type: string, id: string) => {
  const found = ofType(type).filter(([logicalId]) => new RegExp(`^${id}[0-9A-F]{8}$`).test(logicalId));
  assert.equal(found.length, 1, `exactly one ${type} ${id}`);
  return found[0]!;
};
const STREAM_EXPORT = 'Openfatture-prod-Data:ExportsOutputFnGetAttLedgerB7379752StreamArn0BDFE758';
const LEDGER_EXPORT = 'Openfatture-prod-Data:ExportsOutputFnGetAttLedgerB7379752Arn8FB7B3DC';
const ARCHIVE_EXPORT = 'Openfatture-prod-Data:ExportsOutputFnGetAttFiscalArchiveF2BE8571ArnC9767541';
const LEDGER_ARN = { 'Fn::ImportValue': LEDGER_EXPORT };

/** Every statement of the identity policies attached to a function's role, with its actions as a list. */
function statementsOf(functionId: string) {
  const [, fn] = byPrefix('AWS::Lambda::Function', functionId);
  const role = fn.Properties.Role['Fn::GetAtt'][0];
  return ofType('AWS::IAM::Policy').filter(([, policy]) => policy.Properties.Roles.some((ref: any) => ref.Ref === role))
    .flatMap(([, policy]) => policy.Properties.PolicyDocument.Statement as any[]).map(statement => ({ ...statement, Action: [statement.Action].flat() }));
}
const actionsOn = (statements: any[], resource: (value: unknown) => boolean) => statements.filter(statement => [statement.Resource].flat().some(resource)).flatMap(statement => statement.Action).sort();
const mentions = (needle: string) => (value: unknown) => JSON.stringify(value).includes(needle);

test('the router\'s mapping reads the exported Ledger stream through the shared filter, bisects, retries 10 times for 6 hours and sends failures to StreamFailures', () => {
  const mappings = ofType('AWS::Lambda::EventSourceMapping').filter(([, mapping]) => mapping.Properties.StartingPosition !== undefined);
  assert.equal(mappings.length, 1);
  const [, mapping] = mappings[0]!;
  const [routerId] = byPrefix('AWS::Lambda::Function', 'StreamRouter');
  const [failuresId] = byPrefix('AWS::SQS::Queue', 'StreamFailures');
  const { Tags: _tags, ...properties } = mapping.Properties;
  assert.deepEqual(properties, {
    FunctionName: { Ref: routerId }, EventSourceArn: { 'Fn::ImportValue': STREAM_EXPORT }, StartingPosition: 'TRIM_HORIZON',
    BatchSize: STREAM_ROUTER.batchSize, ParallelizationFactor: 1, BisectBatchOnFunctionError: true, MaximumRetryAttempts: 10, MaximumRecordAgeInSeconds: 21_600,
    DestinationConfig: { OnFailure: { Destination: { 'Fn::GetAtt': [failuresId, 'Arn'] } } },
    FilterCriteria: { Filters: [{ Pattern: JSON.stringify(STREAM_ROUTER_FILTER) }] },
  });
  assert.deepEqual(JSON.parse(mapping.Properties.FilterCriteria.Filters[0].Pattern), {
    eventName: ['INSERT'],
    dynamodb: { Keys: { pk: { S: [{ prefix: 'CMP#' }] }, sk: { S: [{ prefix: 'EVT#' }, { prefix: 'JOB#' }, { prefix: 'DLV#' }, { prefix: 'AUD#' }] } }, NewImage: { pk: { S: [{ suffix: '#test' }, { suffix: '#live' }] } } },
  });
  // Every import is an export the Data stack already has (PR-14's stream, PR-11's bucket): the App deploy needs no Data change.
  const data = templates['Openfatture-prod-Data'] as { Outputs: Record<string, { Export?: { Name: string } }> };
  for (const name of [STREAM_EXPORT, LEDGER_EXPORT, ARCHIVE_EXPORT]) assert.ok(Object.values(data.Outputs).some(output => output.Export?.Name === name), name);
});

test('the queues hold keys only: SQS-managed encryption, TLS only, retained; deliveries redrive after 5 receives', () => {
  const [failuresId, failures] = byPrefix('AWS::SQS::Queue', 'StreamFailures');
  const [dlqId, dlq] = byPrefix('AWS::SQS::Queue', 'WebhookDeliveriesDeadLetters');
  const [, deliveries] = byPrefix('AWS::SQS::Queue', 'WebhookDeliveries');
  for (const queue of [failures, dlq, deliveries]) {
    assert.equal(queue.Properties.SqsManagedSseEnabled, true);
    assert.equal(queue.DeletionPolicy, 'Retain');
    assert.equal(queue.UpdateReplacePolicy, 'Retain');
  }
  assert.equal(failures.Properties.MessageRetentionPeriod, 14 * 86_400);
  assert.deepEqual(deliveries.Properties.RedrivePolicy, { deadLetterTargetArn: { 'Fn::GetAtt': [dlqId, 'Arn'] }, maxReceiveCount: 5 });
  assert.equal(deliveries.Properties.VisibilityTimeout, 60);
  for (const id of [failuresId, dlqId]) {
    const [, policy] = ofType('AWS::SQS::QueuePolicy').find(([, candidate]) => candidate.Properties.Queues.some((ref: any) => ref.Ref === id))!;
    assert.ok(policy.Properties.PolicyDocument.Statement.some((statement: any) => statement.Effect === 'Deny' && statement.Condition?.Bool?.['aws:SecureTransport'] === 'false'));
  }
});

test('the functions: reserved concurrency 5 and 2, 60-second timeouts, their environment', () => {
  const [, router] = byPrefix('AWS::Lambda::Function', 'StreamRouter');
  const [, scheduler] = byPrefix('AWS::Lambda::Function', 'Scheduler');
  assert.equal(router.Properties.ReservedConcurrentExecutions, RESERVED_CONCURRENCY.streamRouter);
  assert.equal(scheduler.Properties.ReservedConcurrentExecutions, RESERVED_CONCURRENCY.scheduler);
  assert.deepEqual([RESERVED_CONCURRENCY.streamRouter, RESERVED_CONCURRENCY.scheduler], [5, 2]);
  assert.equal(router.Properties.Timeout, STREAM_ROUTER.timeoutSeconds);
  assert.equal(scheduler.Properties.Timeout, SCHEDULER.timeoutSeconds);
  assert.deepEqual(Object.keys(router.Properties.Environment.Variables).sort(), ['NODE_ENV', 'OUTBOX_QUEUE_URL', 'TABLE_NAME', 'WEBHOOK_DELIVERIES_QUEUE_URL']);
  assert.deepEqual(Object.keys(scheduler.Properties.Environment.Variables).sort(), ['FISCAL_ARCHIVE_BUCKET', 'NODE_ENV', 'TABLE_NAME', 'UNDISPATCHED_SOURCE', 'WEBHOOK_DELIVERIES_QUEUE_URL']);
  assert.equal(scheduler.Properties.Environment.Variables.UNDISPATCHED_SOURCE, 'scan');
  assert.equal(router.Properties.TracingConfig.Mode, 'Active');
  // Lambda retries no failed asynchronous invocation of the scheduler (its default is two).
  const configs = ofType('AWS::Lambda::EventInvokeConfig').filter(([, config]) => mentions(byPrefix('AWS::Lambda::Function', 'Scheduler')[0])(config.Properties.FunctionName));
  assert.deepEqual(configs.map(([, config]) => [config.Properties.MaximumRetryAttempts, config.Properties.MaximumEventAgeInSeconds]), [[0, 60]]);
  // The SweepDispatched metric filter reads the tick's JSON line as Lambda's Text format writes it; JSON format would
  // wrap it in a `message` string and silence the alarm.
  assert.equal(scheduler.Properties.LoggingConfig.LogFormat, undefined);
});

test('EventBridge Scheduler invokes the scheduler every minute with its scheduled time, without retries', () => {
  const schedules = ofType('AWS::Scheduler::Schedule');
  assert.equal(schedules.length, 1);
  const [, schedule] = schedules[0]!;
  const [schedulerId] = byPrefix('AWS::Lambda::Function', 'Scheduler');
  assert.equal(schedule.Properties.ScheduleExpression, 'rate(1 minute)');
  assert.deepEqual(schedule.Properties.FlexibleTimeWindow, { Mode: 'OFF' });
  assert.equal(schedule.Properties.State, 'ENABLED');
  assert.deepEqual(schedule.Properties.Target.Arn, { 'Fn::GetAtt': [schedulerId, 'Arn'] });
  assert.deepEqual(JSON.parse(schedule.Properties.Target.Input), { scheduled: '<aws.scheduler.scheduled-time>' });
  assert.deepEqual(schedule.Properties.Target.RetryPolicy, { MaximumEventAgeInSeconds: 60, MaximumRetryAttempts: 0 });
  // Its role is trusted by EventBridge Scheduler only and may invoke the scheduler function only.
  const roleId = schedule.Properties.Target.RoleArn['Fn::GetAtt'][0];
  const role = app[roleId]!;
  assert.deepEqual(role.Properties.AssumeRolePolicyDocument.Statement.map((statement: any) => statement.Principal), [{ Service: 'scheduler.amazonaws.com' }]);
  const statements = ofType('AWS::IAM::Policy').filter(([, policy]) => policy.Properties.Roles.some((ref: any) => ref.Ref === roleId)).flatMap(([, policy]) => policy.Properties.PolicyDocument.Statement as any[]);
  assert.deepEqual([...new Set(statements.flatMap(statement => [statement.Action].flat()))], ['lambda:InvokeFunction']);
  for (const statement of statements) for (const resource of [statement.Resource].flat()) assert.ok(mentions(schedulerId)(resource), JSON.stringify(resource));
});

test('least privilege: both write only their partitions and delete nothing; the router sends to its queues; the scheduler alone scans, and adds locked objects below FiscalArchive/audit/ only', () => {
  const router = statementsOf('StreamRouter');
  const scheduler = statementsOf('Scheduler');
  for (const statement of [...router, ...scheduler]) {
    assert.equal(statement.Effect, 'Allow');
    assert.ok(!statement.Action.some((action: string) => action === '*' || action.endsWith(':*')), JSON.stringify(statement.Action));
  }
  const ledger = (value: unknown) => JSON.stringify(value) === JSON.stringify(LEDGER_ARN);
  const onLedger = (statements: any[]) => statements.filter(statement => [statement.Resource].flat().some(ledger)).map(statement => [statement.Action, statement.Condition]);
  const writesIn = (partitions: readonly string[]) => [['dynamodb:PutItem', 'dynamodb:UpdateItem'], { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...partitions] }, Null: { 'dynamodb:LeadingKeys': 'false' } }];
  assert.deepEqual(onLedger(router), [writesIn(['CMP#*', 'AUDBUF#*']), [['dynamodb:Query'], writesIn(['CMP#*#live', 'CMP#*#test'])[1]]]);
  assert.deepEqual(onLedger(scheduler), [[[...SCHEDULER_READ_ACTIONS], undefined], writesIn(['CMP#*', 'AUDBUF#*', 'AUDARCH', 'SWEEP'])]);
  assert.deepEqual([ROUTER_WRITE_PARTITIONS, SCHEDULER_WRITE_PARTITIONS].map(list => [...list]), [['CMP#*', 'AUDBUF#*'], ['CMP#*', 'AUDBUF#*', 'AUDARCH', 'SWEEP']]);
  // Stream reads go to the router only, on the exported stream (ListStreams has no resource-level permission).
  assert.deepEqual(actionsOn(router, mentions(STREAM_EXPORT)), ['dynamodb:DescribeStream', 'dynamodb:GetRecords', 'dynamodb:GetShardIterator']);
  assert.deepEqual(actionsOn(router, value => value === '*'), ['dynamodb:ListStreams', 'xray:PutTelemetryRecords', 'xray:PutTraceSegments']);
  assert.deepEqual(actionsOn(scheduler, value => value === '*'), ['xray:PutTelemetryRecords', 'xray:PutTraceSegments']);
  assert.deepEqual(actionsOn(scheduler, mentions('Stream')), []);
  // Only the scheduler may look up keys that are due, on the one exact index.
  const tableStatements = [...router, ...scheduler].filter(statement => statement.Action.some((action: string) => action.startsWith('dynamodb:'))
    && !mentions('StreamArn')(statement.Resource) && !statement.Action.every((action: string) => action === 'dynamodb:ListStreams'));
  assert.equal(tableStatements.length, 5);
  assert.deepEqual(tableStatements.filter(statement => mentions('/index/')(statement.Resource)), [{
    Effect: 'Allow', Action: ['dynamodb:Query'], Resource: { 'Fn::Join': ['', [LEDGER_ARN, '/index/gsi2']] },
    Condition: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['DUE#?'] }, Null: { 'dynamodb:LeadingKeys': 'false' } },
  }]);
  for (const statement of tableStatements.filter(entry => !mentions('/index/')(entry.Resource))) assert.deepEqual(statement.Resource, LEDGER_ARN);
  assert.ok(!JSON.stringify(router).includes('/index/'));
  for (const queue of ['Outbox', 'WebhookDeliveries', 'StreamFailures']) assert.ok(actionsOn(router, mentions(queue)).includes('sqs:SendMessage'), queue);
  assert.deepEqual(actionsOn(scheduler, mentions('WebhookDeliveries')), ['sqs:SendMessage']);
  assert.deepEqual(actionsOn(scheduler, mentions('Outbox')), []);
  // S3: the scheduler only, PutObject with its retention, below audit/ of FiscalArchive.
  assert.deepEqual(router.filter(statement => statement.Action.some((action: string) => action.startsWith('s3:'))), []);
  const s3 = scheduler.filter(statement => statement.Action.some((action: string) => action.startsWith('s3:')));
  assert.equal(s3.length, 1);
  assert.deepEqual(s3[0].Action, ['s3:PutObject', 's3:PutObjectRetention']);
  assert.deepEqual(s3[0].Resource, { 'Fn::Join': ['', [{ 'Fn::ImportValue': ARCHIVE_EXPORT }, `/${AUDIT_ARCHIVE_PREFIX}*`]] });
  assert.deepEqual(s3[0].Condition, { StringEquals: { 's3:object-lock-mode': 'GOVERNANCE' }, NumericGreaterThanEquals: { 's3:object-lock-remaining-retention-days': '4015' } });
  assert.ok(AUDIT_MIN_RETENTION_DAYS <= 11 * 365 + 2, 'eleven calendar years are never fewer days');
});

test('across the App stack, only the scheduler may scan and only the router reads the Ledger stream', () => {
  const roles = (match: (statement: any) => boolean) => [...new Set(ofType('AWS::IAM::Policy')
    .filter(([, policy]) => [policy.Properties.PolicyDocument.Statement].flat().some((statement: any) => statement.Effect === 'Allow' && match(statement)))
    .flatMap(([, policy]) => (policy.Properties.Roles as any[]).map(role => JSON.stringify(role).replace(/[0-9A-F]{8}"/, '"'))))].sort();
  const actions = (statement: any) => [statement.Action ?? [], statement.NotAction ?? []].flat() as string[];
  assert.deepEqual(roles(statement => statement.NotAction !== undefined || actions(statement).some(action => /^(dynamodb:(Scan|\*)|\*)$/i.test(action))), [JSON.stringify({ Ref: 'SchedulerServiceRole' })]);
  assert.deepEqual(roles(statement => mentions('StreamArn')(statement.Resource)), [JSON.stringify({ Ref: 'StreamRouterServiceRole' })]);
});

test('alarms: iterator age over 5 minutes, StreamFailures and the deliveries DLQ above 0, scheduler errors and missed runs', () => {
  const alarms = Object.fromEntries(ofType('AWS::CloudWatch::Alarm').map(([id, alarm]) => [id.replace(/[0-9A-F]{8}$/, ''), alarm.Properties]));
  const [routerId] = byPrefix('AWS::Lambda::Function', 'StreamRouter');
  const [schedulerId] = byPrefix('AWS::Lambda::Function', 'Scheduler');
  const pick = ({ AlarmName, MetricName, Namespace, Statistic, Period, Threshold, ComparisonOperator, EvaluationPeriods, TreatMissingData }: any) => ({ AlarmName, MetricName, Namespace, Statistic, Period, Threshold, ComparisonOperator, EvaluationPeriods, TreatMissingData });
  assert.deepEqual(pick(alarms.StreamRouterIteratorAge), { AlarmName: 'openfatture-prod-stream-router-iterator-age', MetricName: 'IteratorAge', Namespace: 'AWS/Lambda', Statistic: 'Maximum', Period: 60, Threshold: 300_000, ComparisonOperator: 'GreaterThanThreshold', EvaluationPeriods: 1, TreatMissingData: 'notBreaching' });
  assert.deepEqual(alarms.StreamRouterIteratorAge.Dimensions, [{ Name: 'FunctionName', Value: { Ref: routerId } }]);
  for (const [id, name] of [['StreamFailuresDepth', 'stream-failures'], ['WebhookDeliveriesDeadLettersDepth', 'webhook-deliveries-dead-letters']] as const) {
    assert.deepEqual(pick(alarms[id]), { AlarmName: `openfatture-prod-${name}`, MetricName: 'ApproximateNumberOfMessagesVisible', Namespace: 'AWS/SQS', Statistic: 'Maximum', Period: 300, Threshold: 1, ComparisonOperator: 'GreaterThanOrEqualToThreshold', EvaluationPeriods: 1, TreatMissingData: 'notBreaching' });
  }
  assert.deepEqual(pick(alarms.SchedulerErrors), { AlarmName: 'openfatture-prod-scheduler-errors', MetricName: 'Errors', Namespace: 'AWS/Lambda', Statistic: 'Sum', Period: 300, Threshold: 1, ComparisonOperator: 'GreaterThanOrEqualToThreshold', EvaluationPeriods: 3, TreatMissingData: 'notBreaching' });
  assert.equal(alarms.SchedulerErrors.DatapointsToAlarm, 2);
  // What the sweep dispatched, the router missed: a metric filter on the scheduler's tick log.
  assert.deepEqual(pick(alarms.SweepDispatched), { AlarmName: 'openfatture-prod-sweep-dispatched', MetricName: 'SweepDispatched', Namespace: `${METRIC_NAMESPACE}/prod`, Statistic: 'Sum', Period: 300, Threshold: 1, ComparisonOperator: 'GreaterThanOrEqualToThreshold', EvaluationPeriods: 1, TreatMissingData: 'notBreaching' });
  const [, filter] = byPrefix('AWS::Logs::MetricFilter', 'SweepDispatchedFilter');
  assert.deepEqual(filter.Properties.LogGroupName, { Ref: byPrefix('AWS::Logs::LogGroup', 'SchedulerLogs')[0] });
  assert.equal(filter.Properties.FilterPattern, '{ ($.msg = "scheduler.tick") && ($.sweep.dispatched > 0) }');
  assert.deepEqual(filter.Properties.MetricTransformations, [{ MetricName: 'SweepDispatched', MetricNamespace: `${METRIC_NAMESPACE}/prod`, MetricValue: '$.sweep.dispatched' }]);
  assert.deepEqual(pick(alarms.SchedulerMissedRun), { AlarmName: 'openfatture-prod-scheduler-missed-run', MetricName: 'Invocations', Namespace: 'AWS/Lambda', Statistic: 'Sum', Period: 300, Threshold: 1, ComparisonOperator: 'LessThanThreshold', EvaluationPeriods: 3, TreatMissingData: 'breaching' });
  assert.deepEqual(alarms.SchedulerMissedRun.Dimensions, [{ Name: 'FunctionName', Value: { Ref: schedulerId } }]);
});

// PR-35 (plan §4.4): the provider worker consumes the Data stack's Outbox (by the ARN of its exported URL: no Data
// change), 60 seconds against the Outbox's 180-second visibility, partial-batch failures, and least privilege.
test('the provider worker consumes the Outbox in batches with partial failures, runs 60 seconds and reserves its concurrency', () => {
  const [workerId, worker] = byPrefix('AWS::Lambda::Function', 'ProviderWorker');
  assert.equal(worker.Properties.Timeout, PROVIDER_WORKER.timeoutSeconds);
  assert.equal(worker.Properties.Timeout, 60);
  assert.equal(worker.Properties.ReservedConcurrentExecutions, RESERVED_CONCURRENCY.providerWorker);
  const mappings = ofType('AWS::Lambda::EventSourceMapping').filter(([, mapping]) => mapping.Properties.FunctionName?.Ref === workerId);
  assert.equal(mappings.length, 1);
  const [, mapping] = mappings[0]!;
  assert.equal(mapping.Properties.BatchSize, PROVIDER_WORKER.batchSize);
  assert.deepEqual(mapping.Properties.FunctionResponseTypes, ['ReportBatchItemFailures']);
  assert.deepEqual(mapping.Properties.ScalingConfig, { MaximumConcurrency: RESERVED_CONCURRENCY.providerWorker });
  assert.ok(mentions('OutboxQueueUrl')(mapping.Properties.EventSourceArn) || mentions('Outbox')(mapping.Properties.EventSourceArn), 'the Outbox, from the Data stack\'s exported URL');
  const data = templates['Openfatture-prod-Data'] as { Resources: Record<string, Resource> };
  const outbox = Object.entries(data.Resources).find(([id, resource]) => resource.Type === 'AWS::SQS::Queue' && /^Outbox[0-9A-F]{8}$/.test(id))![1];
  assert.equal(outbox.Properties.VisibilityTimeout, 180);
  assert.equal(outbox.Properties.RedrivePolicy.maxReceiveCount, 5);
  assert.ok(outbox.Properties.VisibilityTimeout >= 3 * PROVIDER_WORKER.timeoutSeconds);
});

test('the provider worker\'s role: company-partition items on the table ARN, test-mode Workspace prefixes, send to the Outbox; nothing else', () => {
  const statements = statementsOf('ProviderWorker');
  const table = statements.filter(statement => [statement.Resource].flat().some(mentions(LEDGER_EXPORT)));
  assert.deepEqual([...new Set(table.flatMap(statement => statement.Action))].sort(), [...PROVIDER_WORKER_TABLE_ACTIONS].sort());
  const leading = (partitions: string[]) => ({ 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': partitions }, Null: { 'dynamodb:LeadingKeys': 'false' } });
  // Gets and checks in a company partition (exactly `CMP#cmp_` and a ULID: never a mode partition); everything else,
  // writes included, in test-mode partitions only.
  const byCondition = Object.fromEntries(table.map(statement => [JSON.stringify(statement.Condition), statement.Action.sort()]));
  assert.deepEqual(byCondition, {
    [JSON.stringify(leading([`CMP#cmp_${'?'.repeat(26)}`]))]: ['dynamodb:ConditionCheckItem', 'dynamodb:GetItem'],
    [JSON.stringify(leading(['CMP#*#test']))]: ['dynamodb:ConditionCheckItem', 'dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query', 'dynamodb:UpdateItem'],
  });
  for (const statement of table) assert.ok(![statement.Resource].flat().some(mentions('/index/')), 'no index');
  const s3 = statements.filter(statement => statement.Action.some((action: string) => action.startsWith('s3:')));
  const reads = s3.filter(statement => statement.Action.includes('s3:GetObject')).flatMap(statement => [statement.Resource].flat()).map(resource => JSON.stringify(resource));
  const writes = s3.filter(statement => statement.Action.includes('s3:PutObject')).flatMap(statement => [statement.Resource].flat()).map(resource => JSON.stringify(resource));
  assert.equal(reads.length, PROVIDER_WORKER_READ_PREFIXES.length);
  assert.equal(writes.length, PROVIDER_WORKER_WRITE_PREFIXES.length);
  for (const prefix of PROVIDER_WORKER_READ_PREFIXES) assert.ok(reads.some(resource => resource.includes(`/${prefix}*`)), prefix);
  for (const prefix of PROVIDER_WORKER_WRITE_PREFIXES) assert.ok(writes.some(resource => resource.includes(`/${prefix}*`)), prefix);
  assert.ok(![...reads, ...writes].some(resource => /"\/(renders|prepared|receipts)\//.test(resource)), 'no live prefix');
  const all = statements.flatMap(statement => statement.Action);
  for (const forbidden of ['dynamodb:Scan', 'dynamodb:DeleteItem', 's3:DeleteObject', 's3:ListBucket', 'sqs:DeleteQueue', 'sqs:PurgeQueue']) assert.ok(!all.includes(forbidden), forbidden);
  assert.ok(all.includes('sqs:SendMessage'));
});

test('alarms on the provider worker: failed runs (Lambda errors and batch failures) and every last-line invariant stop (SEC-03)', () => {
  const filters = ofType('AWS::Logs::MetricFilter').map(([, filter]) => filter.Properties);
  const byName = (name: string) => filters.find(filter => filter.MetricTransformations[0].MetricName === name);
  assert.equal(byName('ProviderWorkerRunFailed')?.FilterPattern, '{ $.msg = "worker.run_failed" }');
  assert.equal(byName('ProviderWorkerLastLine')?.FilterPattern, '{ $.msg = "worker.last_line_invariant" }');
  const alarms = Object.fromEntries(ofType('AWS::CloudWatch::Alarm').map(([, alarm]) => [alarm.Properties.AlarmName, alarm.Properties]));
  assert.equal(alarms['openfatture-prod-provider-worker-last-line']?.Threshold, 1);
  assert.ok(alarms['openfatture-prod-provider-worker-last-line']?.AlarmActions?.length, 'notifies the topic');
  assert.ok(JSON.stringify(alarms['openfatture-prod-provider-worker-errors']?.Metrics).includes('errors + failed'));
});

test('the isolated webhook role receives one delivery, unwraps only bound webhook keys and cannot read fiscal archives or send jobs', () => {
  const [id, fn] = byPrefix('AWS::Lambda::Function', 'WebhookDelivery');
  const [keyId] = byPrefix('AWS::KMS::Key', 'WebhookSigningKey');
  const [queueId] = byPrefix('AWS::SQS::Queue', 'WebhookDeliveries');
  const mapping = ofType('AWS::Lambda::EventSourceMapping').filter(([, m]) => m.Properties.FunctionName?.Ref === id);
  assert.equal(mapping.length, 1);
  assert.equal(mapping[0]![1].Properties.BatchSize, 1);
  assert.deepEqual(mapping[0]![1].Properties.FunctionResponseTypes, ['ReportBatchItemFailures']);
  assert.deepEqual(mapping[0]![1].Properties.EventSourceArn, { 'Fn::GetAtt': [queueId, 'Arn'] });
  assert.equal(fn.Properties.Timeout, 10);
  assert.equal(fn.Properties.ReservedConcurrentExecutions, 10);
  assert.deepEqual(Object.keys(fn.Properties.Environment.Variables).sort(), ['NODE_ENV', 'TABLE_NAME', 'WEBHOOK_DELIVERIES_QUEUE_URL', 'WEBHOOK_SIGNING_KEY_ARN']);
  const worker = statementsOf('WebhookDelivery');
  const api = statementsOf('Api');
  assert.deepEqual(actionsOn(api, mentions(keyId)), ['kms:Encrypt']);
  assert.deepEqual(actionsOn(worker, mentions(keyId)), ['kms:Decrypt']);
  const tableKey = byPrefix('AWS::Logs::LogGroup', 'WebhookDeliveryLogs')[1].Properties.KmsKeyId;
  assert.ok(mentions('DataKey')(tableKey));
  assert.deepEqual(worker.filter(s => s.Action.some((name: string) => name.startsWith('kms:')) && !mentions(keyId)(s.Resource)), [{
    Action: ['kms:Decrypt'], Effect: 'Allow', Resource: tableKey,
    Condition: { StringEquals: { 'kms:ViaService': 'dynamodb.eu-south-1.amazonaws.com' } },
  }]);
  assert.equal(app[queueId]!.Properties.SqsManagedSseEnabled, true);
  for (const s of [...api, ...worker].filter(stmt => mentions(keyId)(stmt.Resource))) {
    assert.deepEqual(s.Condition, { StringEquals: { 'kms:EncryptionContext:Purpose': 'openfatture-webhook' } });
  }
  assert.ok(actionsOn(worker, mentions(queueId)).includes('sqs:ReceiveMessage'));
  assert.deepEqual(actionsOn(worker, mentions('Outbox')), []);
  for (const statement of worker) {
    assert.ok(!statement.Action.some((name: string) => /^(s3:|ses:|sns:|lambda:|dynamodb:(Delete|Query|Scan|Batch))/.test(name)));
    if (statement.Action.includes('dynamodb:PutItem')) assert.deepEqual(statement.Condition['ForAllValues:StringLike']['dynamodb:LeadingKeys'], ['CMP#*#live', 'CMP#*#test']);
  }
});

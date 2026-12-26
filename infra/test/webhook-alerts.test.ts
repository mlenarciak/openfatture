import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvalClass, runPreflight } from '../../scripts/deploy/preflight.js';
import { webhookAlertsFeature } from '../src/features.js';
import { GATED_CONTEXT_METADATA, OWNER_GATED_CONTEXT_KEYS } from '../src/protected.js';
import { RESERVED_CONCURRENCY, RESERVED_CONCURRENCY_CEILING } from '../src/operations.js';
import { reservedConcurrency, reservedConcurrencyViolations } from './support/reserved-concurrency.js';
import { synthProfile } from './support/synth-profile.js';

const APP = 'Openfatture-prod-App';
const before = synthProfile().templates;
const { templates, profile } = synthProfile(undefined, { context: { webhookAlerts: true } });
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
const [workerId, { Properties: worker }] = byId('WebhookAlerts');
const [, { Properties: tick }] = byId('WebhookAlertsTick');
const api = byId('Api')[1].Properties.Environment.Variables;

test('off by default and enabling alerts is an App-only owner decision, independent of automatic drafts', () => {
  assert.equal(webhookAlertsFeature(undefined), undefined);
  for (const raw of [false, 'false']) assert.equal(webhookAlertsFeature(raw), false);
  for (const raw of [true, 'true']) assert.equal(webhookAlertsFeature(raw), true);
  for (const raw of ['1', null, 0, 'True']) assert.throws(() => webhookAlertsFeature(raw), /webhookAlerts/);
  assert.throws(() => synthProfile(undefined, { context: { webhookAlerts: 'yes' } }), /webhookAlerts/);
  assert.throws(() => synthProfile(undefined, { context: { webhookAlerts: true, multiTenant: false, selfHostedCompanyId: 'company' } }), /webhookAlerts/);
  assert.throws(() => synthProfile(undefined, { context: { webhookAlerts: true, identityPool: false } }), /webhookAlerts/);
  assert.throws(() => synthProfile(undefined, { context: { webhookAlerts: true, mailDomain: 'other.' + profile.context.domainName } }), /webhookAlerts/);
  assert.doesNotMatch(JSON.stringify(before[APP]), /WEBHOOK_ALERTS_ENABLED|WebhookAlertsTick|AdminGetUser/);
  assert.ok(OWNER_GATED_CONTEXT_KEYS.includes('webhookAlerts'));
  assert.deepEqual(app.Metadata[GATED_CONTEXT_METADATA], { ...before[APP].Metadata[GATED_CONTEXT_METADATA], webhookAlerts: true });
  const result = runPreflight({ domainName: profile.context.domainName, gatedContext: { webhookAlerts: 'true' },
    stacks: Object.keys(before).map(name => ({ name, before: before[name], after: templates[name] })) });
  assert.deepEqual(result.changedStacks, [APP]);
  assert.equal(approvalClass(result), 'owner');
  assert.deepEqual(result.findings.map(f => f.rule).sort(), ['cognito', 'gated-context', 'iam-privileged', 'protected-data-grant']);
  const both = synthProfile(undefined, { context: { webhookAlerts: true, recurringDrafts: true } }).templates;
  assert.deepEqual(both[APP].Metadata[GATED_CONTEXT_METADATA], { ...app.Metadata[GATED_CONTEXT_METADATA], recurringDrafts: true });
  assert.deepEqual(reservedConcurrencyViolations(both as any, RESERVED_CONCURRENCY_CEILING), []);
  assert.equal(reservedConcurrency(both as any).total - reservedConcurrency(before as any).total, 2);
});

test('one bounded worker receives a scheduled timestamp only and the current pool and sender', () => {
  assert.equal(worker.Runtime, 'nodejs24.x');
  assert.equal(worker.ReservedConcurrentExecutions, RESERVED_CONCURRENCY.webhookAlerts);
  assert.equal(worker.Timeout, 90);
  assert.equal(api.WEBHOOK_ALERTS_ENABLED, 'true');
  assert.deepEqual(worker.Environment.Variables, { TABLE_NAME: api.TABLE_NAME, NODE_ENV: 'production', WEBHOOK_ALERTS_ENABLED: 'true',
    COGNITO_V2_USER_POOL_ID: api.COGNITO_V2_USER_POOL_ID, TEAM_MAIL_FROM: api.TEAM_MAIL_FROM, TEAM_MAIL_CONFIGURATION_SET: api.TEAM_MAIL_CONFIGURATION_SET });
  assert.equal(tick.ScheduleExpression, 'rate(15 minutes)');
  assert.equal(tick.State, 'ENABLED');
  assert.deepEqual(tick.Target.Arn, { 'Fn::GetAtt': [workerId, 'Arn'] });
  assert.deepEqual(JSON.parse(tick.Target.Input), { scheduled: '<aws.scheduler.scheduled-time>' });
  assert.deepEqual(tick.Target.RetryPolicy, { MaximumEventAgeInSeconds: 300, MaximumRetryAttempts: 0 });
  const invoke = byId('WebhookAlertsEventInvokeConfig')[1].Properties;
  assert.deepEqual(invoke.FunctionName, { Ref: workerId });
  assert.equal(invoke.MaximumRetryAttempts, 0);
  assert.equal(invoke.MaximumEventAgeInSeconds, 300);
});

test('restrict read, send and transactional bookkeeping grants to the selected resources', () => {
  const role = worker.Role['Fn::GetAtt'][0];
  const grants = policiesOf(role);
  const statement = (action: string) => {
    const found = grants.filter(s => s.Action === action);
    assert.equal(found.length, 1, action);
    return found[0]!;
  };
  assert.deepEqual([...new Set(grants.flatMap(s => s.Action))].sort(), [
    'cognito-idp:AdminGetUser', 'dynamodb:ConditionCheckItem', 'dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:UpdateItem',
    'kms:Decrypt', 'ses:SendEmail', 'xray:PutTelemetryRecords', 'xray:PutTraceSegments',
  ]);
  assert.equal(app.Resources[role].Properties.ManagedPolicyArns.length, 1);
  assert.match(JSON.stringify(app.Resources[role].Properties.ManagedPolicyArns), /AWSLambdaBasicExecutionRole/);
  assert.deepEqual(statement('kms:Decrypt').Resource, byId('WebhookAlertsLogs')[1].Properties.KmsKeyId);
  assert.deepEqual(statement('kms:Decrypt').Condition, { StringEquals: { 'kms:ViaService': 'dynamodb.' + profile.region + '.amazonaws.com' } });
  assert.deepEqual(statement('cognito-idp:AdminGetUser').Resource, byId('EdgeUsersV2Association')[1].Properties.ResourceArn);
  const send = statement('ses:SendEmail');
  assert.deepEqual(send.Condition, { StringEquals: { 'ses:FromAddress': api.TEAM_MAIL_FROM } });
  assert.equal(send.Resource.length, 2);
  assert.ok(JSON.stringify(send.Resource[0]).includes('identity/' + profile.context.domainName));
  assert.ok(JSON.stringify(send.Resource[1]).includes('configuration-set/' + api.TEAM_MAIL_CONFIGURATION_SET));
  const leading = 'dynamodb:LeadingKeys';
  const root = 'CMP#cmp_' + '?'.repeat(26);
  const modes = [root + '#test', root + '#live'];
  const writes = statement('dynamodb:UpdateItem');
  assert.match(JSON.stringify(writes.Resource), /Data:ExportsOutputFnGetAttLedger/);
  assert.deepEqual(writes.Condition, {
    'ForAllValues:StringLike': { [leading]: modes },
    'ForAllValues:StringEquals': { 'dynamodb:Attributes': ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk', 'alert_revision',
      'last_checked_at', 'next_check_at', 'last_attempted_at', 'last_result', 'verification_pending', 'seen'] },
    Null: { [leading]: 'false', 'dynamodb:Attributes': 'false' },
    StringEquals: { 'dynamodb:EnclosingOperation': 'TransactWriteItems' }, StringEqualsIfExists: { 'dynamodb:ReturnValues': 'NONE' },
  });
  const index = statement('dynamodb:Query');
  assert.deepEqual(index.Resource, { 'Fn::Join': ['', [writes.Resource, '/index/gsi2']] });
  assert.deepEqual(index.Condition['ForAllValues:StringLike'][leading], ['WHALERT#0', 'WHALERT#1', 'WHALERT#2', 'WHALERT#3']);
  const table = grants.filter(s => Array.isArray(s.Action) && s.Action.includes('dynamodb:GetItem'));
  assert.deepEqual(table.map(s => s.Condition['ForAllValues:StringLike'][leading]), [[root], modes]);
  for (const s of table) assert.deepEqual(s.Resource, writes.Resource);
});

test('alerts on worker errors, missed ticks, uncertain mail and repeated time pressure', () => {
  const [, logs] = byId('WebhookAlertsLogs');
  assert.equal(logs.DeletionPolicy, 'Retain');
  assert.equal(logs.Properties.RetentionInDays, 30);
  const topic = byId('Alarms')[0];
  for (const [suffix, metric, threshold] of [
    ['Errors', 'Errors', 1], ['MissedRun', 'Invocations', 1],
    ['Backlog', 'WebhookAlertsStopped', 2], ['Uncertain', 'WebhookAlertsUnconfirmed', 1],
  ] as const) {
    const alarm = byId('WebhookAlerts' + suffix)[1].Properties;
    assert.equal(alarm.MetricName, metric);
    assert.equal(alarm.Threshold, threshold);
    assert.equal(alarm.TreatMissingData, suffix === 'MissedRun' ? 'breaching' : 'notBreaching');
    assert.deepEqual(alarm.AlarmActions, [{ Ref: topic }]);
    assert.deepEqual(alarm.OKActions, [{ Ref: topic }]);
  }
});

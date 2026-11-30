import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { buildOpenfattureApp } from '../src/build-app.js';
import { PERMISSIONS_POLICY } from '../src/application-stack.js';
import { RESERVED_CONCURRENCY, RESERVED_CONCURRENCY_CEILING } from '../src/operations.js';
import { deploymentAlarmEmail, deploymentExpiryChecks } from '../src/ops-context.js';
import { deploymentSdiGateway } from '../src/sdi-gateway-config.js';
import { runDailyChecks } from '../../apps/api/src/ops/daily.js';
import { inlineCode, synthProfile } from './support/synth-profile.js';

type Resources = Record<string, { Type: string; Properties?: any; Metadata?: Record<string, unknown> }>;
const APP = 'Openfatture-prod-App';
const { assembly, templates } = synthProfile();
const app = (templates[APP] as { Resources: Resources }).Resources;
const ofType = (resources: Resources, type: string) => Object.entries(resources).filter(([, resource]) => resource.Type === type);
const CACHING_OPTIMIZED = '658327ea-f89d-4fab-a63d-7e88639e58f6';
const CACHING_DISABLED = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad';
const PIN = '61d7b06c3abbac6ebe6163461705208ea1478581cb66e09a11a1a6c4220a0bbb';

test('the production App stack has termination protection and every alarm notifies the fixed-name topic', () => {
  assert.equal(assembly.getStackByName(APP).terminationProtection, true);
  const [[topicId, topic]] = ofType(app, 'AWS::SNS::Topic');
  assert.equal(topic.Properties.TopicName, 'openfatture-prod-alarms');
  const [[subscriptionId, subscription]] = ofType(app, 'AWS::SNS::Subscription');
  assert.deepEqual(subscription.Properties, { Endpoint: 'alarms@example.invalid', Protocol: 'email', TopicArn: { Ref: topicId } });
  assert.doesNotMatch(subscriptionId, /example|invalid/i, 'the address never reaches a logical ID, which saved diffs do not redact');
  const alarms = Object.values(templates).flatMap(template => ofType((template as { Resources: Resources }).Resources, 'AWS::CloudWatch::Alarm'));
  assert.deepEqual(alarms.map(([id]) => id.replace(/[0-9A-F]{8}$/, '')).sort(), ['ApiErrors', 'ApiThrottles', 'CostForecast', 'CostMonthToDate', 'HttpServerErrors', 'OpsErrors', 'OutboxDeadLetters']);
  for (const [id, alarm] of alarms) {
    assert.deepEqual(alarm.Properties.AlarmActions, [{ Ref: topicId }], `${id} has an alarm action`);
    assert.deepEqual(alarm.Properties.OKActions, [{ Ref: topicId }], `${id} reports its recovery`);
    assert.match(alarm.Properties.AlarmDescription, /^IT: .+ EN: .+/, `${id} tells the operator what happened in Italian and English`);
  }
});

test('hashed assets are cached at the edge and immutable in browsers; every other path revalidates', () => {
  const [[, distribution]] = ofType(app, 'AWS::CloudFront::Distribution');
  const config = distribution.Properties.DistributionConfig;
  assert.equal(config.DefaultCacheBehavior.CachePolicyId, CACHING_DISABLED);
  assert.deepEqual(config.CacheBehaviors.map((behavior: any) => [behavior.PathPattern, behavior.CachePolicyId, behavior.Compress, behavior.TargetOriginId]),
    [['/assets/*', CACHING_OPTIMIZED, true, config.DefaultCacheBehavior.TargetOriginId], ['/fonts/*', CACHING_OPTIMIZED, true, config.DefaultCacheBehavior.TargetOriginId]]);
  const [[, bucketDeployment]] = ofType(app, 'Custom::CDKBucketDeployment');
  assert.deepEqual(bucketDeployment.Properties.SystemMetadata, { 'cache-control': 'public, max-age=31536000, immutable' });
  const policies = Object.fromEntries(ofType(app, 'AWS::CloudFront::ResponseHeadersPolicy').map(([id, policy]) => [id, policy.Properties.ResponseHeadersPolicyConfig]));
  const custom = (ref: { Ref: string }) => Object.fromEntries(policies[ref.Ref].CustomHeadersConfig.Items.map((item: any) => [item.Header, [item.Value, item.Override]]));
  for (const behavior of [config.DefaultCacheBehavior, ...config.CacheBehaviors]) {
    const headers = custom(behavior.ResponseHeadersPolicyId);
    assert.deepEqual(headers['Permissions-Policy'], [PERMISSIONS_POLICY, true]);
    assert.deepEqual(headers['Cross-Origin-Opener-Policy'], ['same-origin', true]);
    assert.equal(policies[behavior.ResponseHeadersPolicyId.Ref].SecurityHeadersConfig.ContentTypeOptions.Override, true);
    // Custom headers reach error responses too: only the hashed-asset policy may pass the origin's immutable header through.
    if (behavior.PathPattern === '/assets/*') assert.equal(headers['Cache-Control'], undefined);
    else assert.deepEqual(headers['Cache-Control'], ['no-cache', true], `${behavior.PathPattern ?? 'default'} overrides the immutable object metadata`);
  }
  assert.doesNotMatch(PERMISSIONS_POLICY, /clipboard/, 'the SdI readiness page copies URLs to the clipboard');
});

test('every App Lambda, the asset deployer included, logs to a group with retention', () => {
  const groups = Object.fromEntries(ofType(app, 'AWS::Logs::LogGroup'));
  for (const [id, fn] of ofType(app, 'AWS::Lambda::Function')) {
    const group = groups[fn.Properties.LoggingConfig?.LogGroup?.Ref];
    assert.ok(group, `${id} writes to a stack-owned log group instead of a never-expiring /aws/lambda one`);
    assert.equal(group.Properties.RetentionInDays, 30, id);
  }
});

test('reserved concurrency: API 60, ops 2, and at most 150 across every OpenFatture function (SEC-05)', () => {
  const functions = Object.values(templates).flatMap(template => ofType((template as { Resources: Resources }).Resources, 'AWS::Lambda::Function'));
  const reserved = Object.fromEntries(functions.map(([id, fn]) => [id.replace(/[0-9A-F]{8}$/, ''), fn.Properties.ReservedConcurrentExecutions]));
  assert.equal(reserved.Api, RESERVED_CONCURRENCY.api);
  assert.equal(reserved.Ops, RESERVED_CONCURRENCY.ops);
  assert.ok(Object.values(reserved).reduce((sum, value) => sum + (value ?? 0), 0) <= RESERVED_CONCURRENCY_CEILING);
  // Only CDK's own deploy-time providers (the asset deployer, the default security group restriction) run unreserved.
  for (const [id, value] of Object.entries(reserved)) if (value === undefined) assert.match(id, /^Custom/, `${id} needs reserved concurrency (plan §4.9)`);
});

test('the ops Lambda runs daily with a read-only role and reports the SdI TEST pin expiry in a dry run', async () => {
  const [[opsId, ops]] = ofType(app, 'AWS::Lambda::Function').filter(([id]) => id.startsWith('Ops'));
  const [[, rule]] = ofType(app, 'AWS::Events::Rule');
  assert.equal(rule.Properties.ScheduleExpression, 'cron(0 6 * * ? *)');
  assert.deepEqual(rule.Properties.Targets.map((target: any) => target.Arn), [{ 'Fn::GetAtt': [opsId, 'Arn'] }]);
  const [[, invokeConfig]] = ofType(app, 'AWS::Lambda::EventInvokeConfig');
  assert.equal(invokeConfig.Properties.MaximumRetryAttempts, 0, 'a failed run does not publish its notices twice');
  const roleRef = ops.Properties.Role['Fn::GetAtt'][0];
  const statements = ofType(app, 'AWS::IAM::Policy').filter(([, policy]) => policy.Properties.Roles.some((role: any) => role.Ref === roleRef)).flatMap(([, policy]) => policy.Properties.PolicyDocument.Statement);
  assert.deepEqual(statements.map((statement: any) => statement.Action).flat().sort(), ['acm:DescribeCertificate', 'ce:GetCostAndUsage', 'ce:GetCostForecast', 'sns:Publish']);
  const env = ops.Properties.Environment.Variables;
  const report = await runDailyChecks({ dryRun: true, now: '2026-11-30T06:00:00Z' }, { ...env, ALARM_TOPIC_ARN: 'arn:aws:sns:eu-south-1:111111111111:x' }, {
    describeCertificate: async () => ({ notAfter: new Date('2027-05-29T23:59:59Z'), status: 'ISSUED' }),
    costBetween: async () => 0, forecastBetween: async () => undefined,
    publish: async () => { throw new Error('a dry run never publishes'); }, emit: () => { throw new Error('a dry run never emits'); },
  });
  assert.deepEqual(report.expiry.map(item => [item.kind, item.label]), [
    ['sdi-test-peer-pin', `SdI TEST peer pin ${PIN.slice(0, 12)}`],
    ['acm-certificate', 'openfatture.com (CloudFront, us-east-1)'],
    ['acm-certificate', 'sdi.openfatture.com (SdI TEST server, imported, eu-south-1)'],
  ]);
  assert.deepEqual(report.expiry[0], { kind: 'sdi-test-peer-pin', label: `SdI TEST peer pin ${PIN.slice(0, 12)}`, id: PIN, notAfter: '2026-12-05T10:24:02Z', daysLeft: 5, level: 'critical', notify: true, detail: 'pinned in SDI_TEST_PEER_SHA256; rotate per infra/SDI-TEST-GATEWAY.md' });
});

const gateway = { sdiGateway: 'true', domainName: 'openfatture.com', hostedZoneId: 'Z1234567890', sdiServerCertificateArn: 'arn:aws:acm:eu-south-1:111111111111:certificate/12345678-1234-1234-1234-123456789abc', sdiTruststoreBucketName: 'offline-reviewed-ca', sdiTruststoreKey: 'sdi/test/trust/ca.pem', sdiTruststoreVersion: 'v1', sdiTestPeerSha256: `${'ab'.repeat(32)},${'cd'.repeat(32)}`, sdiProviderContext: 'offline' };
function checks(values: Record<string, unknown>) {
  const read = (name: string) => values[name];
  return deploymentExpiryChecks(read, undefined, deploymentSdiGateway(read, 'eu-south-1', '111111111111'));
}

test('pin expiry context names configured pins with UTC timestamps, and once one pin has a date every pin needs one', () => {
  const both = `${'ab'.repeat(32)}=2026-12-05T10:24:02Z,${'cd'.repeat(32)}=2027-06-01T00:00:00Z`;
  assert.deepEqual(checks({ ...gateway, sdiTestPeerNotAfter: both }).pins.map(pin => [pin.sha256.slice(0, 2), pin.notAfter]), [['ab', '2026-12-05T10:24:02Z'], ['cd', '2027-06-01T00:00:00Z']]);
  assert.deepEqual(checks(gateway).pins, [], 'without dates the pins are not monitored');
  assert.equal(checks(gateway).certificates[0].label, 'sdi.openfatture.com (SdI TEST server, imported, eu-south-1)');
  assert.throws(() => checks({ ...gateway, sdiTestPeerNotAfter: `${'ab'.repeat(32)}=2026-12-05T10:24:02Z` }), /every pin .* needs a notAfter/);
  assert.throws(() => checks({ ...gateway, sdiTestPeerNotAfter: `${both},${'ef'.repeat(32)}=2027-01-01T00:00:00Z` }), /not a pin in sdiTestPeerSha256/);
  for (const date of ['2026-12-05', '2026-13-05T10:24:02Z', '2026-12-05T10:24:02+01:00']) assert.throws(() => checks({ ...gateway, sdiTestPeerNotAfter: both.replace('2026-12-05T10:24:02Z', date) }), /UTC timestamp/);
  assert.throws(() => checks({ ...gateway, sdiTestPeerNotAfter: both.replace('=', '@') }), /<sha256>=<notAfter>/);
  assert.throws(() => deploymentExpiryChecks(name => (name === 'sdiTestPeerNotAfter' ? both : undefined)), /requires sdiGateway=true/);
  // The PR-06 list format (`<sha256>@<notAfter>`) carries the same dates, and must agree with the dedicated key.
  const config = deploymentSdiGateway(name => (gateway as Record<string, unknown>)[name], 'eu-south-1', '111111111111');
  const inline = (extra: Record<string, unknown>) => deploymentExpiryChecks(name => ({ ...gateway, sdiTestPeerSha256: `${'ab'.repeat(32)}@2026-12-05T10:24:02Z,${'CD:'.repeat(31)}CD@2027-06-01T00:00:00Z`, ...extra } as Record<string, unknown>)[name], undefined, config).pins;
  assert.deepEqual(inline({}).map(pin => pin.notAfter), ['2026-12-05T10:24:02Z', '2027-06-01T00:00:00Z']);
  assert.deepEqual(inline({ sdiTestPeerNotAfter: both }).map(pin => pin.notAfter), ['2026-12-05T10:24:02Z', '2027-06-01T00:00:00Z']);
  assert.throws(() => inline({ sdiTestPeerNotAfter: both.replace('2027-06-01', '2027-07-01') }), /conflicting notAfter/);
});

test('the alarms address is a single e-mail; dev synthesis needs none and keeps the App stack unprotected', () => {
  assert.equal(deploymentAlarmEmail(undefined), undefined);
  assert.equal(deploymentAlarmEmail('ops+alarms@example.invalid'), 'ops+alarms@example.invalid');
  for (const value of ['ops', 'a@b', 'a@example.invalid,b@example.invalid', 'a @example.invalid', true]) assert.throws(() => deploymentAlarmEmail(value), /single e-mail/);
  const webDirectory = mkdtempSync(path.join(os.tmpdir(), 'openfatture-ops-web-'));
  writeFileSync(path.join(webDirectory, 'index.html'), '<!doctype html><title>Openfatture</title>');
  const devApp = new App({ context: { stage: 'dev' } });
  const { application } = buildOpenfattureApp(devApp, { account: '111111111111', region: 'eu-south-1' }, { webDirectory, apiCode: inlineCode(), opsCode: inlineCode() });
  const dev = Template.fromStack(application);
  dev.hasResourceProperties('AWS::SNS::Topic', { TopicName: 'openfatture-dev-alarms' });
  dev.resourceCountIs('AWS::SNS::Subscription', 0);
  dev.resourceCountIs('AWS::Events::Rule', 1);
  assert.equal(application.terminationProtection, false);
  assert.deepEqual(JSON.parse(Object.values(dev.findResources('AWS::Lambda::Function')).find(fn => fn.Properties.Environment?.Variables?.EXPIRY_CHECKS)!.Properties.Environment.Variables.EXPIRY_CHECKS), { certificates: [], pins: [] });
});

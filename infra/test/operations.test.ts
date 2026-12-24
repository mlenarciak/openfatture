import assert from 'node:assert/strict';
import { test } from 'node:test';
import { App } from 'aws-cdk-lib';
import { cx_api } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { buildOpenfattureApp } from '../src/build-app.js';
import { PERMISSIONS_POLICY } from '../src/application-stack.js';
import { IMMUTABLE_CACHE_CONTROL, assetCacheHeadersCode } from '../src/asset-cache.js';
import { DEFAULT_MONTHLY_BUDGET_USD, METRIC_NAMESPACE, MISSED_RUN_HOURS, RESERVED_CONCURRENCY, RESERVED_CONCURRENCY_CEILING } from '../src/operations.js';
import { deploymentAlarmEmail, deploymentExpiryChecks } from '../src/ops-context.js';
import { deploymentSdiGateway } from '../src/sdi-gateway-config.js';
import { runDailyChecks } from '../../apps/api/src/ops/daily.js';
import { reservedConcurrency, reservedConcurrencyViolations } from './support/reserved-concurrency.js';
import { inlineCode, synthProfile } from './support/synth-profile.js';
import { siteFixture } from './support/site.js';

type Resources = Record<string, { Type: string; Properties?: any; Metadata?: Record<string, unknown>; DependsOn?: string[]; DeletionPolicy?: string; UpdateReplacePolicy?: string }>;
const APP = 'Openfatture-prod-App';
const { assembly, templates, profile } = synthProfile();
const app = (templates[APP] as { Resources: Resources }).Resources;
const ofType = (resources: Resources, type: string) => Object.entries(resources).filter(([, resource]) => resource.Type === type);
const CACHING_DISABLED = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad';
const PIN = 'db2b0ae3022a5513a5b8dadc22fa876ac4e2d5633223d8c358ec0b5472edeeea';

test('the production App stack has termination protection and every alarm notifies the fixed-name topic', () => {
  assert.equal(assembly.getStackByName(APP).terminationProtection, true);
  const [[topicId, topic]] = ofType(app, 'AWS::SNS::Topic');
  assert.equal(topic.Properties.TopicName, 'openfatture-prod-alarms');
  const [[subscriptionId, subscription]] = ofType(app, 'AWS::SNS::Subscription').filter(([, item]) => item.Properties.Protocol === 'email');
  assert.deepEqual(subscription.Properties, { Endpoint: 'alarms@example.invalid', Protocol: 'email', TopicArn: { Ref: topicId } });
  assert.doesNotMatch(subscriptionId, /example|invalid/i, 'the address never reaches a logical ID, which saved diffs do not redact');
  const alarms = Object.entries(templates).flatMap(([stack, template]) => ofType((template as { Resources: Resources }).Resources, 'AWS::CloudWatch::Alarm').map(([id, alarm]) => [id, alarm, stack] as const));
  assert.deepEqual(alarms.map(([id]) => id.replace(/[0-9A-F]{8}$/, '')).sort(), ['AlarmDeliveryFailed', 'ApiErrors', 'ApiThrottles', 'ApiV1ServerErrors', 'CostForecast', 'CostMonthToDate', 'FatturapaWorkerErrors', 'FatturapaWorkerThrottles', 'HttpServerErrors', 'MailBounceRate', 'MailComplaintRate', 'OpsErrors', 'OpsMissedRun', 'OutboxDeadLetters',
    'ProviderWorkerErrors', 'ProviderWorkerLastLine', 'SchedulerErrors', 'SchedulerMissedRun', 'SdiHeld', 'SdiIngressFault', 'SdiIngressHealth', 'SdiQuarantine', 'SdiQueueAge', 'SdiReceiptDeadLetters', 'SdiReceiptErrors', 'SdiSenderErrors', 'SdiVerifierErrors', 'StreamFailuresDepth', 'StreamRouterIteratorAge', 'SweepDispatched', 'WebhookDeliveriesDeadLettersDepth', 'WebhookDeliveryErrors', 'WebhookDeliveryThrottles']);
  // The App alarms reference the topic; the Identity alarms (PR-07) reach it by its fixed name, never by a cross-stack reference.
  const target = (stack: string) => (stack === APP ? { Ref: topicId } : { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:sns:${profile.region}:${profile.account}:openfatture-prod-alarms`]] });
  for (const [id, alarm, stack] of alarms) {
    assert.deepEqual(alarm.Properties.AlarmActions, [target(stack)], `${id} has an alarm action`);
    assert.deepEqual(alarm.Properties.OKActions, [target(stack)], `${id} reports its recovery`);
    const [, italian, english] = /^IT: (.+) EN: (.+)$/.exec(alarm.Properties.AlarmDescription) ?? [];
    assert.ok(italian && english, `${id} tells the operator what happened in Italian and English`);
    assert.match(italian, /\b(leggi|ispeziona|apri|controlla)\b/, `${id} says where to look (IT)`);
    assert.match(english, /\b(read|inspect|open|check)\b/, `${id} says where to look (EN)`);
  }
  const byId = Object.fromEntries(alarms.map(([id, alarm]) => [id.replace(/[0-9A-F]{8}$/, ''), alarm.Properties]));
  // The alarms added by PR-04 have readable names; the three existing ones keep theirs (a new name would replace them).
  assert.deepEqual(['ApiThrottles', 'OpsErrors', 'OpsMissedRun', 'CostMonthToDate', 'CostForecast', 'ApiV1ServerErrors', 'FatturapaWorkerErrors', 'FatturapaWorkerThrottles'].map(id => byId[id].AlarmName),
    ['openfatture-prod-api-throttles', 'openfatture-prod-ops-errors', 'openfatture-prod-ops-missed-run', 'openfatture-prod-cost-month-to-date', 'openfatture-prod-cost-forecast', 'openfatture-prod-api-v1-server-errors', 'openfatture-prod-fatturapa-worker-errors', 'openfatture-prod-fatturapa-worker-throttles']);
  for (const id of ['ApiErrors', 'HttpServerErrors', 'OutboxDeadLetters']) assert.equal(byId[id].AlarmName, undefined, id);
  assert.match(byId.ApiThrottles.AlarmDescription, new RegExp(`\\(${RESERVED_CONCURRENCY.api}\\)`));
});

test('the production inbox and its delivery DLQ receive only TLS messages from the alarms topic', () => {
  const [[topic]] = ofType(app, 'AWS::SNS::Topic');
  const ref = (id: string) => ({ Ref: id });
  const attr = (id: string, field = 'Arn') => ({ 'Fn::GetAtt': [id, field] });
  const queues = ofType(app, 'AWS::SQS::Queue').filter(([id]) => id.startsWith('Alarm'));
  assert.equal(queues.length, 2);
  const outputs = (templates[APP] as { Outputs: Record<string, { Value: unknown }> }).Outputs;
  const policies: string[] = [];
  for (const [id, resource] of queues) {
    assert.deepEqual([resource.DeletionPolicy, resource.UpdateReplacePolicy], ['Retain', 'Retain']);
    const props = resource.Properties;
    assert.deepEqual([props.SqsManagedSseEnabled, props.MessageRetentionPeriod, props.ReceiveMessageWaitTimeSeconds], [true, 14 * 86400, 20]);
    assert.equal(props.RedrivePolicy, undefined, 'only a failed SNS delivery sends an item to the DLQ');
    const [policyId, policy] = ofType(app, 'AWS::SQS::QueuePolicy').find(([, candidate]) => candidate.Properties.Queues.some((item: any) => item.Ref === id))!;
    policies.push(policyId);
    assert.deepEqual(policy.Properties.Queues, [ref(id)]);
    const statements = policy.Properties.PolicyDocument.Statement;
    assert.equal(statements.length, 3);
    assert.deepEqual(statements.find((s: any) => s.Effect === 'Allow'), {
      Action: 'sqs:SendMessage', Effect: 'Allow', Principal: { Service: 'sns.amazonaws.com' }, Resource: attr(id),
      Condition: { ArnEquals: { 'aws:SourceArn': ref(topic) }, StringEquals: { 'aws:SourceAccount': ref('AWS::AccountId') } },
    });
    for (const [action, condition] of [
      ['sqs:*', { Bool: { 'aws:SecureTransport': 'false' } }],
      ['sqs:SendMessage', { ArnNotEquals: { 'aws:SourceArn': ref(topic) } }],
    ] as const) {
      assert.deepEqual(statements.find((s: any) => s.Effect === 'Deny' && s.Action === action),
        { Action: action, Condition: condition, Effect: 'Deny', Principal: { AWS: '*' }, Resource: attr(id) });
    }
    assert.deepEqual(outputs[id.slice(0, -8) + 'QueueUrl'].Value, ref(id));
  }
  const [inbox] = queues.find(([id]) => id.startsWith('AlarmInbox'))!;
  const [failures] = queues.find(([id]) => id.startsWith('AlarmDeliveryFailures'))!;
  const subscriptions = ofType(app, 'AWS::SNS::Subscription');
  assert.equal(subscriptions.length, 2);
  const [, sub] = subscriptions.find(([, s]) => s.Properties.Protocol === 'sqs')!;
  assert.deepEqual(sub.Properties, { TopicArn: ref(topic), Protocol: 'sqs', Endpoint: attr(inbox), RawMessageDelivery: false,
    RedrivePolicy: { deadLetterTargetArn: attr(failures) } });
  assert.deepEqual([...(sub.DependsOn ?? [])].sort(), policies.sort());
  const [, monitor] = ofType(app, 'AWS::Lambda::Function').find(([id]) => id.startsWith('Ops'))!;
  assert.deepEqual(monitor.Properties.Environment.Variables.ALARM_INBOX_ARN, attr(inbox));
  const [, alarm] = ofType(app, 'AWS::CloudWatch::Alarm').find(([id]) => id.startsWith('AlarmDeliveryFailed'))!;
  assert.deepEqual(alarm.Properties.Dimensions, [{ Name: 'QueueName', Value: attr(failures, 'QueueName') }]);
  assert.deepEqual([alarm.Properties.MetricName, alarm.Properties.Statistic, alarm.Properties.Threshold, alarm.Properties.EvaluationPeriods],
    ['ApproximateNumberOfMessagesVisible', 'Maximum', 1, 1]);
});

test('the cost alarms watch exactly the metrics the ops Lambda emits, at 80% and 100% of the budget', () => {
  const alarms = Object.fromEntries(ofType(app, 'AWS::CloudWatch::Alarm').map(([id, alarm]) => [id.replace(/[0-9A-F]{8}$/, ''), alarm.Properties]));
  const watched = (id: string) => (({ Namespace, MetricName, Dimensions, Statistic, Period, Threshold, ComparisonOperator, TreatMissingData }) => ({ Namespace, MetricName, Dimensions, Statistic, Period, Threshold, ComparisonOperator, TreatMissingData }))(alarms[id]);
  const common = { Namespace: METRIC_NAMESPACE, Dimensions: [{ Name: 'Stage', Value: 'prod' }], Statistic: 'Maximum', Period: 86_400, ComparisonOperator: 'GreaterThanOrEqualToThreshold', TreatMissingData: 'ignore' };
  assert.deepEqual(watched('CostMonthToDate'), { ...common, MetricName: 'CostMonthToDateUsd', Threshold: DEFAULT_MONTHLY_BUDGET_USD * 0.8 });
  assert.deepEqual(watched('CostForecast'), { ...common, MetricName: 'CostForecastUsd', Threshold: DEFAULT_MONTHLY_BUDGET_USD });
});

test('a monitor that stops running alarms: OpsMissedRun breaches on missing invocations over 25 hours', () => {
  const [[opsId]] = ofType(app, 'AWS::Lambda::Function').filter(([id]) => id.startsWith('Ops'));
  const [[, missed]] = ofType(app, 'AWS::CloudWatch::Alarm').filter(([id]) => id.startsWith('OpsMissedRun'));
  assert.deepEqual((({ Namespace, MetricName, Dimensions, Statistic, Period, EvaluationPeriods, DatapointsToAlarm, Threshold, ComparisonOperator, TreatMissingData }) => ({ Namespace, MetricName, Dimensions, Statistic, Period, EvaluationPeriods, DatapointsToAlarm, Threshold, ComparisonOperator, TreatMissingData }))(missed.Properties), {
    Namespace: 'AWS/Lambda', MetricName: 'Invocations', Dimensions: [{ Name: 'FunctionName', Value: { Ref: opsId } }], Statistic: 'Sum', Period: 3600,
    EvaluationPeriods: MISSED_RUN_HOURS, DatapointsToAlarm: MISSED_RUN_HOURS, Threshold: 1, ComparisonOperator: 'LessThanThreshold', TreatMissingData: 'breaching',
  });
  // CloudWatch allows up to 7 days of evaluation for periods of an hour or more; the window must outlast one day.
  assert.ok(MISSED_RUN_HOURS * 3600 > 86_400 && MISSED_RUN_HOURS * 3600 <= 604_800);
});

test('objects stay no-cache; only successful hashed responses become immutable, and the edge caches assets for a year', () => {
  const [[, distribution]] = ofType(app, 'AWS::CloudFront::Distribution');
  const config = distribution.Properties.DistributionConfig;
  assert.equal(config.DefaultCacheBehavior.CachePolicyId, CACHING_DISABLED);
  // Fail-safe: the S3 objects (index.html and config.json included) carry no-cache; a revert or a new behaviour stays safe.
  const bucketDeployments = ofType(app, 'Custom::CDKBucketDeployment');
  assert.equal(bucketDeployments.length, 2, 'the SPA and the docs');
  for (const [, bucketDeployment] of bucketDeployments) assert.deepEqual(bucketDeployment.Properties.SystemMetadata, { 'cache-control': 'no-cache' });
  const [[cacheId, cache]] = ofType(app, 'AWS::CloudFront::CachePolicy');
  const ttl = cache.Properties.CachePolicyConfig;
  assert.deepEqual([ttl.MinTTL, ttl.DefaultTTL, ttl.MaxTTL], [31_536_000, 31_536_000, 31_536_000], 'a minimum TTL above 0 caches despite the no-cache object metadata');
  assert.deepEqual(ttl.ParametersInCacheKeyAndForwardedToOrigin, {
    CookiesConfig: { CookieBehavior: 'none' }, HeadersConfig: { HeaderBehavior: 'none' }, QueryStringsConfig: { QueryStringBehavior: 'none' },
    EnableAcceptEncodingGzip: true, EnableAcceptEncodingBrotli: true,
  });
  assert.deepEqual(config.CacheBehaviors.map((behavior: any) => [behavior.PathPattern, behavior.CachePolicyId, behavior.Compress, behavior.TargetOriginId]),
    [['/assets/*', { Ref: cacheId }, true, config.DefaultCacheBehavior.TargetOriginId], ['/fonts/*', { Ref: cacheId }, true, config.DefaultCacheBehavior.TargetOriginId],
      // The docs' hashed bundles and search index (every docs deploy invalidates /docs/*), then the uncached docs pages.
      ['/docs/_astro/*', { Ref: cacheId }, true, config.DefaultCacheBehavior.TargetOriginId], ['/docs/pagefind/*', { Ref: cacheId }, true, config.DefaultCacheBehavior.TargetOriginId], ['/docs/*', CACHING_DISABLED, true, config.DefaultCacheBehavior.TargetOriginId]]);
  const [assets, fonts] = config.CacheBehaviors;
  const functions = Object.fromEntries(ofType(app, 'AWS::CloudFront::Function'));
  assert.deepEqual(assets.FunctionAssociations.map((association: any) => association.EventType), ['viewer-response']);
  const immutable = functions[assets.FunctionAssociations[0].FunctionARN['Fn::GetAtt'][0]];
  assert.equal(immutable.Properties.FunctionCode, assetCacheHeadersCode());
  assert.equal(fonts.FunctionAssociations, undefined);
  // The function runs only on what it is meant to: a 200 (or 304) becomes immutable, an error keeps the origin header.
  const run = (statusCode: number) => new Function('event', `${assetCacheHeadersCode()}\nreturn handler(event);`)({ response: { statusCode, headers: { 'cache-control': { value: 'no-cache' } } } }).headers['cache-control'].value;
  assert.deepEqual([200, 304, 403, 404, 500].map(run), [IMMUTABLE_CACHE_CONTROL, IMMUTABLE_CACHE_CONTROL, 'no-cache', 'no-cache', 'no-cache']);
  const policies = Object.fromEntries(ofType(app, 'AWS::CloudFront::ResponseHeadersPolicy').map(([id, policy]) => [id, policy.Properties.ResponseHeadersPolicyConfig]));
  const custom = (ref: { Ref: string }) => Object.fromEntries(policies[ref.Ref].CustomHeadersConfig.Items.map((item: any) => [item.Header, [item.Value, item.Override]]));
  for (const behavior of [config.DefaultCacheBehavior, ...config.CacheBehaviors]) {
    const headers = custom(behavior.ResponseHeadersPolicyId);
    assert.deepEqual(headers['Permissions-Policy'], [PERMISSIONS_POLICY, true]);
    assert.deepEqual(headers['Cross-Origin-Opener-Policy'], ['same-origin', true]);
    assert.equal(policies[behavior.ResponseHeadersPolicyId.Ref].SecurityHeadersConfig.ContentTypeOptions.Override, true);
    // Custom headers reach error responses too: the hashed-asset policy never sets Cache-Control, the function does.
    if (behavior.PathPattern === '/assets/*') assert.equal(headers['Cache-Control'], undefined);
    else assert.deepEqual(headers['Cache-Control'], ['no-cache', true], `${behavior.PathPattern ?? 'default'} keeps no-cache as defence in depth`);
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

test('reserved concurrency: API 60, fatturapa worker 20, ops 2, the Cognito triggers 5, stream router 5, scheduler 2, provider worker 5, webhook delivery 10, and at most 150 across every OpenFatture function (SEC-05)', () => {
  const { functions, total, unreserved } = reservedConcurrency(templates as any);
  const byKey = Object.fromEntries(functions.map(fn => [fn.key.replace(/[0-9A-F]{8}$/, ''), fn.reserved]));
  assert.equal(byKey[`${APP}/Api`], RESERVED_CONCURRENCY.api);
  assert.equal(byKey[`${APP}/FatturapaWorker`], RESERVED_CONCURRENCY.fatturapaWorker);
  assert.equal(byKey[`${APP}/Ops`], RESERVED_CONCURRENCY.ops);
  assert.equal(byKey[`${APP}/StreamRouter`], RESERVED_CONCURRENCY.streamRouter);
  assert.equal(byKey[`${APP}/Scheduler`], RESERVED_CONCURRENCY.scheduler);
  assert.equal(byKey[`${APP}/WebhookDelivery`], RESERVED_CONCURRENCY.webhookDelivery);
  assert.equal(byKey[`${APP}/ProviderWorker`], RESERVED_CONCURRENCY.providerWorker);
  assert.equal(byKey['Openfatture-prod-Identity/PreSignUp'], RESERVED_CONCURRENCY.preSignUp);
  assert.equal(byKey['Openfatture-prod-Identity/CustomMessage'], RESERVED_CONCURRENCY.customMessage);
  assert.equal(RESERVED_CONCURRENCY.preSignUp + RESERVED_CONCURRENCY.customMessage, 5, 'plan §4.9: triggers 5');
  assert.deepEqual(RESERVED_CONCURRENCY, { api: 60, fatturapaWorker: 20, ops: 2, preSignUp: 3, customMessage: 2, streamRouter: 5, scheduler: 2, recurringDrafts: 1, providerWorker: 5, webhookDelivery: 10, webhookAlerts: 1, sdiSender: 3, sdiReceipts: 4, sdiSignature: 4 });
  assert.equal(total, RESERVED_CONCURRENCY.api + RESERVED_CONCURRENCY.fatturapaWorker + RESERVED_CONCURRENCY.ops + 5 + RESERVED_CONCURRENCY.streamRouter + RESERVED_CONCURRENCY.scheduler + RESERVED_CONCURRENCY.providerWorker + RESERVED_CONCURRENCY.webhookDelivery + RESERVED_CONCURRENCY.sdiSender + RESERVED_CONCURRENCY.sdiReceipts + RESERVED_CONCURRENCY.sdiSignature);
  assert.deepEqual(unreserved, []);
  assert.deepEqual(reservedConcurrencyViolations(templates as any, RESERVED_CONCURRENCY_CEILING), []);
});

test('the SEC-05 check counts same-named functions in different stacks and exempts only the CDK providers', () => {
  const fn = (reserved?: number) => ({ Type: 'AWS::Lambda::Function', Properties: reserved === undefined ? {} : { ReservedConcurrentExecutions: reserved } });
  const stacks = (identityWorker: number) => ({
    'Openfatture-prod-Identity': { Resources: { WorkerA1B2C3D4: fn(identityWorker) } },
    'Openfatture-prod-App': { Resources: { WorkerA1B2C3D4: fn(identityWorker), ApiF70053CD: fn(60), CustomCDKBucketDeployment8693BB64968944B69AAFB0CC9EB8756C81C01536: fn() } },
  });
  assert.equal(reservedConcurrency(stacks(50)).total, 160, 'the same logical ID in two stacks counts twice');
  assert.deepEqual(reservedConcurrencyViolations(stacks(50), RESERVED_CONCURRENCY_CEILING), ['reserved concurrency 160 exceeds 150']);
  assert.deepEqual(reservedConcurrencyViolations({ App: { Resources: { A: fn(91), B: fn(60) } } }, RESERVED_CONCURRENCY_CEILING), ['reserved concurrency 151 exceeds 150']);
  assert.deepEqual(reservedConcurrencyViolations({ App: { Resources: { A: fn(150) } } }, RESERVED_CONCURRENCY_CEILING), []);
  assert.deepEqual(reservedConcurrencyViolations({ App: { Resources: { CustomersSyncE5F6A7B8: fn(), CustomCDKBucketDeploymentE5F6A7B8: fn(), CustomVpcRestrictDefaultSGCustomResourceProviderHandlerDC833E5E: fn() } } }, RESERVED_CONCURRENCY_CEILING),
    ['App/CustomersSyncE5F6A7B8 needs reserved concurrency (plan §4.9)', 'App/CustomCDKBucketDeploymentE5F6A7B8 needs reserved concurrency (plan §4.9)']);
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
  assert.deepEqual(statements.map((statement: any) => statement.Action).flat().sort(), ['acm:DescribeCertificate', 'ce:GetCostAndUsage', 'ce:GetCostForecast', 'ce:ListCostAllocationTags', 'sns:ListSubscriptionsByTopic', 'sns:Publish']);
  const [[topicId]] = ofType(app, 'AWS::SNS::Topic');
  for (const action of ['sns:Publish', 'sns:ListSubscriptionsByTopic']) assert.deepEqual(statements.find((statement: any) => statement.Action === action).Resource, { Ref: topicId }, `${action} only on the alarms topic`);
  // The api.<domain> certificate is created in-stack (PR-10): its ARN reaches EXPIRY_CHECKS as a reference.
  const [[certificateId]] = ofType(app, 'AWS::CertificateManager::Certificate');
  const API_CERTIFICATE = 'arn:aws:acm:eu-south-1:111111111111:certificate/00000000-0000-4000-8000-000000000000';
  const joined = ops.Properties.Environment.Variables.EXPIRY_CHECKS['Fn::Join'];
  assert.deepEqual(joined[1].filter((part: unknown) => typeof part !== 'string'), [{ Ref: certificateId }]);
  const env = { ...ops.Properties.Environment.Variables, EXPIRY_CHECKS: joined[1].map((part: unknown) => typeof part === 'string' ? part : API_CERTIFICATE).join(joined[0]) };
  assert.deepEqual([env.COST_TAG_KEY, env.COST_TAG_VALUE, env.COST_STAGE_TAG_KEY, env.STAGE, env.ALARM_SUBSCRIPTION_EXPECTED], ['Application', 'openfatture', 'Environment', 'prod', 'true']);
  assert.match(env.COST_ACCOUNT_ID, /^\d{12}$/, 'the budget counts this account only');
  const filters: unknown[] = [];
  const report = await runDailyChecks({ dryRun: true, now: '2026-11-30T06:00:00Z' }, { ...env, ALARM_TOPIC_ARN: 'arn:aws:sns:eu-south-1:111111111111:x' }, {
    describeCertificate: async () => ({ notAfter: new Date('2027-05-29T23:59:59Z'), status: 'ISSUED' }),
    costBetween: async (_start, _end, filter) => { filters.push(filter); return 0; }, forecastBetween: async () => undefined, inactiveCostTags: async () => [],
    alarmSubscriptions: async () => ({ confirmed: 2, pending: 0, confirmedEmail: 1, pendingEmail: 0, inboxConfirmed: true }),
    publish: async () => { throw new Error('a dry run never publishes'); }, emit: () => { throw new Error('a dry run never emits'); },
  });
  assert.deepEqual(report.errors, []);
  assert.deepEqual((filters[0] as any).And.map((part: any) => part.Tags?.Values[0] ?? part.Dimensions.Values[0]), ['openfatture', 'prod', env.COST_ACCOUNT_ID]);
  assert.deepEqual(report.expiry.map(item => [item.kind, item.label]), [
    ['sdi-test-peer-pin', `SdI TEST peer pin ${PIN.slice(0, 12)}`],
    ['sdi-production-pin', 'SdI production peer 67d92fce03fb'],
    ['sdi-production-pin', 'SdI production client 605bbbc0cbd9'],
    ['acm-certificate', 'openfatture.com (CloudFront, us-east-1)'],
    ['acm-certificate', 'sdi.openfatture.com (SdI TEST server, imported, eu-south-1)'],
    ['acm-certificate', 'api.openfatture.com (API Gateway, eu-south-1)'],
  ]);
  assert.deepEqual({ ...report.expiry[0], detail: undefined }, { kind: 'sdi-test-peer-pin', label: `SdI TEST peer pin ${PIN.slice(0, 12)}`, id: PIN, notAfter: '2029-12-02T16:08:18Z', daysLeft: 1098, level: 'ok', notify: false, detail: undefined });
  assert.match(report.expiry[0].detail!, /^IT: .+infra\/SDI-TEST-GATEWAY\.md.+ EN: .+infra\/SDI-TEST-GATEWAY\.md/);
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
  // The context accepts upper-case certificate IDs; the Lambda and IAM get the lower-case ARN, never a runtime rejection.
  const upper = checks({ ...gateway, sdiServerCertificateArn: gateway.sdiServerCertificateArn.replace('12345678-1234-1234-1234-123456789abc', '1CD10045-FA13-4A9E-8CC9-18E8B0DB43C4') });
  assert.equal(upper.certificates[0].arn, 'arn:aws:acm:eu-south-1:111111111111:certificate/1cd10045-fa13-4a9e-8cc9-18e8b0db43c4');
  assert.throws(() => checks({ ...gateway, sdiTestPeerNotAfter: `${'ab'.repeat(32)}=2026-12-05T10:24:02Z` }), /every pin .* needs a notAfter .*\(missing: cdcdcdcdcdcd…\)/);
  // openssl x509 -fingerprint -sha256 prints colon-separated upper case: both keys accept it.
  const openssl = (hex: string) => hex.toUpperCase().match(/../g)!.join(':');
  assert.deepEqual(checks({ ...gateway, sdiTestPeerNotAfter: `${openssl('ab'.repeat(32))}=2026-12-05T10:24:02Z,${'cd'.repeat(32)}=2027-06-01T00:00:00Z` }).pins.map(pin => pin.sha256), ['ab'.repeat(32), 'cd'.repeat(32)]);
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
  const site = siteFixture('ops-web');
  const devApp = new App({ context: { stage: 'dev' } });
  const { application } = buildOpenfattureApp(devApp, { account: '111111111111', region: 'eu-south-1' }, { ...site, apiCode: inlineCode(), opsCode: inlineCode(), workerCode: inlineCode(), eventsCode: inlineCode() });
  const dev = Template.fromStack(application);
  dev.hasResourceProperties('AWS::SNS::Topic', { TopicName: 'openfatture-dev-alarms' });
  dev.resourceCountIs('AWS::SNS::Subscription', 0);
  assert.ok(!Object.keys(dev.toJSON().Resources).some(id => /^Alarm(Inbox|Delivery)/.test(id)));
  dev.resourceCountIs('AWS::Events::Rule', 1);
  // Not silent: synthesis prints that alarms reach nobody (an info, so `cdk synth --strict` still passes in CI).
  const messages = devApp.synth().getStackArtifact(application.artifactId).messages;
  assert.deepEqual(messages.filter(message => /alarmEmail/.test(String(message.entry.data))).map(message => [message.level, message.id]), [[cx_api.SynthesisMessageLevel.INFO, '/Openfatture-dev-App/Alarms']]);
  assert.equal(application.terminationProtection, false);
  const devEnv = Object.values(dev.findResources('AWS::Lambda::Function')).find(fn => fn.Properties.Environment?.Variables?.EXPIRY_CHECKS)!.Properties.Environment.Variables;
  assert.deepEqual(JSON.parse(devEnv.EXPIRY_CHECKS), { certificates: [], pins: [] });
  assert.deepEqual([devEnv.STAGE, devEnv.ALARM_SUBSCRIPTION_EXPECTED, devEnv.COST_ACCOUNT_ID], ['dev', 'false', '111111111111']);
});

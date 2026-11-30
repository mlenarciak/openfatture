import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { App, aws_apigateway as restapigw, aws_apigatewayv2 as apigw, aws_codebuild as codebuild, aws_ec2 as ec2, aws_ecs as ecs, aws_iam as iam, aws_lambda as lambda, aws_logs as logs } from 'aws-cdk-lib';
import { ApplicationStack } from '../src/application-stack.js';
import { buildOpenfattureApp } from '../src/build-app.js';
import { DataStack } from '../src/data-stack.js';
import { arnLike, dataKeyLogGroupNamePatterns, stackPrefix, type Stage } from '../src/log-groups.js';
import { PROTECTED_RESOURCES, stackRole } from '../src/protected.js';
import { synthProfile } from './support/synth-profile.js';
import { dataKeyPolicy, generatedName, logGroupUses, type Env, type Template } from './support/log-groups.js';

const DATA_KEY = PROTECTED_RESOURCES.find(entry => entry.id === 'DataKey')!.deployedLogicalId!;
const tmp = (prefix: string) => mkdtempSync(path.join(os.tmpdir(), `openfatture-${prefix}-`));
const inlineApi = () => lambda.Code.fromInline('exports.handler=async()=>({statusCode:200,body:"ok"})');
const webDirectory = tmp('log-groups-web');
writeFileSync(path.join(webDirectory, 'index.html'), '<!doctype html><title>Openfatture</title>');

/** The dev stage, synthesized from plain context (it has no deploy profile and no SdI TEST stack). */
function synthDev(mutate?: (stacks: ReturnType<typeof buildOpenfattureApp>) => void) {
  const app = new App({ outdir: tmp('dev-synth'), context: { stage: 'dev' } });
  const stacks = buildOpenfattureApp(app, { account: '111111111111', region: 'eu-south-1' }, { webDirectory, apiCode: inlineApi(), opsCode: inlineApi() });
  mutate?.(stacks);
  return Object.fromEntries(app.synth().stacks.map(stack => [stack.stackName, stack.template as Template]));
}

const prod = synthProfile();
const prodEnv: Env = { account: prod.profile.account, region: prod.profile.region };
const devEnv: Env = { account: '111111111111', region: 'eu-south-1' };
const stages: Array<{ stage: Stage; env: Env; templates: Record<string, Template> }> = [
  { stage: 'prod', env: prodEnv, templates: prod.templates as Record<string, Template> },
  { stage: 'dev', env: devEnv, templates: synthDev() },
];
const logArn = (env: Env, name: string) => `arn:aws:logs:${env.region}:${env.account}:log-group:${name}`;
const dataTemplate = (stage: Stage, templates: Record<string, Template>) => templates[`${stackPrefix(stage)}Data`]!;

/** Log groups of the synthesized stacks that the DataKey's CloudWatch Logs condition would refuse. */
function unmatched(stage: Stage, env: Env, templates: Record<string, Template>) {
  const { patterns } = dataKeyPolicy(`${stackPrefix(stage)}Data`, dataTemplate(stage, templates), DATA_KEY, env);
  const uses = Object.entries(templates).flatMap(([stack, template]) => logGroupUses(stack, template, env));
  return { uses, refused: uses.filter(use => !patterns.some(pattern => arnLike(pattern, use.arn))) };
}

/** The whole DataKey policy: the account root statement and one CloudWatch Logs statement, field by field. */
function assertDataKeyPolicy(stage: Stage, env: Env, template: Template) {
  const { statements, logsStatements, patterns } = dataKeyPolicy(`${stackPrefix(stage)}Data`, template, DATA_KEY, env);
  const logsStatement = {
    Effect: 'Allow', Principal: { Service: `logs.${env.region}.amazonaws.com` },
    Action: ['kms:Encrypt*', 'kms:Decrypt*', 'kms:ReEncrypt*', 'kms:GenerateDataKey*', 'kms:Describe*'], Resource: '*',
    Condition: { ArnLike: { 'kms:EncryptionContext:aws:logs:arn': [logArn(env, `Openfatture-${stage}-*`), logArn(env, `/aws/lambda/Openfatture-${stage}-*`)] } },
  };
  assert.deepEqual(statements, [{ Effect: 'Allow', Principal: { AWS: `arn:aws:iam::${env.account}:root` }, Action: 'kms:*', Resource: '*' }, logsStatement], 'the DataKey policy is the root statement and one CloudWatch Logs statement');
  assert.deepEqual(logsStatements, [logsStatement], 'no other statement names CloudWatch Logs in its principal or condition');
  assert.deepEqual(patterns, dataKeyLogGroupNamePatterns(stage).map(name => logArn(env, name)));
  return patterns;
}

test('IAM ArnLike semantics: parts match separately, case-sensitively, with * and ?', () => {
  const pattern = 'arn:aws:logs:eu-south-1:111111111111:log-group:Openfatture-prod-*';
  assert.ok(arnLike(pattern, 'arn:aws:logs:eu-south-1:111111111111:log-group:Openfatture-prod-App-ApiLogs3D05D88B-kjNo3gjk5zU1'));
  assert.ok(arnLike('arn:aws:logs:eu-south-1:111111111111:log-group:/aws/lambda/Openfatture-prod-*', 'arn:aws:logs:eu-south-1:111111111111:log-group:/aws/lambda/Openfatture-prod-App-ApiF70053CD-pYOi7oXyz1X9'));
  assert.ok(arnLike('arn:aws:logs:eu-south-1:11111111111?:log-group:*', 'arn:aws:logs:eu-south-1:111111111112:log-group:x'));
  assert.ok(!arnLike(pattern, 'arn:aws:logs:eu-south-1:111111111111:log-group:openfatture-prod-App-ApiLogs'), 'case-sensitive');
  assert.ok(!arnLike('arn:aws:logs:*:111111111111:log-group:a', 'arn:aws:logs:eu-south-1:111111111111:log-group:b'));
  assert.ok(!arnLike(pattern, 'not-an-arn'));
  assert.equal(generatedName('Openfatture-prod-SdiTest', 'CustomVpcRestrictDefaultSGCustomResourceProviderHandlerDC833E5E', 64).length, 64);
  assert.ok(generatedName('Openfatture-prod-SdiTest', 'CustomVpcRestrictDefaultSGCustomResourceProviderHandlerDC833E5E', 64).startsWith('Openfatture-prod-SdiTest-CustomVpc'));
});

for (const { stage, env, templates } of stages) {
  test(`${stage}: the DataKey lets CloudWatch Logs use it only for ${stackPrefix(stage)}* log groups (ARCH-08)`, () => {
    const patterns = assertDataKeyPolicy(stage, env, dataTemplate(stage, templates));
    assert.ok(!patterns.some(pattern => pattern.endsWith(':log-group:*')), 'no account-wide log-group wildcard');
    const other = stage === 'prod' ? 'dev' : 'prod';
    for (const name of ['other-application-logs', '/aws/lambda/other-function', `Openfatture-${other}-App-ApiLogs3D05D88B-kjNo3gjk5zU1`, `/aws/lambda/Openfatture-${other}-App-ApiF70053CD-pYOi7oXyz1X9`, `openfatture-${stage}-App-ApiLogs`, `Openfatture-${stage}x-App-ApiLogs`, `/aws/apigateway/Openfatture-${stage}-App`, `/aws/lambda/x/Openfatture-${stage}-App`]) {
      assert.ok(!patterns.some(pattern => arnLike(pattern, logArn(env, name))), `${name} is refused`);
    }
    for (const foreign of [{ ...env, account: '222222222222' }, { ...env, region: 'eu-west-1' }]) {
      assert.ok(!patterns.some(pattern => arnLike(pattern, logArn(foreign, `Openfatture-${stage}-App-ApiLogs3D05D88B-kjNo3gjk5zU1`))), 'another account or Region is refused');
    }
  });

  test(`${stage}: every log group of every stack, including implicit Lambda groups, matches the DataKey condition`, () => {
    for (const stack of Object.keys(templates)) {
      assert.ok(stackRole(stack), `${stack} is one of the Openfatture-<stage>-{Data,Identity,App,SdiTest} stacks`);
      assert.ok(stack.startsWith(stackPrefix(stage)), `${stack} starts with ${stackPrefix(stage)}, the prefix of its generated names`);
    }
    const { uses, refused } = unmatched(stage, env, templates);
    assert.deepEqual(refused, [], 'log groups outside the DataKey pattern');
    const kinds = uses.map(use => use.source);
    assert.ok(kinds.some(source => /^ApiLogs[0-9A-F]{8}$/.test(source)) && kinds.some(source => /^AccessLogs[0-9A-F]{8}$/.test(source)), 'the API and access log groups are enumerated');
    assert.ok(kinds.some(source => source.endsWith('AccessLogSettings.DestinationArn')), 'the access-log destination of the HTTP API stage is enumerated');
    // Every Lambda function's group is enumerated: its LoggingConfig.LogGroup, or else its implicit /aws/lambda/ group.
    const functions = Object.entries(templates).flatMap(([stack, template]) => Object.entries(template.Resources ?? {}).filter(([, resource]) => resource.Type === 'AWS::Lambda::Function').map(([id]) => ({ stack, id })));
    assert.ok(functions.length > 0, 'the stacks have Lambda functions');
    for (const { stack, id } of functions) {
      assert.ok(uses.some(use => use.stack === stack && (use.source === `${id}.LoggingConfig.LogGroup` || use.source === `${id} (implicit Lambda group)`)), `${stack}/${id}: its log group is enumerated`);
    }
    // The SdI TEST stack's CDK custom-resource provider writes to its implicit group (the dev stage has no such function).
    if (stage === 'prod') assert.ok(kinds.some(source => source.endsWith('(implicit Lambda group)')), 'implicit Lambda groups are enumerated');
    if (stage === 'prod') assert.ok(kinds.some(source => /^ReceiverLogs[0-9A-F]{8}$/.test(source)) && kinds.some(source => source.endsWith('awslogs-group')), 'the SdI TEST receiver group is enumerated');
  });
}

test('the DataKey-encrypted groups deployed in production keep matching after the change', () => {
  const { patterns } = dataKeyPolicy('Openfatture-prod-Data', dataTemplate('prod', prod.templates as Record<string, Template>), DATA_KEY, prodEnv);
  // Physical names in the production account (read-only live-state inventory of 2026-11-30).
  for (const name of ['Openfatture-prod-App-ApiLogs3D05D88B-kjNo3gjk5zU1', 'Openfatture-prod-App-AccessLogs8B620ECA-CJZQ1LgfAL7m', '/aws/lambda/Openfatture-prod-App-ApiF70053CD-pYOi7oXyz1X9']) {
    assert.ok(patterns.some(pattern => arnLike(pattern, logArn(prodEnv, name))), `${name} still matches`);
  }
  const app = prod.templates['Openfatture-prod-App'] as Template;
  for (const id of ['ApiLogs3D05D88B', 'AccessLogs8B620ECA']) {
    const group = app.Resources![id]!;
    assert.equal(group.Properties?.LogGroupName, undefined, `${id} keeps its generated name (a fixed name would replace the retained group)`);
    assert.deepEqual(group.Properties?.KmsKeyId, { 'Fn::ImportValue': 'Openfatture-prod-Data:ExportsOutputFnGetAttDataKey17AFBB84ArnCE2A1BC6' }, `${id} stays encrypted with the DataKey`);
  }
});

test('the check refuses log groups named or referenced outside the pattern, wherever a resource names them', () => {
  const arn = (name: string, account = devEnv.account) => `arn:aws:logs:${devEnv.region}:${account}:log-group:${name}`;
  const templates = synthDev(({ application }) => {
    new logs.LogGroup(application, 'LegacyLogs', { logGroupName: 'legacy-application-logs' });
    new lambda.Function(application, 'Renamed', { functionName: 'renamed-function', runtime: lambda.Runtime.NODEJS_24_X, handler: 'index.handler', code: inlineApi() });
    new lambda.Function(application, 'Generated', { runtime: lambda.Runtime.NODEJS_24_X, handler: 'index.handler', code: inlineApi() });
    new apigw.CfnStage(application, 'LegacyStage', { apiId: 'api', stageName: 'legacy', accessLogSettings: { destinationArn: arn('legacy-access-logs'), format: '$context.requestId' } });
    new apigw.CfnStage(application, 'ForeignStage', { apiId: 'api', stageName: 'foreign', accessLogSettings: { destinationArn: arn('Openfatture-dev-foreign', '222222222222'), format: '$context.requestId' } });
    new restapigw.CfnStage(application, 'FirehoseStage', { restApiId: 'api', accessLogSetting: { destinationArn: `arn:aws:firehose:${devEnv.region}:${devEnv.account}:deliverystream/amazon-apigateway-logs` } });
    new ec2.CfnFlowLog(application, 'FlowLog', { resourceId: 'vpc-0123456789abcdef0', resourceType: 'VPC', trafficType: 'ALL', logDestinationType: 'cloud-watch-logs', logDestination: arn('vpc-flow'), deliverLogsPermissionArn: `arn:aws:iam::${devEnv.account}:role/flow-logs` });
    new ecs.CfnCluster(application, 'ExecCluster', { configuration: { executeCommandConfiguration: { logging: 'OVERRIDE', logConfiguration: { cloudWatchLogGroupName: 'ecs-exec-logs' } } } });
    new codebuild.CfnProject(application, 'Build', {
      artifacts: { type: 'NO_ARTIFACTS' }, environment: { computeType: 'BUILD_GENERAL1_SMALL', image: 'aws/codebuild/standard:7.0', type: 'LINUX_CONTAINER' },
      serviceRole: `arn:aws:iam::${devEnv.account}:role/build`, source: { type: 'NO_SOURCE', buildSpec: 'version: 0.2' }, logsConfig: { cloudWatchLogs: { status: 'ENABLED', groupName: 'codebuild-logs' } },
    });
    // A policy that grants on a log group is not a log group anything writes to.
    new iam.CfnManagedPolicy(application, 'Grants', { policyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 'logs:PutLogEvents', Resource: `${arn('granted-elsewhere')}:*` }] } });
  });
  const { refused } = unmatched('dev', devEnv, templates);
  const strip = (source: string) => source.replace(/^([A-Za-z]+?)[0-9A-F]{8}(?=[. ]|$)/, '$1');
  assert.deepEqual(refused.map(use => `${strip(use.source)} ${use.arn}`).sort(), [
    `Build.LogsConfig.CloudWatchLogs.GroupName ${arn('codebuild-logs')}`,
    `ExecCluster.Configuration.ExecuteCommandConfiguration.LogConfiguration.CloudWatchLogGroupName ${arn('ecs-exec-logs')}`,
    `FlowLog.LogDestination ${arn('vpc-flow')}`,
    `ForeignStage.AccessLogSettings.DestinationArn ${arn('Openfatture-dev-foreign', '222222222222')}`,
    `LegacyLogs ${arn('legacy-application-logs')}`,
    `LegacyStage.AccessLogSettings.DestinationArn ${arn('legacy-access-logs')}`,
    `Renamed (implicit Lambda group) ${arn('/aws/lambda/renamed-function')}`,
  ].sort());
  assert.throws(() => logGroupUses('Openfatture-dev-App', { Resources: { Fn: { Type: 'AWS::Lambda::Function', Properties: { LoggingConfig: { LogGroup: { 'Fn::ImportValue': 'elsewhere' } } } } } }, devEnv), /cannot resolve/);
  assert.throws(() => logGroupUses('Openfatture-dev-App', { Resources: { Stage: { Type: 'AWS::ApiGatewayV2::Stage', Properties: { AccessLogSettings: { DestinationArn: { 'Fn::Sub': 'arn:aws:logs:eu-south-1:111111111111:log-group:${Name}' } } } } } }, devEnv), /cannot resolve/);
});

test('the key-policy check fails on another statement that reaches CloudWatch Logs, or on wider actions', () => {
  const template = dataTemplate('dev', stages[1]!.templates);
  const mutated = (edit: (statements: any[]) => void) => { const copy = structuredClone(template) as any; edit(copy.Resources[DATA_KEY].Properties.KeyPolicy.Statement); return copy as Template; };
  const viaLogs = mutated(statements => statements.push({ Effect: 'Allow', Principal: '*', Action: 'kms:*', Resource: '*', Condition: { StringEquals: { 'kms:ViaService': 'logs.eu-south-1.amazonaws.com' } } }));
  assert.equal(dataKeyPolicy('Openfatture-dev-Data', viaLogs, DATA_KEY, devEnv).logsStatements.length, 2);
  assert.throws(() => assertDataKeyPolicy('dev', devEnv, viaLogs), /root statement and one CloudWatch Logs statement/);
  assert.throws(() => assertDataKeyPolicy('dev', devEnv, mutated(statements => { statements[1].Action = 'kms:*'; })), /root statement and one CloudWatch Logs statement/);
  assert.throws(() => assertDataKeyPolicy('dev', devEnv, mutated(statements => { statements[1].Resource = ['*', 'x']; })), /root statement and one CloudWatch Logs statement/);
});

test('the Data and App stacks refuse a name or a stage that the DataKey pattern would not admit', () => {
  assert.throws(() => new DataStack(new App(), 'TestData', { env: devEnv, stage: 'prod' }), /DataStack TestData must be named Openfatture-prod-<Role> for stage prod/);
  assert.throws(() => new DataStack(new App(), 'Openfatture-dev-Data', { env: devEnv, stage: 'prod' }), /must be named Openfatture-prod-/);
  assert.throws(() => new DataStack(new App(), 'Data', { env: devEnv, stage: 'dev', stackName: 'Custom-Data' }), /DataStack Custom-Data must be named Openfatture-dev-/);
  const app = new App({ outdir: tmp('names') });
  const data = new DataStack(app, 'Openfatture-prod-Data', { env: devEnv, stage: 'prod' });
  assert.throws(() => new ApplicationStack(app, 'TestApp', { env: devEnv, data, stage: 'prod', webDirectory, apiCode: inlineApi() }), /ApplicationStack TestApp must be named Openfatture-prod-<Role>/);
  assert.throws(() => new ApplicationStack(app, 'Openfatture-dev-App', { env: devEnv, data, stage: 'dev', webDirectory, apiCode: inlineApi() }), /cannot use the prod Data stack/);
});

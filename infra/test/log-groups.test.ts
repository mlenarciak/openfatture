import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { App, aws_lambda as lambda, aws_logs as logs } from 'aws-cdk-lib';
import { buildOpenfattureApp } from '../src/build-app.js';
import { dataKeyLogGroupNamePatterns, stackPrefix, type Stage } from '../src/log-groups.js';
import { PROTECTED_RESOURCES, stackRole } from '../src/protected.js';
import { synthProfile } from './support/synth-profile.js';
import { arnLike, generatedName, logGroupUses, logsKeyPolicyPatterns, type Env, type Template } from './support/log-groups.js';

const DATA_KEY = PROTECTED_RESOURCES.find(entry => entry.id === 'DataKey')!.deployedLogicalId!;
const tmp = (prefix: string) => mkdtempSync(path.join(os.tmpdir(), `openfatture-${prefix}-`));
const inlineApi = () => lambda.Code.fromInline('exports.handler=async()=>({statusCode:200,body:"ok"})');

/** The dev stage, synthesized from plain context (it has no deploy profile and no SdI TEST stack). */
function synthDev(mutate?: (stacks: ReturnType<typeof buildOpenfattureApp>) => void) {
  const app = new App({ outdir: tmp('dev-synth'), context: { stage: 'dev' } });
  const webDirectory = tmp('dev-web');
  writeFileSync(path.join(webDirectory, 'index.html'), '<!doctype html><title>Openfatture</title>');
  const stacks = buildOpenfattureApp(app, { account: '111111111111', region: 'eu-south-1' }, { webDirectory, apiCode: inlineApi() });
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

/** Log groups of the synthesized stacks that the DataKey's CloudWatch Logs condition would refuse. */
function unmatched(stage: Stage, env: Env, templates: Record<string, Template>) {
  const { patterns } = logsKeyPolicyPatterns(`Openfatture-${stage}-Data`, templates[`Openfatture-${stage}-Data`]!, DATA_KEY, env);
  const uses = Object.entries(templates).flatMap(([stack, template]) => logGroupUses(stack, template, env));
  return { uses, refused: uses.filter(use => !patterns.some(pattern => arnLike(pattern, logArn(env, use.name)))) };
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
    const { patterns, statements } = logsKeyPolicyPatterns(`Openfatture-${stage}-Data`, templates[`Openfatture-${stage}-Data`]!, DATA_KEY, env);
    assert.equal(statements.length, 1, 'one CloudWatch Logs statement');
    const [statement] = statements;
    assert.deepEqual(statement.Principal, { Service: `logs.${env.region}.amazonaws.com` });
    assert.deepEqual(Object.keys(statement.Condition), ['ArnLike'], 'the encryption-context condition is the only one');
    assert.deepEqual(Object.keys(statement.Condition.ArnLike), ['kms:EncryptionContext:aws:logs:arn']);
    assert.deepEqual(patterns, dataKeyLogGroupNamePatterns(stage).map(name => logArn(env, name)));
    assert.deepEqual(patterns, [logArn(env, `Openfatture-${stage}-*`), logArn(env, `/aws/lambda/Openfatture-${stage}-*`)]);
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
    assert.ok(kinds.some(source => source.endsWith('(implicit Lambda group)')), 'implicit Lambda groups are enumerated');
    if (stage === 'prod') assert.ok(kinds.some(source => /^ReceiverLogs[0-9A-F]{8}$/.test(source)) && kinds.some(source => source.endsWith('awslogs-group')), 'the SdI TEST receiver group is enumerated');
  });
}

test('the DataKey-encrypted groups deployed in production keep matching after the change', () => {
  const { patterns } = logsKeyPolicyPatterns('Openfatture-prod-Data', prod.templates['Openfatture-prod-Data'] as Template, DATA_KEY, prodEnv);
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

test('the check refuses a log group or function named outside the pattern, and an unresolvable name', () => {
  const templates = synthDev(({ application }) => {
    new logs.LogGroup(application, 'LegacyLogs', { logGroupName: 'legacy-application-logs' });
    new lambda.Function(application, 'Renamed', { functionName: 'renamed-function', runtime: lambda.Runtime.NODEJS_24_X, handler: 'index.handler', code: inlineApi() });
    new lambda.Function(application, 'Generated', { runtime: lambda.Runtime.NODEJS_24_X, handler: 'index.handler', code: inlineApi() });
  });
  const { refused } = unmatched('dev', devEnv, templates);
  assert.deepEqual(refused.map(use => use.name).sort(), ['/aws/lambda/renamed-function', 'legacy-application-logs']);
  assert.throws(() => logGroupUses('Openfatture-dev-App', { Resources: { Fn: { Type: 'AWS::Lambda::Function', Properties: { LoggingConfig: { LogGroup: { 'Fn::ImportValue': 'elsewhere' } } } } } }, devEnv), /cannot resolve/);
});

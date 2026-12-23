import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GATED_CONTEXT_METADATA } from '../src/protected.js';
import { ingressImportProblems } from '../src/stack-graph.js';
import { deploymentSdiGateway } from '../src/sdi-gateway-config.js';
import { synthProfile } from './support/synth-profile.js';

const { profile, templates } = synthProfile();
const app = templates['Openfatture-prod-App'];
const gateway = templates['Openfatture-prod-SdiTest'];
const one = (stack: typeof app, type: string, prefix = '') => {
  const found = Object.keys(stack.Resources).filter(key => key.startsWith(prefix) && stack.Resources[key].Type === 'AWS::' + type);
  assert.equal(found.length, 1, type + ' ' + prefix);
  return stack.Resources[found[0]!];
};
const lambda = (prefix: string) => one(app, 'Lambda::Function', prefix).Properties;
const policy = (prefix: string, stack = app) => one(stack, 'IAM::Policy', prefix).Properties.PolicyDocument.Statement;
function container(prefix: string) {
  const task = one(gateway, 'ECS::TaskDefinition', prefix).Properties.ContainerDefinitions[0];
  return { task, env: Object.fromEntries(task.Environment.map((v: {Name: string; Value: unknown}) => [v.Name, v.Value])) };
}

test('mTLS is mandatory for both exact POST-only routes and each task accepts its own leaf', () => {
  const properties = one(gateway, 'ElasticLoadBalancingV2::Listener').Properties;
  assert.equal(properties.MutualAuthentication.Mode, 'verify');
  assert.equal(properties.MutualAuthentication.IgnoreClientCertificateExpiry, false);
  assert.equal(properties.DefaultActions[0].Type, 'fixed-response');
  assert.equal(one(gateway, 'ElasticLoadBalancingV2::TrustStore').Properties.CaCertificatesBundleS3ObjectVersion, profile.context.sdiTruststoreVersion);
  for (const [prefix, path] of [['Test', 'test'], ['Production', 'prod']] as const) {
    const rule = one(gateway, 'ElasticLoadBalancingV2::ListenerRule', 'IngressMutualTls' + prefix).Properties;
    assert.deepEqual(rule.Conditions, [
      { Field: 'http-request-method', HttpRequestMethodConfig: { Values: ['POST'] } },
      { Field: 'path-pattern', PathPatternConfig: { Values: ['/' + path + '/RicezioneFatture', '/' + path + '/TrasmissioneFatture'] } },
    ]);
  }
  assert.equal(container('Receiver').env.SDI_PROD_PEER_SHA256, undefined);
  const { task, env } = container('ProductionReceiver');
  assert.equal(task.ReadonlyRootFilesystem, true);
  assert.equal(env.SDI_TEST_PEER_SHA256, undefined);
  assert.equal(env.SDI_PROD_PEER_SHA256, profile.context.sdiProdPeerSha256);
  assert.equal(env.SDI_ENVIRONMENT, 'prod');
  assert.equal(env.SDI_PROXY_MODE, 'alb');
  assert.ok(env.SDI_RECEIPT_QUEUE);
  const service = one(gateway, 'ECS::Service', 'ProductionReceiver').Properties;
  assert.equal(service.DesiredCount, 2);
  assert.equal(service.EnableExecuteCommand, false);
  assert.ok(service.DeploymentConfiguration.DeploymentCircuitBreaker.Rollback);
});

test('the gateway can only deposit production material and manifest messages', () => {
  const statements = policy('ProductionReceiverTaskTaskRole', gateway);
  assert.deepEqual(statements.flatMap((s: {Action: string | string[]}) => s.Action).sort(), ['kms:Decrypt', 'kms:GenerateDataKey', 's3:PutObject', 'sqs:SendMessage']);
  const put = statements.find((s: { Action: string }) => s.Action === 's3:PutObject');
  assert.equal(put.Condition.Null['s3:if-none-match'], 'false');
  assert.equal(put.Condition.StringEquals['s3:x-amz-server-side-encryption'], 'aws:kms');
  assert.ok(JSON.stringify(put.Resource).includes('/prod/' + profile.context.sdiProviderContext + '/*'));
  assert.doesNotMatch(JSON.stringify(statements), /TestInbox|\/test\/|sdicoop-client/);
  const inbox = one(gateway, 'S3::Bucket', 'ProductionInbox');
  assert.equal(inbox.Properties.VersioningConfiguration.Status, 'Enabled');
  assert.equal(inbox.DeletionPolicy, 'Retain');
  const enc = inbox.Properties.BucketEncryption.ServerSideEncryptionConfiguration[0];
  assert.equal(enc.ServerSideEncryptionByDefault.SSEAlgorithm, 'aws:kms');
  assert.equal(enc.BucketKeyEnabled, false);
  const source = one(gateway, 'SQS::Queue', 'ProductionReceipts').Properties;
  assert.equal(source.SqsManagedSseEnabled, true);
  assert.equal(source.RedrivePolicy.maxReceiveCount, 5);
  assert.ok(source.VisibilityTimeout >= 6 * lambda('SdiReceipts').Timeout);
  const mapping = one(app, 'Lambda::EventSourceMapping', 'SdiReceipts').Properties;
  assert.equal(mapping.BatchSize, 1);
  assert.deepEqual(mapping.FunctionResponseTypes, ['ReportBatchItemFailures']);
  assert.ok(mapping.ScalingConfig.MaximumConcurrency <= lambda('SdiReceipts').ReservedConcurrentExecutions);
});

test('sender alone may load the empty-by-default secret. Signatures run without data or secrets access', () => {
  const secret = one(app, 'SecretsManager::Secret', 'SdiClient');
  assert.equal(secret.Properties.Name, 'openfatture/prod/sdicoop-client');
  assert.equal(secret.Properties.SecretString, undefined);
  assert.equal(secret.Properties.GenerateSecretString, undefined);
  assert.equal(secret.DeletionPolicy, 'Retain');
  const guard = one(app, 'SecretsManager::ResourcePolicy', 'SdiClient').Properties;
  assert.equal(guard.BlockPublicPolicy, true);
  const deny = guard.ResourcePolicy.Statement[0];
  assert.equal(deny.Effect, 'Deny');
  assert.equal(deny.Principal, '*');
  assert.equal(deny.Action, 'secretsmanager:GetSecretValue');
  assert.deepEqual(deny.Condition.ArnNotEquals['aws:PrincipalArn'], lambda('SdiSender').Role);
  const sender = JSON.stringify(policy('SdiSender'));
  assert.match(sender, /secretsmanager:GetSecretValue/);
  assert.match(sender, /#live/);
  assert.doesNotMatch(sender, /#test|TestInbox|\/test\/|s3:Delete|s3:PutObjectRetention/);
  assert.equal(lambda('SdiSender').Handler, 'index.liveHandler');
  const archiveReads = policy('ApiService').filter((s: { Resource: unknown }) => JSON.stringify(s.Resource)?.includes('/sdi/metadata/'));
  assert.equal(archiveReads.length, 1);
  assert.equal(archiveReads[0].Effect, 'Allow');
  assert.equal(archiveReads[0].Action, 's3:GetObject');
  assert.match(JSON.stringify(archiveReads[0].Resource), /\/sdi\/received\//);
  assert.doesNotMatch(JSON.stringify(policy('ProviderWorkerService')), /\/sdi\/metadata\//);
  const reader = JSON.stringify(policy('SdiReceipts'));
  assert.match(reader, /s3:PutObjectRetention/);
  assert.doesNotMatch(reader, /#test|TestInbox|\/test\/|s3:Delete|s3:Bypass|secretsmanager:|SdiClient/);
  for (const role of ['ApiService', 'ProviderWorkerService']) {
    assert.doesNotMatch(JSON.stringify(policy(role)), /SdiClient|ProductionInbox|sdicoop-client/);
  }
  assert.match(JSON.stringify(policy('ProviderWorkerService')), /SdiSender/);
  assert.doesNotMatch(JSON.stringify(policy('ProviderWorkerService')), /#live/);
  assert.equal(lambda('SdiSignature').Handler, 'SdiSignature::handleRequest');
  assert.equal(lambda('SdiSignature').Runtime, 'java21');
  assert.equal(lambda('SdiSignature').Environment, undefined);
  assert.equal(app.Metadata[GATED_CONTEXT_METADATA].sdiProduction, true);
  assert.equal(app.Metadata[GATED_CONTEXT_METADATA].sdiRecipientCode, profile.context.sdiRecipientCode ?? 'unassigned');
  assert.equal(lambda('Api').Environment.Variables.SDI_RECIPIENT_CODE, profile.context.sdiRecipientCode);
  assert.equal(lambda('SdiReceipts').Environment.Variables.SDI_RECIPIENT_CODE, profile.context.sdiRecipientCode);
  assert.equal(lambda('SdiSender').Environment.Variables.SDI_RECIPIENT_CODE, undefined);
  assert.doesNotMatch(JSON.stringify(templates), /BEGIN (?:RSA |EC |ENCRYPTED )?PRIVATE KEY/);
});

test('ingress exports are restricted to production data and health. Additional imports fail deployment', () => {
  assert.deepEqual(ingressImportProblems(templates), []);
  const illegal = { 'Openfatture-prod-App': { 'Fn::ImportValue': 'Openfatture-prod-SdiTest:ExportsOutputRefTestInbox1234567887654321' } };
  assert.equal(ingressImportProblems(illegal).length, 1);
  assert.equal(ingressImportProblems({ 'Openfatture-prod-Identity': app }).length, Object.keys(gateway.Outputs).filter(key => key.startsWith('ExportsOutput')).length);
});

test('deployment refuses test pins, missing expiry, unassigned placeholders and wrong stages', () => {
  const check = (patch: Record<string, unknown>) => deploymentSdiGateway(key => ({ ...profile.context, ...patch } as Record<string, unknown>)[key], profile.region, profile.account);
  const datedTest = String(profile.context.sdiTestPeerSha256).split(',')[0]!.split('@')[0] + '@2029-01-01T00:00:00Z';
  for (const patch of [
    { sdiProdPeerSha256: datedTest }, { sdiClientSha256: datedTest },
    { sdiProdPeerSha256: 'a'.repeat(64) }, { sdiProdPeerSha256: profile.context.sdiClientSha256 },
    { sdiProduction: false }, { stage: 'dev' }, { sdiRecipientCode: '0000000' }, { sdiRecipientCode: 'XXXXXXX' },
    { sdiRecipientCode: 'abC1234' }, { sdiRecipientCode: '123456' },
  ]) assert.throws(() => check(patch));
  assert.equal(check({ sdiRecipientCode: 'AB123CD' })?.production?.recipientCode, 'AB123CD');
});

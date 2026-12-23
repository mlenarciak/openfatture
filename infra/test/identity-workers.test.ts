import assert from 'node:assert/strict';
import test from 'node:test';
import { App, aws_lambda as lambda } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { identityWorkers, type WorkerSettings } from '../src/identity-workers.js';

const settings: WorkerSettings = {
  account: '111111111111', stage: 'dev', inbox: 'openfatture-dev-app-vatreviewinboxdeadbeef-test12345678',
  trustBucket: 'openfatture-dev-identity-trust-test12345678', authoritySha256: 'a'.repeat(64), issuerSha256: ['b'.repeat(64)],
  secretArn: 'arn:aws:secretsmanager:eu-south-1:111111111111:secret:openfatture/dev/identity-aBc123',
  returnUrl: 'https://test.example.it/',
};
const synth = (patch: Partial<WorkerSettings> = {}) => {
  const fixture = () => lambda.Code.fromInline('def handler(event, context): return {}');
  return Template.fromStack(identityWorkers(new App(), { ...settings, ...patch }, { certificate: fixture(), broker: fixture() }));
};

test('separate worker stack has no public trigger, ledger, broad bucket or face image permission', () => {
  const result = synth();
  result.resourceCountIs('AWS::Lambda::Function', 2);
  result.resourceCountIs('AWS::Lambda::Url', 0);
  result.resourceCountIs('AWS::Lambda::Version', 2);
  result.resourceCountIs('AWS::SQS::Queue', 2);
  result.hasResourceProperties('AWS::Lambda::EventSourceMapping', { BatchSize: 1, FunctionResponseTypes: ['ReportBatchItemFailures'] });
  const resources = result.toJSON().Resources;
  const roles = Object.values(result.findResources('AWS::IAM::Policy')).map(r => JSON.stringify(r.Properties.PolicyDocument));
  const read = roles.find(s => s.includes('s3:GetObject'))!;
  const broker = roles.find(s => s.includes('secretsmanager:GetSecretValue'))!;
  assert.ok(read.includes(settings.inbox + '/proof/vfy_*/certificate'));
  assert.ok(read.includes(settings.trustBucket + '/identity/current.crl'));
  assert.doesNotMatch(read, /secretsmanager|InvokeFunction|sqs:|PutObject|DeleteObject|ListBucket/);
  assert.ok(broker.includes(settings.secretArn) && broker.includes('lambda:InvokeFunction') && broker.includes('sqs:ChangeMessageVisibility'));
  assert.doesNotMatch(broker, /s3:GetObject|ListBucket|s3:PutObject/);
  assert.doesNotMatch(JSON.stringify(resources), /dynamodb:|rekognition:|\/front|\/back|AWS::ApiGateway|s3:PutObject/);
});

test('rejects foreign provider secret, any unrelated inbox, unknown issuers and wildcard origin', () => {
  for (const value of [{ secretArn: settings.secretArn.replace('111111111111', '222222222222') }, { inbox: 'public' },
    { issuerSha256: [] }, { issuerSha256: [settings.authoritySha256] }, { authoritySha256: '*' }, { trustBucket: settings.inbox },
    { returnUrl: 'https://test.example.it/?return=evil' }, { returnUrl: 'https://*' }]) {
    assert.throws(() => synth(value), /isolated identity settings/);
  }
});

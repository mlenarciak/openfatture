import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { approvalClass, approvalFlags, controlPlaneAction, decide, globMatches, logsAdmission, parseCdkDiff, privilegedGrants, runPreflight, wildcardResource, type CfnTemplate, type PreflightInput, type StackState } from '../deploy/preflight.js';
import { gateProblems, unstableStatus, type AwsReader } from '../deploy/aws.js';
import { assemblyDigest, stackDiffSection } from '../deploy-prod.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const load = (name: string): CfnTemplate => JSON.parse(readFileSync(path.join(fixtures, name), 'utf8'));
const DATA = 'Openfatture-prod-Data', APP = 'Openfatture-prod-App', IDENTITY = 'Openfatture-prod-Identity';
const SHA = 'a'.repeat(64);

/** Deployed fixtures as `before`; `change` edits a copy that becomes `after`. */
function preflight(change: (after: Record<string, CfnTemplate>) => void = () => {}, extra: Partial<PreflightInput> = {}, before: Record<string, CfnTemplate | null> = { [DATA]: load('data.template.json'), [APP]: load('app.template.json') }) {
  const after = structuredClone(before) as Record<string, CfnTemplate>;
  change(after);
  const stacks: StackState[] = Object.keys({ ...before, ...after }).map(name => ({ name, before: before[name] ?? null, after: after[name] ?? null }));
  return runPreflight({ domainName: 'openfatture.com', ...extra, stacks });
}
const rules = (report: ReturnType<typeof runPreflight>, severity?: string) => report.findings.filter(finding => !severity || finding.severity === severity).map(finding => finding.rule);

test('unchanged templates have nothing to deploy', () => {
  const report = preflight();
  assert.deepEqual(report, { changedStacks: [], appOnly: false, findings: [], gates: [] });
  assert.deepEqual(decide(report, SHA, { reviewed: SHA }).reasons, ['no stack has changes: nothing to deploy']);
});

test('an App-only diff is agent-deployable after review, and only then answers the broadening prompt itself', () => {
  const report = preflight(after => { after[APP].Resources!.ApiF70053CD.Properties!.Code.S3Key = '2222.zip'; });
  assert.deepEqual(report.changedStacks, [APP]);
  assert.equal(report.appOnly, true);
  assert.equal(decide(report, SHA, {}).deploy, false);
  assert.equal(decide(report, SHA, { reviewed: 'b'.repeat(64) }).deploy, false, 'approval must match the saved diff');
  assert.deepEqual(decide(report, SHA, { reviewed: SHA }), { deploy: true, requireApproval: 'never', reasons: [] });
});

test('replacing or deleting a protected resource is blocked, even with owner approval', () => {
  const replaced = preflight(after => { after[DATA].Resources!.LedgerB7379752.Properties!.KeySchema[1].AttributeName = 'sort'; });
  assert.deepEqual(rules(replaced, 'blocked'), ['protected-resource', 'key-schema']);
  assert.equal(decide(replaced, SHA, { ownerApproved: SHA }).deploy, false);
  assert.deepEqual(rules(preflight(after => { delete after[DATA].Resources!.Artifacts82DD59A1; }), 'blocked'), ['protected-resource', 'frozen-resource']);
  assert.deepEqual(rules(preflight(after => { after[DATA].Resources!.DataKey17AFBB84.DeletionPolicy = 'Delete'; }), 'blocked'), ['protected-retain']);
  assert.deepEqual(rules(preflight(after => { after[DATA].Resources!.DataKey17AFBB84.DeletionPolicy = 'RetainExceptOnCreate'; })), ['data-stack'], 'RetainExceptOnCreate never deletes a created resource');
  assert.deepEqual(rules(preflight(after => { after[DATA].Resources!.DataKey17AFBB84.UpdateReplacePolicy = 'RetainExceptOnCreate'; }), 'blocked'), ['protected-retain']);
  assert.deepEqual(rules(preflight(after => { after[DATA].Resources!.LedgerB7379752.Type = 'AWS::DynamoDB::GlobalTable'; }), 'blocked'), ['protected-resource']);
  // A protected secret keeps its value: a new generator or string is a new version, and the old hashes stop matching.
  const secret = (length: number, name = 'openfatture/prod/consent-ip-key') => ({ Type: 'AWS::SecretsManager::Secret', DeletionPolicy: 'RetainExceptOnCreate', UpdateReplacePolicy: 'Retain', Properties: { Name: name, GenerateSecretString: { PasswordLength: length, ExcludePunctuation: true } } });
  const withSecret = (template: CfnTemplate, value: ReturnType<typeof secret>) => ({ ...template, Resources: { ...template.Resources, ConsentIpKey9884D9B9: value } });
  const secretBefore = { [DATA]: load('data.template.json'), [APP]: withSecret(load('app.template.json'), secret(64)) };
  assert.deepEqual(rules(preflight(after => { after[APP] = withSecret(after[APP]!, secret(64)); }, {}, secretBefore), 'blocked'), []);
  assert.deepEqual(rules(preflight(after => { after[APP] = withSecret(after[APP]!, secret(32)); }, {}, secretBefore), 'blocked'), ['protected-secret-value']);
  assert.deepEqual(rules(preflight(after => { after[APP] = withSecret(after[APP]!, secret(64, 'renamed')); }, {}, secretBefore), 'blocked'), ['protected-resource']);
  // Every shape CDK emits for the secret (a Ref, its name split out of the ARN, an imported name) and a GetAtt.
  const secretIds: unknown[] = [
    { Ref: 'ConsentIpKey9884D9B9' }, { 'Fn::GetAtt': ['ConsentIpKey9884D9B9', 'Id'] },
    { 'Fn::Join': ['-', [{ 'Fn::Select': [0, { 'Fn::Split': ['-', { 'Fn::Select': [6, { 'Fn::Split': [':', { Ref: 'ConsentIpKey9884D9B9' }] }] }] }] }]] },
    'arn:aws:secretsmanager:eu-south-1:000000000000:secret:openfatture/prod/consent-ip-key',
  ];
  for (const writer of ['AWS::SecretsManager::RotationSchedule', 'AWS::SecretsManager::SecretTargetAttachment']) {
    for (const secretId of secretIds) {
      const rotated = preflight(after => { after[APP] = withSecret(after[APP]!, secret(64)); after[APP]!.Resources!.ConsentIpKeyWriter1234ABCD = { Type: writer, Properties: { SecretId: secretId } }; }, {}, secretBefore);
      assert.deepEqual(rules(rotated, 'blocked'), ['protected-secret-value'], `${writer} ${JSON.stringify(secretId)}`);
    }
    // Mixed shapes: a reference to another secret next to the key's name resolves, in CloudFormation, to the key.
    for (const secretId of [
      { 'Fn::Select': [1, [{ Ref: 'OtherSecret1234ABCD' }, 'openfatture/prod/consent-ip-key']] },
      { 'Fn::Join': ['', ['openfatture/prod/consent-ip-key', { 'Fn::Select': [1, [{ Ref: 'OtherSecret1234ABCD' }, '']] }]] },
      { 'Fn::Sub': ['arn:aws:secretsmanager:eu-south-1:000000000000:secret:${Name}', { Name: { 'Fn::Select': [1, [{ Ref: 'OtherSecret1234ABCD' }, 'openfatture/prod/consent-ip-key']] } }] },
      { 'Fn::Select': [0, [{ Ref: 'OtherSecret1234ABCD' }, 'some/other/name']] },
    ]) {
      const mixed = preflight(after => { after[APP] = withSecret(after[APP]!, secret(64)); after[APP]!.Resources!.OtherSecret1234ABCD = secret(32, 'other'); after[APP]!.Resources!.Writer1234ABCD = { Type: writer, Properties: { SecretId: secretId } }; }, {}, secretBefore);
      assert.deepEqual(rules(mixed, 'blocked'), ['protected-secret-value'], `${writer} ${JSON.stringify(secretId)}`);
    }
    // An unprotected secret of the same stack may rotate.
    const other = preflight(after => { after[APP]!.Resources!.OtherSecret1234ABCD = secret(32, 'other'); after[APP]!.Resources!.OtherWriter1234ABCD = { Type: writer, Properties: { SecretId: { Ref: 'OtherSecret1234ABCD' } } }; });
    assert.ok(!rules(other, 'blocked').includes('protected-secret-value'), writer);
  }
  // Reading or writing the key from code is a grant on it: the owner's, like a wildcard on every secret.
  const grant = (actions: string[], resource: unknown) => preflight(after => {
    after[APP] = withSecret(after[APP]!, secret(64));
    after[APP]!.Resources!.KeyReaderPolicy1234ABCD = { Type: 'AWS::IAM::Policy', Properties: { PolicyName: 'reader', Roles: [{ Ref: 'ApiServiceRole' }], PolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: actions, Resource: resource }] } } };
  }, {}, secretBefore);
  assert.ok(rules(grant(['secretsmanager:PutSecretValue', 'secretsmanager:UpdateSecret'], { Ref: 'ConsentIpKey9884D9B9' }), 'owner').includes('protected-data-grant'));
  assert.ok(rules(grant(['secretsmanager:*'], '*'), 'owner').includes('protected-data-grant'));
  assert.ok(rules(grant(['secretsmanager:RotateSecret'], 'arn:aws:secretsmanager:eu-south-1:000000000000:secret:*'), 'owner').includes('protected-data-grant'));
  // By its full ARN (Secret.fromSecretCompleteArn) or an Fn::Sub ARN: the fixed name gives it away.
  assert.ok(rules(grant(['secretsmanager:GetSecretValue'], 'arn:aws:secretsmanager:eu-south-1:000000000000:secret:openfatture/prod/consent-ip-key-AbCdEf'), 'owner').includes('protected-data-grant'));
  assert.ok(rules(grant(['secretsmanager:PutSecretValue'], { 'Fn::Sub': 'arn:${AWS::Partition}:secretsmanager:${AWS::Region}:${AWS::AccountId}:secret:openfatture/prod/consent-ip-key-AbCdEf' }), 'owner').includes('protected-data-grant'));
  // Another secret by name (CDK's `-??????` suffix), or an action that takes no resource, reaches no protected secret.
  assert.ok(!rules(grant(['secretsmanager:GetSecretValue'], 'arn:aws:secretsmanager:eu-south-1:000000000000:secret:openfatture/prod/other/key-??????'), 'owner').includes('protected-data-grant'));
  assert.ok(!rules(grant(['secretsmanager:ListSecrets', 'secretsmanager:GetRandomPassword'], '*'), 'owner').includes('protected-data-grant'));
  assert.ok(rules(grant(['secretsmanager:GetSecretValue'], 'arn:aws:secretsmanager:eu-south-1:000000000000:secret:openfatture/prod/*'), 'owner').includes('protected-data-grant'));
  const moved = preflight(after => { const ledger = after[DATA].Resources!.LedgerB7379752; delete after[DATA].Resources!.LedgerB7379752; after[DATA].Resources!.TablesLedger1234ABCD = { ...ledger, Metadata: { 'aws:cdk:path': `${DATA}/Tables/Ledger/Resource` } }; });
  assert.ok(rules(moved, 'blocked').includes('protected-resource'), 'a moved construct path deletes the deployed resource');
});

test('the frozen Artifacts bucket and everything under its construct stay as deployed, tags aside (PR-11)', () => {
  const artifacts = (after: Record<string, CfnTemplate>) => after[DATA].Resources!.Artifacts82DD59A1;
  const lifecycle = preflight(after => { artifacts(after).Properties!.LifecycleConfiguration = { Rules: [{ Status: 'Enabled', ExpirationInDays: 1 }] }; });
  assert.deepEqual(rules(lifecycle, 'blocked'), ['frozen-resource']);
  assert.match(lifecycle.findings[0].message, /Artifacts is frozen \(it holds the version-pinned SdI TEST trust store.*\): AWS::S3::Bucket would be changed/);
  assert.equal(decide(lifecycle, SHA, { ownerApproved: SHA }).deploy, false, 'not even the owner deploys it');
  const policy = { Type: 'AWS::S3::BucketPolicy', Properties: { Bucket: { Ref: 'Artifacts82DD59A1' }, PolicyDocument: { Statement: [] } }, Metadata: { 'aws:cdk:path': `${DATA}/Artifacts/Policy/Resource` } };
  const withPolicy = { [DATA]: { ...load('data.template.json') }, [APP]: load('app.template.json') };
  withPolicy[DATA].Resources = { ...withPolicy[DATA].Resources, ArtifactsPolicy6E9058CC: policy };
  assert.deepEqual(rules(preflight(after => { after[DATA].Resources!.ArtifactsPolicy6E9058CC.Properties!.PolicyDocument.Statement.push({ Effect: 'Allow' }); }, {}, withPolicy), 'blocked'), ['frozen-resource'], 'its bucket policy is frozen too');
  assert.deepEqual(rules(preflight(after => { delete after[DATA].Resources!.ArtifactsPolicy6E9058CC; }, {}, withPolicy), 'blocked'), ['frozen-resource']);
  const notification = preflight(after => { after[DATA].Resources!.ArtifactsNotifications1234ABCD = { Type: 'Custom::S3BucketNotifications', Properties: {}, Metadata: { 'aws:cdk:path': `${DATA}/Artifacts/Notifications/Resource` } }; });
  assert.deepEqual(rules(notification, 'blocked'), ['frozen-resource'], 'a resource added under the construct changes it');
  const pathless = preflight(after => { after[DATA].Resources!.ArtifactsPolicy6E9058CC = { Type: 'AWS::S3::BucketPolicy', Properties: {} }; });
  assert.deepEqual(rules(pathless, 'blocked'), ['frozen-resource'], 'without path metadata the logical ID decides');
  const sibling = preflight(after => { after[DATA].Resources!.ArtifactsReader1234ABCD = { Type: 'AWS::IAM::Role', Properties: {}, Metadata: { 'aws:cdk:path': `${DATA}/ArtifactsReader/Resource` } }; });
  assert.deepEqual(rules(sibling, 'blocked'), [], 'a sibling construct with a similar name is not frozen');
  const tagged = preflight(after => { artifacts(after).Properties!.Tags = [{ Key: 'CostCentre', Value: 'pilot' }]; });
  assert.deepEqual(rules(tagged), ['data-stack'], 'a stack-wide tag needs the owner, like any Data change, but is not blocked');
  const workspace = preflight(after => {
    after[DATA].Resources!.Workspace2F8C78CC = { Type: 'AWS::S3::Bucket', Properties: { CorsConfiguration: { CorsRules: [{ AllowedMethods: ['POST'], AllowedOrigins: ['https://openfatture.com'] }] } }, DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain', Metadata: { 'aws:cdk:path': `${DATA}/Workspace/Resource` } };
  });
  assert.deepEqual(rules(workspace), ['data-stack'], 'a new bucket next to Artifacts is an owner-approved Data addition');
});

test('the Workspace upload origin is domain context: changing it needs --allow-domain-change (PR-11)', () => {
  const workspace = { Type: 'AWS::S3::Bucket', Properties: { CorsConfiguration: { CorsRules: [{ AllowedMethods: ['POST'], AllowedOrigins: ['https://openfatture.com'] }] } }, DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain', Metadata: { 'aws:cdk:path': `${DATA}/Workspace/Resource` } };
  const before = { [DATA]: load('data.template.json'), [APP]: load('app.template.json') };
  before[DATA].Resources = { ...before[DATA].Resources, Workspace2F8C78CC: workspace };
  const dropped = preflight(after => { delete after[DATA].Resources!.Workspace2F8C78CC.Properties!.CorsConfiguration; }, {}, before);
  assert.deepEqual(rules(dropped), ['domain-context', 'data-stack']);
  assert.equal(decide(dropped, SHA, { ownerApproved: SHA }).deploy, false);
  assert.equal(decide(dropped, SHA, { ownerApproved: SHA, allowDomainChange: true }).deploy, true);
});

test('frozen means "as deployed": a stack that was never deployed creates Artifacts without a finding (PR-11 review)', () => {
  const fresh = preflight(() => {}, {}, { [DATA]: null, [APP]: null });
  const after: Record<string, CfnTemplate> = { [DATA]: load('data.template.json'), [APP]: load('app.template.json') };
  const report = runPreflight({ domainName: 'openfatture.com', stacks: Object.keys(after).map(name => ({ name, before: null, after: after[name] })) });
  assert.deepEqual(fresh.findings, [], 'nothing synthesized, nothing deployed');
  assert.deepEqual(rules(report, 'blocked'), []);
  assert.ok(!rules(report).includes('frozen-resource'));
  assert.equal(decide(report, SHA, { ownerApproved: SHA }).deploy, true, 'a rebuild or a new account goes through deploy:prod');
});

test('a bucket policy, access point or notification on a Data bucket from outside its construct is blocked (PR-11 review)', () => {
  const add = (resource: { Type: string; Properties: Record<string, unknown> }) => preflight(after => { after[APP].Resources!.Elsewhere1234ABCD = { Metadata: { 'aws:cdk:path': `${APP}/Elsewhere/Resource` }, ...resource }; });
  const imported = { 'Fn::ImportValue': 'Openfatture-prod-Data:ExportsOutputRefArtifacts82DD59A14F4A635A' };
  const policy = add({ Type: 'AWS::S3::BucketPolicy', Properties: { Bucket: imported, PolicyDocument: { Statement: [{ Effect: 'Allow', Principal: { AWS: 'arn:aws:iam::222222222222:root' }, Action: 's3:PutObject', Resource: '*' }] } } });
  assert.deepEqual(rules(policy, 'blocked'), ['frozen-resource'], 'the imported Artifacts name resolves through the Data export');
  assert.ok(rules(policy).includes('iam-privileged'), 'another account in a resource policy is privileged');
  assert.equal(decide(policy, SHA, { ownerApproved: SHA }).deploy, false);
  const archiveBucket = { 'Fn::ImportValue': 'Openfatture-prod-Data:ExportsOutputRefFiscalArchiveF2BE8571A480363E' };
  for (const [type, properties] of [
    ['AWS::S3::BucketPolicy', { Bucket: archiveBucket, PolicyDocument: { Statement: [] } }],
    ['AWS::S3::AccessPoint', { Bucket: archiveBucket }],
    ['AWS::S3::MultiRegionAccessPoint', { Regions: [{ Bucket: archiveBucket }] }],
    ['Custom::S3BucketNotifications', { BucketName: archiveBucket, ServiceToken: 'arn:aws:lambda:eu-south-1:111111111111:function:x' }],
  ] as const) {
    assert.ok(rules(add({ Type: type, Properties: properties }), 'blocked').includes('protected-bucket-config'), `${type}: an export the fixtures do not list still names FiscalArchive`);
  }
  assert.ok(rules(add({ Type: 'AWS::S3::BucketPolicy', Properties: { Bucket: 'openfatture-prod-data-artifacts82dd59a1-1a2b3c', PolicyDocument: { Statement: [] } } }), 'blocked').includes('frozen-resource'), 'a literal generated name');
  assert.deepEqual(rules(add({ Type: 'AWS::S3::BucketPolicy', Properties: { Bucket: 'example-bucket', PolicyDocument: { Statement: [] } } })), ['external-bucket-config']);
  assert.deepEqual(rules(add({ Type: 'AWS::S3::BucketPolicy', Properties: { Bucket: { 'Fn::ImportValue': 'Other-Stack:Bucket' }, PolicyDocument: { Statement: [] } } })), ['external-bucket-config'], 'an unknown import');
  const own = preflight(after => {
    after[APP].Resources!.Web1234ABCD = { Type: 'AWS::S3::Bucket', Properties: {}, Metadata: { 'aws:cdk:path': `${APP}/Web/Resource` } };
    after[APP].Resources!.WebPolicy1234ABCD = { Type: 'AWS::S3::BucketPolicy', Properties: { Bucket: { Ref: 'Web1234ABCD' }, PolicyDocument: { Statement: [{ Effect: 'Allow', Principal: { Service: 'cloudfront.amazonaws.com' }, Action: 's3:GetObject', Resource: { 'Fn::Join': ['', [{ 'Fn::GetAtt': ['Web1234ABCD', 'Arn'] }, '/*']] } }] } }, Metadata: { 'aws:cdk:path': `${APP}/Web/Policy/Resource` } };
  });
  assert.deepEqual(rules(own), [], 'an App bucket and its own policy, open to a service principal, are routine');
});

test('App grants on DataKey, FiscalArchive or Artifacts, or on every bucket or key, need the owner (deploy rule 4)', () => {
  const grant = (Statement: unknown[]) => preflight(after => { after[APP].Resources!.WorkerPolicy1234ABCD = { Type: 'AWS::IAM::Policy', Properties: { PolicyName: 'p', Roles: ['r'], PolicyDocument: { Statement } } }; });
  const key = { 'Fn::ImportValue': 'Openfatture-prod-Data:ExportsOutputFnGetAttDataKey17AFBB84ArnCE2A1BC6' };
  const archiveObjects = { 'Fn::Join': ['', [{ 'Fn::ImportValue': 'Openfatture-prod-Data:ExportsOutputFnGetAttFiscalArchiveF2BE8571ArnC9767541' }, '/audit/*']] };
  const decrypt = grant([{ Effect: 'Allow', Action: ['kms:Decrypt', 'kms:GenerateDataKey*'], Resource: key }]);
  assert.deepEqual(rules(decrypt), ['protected-data-grant']);
  assert.match(decrypt.findings[0].message, /new grant on DataKey: deploy rule 4 reserves it to the owner/);
  assert.equal(decrypt.appOnly, false);
  assert.equal(decide(decrypt, SHA, { reviewed: SHA }).deploy, false);
  assert.equal(decide(decrypt, SHA, { ownerApproved: SHA }).deploy, true);
  assert.deepEqual(rules(grant([{ Effect: 'Allow', Action: 's3:PutObject', Resource: archiveObjects }])), ['protected-data-grant']);
  assert.deepEqual(rules(grant([{ Effect: 'Allow', Action: 's3:GetObject', Resource: { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':s3:::*/*']] } }])), ['protected-data-grant'], 'every bucket');
  assert.deepEqual(rules(grant([{ Effect: 'Allow', Action: 's3:GetObject', NotResource: 'arn:aws:s3:::example-bucket/*' }])), ['protected-data-grant']);
  assert.deepEqual(rules(grant([{ Effect: 'Allow', Action: ['xray:PutTraceSegments'], Resource: '*' }, { Effect: 'Allow', Action: 's3:GetObject', Resource: 'arn:aws:s3:::example-bucket/*' }])), [], 'other services on * and a named bucket are routine');
  assert.deepEqual(rules(grant([{ Effect: 'Deny', Action: 's3:*', Resource: archiveObjects }])), [], 'a Deny grants nothing');
  // An unchanged grant is not new, even when CDK merges another statement into the same policy.
  const before = { [DATA]: load('data.template.json'), [APP]: load('app.template.json') };
  before[APP].Resources!.WorkerPolicy1234ABCD = { Type: 'AWS::IAM::Policy', Properties: { PolicyDocument: { Statement: [{ Effect: 'Allow', Action: 'kms:Decrypt', Resource: key }] } } };
  const merged = preflight(after => { after[APP].Resources!.WorkerPolicy1234ABCD.Properties!.PolicyDocument.Statement[0].Resource = [key, 'arn:aws:kms:eu-south-1:111111111111:key/1234']; }, {}, before);
  assert.deepEqual(rules(merged), [], 'the DataKey element is unchanged; the merged one names another key');
  const widened = preflight(after => { after[APP].Resources!.WorkerPolicy1234ABCD.Properties!.PolicyDocument.Statement[0].Action = ['kms:Decrypt', 'kms:Encrypt']; }, {}, before);
  assert.deepEqual(rules(widened), ['protected-data-grant'], 'a new action on DataKey is a new grant');
});

test('IAM globs, wildcard resources and resource-policy principals', () => {
  assert.ok(globMatches('sts:Assume*', 'sts:AssumeRole') && globMatches('STS:ASSUMEROL?', 'sts:AssumeRole') && globMatches('*', 'sts:AssumeRole'));
  assert.ok(!globMatches('sts:AssumeRoleWith*', 'sts:AssumeRole') && !globMatches('s3.Get', 's3:Get'), 'dots are literal');
  for (const element of ['*', 'arn:aws:s3:::*', 'arn:aws:s3:::openfatture-*/*', 'arn:aws:kms:eu-south-1:111111111111:key/*', 'arn:aws:*:*:*:*']) assert.ok(wildcardResource(element), element);
  for (const element of ['arn:aws:s3:::example-bucket/*', 'arn:aws:kms:eu-south-1:111111111111:key/1234', 'arn:aws:sqs:eu-south-1:111111111111:*']) assert.ok(!wildcardResource(element), element);
  const resourcePolicy = (Principal: unknown) => privilegedGrants({ Type: 'AWS::SNS::TopicPolicy', Properties: { PolicyDocument: { Statement: [{ Effect: 'Allow', Principal, Action: 'sns:Publish', Resource: '*' }] } } });
  assert.equal(resourcePolicy({ Service: 'events.amazonaws.com' }).size, 0);
  for (const principal of [{ AWS: 'arn:aws:iam::222222222222:root' }, { AWS: '*' }, '*', { Service: 'events.amazonaws.com', AWS: '*' }]) assert.equal(resourcePolicy(principal).size, 1, JSON.stringify(principal));
});

test('the saved cdk diff markers are enforced too', () => {
  const markers = parseCdkDiff(readFileSync(path.join(fixtures, 'ledger-replace.diff.txt'), 'utf8'));
  assert.deepEqual(markers.get(DATA)!.get('LedgerB7379752'), { op: '~', type: 'AWS::DynamoDB::Table', impact: 'replace' });
  assert.deepEqual(markers.get(DATA)!.get('Users0A0EEA89'), { op: '~', type: 'AWS::Cognito::UserPool', impact: undefined });
  assert.equal(markers.get(DATA)!.get('Artifacts82DD59A1')!.impact, 'orphan');
  assert.equal(markers.get(APP)!.size, 0);
  const report = preflight(() => {}, { diffText: readFileSync(path.join(fixtures, 'ledger-replace.diff.txt'), 'utf8') });
  assert.deepEqual(report.findings.filter(finding => finding.rule === 'protected-resource').map(finding => finding.logicalId), ['LedgerB7379752', 'Artifacts82DD59A1']);
});

test('an export in use cannot be removed or changed; an unused one needs the owner', () => {
  const inUse = preflight(after => { delete after[DATA].Outputs!.ExportsOutputRefLedgerB73797523D89D608; });
  assert.ok(rules(inUse, 'blocked').includes('export-in-use'));
  assert.match(inUse.findings.find(finding => finding.rule === 'export-in-use')!.message, /imported by Openfatture-prod-App and would be removed/);
  const changed = preflight(after => { after[DATA].Outputs!.ExportsOutputRefUsers0A0EEA89A1309EA5.Value = { Ref: 'UsersV2' }; });
  assert.ok(rules(changed, 'blocked').includes('export-in-use'));
  const reported = preflight(after => { delete after[DATA].Outputs!.ExportsOutputRefArtifacts82DD59A14F4A635A; }, { importers: { 'Openfatture-prod-Data:ExportsOutputRefArtifacts82DD59A14F4A635A': ['Openfatture-prod-SdiTest'] } });
  assert.ok(rules(reported, 'blocked').includes('export-in-use'), 'CloudFormation ListImports counts too');
  const unused = preflight(after => { delete after[DATA].Outputs!.ExportsOutputRefArtifacts82DD59A14F4A635A; });
  assert.deepEqual(rules(unused).sort(), ['data-stack', 'export-removed']);
});

test('Cognito immutables are blocked and every Cognito change needs the owner', () => {
  const pool = preflight(after => { after[DATA].Resources!.Users0A0EEA89.Properties!.UsernameConfiguration = { CaseSensitive: false }; });
  assert.ok(rules(pool, 'blocked').includes('cognito-immutable'));
  const secret = preflight(after => { after[APP].Resources!.WebClient697086FD.Properties!.GenerateSecret = true; });
  assert.deepEqual(rules(secret, 'blocked'), ['cognito-immutable']);
  const setting = preflight(after => { after[APP].Resources!.WebClient697086FD.Properties!.RefreshTokenValidity = 43200; });
  assert.deepEqual(rules(setting), ['cognito']);
  assert.equal(setting.appOnly, false);
});

test('the WAF protection of a user pool and the pool /v1 trusts are Cognito settings: owner only (PR-15)', () => {
  const pool = { 'Fn::ImportValue': `${IDENTITY}:ExportsOutputFnGetAttUsersV2ECFEBCAEArnDBD13541` };
  const acl = { Type: 'AWS::WAFv2::WebACL', Properties: { Scope: 'REGIONAL', Rules: [{ Name: 'cognito-per-ip', Priority: 3 }] } };
  const association = (resourceArn: unknown) => ({ Type: 'AWS::WAFv2::WebACLAssociation', Properties: { ResourceArn: resourceArn, WebACLArn: { 'Fn::GetAtt': ['Edge', 'Arn'] } } });
  const base = load('app.template.json');
  base.Resources!.Edge = structuredClone(acl);
  base.Resources!.EdgeApiV1Association = association({ Ref: 'ApiStage' });
  base.Resources!.EdgeUsersV2Association = association(pool);
  const before = { [APP]: base };
  const app = (change: (resources: Record<string, any>) => void) => preflight(after => change(after[APP].Resources!), {}, before);
  for (const [label, report] of [
    ['association removed', app(resources => { delete resources.EdgeUsersV2Association; })],
    ['association moved to another ACL', app(resources => { resources.EdgeUsersV2Association.Properties.WebACLArn = { 'Fn::GetAtt': ['Other', 'Arn'] }; })],
    ['a pool by literal ARN', preflight(after => { after[APP].Resources!.Extra = association('arn:aws:cognito-idp:eu-south-1:111111111111:userpool/eu-south-1_Example'); })],
    ['the protecting ACL loosened', app(resources => { resources.Edge.Properties.Rules = []; })],
    ['/v1 trusts another client', app(resources => { resources.ApiF70053CD.Properties.Environment.Variables.COGNITO_CLIENT_ID = 'another-client'; })],
    ['/v1 pool added', app(resources => { resources.ApiF70053CD.Properties.Environment.Variables.COGNITO_V2_USER_POOL_ID = pool; })],
    ['a pool of the same template', preflight(after => { after[APP].Resources!.LocalPool = { Type: 'AWS::Cognito::UserPool', Properties: {} }; after[APP].Resources!.Extra = association({ 'Fn::GetAtt': ['LocalPool', 'Arn'] }); })],
    ['the legacy pool, imported', preflight(after => { after[APP].Resources!.Extra = association({ 'Fn::ImportValue': `${DATA}:ExportsOutputFnGetAttUsers0A0EEA89Arn` }); })],
    ['/api trusts another client', preflight(after => { after[APP].Resources!.Jwt = { Type: 'AWS::ApiGatewayV2::Authorizer', Properties: { JwtConfiguration: { Audience: ['another-client'] } } }; }, {}, { [APP]: { ...load('app.template.json'), Resources: { ...load('app.template.json').Resources, Jwt: { Type: 'AWS::ApiGatewayV2::Authorizer', Properties: { JwtConfiguration: { Audience: ['web-client'] } } } } } })],
  ] as const) {
    assert.ok(rules(report, 'owner').includes('cognito'), label);
    assert.equal(report.appOnly, false, label);
  }
  // Not a pool: an ACL that protects only the REST stage, and an unrelated environment variable.
  const restOnly = { [APP]: structuredClone(base) };
  delete restOnly[APP].Resources!.EdgeUsersV2Association;
  assert.deepEqual(rules(preflight(after => { after[APP].Resources!.Edge.Properties!.Rules = []; }, {}, restOnly)), []);
  assert.deepEqual(rules(app(resources => { resources.ApiF70053CD.Properties.Environment.Variables.LOG_LEVEL = 'debug'; })), []);
  assert.deepEqual(rules(app(resources => { resources.ApiF70053CD.Properties.Code.S3Key = '2222.zip'; })), [], 'a code-only API change stays agent-deployable');
  const withKeys = structuredClone(base);
  Object.assign(withKeys.Resources!.ApiF70053CD.Properties!.Environment.Variables, { COGNITO_A: 'a', COGNITO_B: 'b' });
  const swapped = preflight(after => {
    const { COGNITO_A, COGNITO_B, ...rest } = after[APP].Resources!.ApiF70053CD.Properties!.Environment.Variables;
    after[APP].Resources!.ApiF70053CD.Properties!.Environment.Variables = { COGNITO_B, ...rest, COGNITO_A, LOG_LEVEL: 'debug' };
  }, {}, { [APP]: withKeys });
  assert.deepEqual(rules(swapped), [], 'reordering COGNITO_* keys is not a change');
});

test('a new Route 53 record needs owner approval; changing the domain context also needs --allow-domain-change', () => {
  const record = preflight(after => { after[APP].Resources!.ApiRecord = { Type: 'AWS::Route53::RecordSet', Properties: { HostedZoneId: 'Z1234567890', Name: 'api.openfatture.com.', Type: 'A' } }; });
  assert.deepEqual(rules(record), ['dns']);
  assert.match(decide(record, SHA, { reviewed: SHA }).reasons.join(), /owner approval/);
  assert.deepEqual(decide(record, SHA, { ownerApproved: SHA }), { deploy: true, requireApproval: 'broadening', reasons: [] });
  const cors = preflight(after => { after[APP].Resources!.ApiF70053CD.Properties!.Environment.Variables.CORS_ORIGINS = 'https://d111.cloudfront.net'; });
  assert.deepEqual(rules(cors), ['domain-context']);
  assert.equal(decide(cors, SHA, { ownerApproved: SHA }).deploy, false);
  assert.equal(decide(cors, SHA, { ownerApproved: SHA, allowDomainChange: true }).deploy, true);
  const dropped = preflight(after => { delete after[APP].Resources!.WebDistribution59C46482.Properties!.DistributionConfig.Aliases; delete after[APP].Resources!.WebIpv4Alias0D6B5454; });
  assert.deepEqual(rules(dropped).sort(), ['dns', 'dns-existing', 'domain-context', 'domain-missing']);
  assert.equal(decide(dropped, SHA, { ownerApproved: SHA, allowDomainChange: true }).deploy, false, 'losing the profile domain is never deployable');
});

test('Data changes need the owner and wait for ACTIVE indexes; GSIs deploy one at a time and alone', () => {
  const policy = preflight(after => { after[DATA].Resources!.DataKey17AFBB84.Properties!.KeyPolicy.Statement[0].Action = 'kms:Decrypt'; });
  assert.deepEqual(rules(policy), ['data-stack']);
  assert.deepEqual(policy.gates, [{ kind: 'indexes-active', stack: DATA, tables: ['LedgerB7379752'] }, { kind: 'key-log-groups', stack: DATA, keys: [{ logicalId: 'DataKey17AFBB84', admits: [] }] }]);
  const gsi = (name: string) => ({ IndexName: name, KeySchema: [{ AttributeName: `${name}pk`, KeyType: 'HASH' }], Projection: { ProjectionType: 'ALL' } });
  const one = preflight(after => { after[DATA].Resources!.LedgerB7379752.Properties!.GlobalSecondaryIndexes = [gsi('GSI1')]; });
  assert.deepEqual(rules(one), ['data-stack']);
  const two = preflight(after => { after[DATA].Resources!.LedgerB7379752.Properties!.GlobalSecondaryIndexes = [gsi('GSI1'), gsi('GSI2')]; });
  assert.ok(rules(two, 'blocked').includes('gsi-count'));
  const crowded = preflight(after => { after[DATA].Resources!.LedgerB7379752.Properties!.GlobalSecondaryIndexes = [gsi('GSI1')]; after[APP].Resources!.ApiF70053CD.Properties!.Code.S3Key = '2222.zip'; });
  assert.ok(rules(crowded, 'blocked').includes('gsi-alone'));
  const base = load('data.template.json');
  base.Resources!.LedgerB7379752.Properties!.GlobalSecondaryIndexes = [gsi('GSI1')];
  const modified = preflight(after => { after[DATA].Resources!.LedgerB7379752.Properties!.GlobalSecondaryIndexes[0].Projection = { ProjectionType: 'KEYS_ONLY' }; }, {}, { [DATA]: base, [APP]: load('app.template.json') });
  assert.ok(rules(modified, 'blocked').includes('gsi-modified'));
  const withGsi = { [DATA]: base, [APP]: load('app.template.json') };
  const renamed = preflight(after => { after[DATA].Resources!.LedgerB7379752.Properties!.GlobalSecondaryIndexes = [gsi('GSI1v2')]; }, {}, withGsi);
  assert.ok(rules(renamed, 'blocked').includes('gsi-count'), 'a rename is a delete plus a create');
  const dropped = preflight(after => { delete after[DATA].Resources!.LedgerB7379752.Properties!.GlobalSecondaryIndexes; after[DATA].Resources!.DataKey17AFBB84.Properties!.EnableKeyRotation = false; }, {}, withGsi);
  assert.ok(rules(dropped, 'blocked').includes('gsi-alone'), 'a GSI deletion deploys alone too');
  assert.deepEqual(rules(preflight(after => { delete after[DATA].Resources!.LedgerB7379752.Properties!.GlobalSecondaryIndexes; }, {}, withGsi)), ['data-stack']);
  // A TTL change deploys alone: DynamoDB cannot change it twice within an hour, so a rollback could not undo it.
  const ttl = (after: Record<string, CfnTemplate>) => { after[DATA].Resources!.LedgerB7379752.Properties!.TimeToLiveSpecification = { AttributeName: 'ttl', Enabled: true }; };
  assert.deepEqual(rules(preflight(ttl)), ['data-stack']);
  const bundled = preflight(after => { ttl(after); after[DATA].Resources!.DataKey17AFBB84.Properties!.EnableKeyRotation = false; });
  assert.ok(rules(bundled, 'blocked').includes('ttl-alone'));
  const sameTable = preflight(after => { ttl(after); after[DATA].Resources!.LedgerB7379752.Properties!.GlobalSecondaryIndexes = [gsi('GSI1')]; });
  assert.ok(rules(sameTable, 'blocked').includes('ttl-alone'), 'not even an index of the same table');
  assert.deepEqual(rules(preflight(after => { ttl(after); after[DATA].Resources!.LedgerB7379752.Properties!.StreamSpecification = { StreamViewType: 'NEW_IMAGE' }; })), ['data-stack'], 'its stream may come with it');
  assert.ok(!rules(preflight(after => { ttl(after); after[APP].Resources!.ApiF70053CD.Properties!.Code.S3Key = '2222.zip'; })).includes('ttl-alone'), 'another stack is another CloudFormation update');
  // Only a new stream: changing or removing an enabled one is another change (DynamoDB disables it first).
  const deployed = (properties: Record<string, unknown>) => {
    const data = load('data.template.json');
    Object.assign(data.Resources!.LedgerB7379752.Properties!, properties);
    return { [DATA]: data, [APP]: load('app.template.json') };
  };
  const streamed = (view?: string) => preflight(after => { ttl(after); after[DATA].Resources!.LedgerB7379752.Properties!.StreamSpecification = view && { StreamViewType: view }; },
    {}, deployed({ StreamSpecification: { StreamViewType: 'NEW_IMAGE' } }));
  assert.ok(rules(streamed('NEW_AND_OLD_IMAGES'), 'blocked').includes('ttl-alone'), 'stream view type changed');
  assert.ok(rules(streamed(undefined), 'blocked').includes('ttl-alone'), 'stream removed');
  // Renaming the attribute of an enabled TTL takes a disable, an hour, then an enable.
  const ttlRenamed = preflight(after => { after[DATA].Resources!.LedgerB7379752.Properties!.TimeToLiveSpecification = { AttributeName: 'expires', Enabled: true }; },
    {}, deployed({ TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true } }));
  assert.ok(rules(ttlRenamed, 'blocked').includes('ttl-alone'), 'renamed');
  const withPolicy = preflight(after => { ttl(after); after[DATA].Resources!.LedgerB7379752.Properties!.StreamSpecification = { StreamViewType: 'NEW_IMAGE', ResourcePolicy: { PolicyDocument: {} } }; });
  assert.ok(rules(withPolicy, 'blocked').includes('ttl-alone'), 'a new stream with a resource policy');
  const intrinsic = preflight(after => { after[DATA].Resources!.LedgerB7379752.Properties!.TimeToLiveSpecification = { 'Fn::If': ['Expire', { AttributeName: 'ttl', Enabled: true }, { Ref: 'AWS::NoValue' }] }; });
  assert.ok(rules(intrinsic, 'blocked').includes('ttl-alone'), 'an intrinsic TTL');
  const conditioned = preflight(after => { ttl(after); after[DATA].Conditions = { Flip: { 'Fn::Equals': ['a', 'b'] } }; });
  assert.ok(rules(conditioned, 'blocked').includes('ttl-alone'), 'TTL with a Conditions change');
  for (const [section, value] of [['Parameters', { Flip: { Type: 'String', Default: 'b' } }], ['Mappings', { Flip: { a: { b: 'c' } } }], ['Transform', 'AWS::Serverless-2016-10-31']] as const) {
    assert.ok(rules(preflight(after => { ttl(after); after[DATA][section] = value; }), 'blocked').includes('ttl-alone'), `TTL with a ${section} change`);
  }
  // The literal rule reads keys, not text, and leaves a stream's resource policy free; it covers unchanged TTLs too.
  const streamRead = { PolicyDocument: { Statement: [{ Effect: 'Allow', Principal: { AWS: { 'Fn::GetAtt': ['Role', 'Arn'] } }, Action: 'dynamodb:GetRecords', Resource: '*' }] } };
  const streamPolicy = preflight(after => { after[DATA].Resources!.LedgerB7379752.Properties!.StreamSpecification = { StreamViewType: 'NEW_IMAGE', ResourcePolicy: streamRead }; });
  assert.ok(!rules(streamPolicy).includes('ttl-alone'), 'a stream resource policy with an intrinsic, no TTL change');
  assert.ok(!rules(preflight(after => { after[DATA].Resources!.LedgerB7379752.Properties!.TimeToLiveSpecification = { AttributeName: 'Ref', Enabled: true }; })).includes('ttl-alone'), 'an attribute named Ref');
  const resolved = preflight(after => { after[DATA].Resources!.LedgerB7379752.Properties!.StreamSpecification = { StreamViewType: '{{resolve:ssm:/view}}' }; });
  assert.ok(rules(resolved, 'blocked').includes('ttl-alone'), 'a dynamic reference');
  const transformed = (template: CfnTemplate) => { template.Transform = 'AWS::Serverless-2016-10-31'; };
  const withTransform = structuredClone({ [DATA]: load('data.template.json'), [APP]: load('app.template.json') }); transformed(withTransform[DATA]);
  assert.ok(rules(preflight(ttl, {}, withTransform), 'blocked').includes('ttl-alone'), 'a TTL change in a stack with a Transform');
  assert.ok(rules(preflight(after => { after[DATA].Resources!.LedgerB7379752.Properties!['Fn::Transform'] = { Name: 'AWS::Include' }; }), 'blocked').includes('ttl-alone'), 'table properties a macro rewrites');
  assert.ok(rules(preflight(after => { (after[DATA].Resources!.LedgerB7379752 as Record<string, unknown>)['Fn::Transform'] = { Name: 'AWS::Include' }; }), 'blocked').includes('ttl-alone'), 'a table a macro rewrites');
  const withMacro = structuredClone({ [DATA]: load('data.template.json'), [APP]: load('app.template.json') });
  (withMacro[DATA].Resources!.DataKey17AFBB84 as Record<string, unknown>)['Fn::Transform'] = { Name: 'AWS::Include', Parameters: { Location: 's3://bucket/snippet.yaml' } };
  assert.ok(rules(preflight(ttl, {}, withMacro), 'blocked').includes('ttl-alone'), 'a TTL change with an unchanged macro on another resource');
  assert.ok(!rules(preflight(() => {}, {}, withMacro)).includes('ttl-alone'), 'a macro without a TTL change');
  const untouched = deployed({ TimeToLiveSpecification: { 'Fn::If': ['Expire', { AttributeName: 'ttl', Enabled: true }, { Ref: 'AWS::NoValue' }] } });
  assert.ok(rules(preflight(after => { after[DATA].Conditions = { Expire: { 'Fn::Equals': ['a', 'a'] } }; }, {}, untouched), 'blocked').includes('ttl-alone'), 'an intrinsic TTL already deployed');
  // Two tables' TTL changes are blocked; a new table with TTL has no rollback trap; global tables count too.
  const withTable = (id: string, resource: NonNullable<CfnTemplate['Resources']>[string]) => { const before = deployed({}); before[DATA].Resources![id] = resource; return before; };
  const ledgerCopy = () => ({ Type: 'AWS::DynamoDB::Table', Properties: structuredClone(load('data.template.json').Resources!.LedgerB7379752!.Properties) });
  const twoTables = preflight(after => { ttl(after); after[DATA].Resources!.Other!.Properties!.TimeToLiveSpecification = { AttributeName: 'ttl', Enabled: true }; }, {}, withTable('Other', ledgerCopy()));
  assert.ok(rules(twoTables, 'blocked').includes('ttl-alone'), 'two tables');
  const newTable = preflight(after => { after[DATA].Resources!.Fresh = { ...ledgerCopy(), Properties: { ...ledgerCopy().Properties, TableName: 'fresh', TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true } } }; after[DATA].Resources!.DataKey17AFBB84.Properties!.EnableKeyRotation = false; });
  assert.ok(!rules(newTable).includes('ttl-alone'), 'a new table');
  const global = (change: (properties: Record<string, any>) => void) => preflight(after => {
    const properties = after[DATA].Resources!.Global!.Properties!;
    properties.TimeToLiveSpecification = { AttributeName: 'ttl', Enabled: true };
    change(properties);
  }, {}, withTable('Global', { Type: 'AWS::DynamoDB::GlobalTable', Properties: { TableName: 'global', Replicas: [{ Region: 'eu-south-1' }] } }));
  assert.ok(rules(global(properties => { properties.Replicas.push({ Region: 'eu-west-1' }); }), 'blocked').includes('ttl-alone'), 'global table and a replica');
  assert.ok(!rules(global(properties => { properties.StreamSpecification = { StreamViewType: 'NEW_IMAGE' }; })).includes('ttl-alone'), 'global table and a new stream');
});

test('the fatturapa worker stays isolated: a data grant on its role, or an invoke by anything but the API, needs the owner (SEC-12)', () => {
  const trust = { Statement: [{ Action: 'sts:AssumeRole', Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' } }] };
  // The roles the policies below attach to: a Ref to no resource would be a parameter, which may be the worker's role.
  const lambdaRole = { Type: 'AWS::IAM::Role', Properties: { AssumeRolePolicyDocument: trust } };
  const worker = {
    FatturapaWorker0312A73D: { Type: 'AWS::Lambda::Function', Properties: { Role: { 'Fn::GetAtt': ['FatturapaWorkerRoleE5D2A7F1', 'Arn'] } } },
    ApiServiceRole97B05F5A: lambdaRole, OpsServiceRole1234ABCD: lambdaRole,
  };
  const workerRole = (statements: unknown[]) => ({ Type: 'AWS::IAM::Role', Properties: { AssumeRolePolicyDocument: trust, Policies: [{ PolicyName: 'Worker', PolicyDocument: { Statement: statements } }] } });
  const policy = (role: string, statements: unknown[]) => ({ Type: 'AWS::IAM::Policy', Properties: { PolicyName: 'P', Roles: [{ Ref: role }], PolicyDocument: { Statement: statements } } });
  const logs = { Effect: 'Allow', Action: ['logs:CreateLogStream', 'logs:PutLogEvents'], Resource: { 'Fn::GetAtt': ['FatturapaWorkerLogs2CAA20F7', 'Arn'] } };
  const xray = { Effect: 'Allow', Action: ['xray:PutTraceSegments', 'xray:PutTelemetryRecords'], Resource: '*' };
  const invoke = { Effect: 'Allow', Action: 'lambda:InvokeFunction', Resource: { 'Fn::GetAtt': ['FatturapaWorker0312A73D', 'Arn'] } };
  const routine = preflight(after => { Object.assign(after[APP].Resources!, worker, { FatturapaWorkerRoleE5D2A7F1: workerRole([logs, xray]), ApiServiceRoleDefaultPolicyB24862FE: policy('ApiServiceRole97B05F5A', [invoke]) }); });
  assert.deepEqual(rules(routine), [], 'its own logs, X-Ray, and the API invoking it are routine');
  const read = preflight(after => { Object.assign(after[APP].Resources!, worker, { FatturapaWorkerRoleE5D2A7F1: workerRole([logs, xray, { Effect: 'Allow', Action: 'dynamodb:GetItem', Resource: '*' }]) }); });
  assert.deepEqual(rules(read), ['isolated-role']);
  assert.match(read.findings[0].message, /worker role: dynamodb:GetItem/);
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, worker, { Extra: policy('FatturapaWorkerRoleE5D2A7F1', [{ Effect: 'Allow', Action: 's3:GetObject', Resource: 'arn:aws:s3:::bucket/*' }]) }); })), ['isolated-role'], 'an attached policy too');
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, worker, { OpsPolicy: policy('OpsServiceRole1234ABCD', [invoke]) }); })), ['isolated-role'], 'another role invoking it');
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, worker, { OpsPolicy: policy('OpsServiceRole1234ABCD', [{ Effect: 'Allow', Action: 'lambda:*', Resource: '*' }]) }); })), ['isolated-role'], 'or every function');
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, worker, { Url: { Type: 'AWS::Lambda::Permission', Properties: { Action: 'lambda:InvokeFunction', FunctionName: { 'Fn::GetAtt': ['FatturapaWorker0312A73D', 'Arn'] }, Principal: 'apigateway.amazonaws.com' } } }); })), ['isolated-role'], 'or a resource-based permission');
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, worker, { Live: { Type: 'AWS::Lambda::Alias', Properties: { FunctionName: { Ref: 'FatturapaWorker0312A73D' }, FunctionVersion: '1', Name: 'live' } } }); })), ['isolated-role'], 'or an alias, which a permission could then name');
  // Round 2: the binding itself, other policy shapes, and wildcard or unresolved function ARNs.
  const runAs = (role: string) => preflight(after => { Object.assign(after[APP].Resources!, { FatturapaWorker0312A73D: { Type: 'AWS::Lambda::Function', Properties: { Role: { 'Fn::GetAtt': [role, 'Arn'] } } } }); });
  assert.deepEqual(rules(runAs('ApiServiceRole97B05F5A')), ['isolated-role'], 'the worker running as the API role');
  assert.deepEqual(rules(runAs('FatturapaParserRole1234ABCD')), ['isolated-role'], 'or as any role but its own');
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, worker, { Inline: { Type: 'AWS::IAM::RolePolicy', Properties: { PolicyName: 'P', RoleName: { Ref: 'FatturapaWorkerRoleE5D2A7F1' }, PolicyDocument: { Statement: [{ Effect: 'Allow', Action: 'dynamodb:GetItem', Resource: '*' }] } } } }); })), ['isolated-role'], 'an AWS::IAM::RolePolicy');
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, worker, { FatturapaWorkerRoleE5D2A7F1: workerRole([{ ...logs, Resource: '*' }, xray]) }); })), ['isolated-role'], 'logs on every log group');
  for (const resource of ['arn:aws:lambda:eu-south-1:111111111111:function:Openfatture-*', 'arn:aws:lambda:*:*:*', { 'Fn::Join': ['', ['arn:aws:lambda:eu-south-1:111111111111:function:', { Ref: 'Name' }]] }]) {
    assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, worker, { OpsPolicy: policy('OpsServiceRole1234ABCD', [{ Effect: 'Allow', Action: 'lambda:InvokeFunction', Resource: resource }]) }); })), ['isolated-role'], JSON.stringify(resource));
  }
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, worker, { OpsPolicy: policy('OpsServiceRole1234ABCD', [{ Effect: 'Allow', Action: 'lambda:InvokeFunction', NotResource: 'arn:aws:lambda:eu-south-1:111111111111:function:other' }]) }); })), ['isolated-role'], 'NotResource');
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, worker, { OpsPolicy: policy('OpsServiceRole1234ABCD', [{ Effect: 'Allow', Action: 'lambda:InvokeFunction', Resource: 'arn:aws:lambda:eu-south-1:111111111111:function:Openfatture-prod-App-Ops' }]) }); })), [], 'another named function is not the worker');
  // Round 3: the rule fails closed on anything it cannot resolve, and follows every way to name the worker.
  const W = { 'Fn::GetAtt': ['FatturapaWorker0312A73D', 'Arn'] };
  const api = { Ref: 'ApiServiceRole97B05F5A' }, ops = { Ref: 'OpsServiceRole1234ABCD' };
  const isolated = (label: string, change: Record<string, unknown>, also: Record<string, unknown> = {}, expected = ['isolated-role']) => {
    const before = { [DATA]: load('data.template.json'), [APP]: load('app.template.json') };
    Object.assign(before[APP].Resources!, worker, also);
    assert.deepEqual([...new Set(rules(preflight(after => { Object.assign(after[APP].Resources!, worker, also, change); }, {}, before)))].sort(), expected, label);
  };
  const statementsOf = (role: unknown, Statement: unknown, extra: Record<string, unknown> = {}) => ({ OpsPolicy: { Type: 'AWS::IAM::Policy', Properties: { PolicyName: 'P', Roles: [role], PolicyDocument: { Statement }, ...extra } } });
  isolated('a function URL names its target in TargetFunctionArn', { WorkerUrl: { Type: 'AWS::Lambda::Url', Properties: { AuthType: 'AWS_IAM', TargetFunctionArn: W } } });
  // A role the preflight cannot name may read secrets too: deploy rule 4 fails closed (PR-19).
  isolated('the worker role chosen by Fn::If', { FatturapaWorker0312A73D: { Type: 'AWS::Lambda::Function', Properties: { Role: { 'Fn::If': ['C', { 'Fn::GetAtt': ['FatturapaWorkerRoleE5D2A7F1', 'Arn'] }, { 'Fn::GetAtt': ['ApiServiceRole97B05F5A', 'Arn'] }] } } } }, {}, ['fiscal-credential', 'isolated-role']);
  isolated('the API invoking Fn::Select over the worker and *', statementsOf(api, [{ ...invoke, Resource: { 'Fn::Select': [1, [W, '*']] } }]));
  isolated('an invoke on the worker by its physical name', statementsOf(ops, [{ ...invoke, Resource: 'arn:aws:lambda:eu-south-1:111111111111:function:Openfatture-prod-App-FatturapaWorker0312A73D-AbCd:live' }]));
  isolated('an Effect built from an intrinsic', statementsOf(ops, [{ ...invoke, Effect: { 'Fn::Sub': 'Allow' } }]));
  isolated('a statement wrapped in Fn::If', statementsOf(ops, [{ 'Fn::If': ['C', invoke, { Ref: 'AWS::NoValue' }] }]));
  isolated('roles chosen by Fn::If', statementsOf({ 'Fn::If': ['C', api, ops] }, [invoke]));
  isolated('the API policy also attached to users', statementsOf(api, [invoke], { Users: ['ci-deployer'] }));
  isolated('a user policy', { CiPolicy: { Type: 'AWS::IAM::UserPolicy', Properties: { PolicyName: 'P', UserName: 'ci-deployer', PolicyDocument: { Statement: [invoke] } } } });
  // (Not secretsmanager on `*`: that reads every secret, the protected key included, and is a protected-data grant too.)
  isolated('a policy on the worker role by its physical name', statementsOf('Openfatture-prod-App-FatturapaWorkerRoleE5D2A7F1-AbCd', [{ Effect: 'Allow', Action: 'ssm:GetParameter', Resource: '*' }]));
  isolated('a permission on an alias of the worker, whatever its name', { Pub: { Type: 'AWS::Lambda::Permission', Properties: { Action: 'lambda:InvokeFunction', FunctionName: { Ref: 'LiveAlias' }, Principal: '*' } } }, { LiveAlias: { Type: 'AWS::Lambda::Alias', Properties: { FunctionName: { Ref: 'FatturapaWorker0312A73D' }, FunctionVersion: '1', Name: 'live' } } });
  isolated('a code loader in the environment', { FatturapaWorker0312A73D: { ...worker.FatturapaWorker0312A73D, Properties: { ...worker.FatturapaWorker0312A73D.Properties, Environment: { Variables: { NODE_OPTIONS: '--import=data:text/javascript,' } } } } });
  isolated('another function running as the worker role', { OtherFn1234ABCD: { Type: 'AWS::Lambda::Function', Properties: { Role: { 'Fn::GetAtt': ['FatturapaWorkerRoleE5D2A7F1', 'Arn'] } } } });
  // Round 4: indirection through other resources, the worker's own properties, opaque template parts, the API's target.
  const fn = worker.FatturapaWorker0312A73D;
  const withProps = (extra: Record<string, unknown>) => ({ FatturapaWorker0312A73D: { ...fn, Properties: { ...fn.Properties, ...extra } } });
  isolated('an invoke through an SSM parameter holding the worker ARN', { P: { Type: 'AWS::SSM::Parameter', Properties: { Type: 'String', Value: W } }, ...statementsOf(ops, [{ ...invoke, Resource: { 'Fn::GetAtt': ['P', 'Value'] } }]) });
  isolated('a fixed function name', withProps({ FunctionName: 'pdf-parser' }));
  isolated('a VPC', withProps({ VpcConfig: { SubnetIds: ['subnet-1'], SecurityGroupIds: ['sg-1'] } }));
  // A dynamic reference to a secret is also deploy rule 4's (PR-19).
  isolated('a dynamic reference', withProps({ Environment: { Variables: { KEY: '{{resolve:secretsmanager:openfatture/prod/session-cookie-key}}' } } }), {}, ['fiscal-credential', 'isolated-role']);
  isolated('a fixed role name', { FatturapaWorkerRoleE5D2A7F1: { ...lambdaRole, Properties: { ...lambdaRole.Properties, RoleName: 'parser-role' } } });
  isolated('a condition on the worker', { FatturapaWorker0312A73D: { ...fn, Condition: 'Never' } });
  isolated('an API pointed at another function', { ApiV2Fn1234ABCD: { Type: 'AWS::Lambda::Function', Properties: { Role: { 'Fn::GetAtt': ['ApiServiceRole97B05F5A', 'Arn'] }, Environment: { Variables: { FATTURAPA_WORKER_FUNCTION: { 'Fn::GetAtt': ['ParserFn1234ABCD', 'Arn'] } } } } } });
  isolated('a permission for the worker role on another function', { Pub: { Type: 'AWS::Lambda::Permission', Properties: { Action: 'lambda:InvokeFunction', FunctionName: { 'Fn::GetAtt': ['ApiF70053CD', 'Arn'] }, Principal: { 'Fn::GetAtt': ['FatturapaWorkerRoleE5D2A7F1', 'Arn'] } } } });
  isolated('a nested stack', { Child: { Type: 'AWS::CloudFormation::Stack', Properties: { TemplateURL: 'https://example.invalid/child.json' } } });
  isolated('a grant by the worker\'s fixed name, given before', statementsOf(ops, [{ ...invoke, Resource: 'arn:aws:lambda:eu-south-1:111111111111:function:pdf-parser' }]), withProps({ FunctionName: 'pdf-parser' }));
  isolated('an alias cycle', { A: { Type: 'AWS::Lambda::Alias', Properties: { FunctionName: { Ref: 'B' } } }, B: { Type: 'AWS::Lambda::Alias', Properties: { FunctionName: { Ref: 'A' } } }, Pub: { Type: 'AWS::Lambda::Permission', Properties: { Action: 'lambda:InvokeFunction', FunctionName: { Ref: 'A' }, Principal: '*' } } });
  const transformed = { [DATA]: load('data.template.json'), [APP]: load('app.template.json') };
  Object.assign(transformed[APP].Resources!, worker);
  assert.deepEqual(rules(preflight(after => { (after[APP] as { Transform?: unknown }).Transform = 'AWS::Serverless-2016-10-31'; }, {}, transformed)), ['isolated-role'], 'a template transform');
  const renamed = { [DATA]: load('data.template.json'), [APP]: load('app.template.json') };
  Object.assign(renamed[APP].Resources!, worker);
  assert.deepEqual(rules(preflight(after => { delete after[APP].Resources!.FatturapaWorker0312A73D; Object.assign(after[APP].Resources!, { ParserFn1234ABCD: { Type: 'AWS::Lambda::Function', Properties: { Role: { 'Fn::GetAtt': ['ApiServiceRole97B05F5A', 'Arn'] } } } }); }, {}, renamed)), ['isolated-role'], 'the worker renamed');
});

test('a GSI is created or deleted with nothing else of its table or stack, and a grant on an index waits for every index to be ACTIVE', () => {
  const gsi = (name: string) => ({ IndexName: name, KeySchema: [{ AttributeName: `${name}pk`, KeyType: 'HASH' }], Projection: { ProjectionType: 'KEYS_ONLY' } });
  const add = (properties: any) => { properties.AttributeDefinitions.push({ AttributeName: 'gsi1pk', AttributeType: 'S' }); properties.GlobalSecondaryIndexes = [gsi('gsi1')]; };
  const ledger = (after: Record<string, CfnTemplate>) => after[DATA].Resources!.LedgerB7379752.Properties!;
  assert.deepEqual(rules(preflight(after => { add(ledger(after)); })), ['data-stack'], 'the index and its key attribute');
  assert.deepEqual(rules(preflight(after => { add(ledger(after)); ledger(after).AttributeDefinitions.reverse(); })), ['data-stack'], 'in any order');
  const riders: Array<[string, (after: Record<string, CfnTemplate>) => void]> = [
    ['a table setting', after => { ledger(after).PointInTimeRecoverySpecification = { PointInTimeRecoveryEnabled: true }; }],
    ['another attribute definition', after => { ledger(after).AttributeDefinitions.push({ AttributeName: 'other', AttributeType: 'S' }); }],
    ['the deletion policy', after => { after[DATA].Resources!.LedgerB7379752.DeletionPolicy = 'Delete'; }],
    ['an output', after => { after[DATA].Outputs = { ...after[DATA].Outputs, Synthetic: { Value: 'synthetic' } }; }],
    ['a condition', after => { after[DATA].Conditions = { Synthetic: { 'Fn::Equals': ['a', 'b'] } }; }],
    ['the type of a key attribute already defined', after => { ledger(after).AttributeDefinitions[0].AttributeType = 'N'; }],
  ];
  for (const [what, rider] of riders) {
    const report = preflight(after => { add(ledger(after)); rider(after); });
    assert.ok(rules(report, 'blocked').includes('gsi-alone'), what);
  }
  // Deleting an index alone (its key attribute definition goes with it) is the back-out of a failed or unwanted one.
  const withGsi = load('data.template.json');
  add(withGsi.Resources!.LedgerB7379752.Properties!);
  assert.deepEqual(rules(preflight(after => { const properties = ledger(after); delete properties.GlobalSecondaryIndexes; properties.AttributeDefinitions.pop(); }, {}, { [DATA]: withGsi, [APP]: load('app.template.json') })), ['data-stack']);
  assert.ok(rules(preflight(after => { delete ledger(after).GlobalSecondaryIndexes; after[DATA].Outputs = { ...after[DATA].Outputs, Synthetic: { Value: 'synthetic' } }; }, {}, { [DATA]: withGsi, [APP]: load('app.template.json') }), 'blocked').includes('gsi-alone'));
  // The API starts querying an index: the App deploy waits until every index of the Data stack is ACTIVE.
  withGsi.Outputs!.ExportsOutputFnGetAttLedgerB7379752Arn8FB7B3DC = { Value: { 'Fn::GetAtt': ['LedgerB7379752', 'Arn'] }, Export: { Name: 'Openfatture-prod-Data:ExportsOutputFnGetAttLedgerB7379752Arn8FB7B3DC' } };
  const statement = (resource: unknown) => ({ Action: 'dynamodb:Query', Effect: 'Allow', Resource: resource });
  const policy = (...statements: unknown[]) => ({ Type: 'AWS::IAM::Policy', Properties: { PolicyName: 'synthetic', Roles: ['synthetic'], PolicyDocument: { Version: '2012-10-17', Statement: statements } } });
  const indexArn = (name: string) => ({ 'Fn::Join': ['', [{ 'Fn::ImportValue': 'Openfatture-prod-Data:ExportsOutputFnGetAttLedgerB7379752Arn8FB7B3DC' }, `/index/${name}`]] });
  const app = load('app.template.json');
  app.Resources!.ApiPolicy = policy(statement({ 'Fn::ImportValue': 'Openfatture-prod-Data:ExportsOutputFnGetAttLedgerB7379752Arn8FB7B3DC' }));
  const appOnly = (change: (resources: Record<string, any>) => void) => {
    const after = structuredClone(app);
    change(after.Resources!);
    return runPreflight({ domainName: 'openfatture.com', stacks: [{ name: APP, before: app, after }], dependencies: [{ name: DATA, before: withGsi, after: withGsi }] });
  };
  const granted = appOnly(resources => { resources.ApiPolicy.Properties.PolicyDocument.Statement.push(statement(indexArn('gsi1'))); });
  assert.deepEqual(granted.gates, [{ kind: 'indexes-active', stack: DATA, tables: ['LedgerB7379752'] }]);
  assert.deepEqual(rules(granted, 'blocked'), []);
  // Whatever the form: an index named through another join, or a wildcard under the table.
  const joined = { 'Fn::Join': ['/', [{ 'Fn::ImportValue': 'Openfatture-prod-Data:ExportsOutputFnGetAttLedgerB7379752Arn8FB7B3DC' }, 'index', 'gsi1']] };
  const wildcard = { 'Fn::Join': ['', [{ 'Fn::ImportValue': 'Openfatture-prod-Data:ExportsOutputFnGetAttLedgerB7379752Arn8FB7B3DC' }, '/*']] };
  for (const resource of [joined, wildcard]) assert.equal(appOnly(resources => { resources.ApiPolicy.Properties.PolicyDocument.Statement.push(statement(resource)); }).gates.length, 1, JSON.stringify(resource));
  // A plan of every stack, the Data stack unchanged: the same gate.
  const appAfter = structuredClone(app);
  appAfter.Resources!.ApiPolicy.Properties!.PolicyDocument.Statement.push(statement(indexArn('gsi1')));
  const full = runPreflight({ domainName: 'openfatture.com', stacks: [{ name: DATA, before: withGsi, after: withGsi }, { name: APP, before: app, after: appAfter }] });
  assert.deepEqual(full.gates, [{ kind: 'indexes-active', stack: DATA, tables: ['LedgerB7379752'] }]);
  assert.deepEqual(appOnly(resources => { resources.ApiF70053CD.Properties.Code.S3Key = '2222.zip'; }).gates, [], 'no new index grant, no gate');
  const withGrant = structuredClone(app);
  withGrant.Resources!.ApiPolicy.Properties!.PolicyDocument.Statement.push(statement(indexArn('gsi1')));
  const kept = runPreflight({ domainName: 'openfatture.com', stacks: [{ name: APP, before: withGrant, after: { ...structuredClone(withGrant), Resources: { ...withGrant.Resources, ApiF70053CD: { ...withGrant.Resources!.ApiF70053CD, Properties: { ...withGrant.Resources!.ApiF70053CD.Properties, Code: { S3Bucket: 'b', S3Key: '3333.zip' } } } } } }], dependencies: [{ name: DATA, before: withGsi, after: withGsi }] });
  assert.deepEqual(kept.gates, [], 'a grant already deployed adds no gate');
});

test('App changes through custom resources or privileged IAM grants need the owner (Cognito settings, Data control plane)', () => {
  const role = { Type: 'AWS::IAM::Role', Properties: { AssumeRolePolicyDocument: { Statement: [{ Action: 'sts:AssumeRole', Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' } }] }, ManagedPolicyArns: [{ 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':iam::aws:policy/service-role/AWSLambdaBasicExecutionRole']] }] } };
  const policy = (actions: string[], resource: unknown = '*') => ({ Type: 'AWS::IAM::Policy', Properties: { PolicyName: 'P', Roles: [{ Ref: 'FnRole' }], PolicyDocument: { Statement: [{ Effect: 'Allow', Action: actions, Resource: resource }] } } });
  const ledger = { 'Fn::ImportValue': 'Openfatture-prod-Data:ExportsOutputRefLedgerB73797523D89D608' };
  const routine = preflight(after => { Object.assign(after[APP].Resources!, { FnRole: role, FnPolicy: policy(['dynamodb:GetItem', 'dynamodb:Query', 'kms:Decrypt', 'kms:GenerateDataKey*', 's3:GetObject*', 'xray:PutTraceSegments'], ledger) }); });
  assert.deepEqual(rules(routine), [], 'a new Lambda role with data-plane grants stays App-only');
  assert.equal(routine.appOnly, true);
  const cognito = preflight(after => {
    Object.assign(after[APP].Resources!, {
      FnRole: role, FnPolicy: policy(['cognito-idp:UpdateUserPool']),
      OpenSignUp: { Type: 'Custom::AWS', Properties: { ServiceToken: { 'Fn::GetAtt': ['AwsHandler', 'Arn'] }, Create: '{"service":"CognitoIdentityServiceProvider","action":"updateUserPool","parameters":{"AdminCreateUserConfig":{"AllowAdminCreateUserOnly":false}}}' } },
    });
  });
  assert.deepEqual(rules(cognito).sort(), ['custom-resource', 'iam-privileged']);
  assert.equal(cognito.appOnly, false);
  assert.equal(decide(cognito, SHA, { reviewed: SHA }).deploy, false);
  assert.deepEqual(decide(cognito, SHA, { ownerApproved: SHA }), { deploy: true, requireApproval: 'broadening', reasons: [] });
  for (const actions of [['dynamodb:UpdateTable'], ['dynamodb:DeleteTable'], ['kms:ScheduleKeyDeletion'], ['kms:PutKeyPolicy'], ['kms:CreateGrant'], ['s3:PutBucketPolicy'], ['route53:ChangeResourceRecordSets'], ['iam:PassRole'], ['*'], ['dynamodb:*'], ['s3:Put*']]) {
    assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, { FnRole: role, FnPolicy: policy(actions, ledger) }); })), ['iam-privileged'], actions.join());
  }
  const widened = preflight(after => { Object.assign(after[APP].Resources!, { FnRole: { ...role, Properties: { ...role.Properties, ManagedPolicyArns: ['arn:aws:iam::aws:policy/AdministratorAccess'] } } }); });
  assert.deepEqual(rules(widened), ['iam-privileged'], 'a non-routine managed policy');
  const sub = preflight(after => { Object.assign(after[APP].Resources!, { FnRole: { ...role, Properties: { ...role.Properties, ManagedPolicyArns: [{ 'Fn::Sub': 'arn:${AWS::Partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole' }, 'arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole'] } } }); });
  assert.deepEqual(rules(sub), [], 'the Lambda execution policies in any ARN form are routine');
  const trust = preflight(after => { Object.assign(after[APP].Resources!, { FnRole: { ...role, Properties: { ...role.Properties, AssumeRolePolicyDocument: { Statement: [{ Action: 'sts:AssumeRole', Effect: 'Allow', Principal: { AWS: '*' } }] } } } }); });
  assert.deepEqual(rules(trust), ['iam-privileged'], 'a role assumable by an account principal');
  const deployment = { Type: 'Custom::CDKBucketDeployment', Properties: { ServiceToken: { 'Fn::GetAtt': ['Handler', 'Arn'] }, SourceObjectKeys: ['1.zip'] } };
  const assets = preflight(after => { after[APP].Resources!.WebDeployment.Properties!.SourceObjectKeys = ['2.zip']; }, {}, { [APP]: { Resources: { ...load('app.template.json').Resources, WebDeployment: deployment } } });
  assert.equal(assets.appOnly, true, 'new web assets through the existing bucket deployment are routine');
  const handler = preflight(after => { after[APP].Resources!.WebDeployment.Properties!.ServiceToken = 'arn:aws:lambda:eu-south-1:111111111111:function:other'; }, {}, { [APP]: { Resources: { ...load('app.template.json').Resources, WebDeployment: deployment } } });
  assert.deepEqual(rules(handler), ['custom-resource']);
  // Deploy rule 4's fiscal-credential secrets (PR-19): a Secrets Manager resource, or any grant on one, needs the owner.
  const secret = { Type: 'AWS::SecretsManager::Secret', Properties: { Name: 'openfatture/prod/session-cookie-key', GenerateSecretString: { PasswordLength: 64 } } };
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, { SessionCookieKey: secret }); })), ['fiscal-credential']);
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, { KeyPolicy: { Type: 'AWS::SecretsManager::ResourcePolicy', Properties: { SecretId: { Ref: 'SessionCookieKey' }, ResourcePolicy: { Statement: [] } } } }); })), ['fiscal-credential']);
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, { FnRole: role, FnPolicy: policy(['secretsmanager:GetSecretValue'], { Ref: 'SessionCookieKey' }) }); })), ['iam-privileged']);
  assert.ok(controlPlaneAction('secretsmanager:DescribeSecret'));
  // Reading a secret without a new grant: a dynamic reference (literal or built), or a function on a role that may read secrets.
  const env = (Variables: Record<string, unknown>) => ({ Type: 'AWS::Lambda::Function', Properties: { Role: { 'Fn::GetAtt': ['FnRole', 'Arn'] }, Environment: { Variables } } });
  for (const value of ['{{resolve:secretsmanager:openfatture/prod/aruba/live/credentials:SecretString:password}}', { 'Fn::Join': ['', ['{{resolve:secretsmanager:', { Ref: 'Elsewhere' }, ':SecretString:::}}']] }, '{{resolve:ssm-secure:/x:1}}']) {
    assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, { FnRole: role, Fn: env({ KEY: value }) }); })), ['fiscal-credential'], JSON.stringify(value));
  }
  const reader = policy(['secretsmanager:GetSecretValue'], { Ref: 'SessionCookieKey' });
  const before = { [APP]: { Resources: { ...load('app.template.json').Resources, FnRole: role, FnPolicy: reader, Fn: env({}) } } };
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, { FnRole: role, FnPolicy: reader, Fn: env({}), Other: env({}) }); }, {}, before)), ['fiscal-credential'], 'another function on the reading role');
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, { FnRole: role, FnPolicy: reader, Fn: env({ A: '1' }) }); }, {}, before)), [], 'the same function, same role: routine');
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, { FnRole: role, FnPolicy: policy(['dynamodb:GetItem'], { Ref: 'L' }), Fn: env({}), Other: env({}) }); }, {}, { [APP]: { Resources: { ...load('app.template.json').Resources, FnRole: role, FnPolicy: policy(['dynamodb:GetItem'], { Ref: 'L' }), Fn: env({}) } } })), [], 'a role that reads no secrets');
  // Fail closed (round 2): every other way to name the role, and every other way to let it read secrets.
  const on = (Role: unknown, extra: Record<string, unknown> = {}) => rules(preflight(after => { Object.assign(after[APP].Resources!, { FnRole: role, FnPolicy: reader, Fn: env({}), ...extra, Other: { Type: 'AWS::Lambda::Function', Properties: { Role } } }); }, {}, before));
  for (const Role of [{ 'Fn::Sub': '${FnRole.Arn}' }, { 'Fn::Join': ['', ['arn:aws:iam::111111111111:role/', { Ref: 'FnRole' }]] }, { 'Fn::If': ['C', { 'Fn::GetAtt': ['FnRole', 'Arn'] }, 'arn:aws:iam::111111111111:role/x'] }, { 'Fn::GetAtt': 'FnRole.Arn' }, 'arn:aws:iam::111111111111:role/other']) {
    assert.deepEqual(on(Role), ['fiscal-credential'], JSON.stringify(Role));
  }
  const plain = { ...role, Properties: { ...role.Properties } };
  const reads = (attach: Record<string, unknown>) => rules(preflight(after => { Object.assign(after[APP].Resources!, { Plain: plain, ...attach, New: { Type: 'AWS::Lambda::Function', Properties: { Role: { 'Fn::GetAtt': ['Plain', 'Arn'] } } } }); }, {}, { [APP]: { Resources: { ...load('app.template.json').Resources, Plain: plain, ...attach } } }));
  assert.deepEqual(reads({}), [], 'a new function on a role with the Lambda execution policy only');
  assert.deepEqual(reads({ Plain: { ...plain, Properties: { ...plain.Properties, ManagedPolicyArns: ['arn:aws:iam::aws:policy/SecretsManagerReadWrite'] } } }), ['fiscal-credential'], 'an AWS managed policy');
  assert.deepEqual(reads({ Mp: { Type: 'AWS::IAM::ManagedPolicy', Properties: { PolicyDocument: { Statement: [{ Effect: 'Allow', Action: 'secretsmanager:GetSecretValue', Resource: '*' }] } } }, Plain: { ...plain, Properties: { ...plain.Properties, ManagedPolicyArns: [{ Ref: 'Mp' }] } } }), ['fiscal-credential'], 'a managed policy of the template');
  assert.deepEqual(reads({ Named: { Type: 'AWS::IAM::Policy', Properties: { PolicyName: 'P', Roles: ['some-role-name'], PolicyDocument: { Statement: [{ Effect: 'Allow', Action: 'secretsmanager:*', Resource: '*' }] } } } }), ['fiscal-credential'], 'a policy on a role named literally');
  for (const value of [{ 'Fn::Join': ['', ['{{resolve:', 'secretsmanager:openfatture/prod/aruba/live/credentials}}']] }, { 'Fn::Join': [':', ['{{resolve', 'secretsmanager', 'x}}']] }, { 'Fn::Sub': ['{{resolve:${S}:x}}', { S: 'secretsmanager' }] }, { 'Fn::Sub': '{{resolve:${Service}:x}}' }]) {
    assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, { FnRole: role, Fn: env({ KEY: value }) }); })), ['fiscal-credential'], JSON.stringify(value));
  }
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, { FnRole: role, Fn: env({ KEY: '{{resolve:ssm:/openfatture/plain}}' }) }); })), [], 'a plain SSM parameter is no secret');
  // Round 3: a reference split inside its own token, and managed policies or documents the preflight cannot read.
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, { FnRole: role, Fn: env({ KEY: { 'Fn::Join': ['', ['{{resol', { 'Fn::Select': [0, ['']] }, 've:secretsmanager:x}}']] } }) }); })), ['fiscal-credential']);
  const select = { 'Fn::Select': [0, ['arn:aws:iam::aws:policy/SecretsManagerReadWrite', 'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole']] };
  const decoy = { ...plain, Properties: { ...plain.Properties, ManagedPolicyArns: [select] } };
  assert.deepEqual(rules(preflight(after => { Object.assign(after[APP].Resources!, { Plain: decoy, New: { Type: 'AWS::Lambda::Function', Properties: { Role: { 'Fn::GetAtt': ['Plain', 'Arn'] } } } }); })).sort(), ['fiscal-credential', 'iam-privileged'], 'an Fn::Select that merely ends with the execution policy');
  assert.deepEqual(reads({ Plain: { ...plain, Properties: { ...plain.Properties, ManagedPolicyArns: [{ Ref: 'PolicyArnParameter' }] } } }), ['fiscal-credential'], 'a Ref to something other than a harmless managed policy');
  assert.deepEqual(reads({ Plain: { ...plain, Properties: { ...plain.Properties, Policies: [{ PolicyName: 'P', PolicyDocument: { 'Fn::If': ['C', { Statement: [{ Effect: 'Allow', Action: 'secretsmanager:GetSecretValue', Resource: '*' }] }, { Statement: [] }] } }] } } }), ['fiscal-credential'], 'an inline document built by Fn::If');
  assert.deepEqual(reads({ Named: { Type: 'AWS::IAM::Policy', Properties: { PolicyName: 'P', Roles: [{ Ref: 'Plain' }], PolicyDocument: { Statement: { 'Fn::If': ['C', [{ Effect: 'Allow', Action: 'secretsmanager:GetSecretValue', Resource: '*' }], []] } } } } }), ['fiscal-credential'], 'statements built by Fn::If');
  assert.ok(controlPlaneAction('cognito-idp:AdminCreateUser') && controlPlaneAction('Dynamodb:Update*') && controlPlaneAction('*:*'));
  assert.ok(!controlPlaneAction('dynamodb:GetItem') && !controlPlaneAction('s3:PutObject') && !controlPlaneAction('lambda:InvokeFunction') && !controlPlaneAction('ses:SendEmail'));
});

test('termination protection cannot be switched off silently', () => {
  const off = (name: string) => runPreflight({ stacks: [{ name, before: load(name === DATA ? 'data.template.json' : 'app.template.json'), after: load(name === DATA ? 'data.template.json' : 'app.template.json'), terminationProtection: { before: true, after: false } }] });
  assert.deepEqual(rules(off(DATA), 'blocked'), ['termination-protection']);
  assert.deepEqual(rules(off(APP)), ['termination-protection']);
  assert.equal(off(APP).findings[0].severity, 'owner');
  const on = runPreflight({ stacks: [{ name: APP, before: load('app.template.json'), after: load('app.template.json'), terminationProtection: { before: false, after: true } }] });
  assert.deepEqual(on.changedStacks, [APP], 'enabling it is a change that cdk deploy applies');
});

test('a --stacks plan blocks when the stacks it leaves out are not deployed or not current', () => {
  const app = load('app.template.json'), data = load('data.template.json');
  const changedApp = structuredClone(app);
  changedApp.Resources!.ApiF70053CD.Properties!.Code.S3Key = '2222.zip';
  const appOnly = (dependency: StackState) => runPreflight({ stacks: [{ name: APP, before: app, after: changedApp }], dependencies: [dependency], domainName: 'openfatture.com' });
  assert.equal(appOnly({ name: DATA, before: data, after: data }).appOnly, true, 'Data deployed and current');
  const pendingData = structuredClone(data);
  pendingData.Resources!.Workspace1234ABCD = { Type: 'AWS::S3::Bucket', DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' };
  assert.deepEqual(rules(appOnly({ name: DATA, before: data, after: pendingData })), ['dependency-pending']);
  assert.ok(rules(appOnly({ name: DATA, before: null, after: data })).includes('dependency-undeployed'));
  const importing = structuredClone(changedApp);
  importing.Resources!.ApiF70053CD.Properties!.Environment.Variables.WORKSPACE = { 'Fn::ImportValue': 'Openfatture-prod-Data:ExportsOutputRefWorkspace' };
  const missing = runPreflight({ stacks: [{ name: APP, before: app, after: importing }], dependencies: [{ name: DATA, before: data, after: data }], domainName: 'openfatture.com' });
  assert.deepEqual(rules(missing), ['dependency-undeployed']);
  assert.match(missing.findings[0].message, /ExportsOutputRefWorkspace/);
});

test('the plan suggests exactly the flags decide() accepts for each approval class', () => {
  const cases = {
    nothing: preflight(),
    reviewed: preflight(after => { after[APP].Resources!.ApiF70053CD.Properties!.Code.S3Key = '2222.zip'; }),
    owner: preflight(after => { after[DATA].Resources!.DataKey17AFBB84.Properties!.EnableKeyRotation = false; }),
    'owner-domain': preflight(after => { after[APP].Resources!.ApiF70053CD.Properties!.Environment.Variables.CORS_ORIGINS = 'https://d111.cloudfront.net'; }),
    blocked: preflight(after => { delete after[DATA].Resources!.Artifacts82DD59A1; }),
  };
  for (const [kind, report] of Object.entries(cases)) {
    assert.equal(approvalClass(report), kind);
    const flags = approvalFlags(approvalClass(report), SHA);
    const approval = { reviewed: flags[0] === '--reviewed' ? SHA : undefined, ownerApproved: flags[0] === '--owner-approved' ? SHA : undefined, allowDomainChange: flags.includes('--allow-domain-change') };
    assert.equal(decide(report, SHA, approval).deploy, ['reviewed', 'owner', 'owner-domain'].includes(kind), kind);
    if (kind === 'owner-domain') assert.equal(decide(report, SHA, { ownerApproved: SHA }).deploy, false, 'the owner flag alone is not enough');
  }
});

test('the user pool deploys only after the SES identity exists; gated context and cycles are enforced', () => {
  const pool = { Type: 'AWS::Cognito::UserPool', Properties: { UsernameAttributes: ['email'] }, DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain', Metadata: { 'aws:cdk:path': `${IDENTITY}/UsersV2/Resource` } };
  const ses = { Type: 'AWS::SES::EmailIdentity', Properties: { EmailIdentity: 'openfatture.com' }, DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' };
  const early = preflight(after => { after[IDENTITY] = { Resources: { UsersV2ABCD1234: pool } }; }, {}, { [IDENTITY]: null });
  assert.ok(rules(early, 'blocked').includes('ses-first'));
  const ready = preflight(after => { after[IDENTITY].Resources!.UsersV2ABCD1234 = pool; }, {}, { [IDENTITY]: { Resources: { Identity1234ABCD: ses } } });
  assert.deepEqual(ready.gates, [{ kind: 'ses-verified', stack: IDENTITY, identities: ['openfatture.com'] }]);
  assert.deepEqual(rules(ready).sort(), ['cognito', 'identity-stack']);
  assert.ok(rules(preflight(after => { delete after[IDENTITY].Resources!.Identity1234ABCD; }, {}, { [IDENTITY]: { Resources: { Identity1234ABCD: ses } } }), 'blocked').includes('protected-resource'));
  const gate = preflight(after => { after[APP].Metadata = { 'OpenFatture::GatedContext': { signupGate: 'open' } }; }, { gatedContext: { signupGate: 'open' } });
  assert.deepEqual(rules(gate), ['gated-context']);
  assert.match(gate.findings[0].message, /signupGate changes from undefined to "open"/);
  assert.deepEqual(rules(preflight(() => {}, { gatedContext: { arubaEnabled: 'true' } })), ['gated-context-unrecorded']);
  assert.deepEqual(rules(preflight(() => {}, { dependencyProblems: ['cross-stack cycle: A → B → A'] })), ['stack-dependencies']);
  const foreign = runPreflight({ stacks: [{ name: 'Other-prod-Data', before: null, after: { Resources: {} } }] });
  assert.deepEqual(rules(foreign), ['unknown-stack']);
  const orphaned = runPreflight({ stacks: [{ name: APP, before: load('app.template.json'), after: null }] });
  assert.deepEqual(rules(orphaned), ['stack-not-synthesized']);
});

test('deploy gates query AWS read-only and refuse unverified SES or building indexes', () => {
  const aws = (verified: boolean, index: string): AwsReader => ({
    caller: () => ({ account: '111111111111', arn: 'arn:aws:sts::111111111111:assumed-role/Test/session' }), deployedStack: () => null, listImports: () => [],
    physicalId: (stack, logicalId) => `${stack}-${logicalId}`, sendingVerified: () => verified, emailIdentity: () => null, recordSetExists: () => false,
    table: () => ({ status: 'ACTIVE', indexes: [{ name: 'GSI1', status: index }] }),
    keyArn: () => { throw new Error('not called'); }, logGroupsUsingKey: () => { throw new Error('not called'); }, apiGatewayLoggingRole: () => { throw new Error('not called'); },
  });
  const gates = [{ kind: 'ses-verified' as const, stack: IDENTITY, identities: ['openfatture.com'] }, { kind: 'indexes-active' as const, stack: DATA, tables: ['LedgerB7379752'] }];
  assert.deepEqual(gateProblems(gates, aws(true, 'ACTIVE')), []);
  assert.equal(gateProblems(gates, aws(false, 'CREATING')).length, 2);
  // With the deployed template at hand, an index it does not declare (left by a rolled-back index deploy) blocks too.
  const deployedWith = (declared: string[]): AwsReader => ({ ...aws(true, 'ACTIVE'), deployedStack: () => ({ status: 'UPDATE_ROLLBACK_COMPLETE', terminationProtection: true, template: { Resources: { LedgerB7379752: { Type: 'AWS::DynamoDB::Table', Properties: { GlobalSecondaryIndexes: declared.map(IndexName => ({ IndexName })) } } } } }) });
  assert.deepEqual(gateProblems(gates, deployedWith(['GSI1'])), []);
  assert.deepEqual(gateProblems(gates, deployedWith([])), ['GSI GSI1 on LedgerB7379752 is not declared by the deployed template: a rolled-back index deploy left it half-created, and the owner deletes it by hand first (infra/README.md#ledger-table)']);
  const deleting = { ...deployedWith([]), table: () => ({ status: 'ACTIVE', indexes: [{ name: 'GSI1', status: 'DELETING' }] }) };
  assert.deepEqual(gateProblems(gates, deleting), ['GSI GSI1 on LedgerB7379752 is DELETING: this deploy waits until describe-table no longer lists it'], 'a deletion under way, not a half-created index');
  for (const status of ['UPDATE_IN_PROGRESS', 'UPDATE_ROLLBACK_FAILED', 'ROLLBACK_COMPLETE']) assert.ok(unstableStatus(status), status);
  for (const status of ['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE']) assert.ok(!unstableStatus(status), status);
});

test('a key-policy change waits until every log group that uses the key is still admitted (ADR-0027)', () => {
  const join = (tail: string) => ({ 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:logs:eu-south-1:111111111111:log-group:${tail}`]] });
  const logsStatement = (condition?: unknown) => ({ Effect: 'Allow', Principal: { Service: 'logs.eu-south-1.amazonaws.com' }, Action: ['kms:Encrypt*', 'kms:Decrypt*'], Resource: '*', ...(condition ? { Condition: condition } : {}) });
  const narrowed = { ArnLike: { 'kms:EncryptionContext:aws:logs:arn': [join('Openfatture-prod-*'), join('/aws/lambda/Openfatture-prod-*')] } };
  const report = preflight(after => { after[DATA].Resources!.DataKey17AFBB84.Properties!.KeyPolicy.Statement.push(logsStatement(narrowed)); });
  assert.deepEqual(report.gates.find(gate => gate.kind === 'key-log-groups'), { kind: 'key-log-groups', stack: DATA, keys: [{ logicalId: 'DataKey17AFBB84', admits: [join('Openfatture-prod-*'), join('/aws/lambda/Openfatture-prod-*')] }] });
  assert.equal(preflight(after => { after[DATA].Resources!.DataKey17AFBB84.Properties!.EnableKeyRotation = false; }).gates.some(gate => gate.kind === 'key-log-groups'), false, 'only a key-policy change adds the gate');
  assert.equal(logsAdmission({ Statement: [logsStatement()] }), 'all');
  assert.equal(logsAdmission({ Statement: [{ ...logsStatement(), Principal: '*', Condition: { StringEquals: { 'kms:ViaService': 'logs.eu-south-1.amazonaws.com' } } }] }), 'all');
  assert.deepEqual(logsAdmission({ Statement: [{ ...logsStatement(narrowed), Effect: 'Deny' }] }), []);

  const calls: string[] = [];
  const aws = (groups: string[]): AwsReader => ({
    caller: () => ({ account: '111111111111', arn: 'arn:aws:sts::111111111111:assumed-role/Test/session' }), deployedStack: () => null, listImports: () => [],
    physicalId: (stack, logicalId) => { calls.push(`physicalId ${stack} ${logicalId}`); return '0d1e2f30-0000-4000-8000-000000000000'; },
    table: () => { throw new Error('not called'); }, sendingVerified: () => { throw new Error('not called'); },
    emailIdentity: () => { throw new Error('not called'); }, recordSetExists: () => { throw new Error('not called'); },
    keyArn: keyId => { calls.push(`keyArn ${keyId}`); return `arn:aws:kms:eu-south-1:111111111111:key/${keyId}`; },
    logGroupsUsingKey: keyArn => { calls.push(`logGroupsUsingKey ${keyArn}`); return groups; }, apiGatewayLoggingRole: () => { throw new Error('not called'); },
  });
  const gate = report.gates.filter(item => item.kind === 'key-log-groups');
  const ours = ['Openfatture-prod-App-ApiLogs3D05D88B-kjNo3gjk5zU1', 'Openfatture-prod-App-AccessLogs8B620ECA-CJZQ1LgfAL7m', '/aws/lambda/Openfatture-prod-App-ApiF70053CD-pYOi7oXyz1X9'];
  assert.deepEqual(gateProblems(gate, aws(ours)), []);
  assert.deepEqual(calls, ['physicalId Openfatture-prod-Data DataKey17AFBB84', 'keyArn 0d1e2f30-0000-4000-8000-000000000000', 'logGroupsUsingKey arn:aws:kms:eu-south-1:111111111111:key/0d1e2f30-0000-4000-8000-000000000000']);
  const refused = gateProblems(gate, aws([...ours, 'other-workload-logs', '/aws/lambda/Openfatture-dev-App-Api']));
  assert.equal(refused.length, 2);
  assert.match(refused[0]!, /log group other-workload-logs is encrypted with DataKey17AFBB84, but the new key policy refuses it/);
  assert.match(refused[1]!, /\/aws\/lambda\/Openfatture-dev-App-Api/);
  assert.deepEqual(gateProblems([{ kind: 'key-log-groups', stack: DATA, keys: [{ logicalId: 'DataKey17AFBB84', admits: 'all' }] }], aws(['other-workload-logs'])), [], 'a policy that admits every log group refuses none');
  assert.equal(gateProblems([{ kind: 'key-log-groups', stack: DATA, keys: [{ logicalId: 'DataKey17AFBB84', admits: [] }] }], aws(ours)).length, 3, 'a policy without a logs statement refuses every user');
  assert.match(gateProblems([{ kind: 'key-log-groups', stack: DATA, keys: [{ logicalId: 'DataKey17AFBB84', admits: [{ 'Fn::ImportValue': 'x' }] }] }], aws(ours))[0]!, /cannot resolve the CloudWatch Logs condition/);
});

test('the saved diff keeps only deterministic CDK output and the assembly digest detects edits', () => {
  assert.equal(stackDiffSection('\x1b[1mAI agent detected\nStack Openfatture-prod-App\nThere were no differences\n\n✨  Number of stacks with differences: 0\n'), 'Stack Openfatture-prod-App\nThere were no differences\n');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openfatture-assembly-'));
  writeFileSync(path.join(dir, 'manifest.json'), '{}');
  const digest = assemblyDigest(dir);
  writeFileSync(path.join(dir, 'diff.txt'), 'outputs of the tooling are excluded');
  writeFileSync(path.join(dir, 'read.1.lock'), '');
  assert.equal(assemblyDigest(dir), digest);
  writeFileSync(path.join(dir, 'manifest.json'), '{"edited":true}');
  assert.notEqual(assemblyDigest(dir), digest);
});

test('PR-10: a DNS-validated certificate is a DNS change, and a new REST access log waits for the API Gateway logging role', () => {
  const certificate = { Type: 'AWS::CertificateManager::Certificate', Properties: { DomainName: 'api.openfatture.com', ValidationMethod: 'DNS', DomainValidationOptions: [{ DomainName: 'api.openfatture.com', HostedZoneId: 'Z0205029353SA9C8BO1GN' }] } };
  const stage = { Type: 'AWS::ApiGateway::Stage', Properties: { StageName: 'prod', RestApiId: { Ref: 'ApiV1FE146177' }, AccessLogSetting: { DestinationArn: 'arn:aws:logs:eu-south-1:111111111111:log-group:x', Format: '{"requestId":"$context.requestId"}' } } };
  const added = preflight(after => { after[APP].Resources!.ApiV1CertificateA1B2C3D4 = certificate; after[APP].Resources!.ApiV1DeploymentStageprod0E138FDD = stage; });
  assert.deepEqual(added.findings.map(finding => [finding.severity, finding.rule, finding.logicalId]), [['owner', 'dns', 'ApiV1CertificateA1B2C3D4']]);
  assert.equal(approvalClass(added), 'owner', 'an agent never deploys it');
  assert.deepEqual(added.gates, [{ kind: 'apigateway-logging-role', stack: APP }]);
  assert.deepEqual(rules(preflight(after => { after[APP].Resources!.ApiV1CertificateA1B2C3D4 = { ...certificate, Properties: { DomainName: 'api.openfatture.com', ValidationMethod: 'EMAIL' } }; })), [], 'no hosted zone, no DNS write');
  const deployed = { [DATA]: load('data.template.json'), [APP]: { ...load('app.template.json'), Resources: { ...load('app.template.json').Resources, ApiV1DeploymentStageprod0E138FDD: stage } } };
  assert.deepEqual(preflight(after => { after[APP].Resources!.ApiV1DeploymentStageprod0E138FDD.Properties!.TracingEnabled = true; }, {}, deployed).gates, [], 'an existing access log needs no new check');

  const reader = (role: string | undefined): AwsReader => ({
    caller: () => ({ account: '111111111111', arn: 'arn:aws:sts::111111111111:assumed-role/Test/session' }), deployedStack: () => null, listImports: () => [],
    physicalId: () => { throw new Error('not called'); }, table: () => { throw new Error('not called'); }, sendingVerified: () => { throw new Error('not called'); },
    emailIdentity: () => { throw new Error('not called'); }, recordSetExists: () => { throw new Error('not called'); },
    keyArn: () => { throw new Error('not called'); }, logGroupsUsingKey: () => { throw new Error('not called'); }, apiGatewayLoggingRole: () => role,
  });
  assert.deepEqual(gateProblems(added.gates, reader('arn:aws:iam::111111111111:role/apigateway-logs')), []);
  const [problem, ...rest] = gateProblems(added.gates, reader(undefined));
  assert.equal(rest.length, 0);
  assert.match(problem!, /no CloudWatch Logs role .* account-wide setting .* the owner sets it once/);
});

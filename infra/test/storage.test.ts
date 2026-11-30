import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { App, CfnResource, Duration, aws_iam as iam } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { DataStack } from '../src/data-stack.js';
import { runPreflight, type CfnTemplate } from '../../scripts/deploy/preflight.js';
import { synthProfile } from './support/synth-profile.js';

// PR-11 (plan §4.9, §5.6, ADR-0021, SEC-10, SEC-11): the storage classes, checked on the production profile.
const DATA = 'Openfatture-prod-Data';
const { templates, profile } = synthProfile();
const data = Template.fromJSON(templates[DATA] as Record<string, unknown>);
const resources = (templates[DATA] as CfnTemplate).Resources!;
const bucket = (prefix: string) => {
  const found = Object.entries(resources).filter(([id, resource]) => resource.Type === 'AWS::S3::Bucket' && new RegExp(`^${prefix}[0-9A-F]{8}$`).test(id));
  assert.equal(found.length, 1, `exactly one ${prefix} bucket`);
  return { id: found[0][0], resource: found[0][1] };
};
const policyOf = (bucketId: string) => {
  const found = Object.values(resources).filter(resource => resource.Type === 'AWS::S3::BucketPolicy' && resource.Properties?.Bucket?.Ref === bucketId);
  assert.equal(found.length, 1, `${bucketId} has one bucket policy`);
  return found[0].Properties!.PolicyDocument.Statement as Array<Record<string, any>>;
};
const objects = (bucketId: string) => ({ 'Fn::Join': ['', [{ 'Fn::GetAtt': [bucketId, 'Arn'] }, '/*']] });
const workspace = bucket('Workspace'), archive = bucket('FiscalArchive'), backups = bucket('Backups');

test('every new bucket is retained, private, TLS-only, owner-enforced and encrypted with the DataKey (bucket key on)', () => {
  for (const { id, resource } of [workspace, archive, backups]) {
    assert.equal(resource.DeletionPolicy, 'Retain', id);
    assert.equal(resource.UpdateReplacePolicy, 'Retain', id);
    assert.equal(resource.Properties!.BucketName, undefined, `${id} keeps a generated name (a fixed name could only ever replace it)`);
    assert.deepEqual(resource.Properties!.BucketEncryption, { ServerSideEncryptionConfiguration: [{ BucketKeyEnabled: true, ServerSideEncryptionByDefault: { KMSMasterKeyID: { 'Fn::GetAtt': ['DataKey17AFBB84', 'Arn'] }, SSEAlgorithm: 'aws:kms' } }] });
    assert.deepEqual(resource.Properties!.PublicAccessBlockConfiguration, { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true });
    assert.deepEqual(resource.Properties!.OwnershipControls, { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] });
    assert.equal(resource.Properties!.NotificationConfiguration, undefined, `${id} sends no S3 notifications (PR-42)`);
    const tls = policyOf(id).find(statement => statement.Condition?.Bool?.['aws:SecureTransport'] === 'false');
    assert.deepEqual(tls, { Action: 's3:*', Condition: { Bool: { 'aws:SecureTransport': 'false' } }, Effect: 'Deny', Principal: { AWS: '*' }, Resource: [{ 'Fn::GetAtt': [id, 'Arn'] }, objects(id)] });
  }
  data.resourceCountIs('AWS::Lambda::Function', 0);
  assert.deepEqual(Object.values(resources).filter(resource => resource.Type.startsWith('Custom::')), [], 'no auto-delete or notification custom resource');
});

test('Workspace is unversioned, expires per prefix as in §4.9 and accepts presigned POSTs from https://openfatture.com only', () => {
  const properties = workspace.resource.Properties!;
  assert.equal(properties.VersioningConfiguration, undefined, 'versioning off: an expired object is gone');
  assert.equal(properties.ObjectLockEnabled, undefined);
  assert.deepEqual(properties.LifecycleConfiguration, { Rules: [
    { Id: 'expire-test', Prefix: 'test/', ExpirationInDays: 90, Status: 'Enabled' },
    { Id: 'expire-renders', Prefix: 'renders/', ExpirationInDays: 400, Status: 'Enabled' },
    { Id: 'expire-prepared', Prefix: 'prepared/', ExpirationInDays: 400, Status: 'Enabled' },
    { Id: 'expire-imports', Prefix: 'imports/', ExpirationInDays: 30, Status: 'Enabled' },
    { Id: 'expire-downloads', Prefix: 'downloads/', ExpirationInDays: 7, Status: 'Enabled' },
    { Id: 'abort-incomplete-uploads', AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 }, Status: 'Enabled' },
  ] });
  assert.equal(profile.context.domainName, 'openfatture.com');
  assert.deepEqual(properties.CorsConfiguration, { CorsRules: [{ AllowedMethods: ['POST'], AllowedOrigins: ['https://openfatture.com'], ExposedHeaders: ['ETag'], MaxAge: 3600 }] });
  assert.equal(policyOf(workspace.id).length, 1, 'only the TLS statement');
});

test('FiscalArchive has Object Lock enabled at creation with no default retention, versioning and no lifecycle', () => {
  const properties = archive.resource.Properties!;
  assert.equal(properties.ObjectLockEnabled, true);
  assert.equal(properties.ObjectLockConfiguration, undefined, 'no default rule: retention is set per object, only for live documents at the terminal SdI outcome (SEC-10)');
  assert.deepEqual(properties.VersioningConfiguration, { Status: 'Enabled' }, 'Object Lock requires versioning');
  assert.equal(properties.LifecycleConfiguration, undefined);
  assert.equal(properties.CorsConfiguration, undefined);
});

test('only the break-glass role may bypass governance retention, nobody may set compliance mode, and nobody is granted the role', () => {
  const [roleId, role] = Object.entries(resources).find(([, resource]) => resource.Type === 'AWS::IAM::Role')!;
  assert.match(roleId, /^FiscalArchiveBreakGlass[0-9A-F]{8}$/);
  assert.equal(role.Properties!.RoleName, 'openfatture-prod-fiscal-archive-break-glass');
  assert.equal(role.Properties!.MaxSessionDuration, 3600);
  assert.deepEqual(role.Properties!.AssumeRolePolicyDocument.Statement, [
    { Action: 'sts:AssumeRole', Effect: 'Allow', Principal: { AWS: { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:iam::${profile.account}:root`]] } } },
  ], 'the trust names only this account (delegation to IAM), no user, role or service');
  assert.equal(role.Properties!.ManagedPolicyArns, undefined);
  assert.deepEqual(role.Properties!.Policies, [{ PolicyName: 'GovernanceErasure', PolicyDocument: { Version: '2012-10-17', Statement: [
    { Action: ['s3:ListBucket', 's3:ListBucketVersions'], Effect: 'Allow', Resource: { 'Fn::GetAtt': [archive.id, 'Arn'] } },
    { Action: ['s3:GetObjectRetention', 's3:PutObjectRetention', 's3:BypassGovernanceRetention', 's3:DeleteObject', 's3:DeleteObjectVersion'], Effect: 'Allow', Resource: objects(archive.id) },
  ] } }], 'erasure only: no read of the content, no KMS');

  const statements = policyOf(archive.id);
  assert.deepEqual(statements.find(statement => statement.Sid === 'DenyGovernanceBypassExceptBreakGlass'), {
    Sid: 'DenyGovernanceBypassExceptBreakGlass', Effect: 'Deny', Principal: { AWS: '*' }, Action: 's3:BypassGovernanceRetention', Resource: objects(archive.id),
    Condition: { ArnNotEquals: { 'aws:PrincipalArn': { 'Fn::GetAtt': [roleId, 'Arn'] } } },
  });
  assert.deepEqual(statements.find(statement => statement.Sid === 'DenyComplianceMode'), {
    Sid: 'DenyComplianceMode', Effect: 'Deny', Principal: { AWS: '*' }, Action: ['s3:PutObject', 's3:PutObjectRetention'], Resource: objects(archive.id),
    Condition: { StringEquals: { 's3:object-lock-mode': 'COMPLIANCE' } },
  });
  assert.equal(statements.filter(statement => statement.Effect !== 'Deny').length, 0, 'the bucket policy grants nothing');

  // "Created with no principals attached": no identity or resource policy in any stack grants sts:AssumeRole.
  for (const [stackName, template] of Object.entries(templates)) {
    for (const [id, resource] of Object.entries((template as CfnTemplate).Resources ?? {})) {
      const { AssumeRolePolicyDocument: _trust, ...rest } = resource.Properties ?? {};
      assert.doesNotMatch(JSON.stringify(rest), /sts:AssumeRole|"sts:\*"|"Action":\[?"\*"/, `${stackName}/${id} must not grant sts:AssumeRole`);
    }
  }
});

test('Backups is versioned and keeps an export about 90 days: current versions expire at 90 days, noncurrent ones a day later', () => {
  const properties = backups.resource.Properties!;
  assert.deepEqual(properties.VersioningConfiguration, { Status: 'Enabled' });
  assert.equal(properties.ObjectLockEnabled, undefined, 'never locked: data deleted at closure leaves the backups (§5.6)');
  assert.deepEqual(properties.LifecycleConfiguration, { Rules: [
    { Id: 'expire-exports', ExpirationInDays: 90, NoncurrentVersionExpiration: { NoncurrentDays: 1 }, AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 }, Status: 'Enabled' },
    { Id: 'remove-expired-delete-markers', ExpiredObjectDeleteMarker: true, Status: 'Enabled' },
  ] });
});

test('the Data stack exports each new bucket name and ARN under the names an automatic cross-stack reference uses', () => {
  const outputs = (templates[DATA] as CfnTemplate).Outputs!;
  for (const { id } of [workspace, archive, backups]) {
    for (const value of [{ Ref: id }, { 'Fn::GetAtt': [id, 'Arn'] }]) {
      const found = Object.entries(outputs).filter(([, output]) => JSON.stringify(output.Value) === JSON.stringify(value));
      assert.equal(found.length, 1, `${JSON.stringify(value)} is exported once`);
      assert.equal((found[0][1].Export!.Name as string), `${DATA}:${found[0][0]}`);
      assert.match(found[0][0], /^ExportsOutput(?:Ref|FnGetAtt)/);
    }
  }
  // A later App reference reuses the export instead of adding one (so it needs no Data deploy).
  const { templates: referenced } = synthProfile(({ data: stack, application }) => {
    new CfnResource(application, 'UsesWorkspace', { type: 'AWS::SSM::Parameter', properties: { Type: 'String', Value: stack.workspace.bucketArn } });
  });
  assert.deepEqual(Object.keys((referenced[DATA] as CfnTemplate).Outputs!).sort(), Object.keys(outputs).sort());
});

test('the storage constructs add three buckets, their three policies and the break-glass role, nothing else', () => {
  const app = new App();
  const stack = new DataStack(app, 'Openfatture-dev-Data', { env: { account: '111111111111', region: 'eu-south-1' }, stage: 'dev' });
  const types = [stack.workspace, stack.fiscalArchive, stack.backups, stack.fiscalArchiveBreakGlass]
    .flatMap(construct => construct.node.findAll()).filter((child): child is CfnResource => CfnResource.isCfnResource(child)).map(child => child.cfnResourceType).sort();
  assert.deepEqual(types, ['AWS::IAM::Role', 'AWS::S3::Bucket', 'AWS::S3::Bucket', 'AWS::S3::Bucket', 'AWS::S3::BucketPolicy', 'AWS::S3::BucketPolicy', 'AWS::S3::BucketPolicy']);
  const template = Template.fromStack(stack);
  template.hasResourceProperties('AWS::IAM::Role', { RoleName: 'openfatture-dev-fiscal-archive-break-glass' });
  template.hasResourceProperties('AWS::S3::Bucket', { LifecycleConfiguration: Match.objectLike({ Rules: Match.arrayWith([Match.objectLike({ Prefix: 'downloads/' })]) }), CorsConfiguration: Match.absent() });
});

test('the upload origin follows the custom domain and must be a bare https origin', () => {
  const env = { account: '111111111111', region: 'eu-south-1' };
  const origin = (webOrigin: string) => Template.fromStack(new DataStack(new App(), 'Openfatture-prod-Data', { env, stage: 'prod', webOrigin }));
  origin('https://openfatture.it').hasResourceProperties('AWS::S3::Bucket', { CorsConfiguration: { CorsRules: [Match.objectLike({ AllowedOrigins: ['https://openfatture.it'] })] } });
  for (const bad of ['http://openfatture.com', 'https://openfatture.com/', 'https://openfatture.com:8443', 'https://*.openfatture.com', 'https://OpenFatture.com', 'openfatture.com']) {
    assert.throws(() => origin(bad), /webOrigin must be https:\/\/<lower-case host>/, bad);
  }
});

const fixture = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/artifacts.deployed.json'), 'utf8')) as CfnTemplate;

test('Artifacts and its policy are synthesized exactly as deployed, and the preflight blocks any change to them', () => {
  for (const [id, deployed] of Object.entries(fixture.Resources!)) assert.deepEqual(resources[id], deployed, `${id} is unchanged`);
  const changed = (mutate: (stack: DataStack) => void) => {
    const { templates: after } = synthProfile(({ data: stack }) => mutate(stack));
    const stacks = Object.keys(templates).map(name => ({ name, before: templates[name] as CfnTemplate, after: after[name] as CfnTemplate }));
    return runPreflight({ stacks, domainName: 'openfatture.com' }).findings.filter(finding => finding.severity === 'blocked').map(finding => `${finding.rule} ${finding.logicalId}`);
  };
  assert.deepEqual(changed(stack => stack.artifacts.addLifecycleRule({ expiration: Duration.days(30) })), ['frozen-resource Artifacts82DD59A1']);
  const deny = (stack: DataStack) => new iam.PolicyStatement({ effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()], actions: ['s3:DeleteObject'], resources: [stack.artifacts.arnForObjects('*')] });
  assert.deepEqual(changed(stack => stack.artifacts.addToResourcePolicy(deny(stack))), ['frozen-resource ArtifactsPolicy6E9058CC'], 'its bucket policy is frozen too');
});

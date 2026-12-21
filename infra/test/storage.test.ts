import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { App, CfnResource, Duration, aws_iam as iam, aws_lambda as lambda, aws_s3 as s3 } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { DataStack, WORKSPACE_EXPIRY_DAYS } from '../src/data-stack.js';
import { RENDER_RETENTION_DAYS } from '../../apps/api/src/artifacts.js';
import { decide, globMatches, runPreflight, type CfnTemplate } from '../../scripts/deploy/preflight.js';
import { inlineCode, synthProfile, TEST_ONLY } from './support/synth-profile.js';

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

/**
 * Identity policies of a template that could let a principal call sts:AssumeRole on the break-glass role: an Allow
 * whose Action matches it as a glob (`*`, `sts:*`, `sts:Assume*`), any Allow with NotAction, or a managed policy other
 * than the Lambda basic execution role (AdministratorAccess, PowerUserAccess, ...). Policies that exist outside these
 * templates, in the account's IAM, are out of its reach: the trust condition is what covers them.
 */
function assumeRoleGrants(stackName: string, template: CfnTemplate): string[] {
  const found: string[] = [];
  for (const [id, resource] of Object.entries(template.Resources ?? {})) {
    if (!/^AWS::(?:IAM|SSO)::/.test(resource.Type)) continue;
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) { value.forEach(walk); return; }
      if (!value || typeof value !== 'object') return;
      for (const [key, item] of Object.entries(value)) {
        if (key === 'AssumeRolePolicyDocument') continue;
        if (key !== 'Statement') { walk(item); continue; }
        for (const statement of [item].flat() as Array<Record<string, unknown>>) {
          if (statement?.Effect !== 'Allow') continue;
          if (statement.NotAction !== undefined) found.push(`${stackName}/${id}: Allow with NotAction`);
          for (const action of [statement.Action ?? []].flat()) {
            if (typeof action !== 'string' || globMatches(action, 'sts:AssumeRole')) found.push(`${stackName}/${id}: ${JSON.stringify(action)}`);
          }
        }
      }
    };
    walk(resource.Properties);
    for (const arn of [resource.Properties?.ManagedPolicyArns ?? []].flat()) {
      if (!/:iam::aws:policy\/service-role\/AWSLambdaBasicExecutionRole"/.test(JSON.stringify(arn))) found.push(`${stackName}/${id}: managed policy ${JSON.stringify(arn)}`);
    }
  }
  return found;
}

test('only the break-glass role may bypass governance retention or set a legal hold, and only the erasure-operator role may assume it', () => {
  const [roleId, role] = Object.entries(resources).find(([, resource]) => resource.Type === 'AWS::IAM::Role')!;
  assert.match(roleId, /^FiscalArchiveBreakGlass[0-9A-F]{8}$/);
  assert.equal(role.Properties!.RoleName, 'openfatture-prod-fiscal-archive-break-glass');
  assert.equal(role.Properties!.MaxSessionDuration, 3600);
  const arn = (name: string) => ({ 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:iam::${profile.account}:${name}`]] });
  assert.deepEqual(role.Properties!.AssumeRolePolicyDocument.Statement, [{
    Action: 'sts:AssumeRole', Effect: 'Allow', Principal: { AWS: arn('root') },
    Condition: { ArnEquals: { 'aws:PrincipalArn': arn('role/openfatture-prod-erasure-operator') }, StringLike: { 'sts:RoleSessionName': 'erasure-*' } },
  }], 'an account trust alone would admit every administrator with sts:AssumeRole on *: the condition admits only the operator role, which does not exist by default');
  assert.match(role.Properties!.Description, /assumable only from the openfatture-prod-erasure-operator role/);
  assert.doesNotMatch(role.Properties!.Description, /nobody/i);
  assert.equal(role.Properties!.ManagedPolicyArns, undefined);
  assert.deepEqual(role.Properties!.Policies, [{ PolicyName: 'GovernanceErasure', PolicyDocument: { Version: '2012-10-17', Statement: [
    { Action: ['s3:ListBucket', 's3:ListBucketVersions'], Effect: 'Allow', Resource: { 'Fn::GetAtt': [archive.id, 'Arn'] } },
    { Action: ['s3:GetObjectRetention', 's3:PutObjectRetention', 's3:GetObjectLegalHold', 's3:PutObjectLegalHold', 's3:BypassGovernanceRetention', 's3:DeleteObject', 's3:DeleteObjectVersion'], Effect: 'Allow', Resource: objects(archive.id) },
  ] } }], 'erasure only (a legal hold survives the bypass, so the role can clear one): no read of the content, no KMS');

  const statements = policyOf(archive.id);
  const deny = (Sid: string, Action: string | string[], Resource: unknown, Condition?: Record<string, unknown>) => ({ Sid, Effect: 'Deny', Principal: { AWS: '*' }, Action, Resource, ...(Condition ? { Condition } : {}) });
  assert.deepEqual(statements.filter(statement => statement.Sid), [
    deny('DenyBypassAndLegalHoldExceptBreakGlass', ['s3:BypassGovernanceRetention', 's3:PutObjectLegalHold'], objects(archive.id), { ArnNotEquals: { 'aws:PrincipalArn': { 'Fn::GetAtt': [roleId, 'Arn'] } } }),
    deny('DenyLockModesOtherThanGovernance', ['s3:PutObject', 's3:PutObjectRetention'], objects(archive.id), { Null: { 's3:object-lock-mode': 'false' }, StringNotEquals: { 's3:object-lock-mode': 'GOVERNANCE' } }),
    deny('DenyLegalHoldOnUpload', 's3:PutObject', objects(archive.id), { StringEqualsIgnoreCase: { 's3:object-lock-legal-hold': 'ON' } }),
    deny('DenyDefaultRetention', 's3:PutBucketObjectLockConfiguration', { 'Fn::GetAtt': [archive.id, 'Arn'] }, { ArnNotEquals: { 'aws:PrincipalArn': arn(`role/cdk-hnb659fds-cfn-exec-role-${profile.account}-${profile.region}`) } }),
    deny('DenyReplicationInto', ['s3:ReplicateObject', 's3:ReplicateDelete', 's3:ReplicateTags'], objects(archive.id)),
  ], 'a lock mode other than GOVERNANCE, a legal hold, a bucket default rule and replicas (which keep their source lock) are all denied');
  assert.equal(statements.filter(statement => statement.Effect !== 'Deny').length, 0, 'the bucket policy grants nothing');

  // No identity policy in any OpenFatture stack can reach sts:AssumeRole; the scan catches every wildcard form.
  assert.deepEqual(Object.entries(templates).flatMap(([stackName, template]) => assumeRoleGrants(stackName, template as CfnTemplate)), []);
  const policy = (Statement: unknown, type = 'AWS::IAM::Policy'): CfnTemplate => ({ Resources: { Grant: { Type: type, Properties: { PolicyDocument: { Statement } } } } });
  const caught = (template: CfnTemplate) => assumeRoleGrants('Openfatture-prod-App', template).length > 0;
  for (const action of ['sts:AssumeRole', 'sts:*', 'sts:Assume*', 'STS:assumerole', '*', ['s3:GetObject', '*'], ['s3:Get*', 'sts:AssumeRol?']]) {
    assert.ok(caught(policy([{ Effect: 'Allow', Action: action, Resource: '*' }])), JSON.stringify(action));
  }
  assert.ok(caught(policy([{ Effect: 'Allow', NotAction: 'iam:*', Resource: '*' }])), 'NotAction grants sts:AssumeRole');
  assert.ok(caught(policy([{ Effect: 'Allow', Action: 'sts:AssumeRole', Resource: '*' }], 'AWS::IAM::ManagedPolicy')));
  assert.ok(caught({ Resources: { Role: { Type: 'AWS::IAM::Role', Properties: { Policies: [{ PolicyName: 'p', PolicyDocument: { Statement: [{ Effect: 'Allow', Action: ['sts:*'], Resource: '*' }] } }] } } } }));
  for (const managed of ['arn:aws:iam::aws:policy/AdministratorAccess', 'arn:aws:iam::aws:policy/PowerUserAccess']) {
    assert.ok(caught({ Resources: { Role: { Type: 'AWS::IAM::Role', Properties: { ManagedPolicyArns: [managed] } } } }), managed);
  }
  assert.ok(!caught(policy([{ Effect: 'Allow', Action: ['s3:GetObject', 'sts:GetCallerIdentity'], Resource: '*' }, { Effect: 'Deny', Action: '*', Resource: '*' }])), 'other actions and Deny statements pass');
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

/** The preflight report of a synthesized change against the current synthesis as the deployed state. */
const planChange = (mutate: Parameters<typeof synthProfile>[0]) => {
  const { templates: after } = synthProfile(mutate);
  return runPreflight({ stacks: Object.keys(templates).map(name => ({ name, before: templates[name] as CfnTemplate, after: after[name] as CfnTemplate })), domainName: 'openfatture.com' });
};
const findings = (report: ReturnType<typeof runPreflight>, severity?: string) => report.findings.filter(finding => !severity || finding.severity === severity).map(finding => `${finding.rule} ${finding.logicalId ?? ''}`.trim());
const SHA = 'a'.repeat(64);

test('Artifacts and its policy are synthesized exactly as deployed, and the preflight blocks any change to them', () => {
  for (const [id, deployed] of Object.entries(fixture.Resources!)) assert.deepEqual(resources[id], deployed, `${id} is unchanged`);
  const blocked = (mutate: (stack: DataStack) => void) => findings(planChange(({ data: stack }) => mutate(stack)), 'blocked');
  assert.deepEqual(blocked(stack => stack.artifacts.addLifecycleRule({ expiration: Duration.days(30) })), ['frozen-resource Artifacts82DD59A1']);
  const deny = (stack: DataStack) => new iam.PolicyStatement({ effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()], actions: ['s3:DeleteObject'], resources: [stack.artifacts.arnForObjects('*')] });
  assert.deepEqual(blocked(stack => stack.artifacts.addToResourcePolicy(deny(stack))), ['frozen-resource ArtifactsPolicy6E9058CC'], 'its bucket policy is frozen too');
});

test('a fresh environment (a rebuild or the move to a member account) deploys Artifacts: frozen means "as deployed"', () => {
  const fresh = (after: Record<string, unknown>) => runPreflight({ stacks: Object.keys(after).map(name => ({ name, before: null, after: after[name] as CfnTemplate })), domainName: 'openfatture.com' });
  // UsersV2 sends through the SES identity, which must be verified first (ARCH-01): the profile as committed waits for it.
  assert.deepEqual(findings(fresh(templates), 'blocked'), ['ses-first']);
  // identityPool=false: the first deploy creates every stack without the pool, and the owner can deploy it.
  const { templates: first } = synthProfile(undefined, { context: { identityPool: false, ...TEST_ONLY } });
  const report = fresh(first);
  assert.deepEqual(findings(report, 'blocked'), []);
  assert.equal(decide(report, SHA, { ownerApproved: SHA }).deploy, true, 'the owner can recreate every stack from the repo through deploy:prod');
  // Once SES has verified the identity, the committed profile adds the pool behind the ses-verified gate.
  const second = runPreflight({ stacks: Object.keys(templates).map(name => ({ name, before: first[name] as CfnTemplate, after: templates[name] as CfnTemplate })), domainName: 'openfatture.com' });
  assert.deepEqual(findings(second, 'blocked'), []);
  assert.deepEqual(second.gates.filter(gate => gate.kind === 'ses-verified'), [{ kind: 'ses-verified', stack: 'Openfatture-prod-Identity', identities: ['openfatture.com'] }]);
});

test('no stack but the Data bucket itself configures a protected bucket: a second policy anywhere replaces the first (PR-11 review)', () => {
  const archivePolicy = planChange(({ data, application }) => {
    new s3.BucketPolicy(application, 'UploadGuard', { bucket: data.fiscalArchive }).document.addStatements(new iam.PolicyStatement({ effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()], actions: ['s3:PutObject'], resources: [data.fiscalArchive.arnForObjects('received/*')] }));
  });
  assert.deepEqual(findings(archivePolicy), ['protected-bucket-config UploadGuardFA9DB00D'], 'it would wipe the break-glass and lock-mode denies');
  assert.equal(decide(archivePolicy, SHA, { ownerApproved: SHA }).deploy, false);
  const trustStore = planChange(({ data, application }) => {
    const imported = s3.Bucket.fromBucketName(application, 'ArtifactsRef', data.artifacts.bucketName);
    new s3.BucketPolicy(application, 'TrustStoreGrant', { bucket: imported }).document.addStatements(new iam.PolicyStatement({ principals: [new iam.AccountPrincipal('222222222222')], actions: ['s3:PutObject'], resources: [imported.arnForObjects('*')] }));
  });
  assert.deepEqual(findings(trustStore), ['frozen-resource TrustStoreGrant62819E9E', 'iam-privileged TrustStoreGrant62819E9E', 'protected-data-grant TrustStoreGrant62819E9E'], 'the SdI TEST trust store stays frozen, and another account is a privileged principal');
  const literal = planChange(({ application }) => { new s3.CfnBucketPolicy(application, 'ByName', { bucket: 'openfatture-prod-data-fiscalarchivef2be8571-1a2b3c4d5e6f', policyDocument: { Statement: [] } }); });
  assert.deepEqual(findings(literal), ['protected-bucket-config ByName'], 'a generated bucket name carries the logical ID');
  const elsewhere = planChange(({ application }) => { new s3.CfnBucketPolicy(application, 'Elsewhere', { bucket: 'example-bucket', policyDocument: { Statement: [] } }); });
  assert.deepEqual(findings(elsewhere), ['external-bucket-config Elsewhere'], 'a bucket no stack defines needs the owner');
  // In the Data stack too, outside the bucket construct (CDK itself warns about two policies on one bucket).
  const after = structuredClone(templates) as Record<string, CfnTemplate>;
  after[DATA].Resources!.ArchiveExtra8122F2CB = { Type: 'AWS::S3::BucketPolicy', Properties: { Bucket: { Ref: archive.id }, PolicyDocument: { Statement: [] } }, Metadata: { 'aws:cdk:path': `${DATA}/ArchiveExtra/Resource` } };
  const sibling = runPreflight({ stacks: Object.keys(templates).map(name => ({ name, before: templates[name] as CfnTemplate, after: after[name] })) });
  assert.deepEqual(findings(sibling), ['protected-bucket-config ArchiveExtra8122F2CB', 'data-stack']);
});

test('the preflight keeps FiscalArchive without a default retention rule, and Object Lock fixed (PR-11 review)', () => {
  const compliance = planChange(({ data }) => {
    (data.fiscalArchive.node.defaultChild as s3.CfnBucket).objectLockConfiguration = { objectLockEnabled: 'Enabled', rule: { defaultRetention: { mode: 'COMPLIANCE', years: 11 } } };
  });
  assert.deepEqual(findings(compliance, 'blocked'), ['object-lock-default FiscalArchiveF2BE8571']);
  const enabled = planChange(({ data }) => { (data.backups.node.defaultChild as s3.CfnBucket).objectLockEnabled = true; });
  assert.deepEqual(findings(enabled, 'blocked'), ['object-lock-enabled Backups9A29A52D']);
});

test('App grants on FiscalArchive, DataKey or Artifacts need the owner (deploy rule 4); other bucket grants stay agent-deployable', () => {
  const writer = planChange(({ data, application }) => {
    const fn = new lambda.Function(application, 'Writer', { runtime: lambda.Runtime.NODEJS_22_X, handler: 'index.handler', code: inlineCode() });
    fn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:PutObject', 's3:PutObjectRetention', 's3:PutObjectLegalHold', 's3:DeleteObjectVersion'], resources: [data.fiscalArchive.arnForObjects('*')] }));
    data.encryptionKey.grantEncryptDecrypt(fn);
  });
  assert.deepEqual(writer.changedStacks, ['Openfatture-prod-App']);
  assert.deepEqual(findings(writer), ['protected-data-grant WriterServiceRoleDefaultPolicy2374FC88']);
  assert.match(writer.findings[0].message, /new grant on FiscalArchive; DataKey: deploy rule 4/);
  assert.deepEqual(decide(writer, SHA, { reviewed: SHA }).deploy, false, 'an agent cannot deploy it with --reviewed');
  const wildcard = planChange(({ application }) => {
    new lambda.Function(application, 'Reader', { runtime: lambda.Runtime.NODEJS_22_X, handler: 'index.handler', code: inlineCode() }).addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject'], resources: ['*'] }));
  });
  assert.deepEqual(findings(wildcard), ['protected-data-grant ReaderServiceRoleDefaultPolicy01D93D42'], 'a wildcard covers FiscalArchive too');
  const renders = planChange(({ data, application }) => {
    new lambda.Function(application, 'Renderer', { runtime: lambda.Runtime.NODEJS_22_X, handler: 'index.handler', code: inlineCode() }).addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject', 's3:PutObject'], resources: [data.workspace.arnForObjects('renders/*')] }));
  });
  assert.deepEqual(findings(renders), [], 'a Workspace grant is routine');
  assert.equal(renders.appOnly, true);
});

test('the API only reads and writes scoped renders and PDF downloads in Workspace', () => {
  const app = (templates['Openfatture-prod-App'] as CfnTemplate).Resources!;
  const api = Object.values(app).find(resource => resource.Type === 'AWS::Lambda::Function' && resource.Properties?.Environment?.Variables?.CURSOR_HMAC_SECRET_ARN)!;
  const workspaceName = Object.entries((templates[DATA] as CfnTemplate).Outputs!).find(([, output]) => JSON.stringify(output.Value) === JSON.stringify({ Ref: workspace.id }))![1].Export!.Name;
  assert.deepEqual(api.Properties!.Environment.Variables.WORKSPACE_BUCKET, { 'Fn::ImportValue': workspaceName });
  const workspaceArn = Object.entries((templates[DATA] as CfnTemplate).Outputs!).find(([, output]) => JSON.stringify(output.Value) === JSON.stringify({ 'Fn::GetAtt': [workspace.id, 'Arn'] }))![1].Export!.Name as string;
  const statements = Object.values(app).filter(resource => resource.Type === 'AWS::IAM::Policy').flatMap(resource => (resource.Properties!.PolicyDocument.Statement as Array<Record<string, any>>).map(statement => ({ statement, roles: resource.Properties!.Roles })));
  const apiRole = { Ref: api.Properties!.Role['Fn::GetAtt'][0] };
  const onWorkspace = statements.filter(({ statement }) => JSON.stringify(statement.Resource).includes(workspaceArn));
  const prefix = (path: string) => ({ 'Fn::Join': ['', [{ 'Fn::ImportValue': workspaceArn }, `/${path}`]] });
  const byApi = onWorkspace.filter(({ roles }) => JSON.stringify(roles) === JSON.stringify([apiRole]));
  assert.deepEqual(byApi.map(({ statement }) => statement), [{ Action: ['s3:PutObject', 's3:GetObject'], Effect: 'Allow', Resource: [prefix('renders/*'), prefix('test/renders/*'), prefix('downloads/pdf/*'), prefix('test/downloads/pdf/*')] }], 'no list, no delete, no other prefix');
  const nonApi = onWorkspace.filter(entry => !byApi.includes(entry));
  const others = nonApi.filter(entry => JSON.stringify(entry.roles).includes('ProviderWorkerServiceRole'));
  const production = nonApi.filter(entry => !others.includes(entry));
  assert.deepEqual(production.map(entry => entry.roles[0].Ref.replace(/[0-9A-F]{8}$/, '')), ['SdiSenderServiceRole', 'SdiSenderServiceRole', 'SdiReceiptsServiceRole']);
  assert.deepEqual(production[0].statement, { Action: 's3:GetObject', Effect: 'Allow', Resource: [prefix('renders/*'), prefix('prepared/*')] });
  assert.deepEqual(production[1].statement, { Action: 's3:PutObject', Effect: 'Allow', Resource: prefix('prepared/*'), Condition: { Null: { 's3:if-none-match': 'false' } } });
  assert.deepEqual(production[2].statement.Resource.filter((resource: unknown) => JSON.stringify(resource).includes(workspaceArn)), [prefix('prepared/*')]);
  assert.equal(production[2].statement.Action, 's3:GetObject');
  assert.deepEqual(others.map(({ statement }) => statement), [
    { Action: 's3:GetObject', Effect: 'Allow', Resource: [prefix('test/renders/*'), prefix('test/prepared/*'), prefix('test/receipts/*')] },
    { Action: 's3:PutObject', Effect: 'Allow', Resource: [prefix('test/prepared/*'), prefix('test/receipts/*')] },
  ]);
  assert.equal(new Set(others.map(({ roles }) => JSON.stringify(roles))).size, 1, 'one role: the provider worker\'s');
});

test('the API knows how long Workspace keeps a render: its 410 artifact_unavailable follows the lifecycle (PR-31b)', () => {
  assert.equal(RENDER_RETENTION_DAYS.test, WORKSPACE_EXPIRY_DAYS['test/']);
  assert.equal(RENDER_RETENTION_DAYS.live, WORKSPACE_EXPIRY_DAYS['renders/']);
});

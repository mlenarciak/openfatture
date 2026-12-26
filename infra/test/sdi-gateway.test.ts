import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { App, Stack, aws_ecr_assets as ecrAssets, aws_ecs as ecs } from 'aws-cdk-lib';
import { Template, Match } from 'aws-cdk-lib/assertions';
import { deploymentSdiGateway, deploymentSdiOperator, sdiReceiverDesiredCount } from '../src/sdi-gateway-config.js';
import { SDI_IMAGE_CONTEXT, SdiTestGatewayStack, sdiImageAssetOptions } from '../src/sdi-gateway-stack.js';
import { sdiImageAsset, synthProfile } from './support/synth-profile.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Synthetic identifiers are deliberately confined to offline tests. They must never be deployed.
const env = { account: '111111111111', region: 'eu-south-1' };
const context = {
  sdiGateway: 'true', domainName: 'openfatture.com', hostedZoneId: 'Z1234567890',
  sdiServerCertificateArn: 'arn:aws:acm:eu-south-1:111111111111:certificate/12345678-1234-1234-1234-123456789abc',
  sdiTruststoreBucketName: 'offline-reviewed-ca', sdiTruststoreKey: 'sdi/test/trust/ca.pem', sdiTruststoreVersion: 'offline-version-1',
  sdiTestPeerSha256: 'ab'.repeat(32), sdiProviderContext: 'offline-test-provider',
};
function parse(changes: Record<string, unknown> = {}, region = env.region, account = env.account) {
  const values: Record<string, unknown> = { ...context, ...changes };
  return deploymentSdiGateway(name => values[name], region, account);
}
const offlineImage = () => ecs.ContainerImage.fromRegistry(`example.invalid/sdi-gateway@sha256:${'c'.repeat(64)}`);
/** The receiver's task definition and service, synthesized offline from the given context changes. */
function receiver(changes: Record<string, unknown> = {}) {
  const app = new App({ outdir: mkdtempSync(path.join(os.tmpdir(), 'openfatture-sdi-receiver-')) });
  const t = Template.fromStack(new SdiTestGatewayStack(app, 'OfflineSdiTest', { env, config: parse(changes)!, containerImage: offlineImage() }));
  const [taskDefinition, ...extraTasks] = Object.entries(t.findResources('AWS::ECS::TaskDefinition'));
  const [service] = Object.values(t.findResources('AWS::ECS::Service'));
  assert.equal(extraTasks.length, 0);
  const environment = Object.fromEntries((taskDefinition![1].Properties.ContainerDefinitions[0].Environment as { Name: string; Value: unknown }[]).map(e => [e.Name, e.Value]));
  return { taskDefinition: taskDefinition!, service: service!, environment };
}

test('SdI gateway defaults off and requires versioned TEST trust, peer pins and the regional server certificate', () => {
  assert.equal(deploymentSdiGateway(() => undefined, env.region, env.account), undefined);
  assert.equal(deploymentSdiGateway(name => name === 'sdiGateway' ? false : undefined, env.region, env.account), undefined);
  assert.throws(() => parse({ sdiGateway: 'yes' }), /true or false/);
  assert.throws(() => parse({ sdiGateway: false }), /explicit sdiGateway=true/);
  for (const name of ['sdiServerCertificateArn', 'sdiTruststoreBucketName', 'sdiTruststoreKey', 'sdiTruststoreVersion', 'sdiTestPeerSha256', 'sdiProviderContext']) {
    assert.throws(() => parse({ [name]: undefined }), new RegExp(name));
  }
  assert.throws(() => parse({}, 'us-east-1'), /eu-south-1/);
  assert.throws(() => parse({}, env.region, '222222222222'), /deployment account/);
  assert.throws(() => parse({ sdiServerCertificateArn: context.sdiServerCertificateArn.replace('eu-south-1', 'us-east-1') }), /eu-south-1/);
  for (const version of ['null', 'NULL', ' ']) assert.throws(() => parse({ sdiTruststoreVersion: version }), /real S3 version/);
  for (const key of ['/ca.pem', 'a/../ca.pem', 'a//ca.pem', 'a\nca.pem']) assert.throws(() => parse({ sdiTruststoreKey: key }), /safe nonempty/);
  for (const pin of ['', 'sha256:example', 'ab'.repeat(31), `${'ab'.repeat(32)},`]) assert.throws(() => parse({ sdiTestPeerSha256: pin }));
  assert.throws(() => parse({ sdiProviderContext: 'tenant/../../other' }), /sdiProviderContext/);
  assert.throws(() => parse({ domainName: 'example.com' }), /openfatture.com/);
  assert.equal(parse()!.hostname, 'sdi.openfatture.com');
  assert.deepEqual(parse({ sdiTestPeerSha256: Array(32).fill('AB').join(':') })!.testPeerSha256, ['ab'.repeat(32)]);
});

test('sdiTestPeerSha256 accepts up to four exact pins, each with an optional notAfter, in the receiver grammar (PR-06)', () => {
  const [a, b, c, d, e] = ['ab', 'cd', 'ef', '01', '23'].map(byte => byte.repeat(32));
  assert.deepEqual(parse({ sdiTestPeerSha256: `${a}@2026-12-05T10:24:02Z, ${b}` })!.testPeerSha256, [`${a}@2026-12-05T10:24:02Z`, b]);
  assert.deepEqual(parse({ sdiTestPeerSha256: [a, b, c, d].join(',') })!.testPeerSha256, [a, b, c, d]);
  assert.throws(() => parse({ sdiTestPeerSha256: [a, b, c, d, e].join(',') }), /sdiTestPeerSha256 accepts at most 4/);
  assert.throws(() => parse({ sdiTestPeerSha256: `${a},${a.toUpperCase()}@2027-01-01T00:00:00Z` }), /sdiTestPeerSha256 lists the same fingerprint/);
  for (const pin of [' ', `${a},,${b}`, `${a}@2026-12-05`, `${a}@2026-13-01T00:00:00Z`, `${a}@2026-12-05T10:24:02.000Z`, 'ops@example.invalid']) {
    assert.throws(() => parse({ sdiTestPeerSha256: pin }), /sdiTestPeerSha256/, pin);
  }
});

test('sdiReceiverDesiredCount defaults to 1, accepts 0 to 2 and needs the gateway (D-09)', () => {
  assert.equal(parse()!.receiverDesiredCount, 1);
  assert.equal(sdiReceiverDesiredCount(undefined), 1);
  for (const [value, count] of [['0', 0], ['1', 1], ['2', 2], [0, 0], [2, 2]] as const) assert.equal(parse({ sdiReceiverDesiredCount: value })!.receiverDesiredCount, count);
  for (const value of ['3', '-1', '1.5', '01', ' 1', '', 'one', 3, 1.5, -1, true, null]) assert.throws(() => parse({ sdiReceiverDesiredCount: value }), /sdiReceiverDesiredCount must be an integer from 0 to 2/, String(value));
  assert.throws(() => deploymentSdiGateway(name => name === 'sdiReceiverDesiredCount' ? '0' : undefined, env.region, env.account), /explicit sdiGateway=true/);
  for (const count of [0, 1, 2]) assert.equal(receiver({ sdiReceiverDesiredCount: String(count) }).service.Properties.DesiredCount, count);
});

test('an unchanged single pin and a desired-count change create no new task-definition revision', () => {
  // A fixed image isolates the template; the image itself is covered by the build-context tests below.
  const pin = context.sdiTestPeerSha256;
  const baseline = receiver();
  // The single-pin value is the bare fingerprint, exactly as before overlapping pins were supported.
  assert.equal(baseline.environment.SDI_TEST_PEER_SHA256, pin);
  for (const changes of [{ sdiTestPeerSha256: pin.toUpperCase().match(/../g)!.join(':') }, { sdiTestPeerSha256: ` ${pin} ` }, { sdiReceiverDesiredCount: '0' }, { sdiReceiverDesiredCount: 2 }]) {
    assert.deepEqual(receiver(changes).taskDefinition, baseline.taskDefinition, JSON.stringify(changes));
  }
  // Changing the pin list is the one deliberate task-definition change: it rolls a new revision under the circuit breaker.
  const overlap = receiver({ sdiTestPeerSha256: `${pin}@2026-12-05T10:24:02Z,${'cd'.repeat(32)}` });
  assert.equal(overlap.environment.SDI_TEST_PEER_SHA256, `${pin}@2026-12-05T10:24:02Z,${'cd'.repeat(32)}`);
  assert.notDeepEqual(overlap.taskDefinition[1], baseline.taskDefinition[1]);
  assert.deepEqual(overlap.service.Properties.DeploymentConfiguration, baseline.service.Properties.DeploymentConfiguration);
});

test('the production profile states its reviewed pin list and receiver count, and the SdiTest stack carries both', () => {
  const { profile, templates } = synthProfile();
  const sdi = Template.fromJSON(templates['Openfatture-prod-SdiTest']);
  // Follows the profile instead of pinning a value: the D-09 toggle (0 outside test windows, 1 before one) is a profile-only PR.
  assert.match(String(profile.context.sdiReceiverDesiredCount), /^[0-2]$/, 'the profile states the deployed count explicitly');
  sdi.hasResourceProperties('AWS::ECS::Service', { DesiredCount: Number(profile.context.sdiReceiverDesiredCount), DeploymentConfiguration: Match.objectLike({ DeploymentCircuitBreaker: { Enable: true, Rollback: true } }) });
  sdi.hasResourceProperties('AWS::ECS::TaskDefinition', { ContainerDefinitions: Match.arrayWith([Match.objectLike({ Environment: Match.arrayWith([{ Name: 'SDI_TEST_PEER_SHA256', Value: profile.context.sdiTestPeerSha256 }]) })]) });
  sdi.hasResourceProperties('AWS::ElasticLoadBalancingV2::TrustStore', { CaCertificatesBundleS3ObjectVersion: profile.context.sdiTruststoreVersion });
});

/** Relative paths of every file under `directory` (or under its `prefix` subdirectory), sorted. */
function filesUnder(directory: string, prefix = ''): string[] {
  return readdirSync(path.join(directory, prefix), { withFileTypes: true })
    .flatMap(entry => entry.isDirectory() ? filesUnder(directory, path.posix.join(prefix, entry.name)) : [path.posix.join(prefix, entry.name)]).sort();
}
/** The sources of the Dockerfile's COPY instructions; copies from an earlier build stage are not build-context inputs. */
function dockerfileCopySources(): string[] {
  return readFileSync(path.join(repoRoot, 'apps/sdi-gateway/Dockerfile'), 'utf8').split('\n')
    .filter(line => /^COPY\s/.test(line) && !/\s--from=/.test(line))
    .flatMap(line => line.trim().split(/\s+/).slice(1).filter(token => !token.startsWith('--')).slice(0, -1));
}

type Entry = {
  name?: string; version: string; integrity?: string; resolved?: string; link?: boolean;
  dependencies?: Record<string, string>; devDependencies?: Record<string, string>; optionalDependencies?: Record<string, string>;
};
type Locked = Record<string, Entry>;

function resolveLocked(packages: Locked, parent: string, name: string): string {
  for (let prefix = parent; ; prefix = prefix.slice(0, Math.max(0, prefix.lastIndexOf('/node_modules/')))) {
    const key = prefix ? `${prefix}/node_modules/${name}` : `node_modules/${name}`;
    if (Object.hasOwn(packages, key)) return key;
    if (!prefix) throw new Error(`Missing locked ${name} for ${parent}`);
  }
}

test('every receiver image dependency matches the version and integrity used in workspace tests', () => {
  const read = (file: string) => JSON.parse(readFileSync(path.join(repoRoot, file), 'utf8'));
  const workspace: Locked = read('package-lock.json').packages;
  const standalone: Locked = read('apps/sdi-gateway/package-lock.json').packages;
  const { name, version, dependencies, devDependencies } = read('apps/sdi-gateway/package.json');
  assert.deepEqual(standalone[''], { name, version, dependencies, devDependencies });
  assert.deepEqual(standalone[''], workspace['apps/sdi-gateway']);
  const visited = new Map<string, Set<string>>();
  const compare = (image: string, local: string) => {
    const origins = visited.get(image) ?? new Set<string>();
    if (origins.has(local)) return;
    visited.set(image, origins.add(local));
    const a = standalone[image];
    const b = workspace[local];
    if (image) {
      assert.match(image, /^node_modules\//);
      assert.ok(!a.link);
      assert.match(a.resolved ?? '', /^https:\/\/registry\.npmjs\.org\//);
      assert.match(a.integrity ?? '', /^sha512-/);
      assert.deepEqual([a.version, a.integrity], [b.version, b.integrity], `${image} versus ${local}`);
    }
    // Include every optional platform binary. A transitive package's dev dependencies aren't installed.
    for (const dep of Object.keys({ ...a.dependencies, ...a.optionalDependencies, ...(!image && a.devDependencies) })) {
      compare(resolveLocked(standalone, image, dep), resolveLocked(workspace, local, dep));
    }
  };
  compare('', 'apps/sdi-gateway');
  assert.deepEqual([...visited.keys()].sort(), Object.keys(standalone).sort(), 'no orphan image dependencies');
});

test('the SdI image build context is exactly what its Dockerfile copies (real Docker asset staging, no build) (PR-06)', () => {
  assert.deepEqual([...SDI_IMAGE_CONTEXT].sort(), [...dockerfileCopySources(), 'apps/sdi-gateway/Dockerfile'].sort(), 'SDI_IMAGE_CONTEXT is the Dockerfile plus its COPY sources');
  const outdir = mkdtempSync(path.join(os.tmpdir(), 'openfatture-sdi-context-'));
  synthProfile(undefined, { outdir, realSdiImage: true });
  const expected = [...SDI_IMAGE_CONTEXT.flatMap(entry => statSync(path.join(repoRoot, entry)).isDirectory() ? filesUnder(repoRoot, entry) : [entry]), '.dockerignore'].sort();
  // Nothing else reaches the image: not the deploy profile, other workspaces' sources, docs, tests or the assembly.
  assert.deepEqual(filesUnder(sdiImageAsset(outdir).context), expected);
});

test('a deploy-profile edit never changes the SdI image, so a desired-count or pin change rolls no new image (PR-06)', () => {
  // The image inputs plus files outside the allowlist, fingerprinted with the stack's own asset options.
  const tree = mkdtempSync(path.join(os.tmpdir(), 'openfatture-sdi-tree-'));
  const outside = ['infra/deploy/prod.context.json', 'infra/src/sdi-gateway-stack.ts', 'packages/domain/src/index.ts', 'apps/api/src/app.ts', 'infra/SDI-TEST-GATEWAY.md',
    'package.json', 'package-lock.json', 'apps/api/package.json', 'apps/web/package.json', 'packages/domain/package.json', 'infra/package.json'];
  for (const entry of [...SDI_IMAGE_CONTEXT, '.dockerignore', ...outside]) cpSync(path.join(repoRoot, entry), path.join(tree, entry), { recursive: true });
  const imageHash = () => new ecrAssets.DockerImageAsset(new Stack(new App({ outdir: mkdtempSync(path.join(os.tmpdir(), 'openfatture-sdi-hash-')) }), 'Context'), 'Image', { directory: tree, ...sdiImageAssetOptions() }).assetHash;
  const baseline = imageHash();
  const edit = (file: string, change: (text: string) => string) => { const before = readFileSync(path.join(tree, file), 'utf8'); const after = change(before); assert.notEqual(after, before, file); writeFileSync(path.join(tree, file), after); };
  const profile = (change: (context: Record<string, unknown>) => void) => edit('infra/deploy/prod.context.json', text => { const json = JSON.parse(text); change(json.context); return JSON.stringify(json, null, 2); });
  profile(context => { context.sdiReceiverDesiredCount = context.sdiReceiverDesiredCount === '0' ? '1' : '0'; });
  assert.equal(imageHash(), baseline, 'a desired-count change leaves the image unchanged');
  profile(context => { context.sdiTestPeerSha256 = `${context.sdiTestPeerSha256}@2026-12-05T10:24:02Z,${'cd'.repeat(32)}`; });
  assert.equal(imageHash(), baseline, 'a pin-list change changes only the task environment, not the image');
  for (const file of outside.slice(1)) edit(file, text => `${text}\n// unrelated change\n`);
  assert.equal(imageHash(), baseline, 'infrastructure, domain, API and docs changes leave the image unchanged');
  edit('apps/sdi-gateway/package-lock.json', text => `${text}\n`);
  const relocked = imageHash();
  assert.notEqual(relocked, baseline, 'a receiver dependency lock change rolls a new image');
  edit('apps/sdi-gateway/src/peer-pins.ts', text => `${text}\n// gateway change\n`);
  assert.notEqual(imageHash(), relocked, 'a gateway source change rolls a new image');
});

test('SdI metadata requires paired tenant and an absolute schema-approved public JSON file', () => {
  assert.deepEqual(deploymentSdiOperator(undefined, undefined), {});
  assert.throws(() => deploymentSdiOperator('dlt-viaggi', undefined), /supplied together/);
  assert.throws(() => deploymentSdiOperator(undefined, '/tmp/readiness.json'), /supplied together/);
  assert.throws(() => deploymentSdiOperator('bad/company', '/tmp/readiness.json'), /valid company ID/);
  assert.throws(() => deploymentSdiOperator('dlt-viaggi', './readiness.json'), /absolute path/);
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'openfatture-readiness-')), 'public.json');
  const readiness = {
    environment: 'test', certificate: { status: 'received', keyMatch: 'verified', clientCommonName: 'SYNTHETIC CLIENT', serverCommonName: 'sdi.openfatture.com', validFrom: '2026-11-12T00:00:00Z', validUntil: '2029-11-11T00:00:00Z' },
    peerTrust: 'pending', endpoint: { status: 'planned', paths: { receiving: '/test/RicezioneFatture', notifications: '/test/TrasmissioneFatture' } },
    interoperability: 'not_performed', production: { enabled: false },
  };
  writeFileSync(file, JSON.stringify(readiness));
  assert.deepEqual(deploymentSdiOperator('dlt-viaggi', file), { sdiOperatorTenantId: 'dlt-viaggi', sdiOperatorReadiness: readiness });
  for (const invalid of [{ ...readiness, privateKey: 'NEVER ACCEPT PRIVATE MATERIAL' }, { ...readiness, production: { enabled: true } }, { ...readiness, environment: 'production' }]) {
    writeFileSync(file, JSON.stringify(invalid));
    assert.throws(() => deploymentSdiOperator('dlt-viaggi', file), /valid public SdI TEST readiness/);
  }
  writeFileSync(file, 'x'.repeat(16_385));
  assert.throws(() => deploymentSdiOperator('dlt-viaggi', file), /maximum 16 KiB/);
});

test('dedicated receiver verifies mTLS and forwards only test POST paths while preserving full-body container transport', () => {
  const app = new App({ outdir: mkdtempSync(path.join(os.tmpdir(), 'openfatture-sdi-stack-')) });
  const stack = new SdiTestGatewayStack(app, 'OfflineSdiTest', { env, config: parse()!, containerImage: offlineImage(), terminationProtection: true });
  const t = Template.fromStack(stack);
  t.resourceCountIs('AWS::ApiGatewayV2::Api', 0);
  t.resourceCountIs('AWS::DynamoDB::Table', 0);
  t.resourceCountIs('AWS::EC2::NatGateway', 0);
  t.resourceCountIs('AWS::ElasticLoadBalancingV2::Listener', 1);
  t.resourceCountIs('AWS::Route53::RecordSet', 1);
  t.hasResourceProperties('AWS::ElasticLoadBalancingV2::TrustStore', { CaCertificatesBundleS3Bucket: context.sdiTruststoreBucketName, CaCertificatesBundleS3Key: context.sdiTruststoreKey, CaCertificatesBundleS3ObjectVersion: context.sdiTruststoreVersion });
  t.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
    Port: 443, Protocol: 'HTTPS', Certificates: [{ CertificateArn: context.sdiServerCertificateArn }],
    MutualAuthentication: { Mode: 'verify', TrustStoreArn: Match.anyValue(), IgnoreClientCertificateExpiry: false, AdvertiseTrustStoreCaNames: 'on' },
    DefaultActions: [{ Type: 'fixed-response', FixedResponseConfig: { StatusCode: '403', ContentType: 'text/plain', MessageBody: 'SdI production transport is disabled.' } }],
  });
  t.hasResourceProperties('AWS::ElasticLoadBalancingV2::ListenerRule', {
    Conditions: Match.arrayWith([{ Field: 'http-request-method', HttpRequestMethodConfig: { Values: ['POST'] } }, { Field: 'path-pattern', PathPatternConfig: { Values: ['/test/RicezioneFatture', '/test/TrasmissioneFatture'] } }]),
  });
  t.hasResourceProperties('AWS::ECS::TaskDefinition', { Cpu: '256', Memory: '512', NetworkMode: 'awsvpc', ContainerDefinitions: Match.arrayWith([Match.objectLike({ User: '1000:1000', ReadonlyRootFilesystem: true, Privileged: false, VersionConsistency: 'enabled', Environment: Match.arrayWith([{ Name: 'SDI_PROXY_MODE', Value: 'alb' }, { Name: 'SDI_TEST_PEER_SHA256', Value: context.sdiTestPeerSha256 }]), Secrets: Match.absent() })]) });
  t.hasResourceProperties('AWS::ECS::Service', { DesiredCount: 1, EnableExecuteCommand: false, NetworkConfiguration: { AwsvpcConfiguration: { AssignPublicIp: 'ENABLED', SecurityGroups: Match.anyValue(), Subnets: Match.anyValue() } }, DeploymentConfiguration: Match.objectLike({ DeploymentCircuitBreaker: { Enable: true, Rollback: true } }) });
  t.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', { TargetType: 'ip', Port: 8080, HealthCheckPath: '/health' });
  const ingress = Object.values(t.findResources('AWS::EC2::SecurityGroupIngress')).map(r => r.Properties);
  assert.ok(ingress.some(r => r.FromPort === 8080 && r.ToPort === 8080 && r.SourceSecurityGroupId && !r.CidrIp), 'receiver permits only ALB security-group ingress');
  assert.ok(!ingress.some(r => r.FromPort === 8080 && r.CidrIp), 'receiver has no direct CIDR ingress');
  const groups = Object.values(t.findResources('AWS::EC2::SecurityGroup')).map(r => r.Properties);
  for (const group of groups) for (const rule of group.SecurityGroupIngress ?? []) {
    assert.equal(rule.FromPort, 443, 'only ALB HTTPS may have inline public ingress');
    assert.equal(rule.ToPort, 443);
  }
  const policies = Object.values(t.findResources('AWS::IAM::Policy')).map(r => r.Properties.PolicyDocument.Statement).flat();
  const s3Statements = policies.filter(s => JSON.stringify(s.Action).includes('s3:'));
  assert.equal(s3Statements.length, 1);
  assert.deepEqual(s3Statements[0].Action, 's3:PutObject');
  assert.ok(JSON.stringify(s3Statements[0].Resource).includes(`test/${context.sdiProviderContext}/*`));
  assert.equal(s3Statements[0].Condition.StringEquals['s3:x-amz-server-side-encryption'], 'aws:kms');
  const kmsStatements = policies.filter(s => JSON.stringify(s.Action).includes('kms:'));
  assert.equal(kmsStatements.length, 1);
  assert.equal(kmsStatements[0].Condition.StringEquals['kms:ViaService'], 's3.eu-south-1.amazonaws.com');
  assert.ok(JSON.stringify(kmsStatements[0].Condition.StringLike).includes(`test/${context.sdiProviderContext}/*`));
  assert.ok(!JSON.stringify(policies).includes('dynamodb:'), 'test receiver has no ledger access');
  assert.ok(!JSON.stringify(policies).includes('secretsmanager:'), 'TLS private key stays in ACM');
  t.hasResource('AWS::S3::Bucket', { DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain', Properties: Match.objectLike({ VersioningConfiguration: { Status: 'Enabled' }, BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: Match.objectLike({ SSEAlgorithm: 'aws:kms' }) }] }, PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true } }) });
  t.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', { LoadBalancerAttributes: Match.arrayWith([{ Key: 'deletion_protection.enabled', Value: 'true' }, { Key: 'access_logs.s3.enabled', Value: 'true' }, { Key: 'connection_logs.s3.enabled', Value: 'true' }]) });
  assert.equal(app.synth().stacks.length, 1, 'test gateway has no application/data stack dependencies');
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { syntheticReadinessFile } from '../../infra/test/support/synth-profile.js';
import { deployProd, type CdkResult, type DeployIo } from '../deploy-prod.js';
import type { CfnTemplate } from '../deploy/preflight.js';

/**
 * Drives `npm run deploy:prod` end to end in a temporary Git repository, with a fake AWS reader and a fake CDK CLI
 * that writes a small assembly, diffs templates and records every argv. Nothing reaches AWS.
 */
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const fixtures = path.join(repo, 'scripts/test/fixtures');
const load = (name: string): CfnTemplate => JSON.parse(readFileSync(path.join(fixtures, name), 'utf8'));
const DATA = 'Openfatture-prod-Data', IDENTITY = 'Openfatture-prod-Identity', APP = 'Openfatture-prod-App', SDI = 'Openfatture-prod-SdiTest';
const ACCOUNT: string = JSON.parse(readFileSync(path.join(repo, 'infra/deploy/prod.context.json'), 'utf8')).account;
const readiness = syntheticReadinessFile();
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Deploy Test', '-c', 'user.email=deploy@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

interface World {
  root: string;
  synth: Record<string, CfnTemplate>;
  protection: Record<string, boolean>;
  environment: string;
  deployed: Record<string, { template: CfnTemplate; status: string; terminationProtection: boolean } | null>;
  calls: string[][];
  builds: number;
  account: string;
  arn: string;
  /** What the owner types at the terminal; undefined means stdin is not a TTY. */
  answer?: string;
  env: NodeJS.ProcessEnv;
  logs: string[];
  /** Log groups whose kmsKeyId is the key being deployed (logs describe-log-groups). */
  keyLogGroups?: string[];
  /** The plan's clock (default: the system clock). */
  now?: Date;
  /** SES identities and Route 53 record sets ("<name> <type>") that exist outside CloudFormation. */
  sesIdentities: string[];
  records: string[];
}

/** The Identity stack, reduced to its SES identity, one DNS record and the profile's signupGate (PR-15). */
const identityTemplate = (): CfnTemplate => ({ Metadata: { 'OpenFatture::GatedContext': { signupGate: 'invite' } }, Resources: {
  SesIdentity3ED17C37: { Type: 'AWS::SES::EmailIdentity', Properties: { EmailIdentity: 'openfatture.com' }, DeletionPolicy: 'RetainExceptOnCreate', UpdateReplacePolicy: 'Retain', Metadata: { 'aws:cdk:path': `${IDENTITY}/SesIdentity/Resource` } },
  Dmarc65510571: { Type: 'AWS::Route53::RecordSet', Properties: { HostedZoneId: 'Z0205029353SA9C8BO1GN', Name: '_dmarc.openfatture.com.', Type: 'TXT', ResourceRecords: ['"v=DMARC1; p=reject"'] } },
} });

/** A clone of a local origin whose main holds the checked-in profile and .gitignore; the deployed state equals the synth. */
function world(): World {
  const base = mkdtempSync(path.join(os.tmpdir(), 'openfatture-deploy-'));
  const origin = path.join(base, 'origin.git');
  execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', origin]);
  const root = path.join(base, 'work');
  execFileSync('git', ['clone', '--quiet', origin, root], { stdio: 'pipe' });
  git(root, 'checkout', '--quiet', '-b', 'main');
  mkdirSync(path.join(root, 'infra/deploy'), { recursive: true });
  copyFileSync(path.join(repo, 'infra/deploy/prod.context.json'), path.join(root, 'infra/deploy/prod.context.json'));
  copyFileSync(path.join(repo, '.gitignore'), path.join(root, '.gitignore'));
  git(root, 'add', '.'); git(root, 'commit', '--quiet', '-m', 'profile'); git(root, 'push', '--quiet', '-u', 'origin', 'main');
  // Model an already-reviewed channel flag, just like the existing invite gate in the Identity fixture.
  const app = load('app.template.json');
  app.Metadata = { ...app.Metadata, 'OpenFatture::GatedContext': { sdiProduction: true, sdiClientSha256: 'ba'.repeat(32) + '@2099-12-01T00:00:00Z' } };
  const synth = { [DATA]: load('data.template.json'), [IDENTITY]: identityTemplate(), [APP]: app, [SDI]: { Resources: { Receiver: { Type: 'AWS::ECS::Service', Properties: { DesiredCount: 1 } } } } as CfnTemplate };
  const protection: Record<string, boolean> = { [DATA]: true, [IDENTITY]: true, [APP]: false, [SDI]: true };
  const deployed = Object.fromEntries(Object.entries(synth).map(([name, template]) => [name, { template: structuredClone(template), status: 'UPDATE_COMPLETE', terminationProtection: protection[name] }]));
  return { root, synth, protection, environment: `aws://${ACCOUNT}/eu-south-1`, deployed, calls: [], builds: 0, account: ACCOUNT, arn: `arn:aws:sts::${ACCOUNT}:assumed-role/Agent/session`, env: { OPENFATTURE_SDI_READINESS_FILE: readiness, OPENFATTURE_ALARM_EMAIL: 'alarms@example.invalid' }, logs: [], sesIdentities: [], records: [] };
}

const option = (args: string[], name: string) => args[args.indexOf(name) + 1];

function fakeCdk(w: World, args: string[]): CdkResult {
  w.calls.push(args);
  if (args[0] === 'synth') {
    const out = option(args, '--output');
    mkdirSync(out, { recursive: true });
    const artifacts: Record<string, unknown> = {};
    for (const [name, template] of Object.entries(w.synth)) {
      writeFileSync(path.join(out, `${name}.template.json`), JSON.stringify(template));
      artifacts[name] = { type: 'aws:cloudformation:stack', environment: w.environment, dependencies: name === APP ? [DATA] : [], properties: { templateFile: `${name}.template.json`, terminationProtection: w.protection[name] } };
    }
    writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ version: '1', artifacts }));
    return { status: 0, stdout: '', stderr: '' };
  }
  if (args[0] === 'diff') {
    const name = args[1];
    const before = JSON.parse(readFileSync(option(args, '--template'), 'utf8')).Resources ?? {};
    const after = JSON.parse(readFileSync(path.join(option(args, '--app'), `${name}.template.json`), 'utf8')).Resources ?? {};
    const lines = Object.keys({ ...before, ...after }).sort().flatMap(id => {
      if (JSON.stringify(before[id]) === JSON.stringify(after[id])) return [];
      return [`[${!before[id] ? '+' : !after[id] ? '-' : '~'}] ${(after[id] ?? before[id]).Type} ${id}`, ` ├─ ${JSON.stringify(before[id]?.Properties ?? null)}`, ` └─ ${JSON.stringify(after[id]?.Properties ?? null)}`];
    });
    return { status: 0, stdout: `Stack ${name}\n${lines.length ? `Resources\n${lines.join('\n')}` : 'There were no differences'}\n`, stderr: 'notices that vary between runs\n' };
  }
  return { status: 0, stdout: '', stderr: '' };
}

function io(w: World): DeployIo {
  return {
    root: w.root, env: w.env,
    aws: () => ({
      caller: () => ({ account: w.account, arn: w.arn }),
      deployedStack: name => structuredClone(w.deployed[name] ?? null),
      listImports: () => [], physicalId: (stack, id) => `${stack}-${id}`,
      table: () => ({ status: 'ACTIVE', indexes: [] }), sendingVerified: () => true,
      keyArn: keyId => `arn:aws:kms:eu-south-1:${w.account}:key/${keyId}`, logGroupsUsingKey: () => w.keyLogGroups ?? [],
      emailIdentity: identity => (w.sesIdentities.includes(identity) ? { verifiedForSending: false, dkim: 'PENDING', mailFrom: 'PENDING' } : null),
      recordSetExists: (zone, name, type) => { assert.equal(zone, 'Z0205029353SA9C8BO1GN'); return w.records.includes(`${name} ${type}`); },
      apiGatewayLoggingRole: () => 'arn:aws:iam::111111111111:role/synthetic-apigateway-logs',
    }),
    cdk: args => fakeCdk(w, args),
    build: () => { w.builds += 1; },
    ask: () => w.answer,
    log: line => { w.logs.push(line); },
    now: () => w.now ?? new Date(),
  };
}

const run = (w: World, ...argv: string[]) => deployProd(argv, io(w));
const out = (w: World) => path.join(w.root, 'infra/cdk.out/prod');
const diffSha = (w: World) => createHash('sha256').update(readFileSync(path.join(out(w), 'diff.txt'))).digest('hex');
const deploys = (w: World) => w.calls.filter(args => args[0] === 'deploy');
const appChange = (w: World) => { w.synth[APP].Resources!.ApiF70053CD.Properties!.Code.S3Key = '2222.zip'; };

test('plan writes its evidence under infra/cdk.out/prod; an App-only diff deploys with --reviewed and --require-approval never', () => {
  const w = world();
  appChange(w);
  assert.equal(run(w), 0);
  const synth = w.calls.find(args => args[0] === 'synth')!;
  assert.equal(option(synth, '--output'), out(w), 'the default assembly directory is excluded from the SdI image build context');
  assert.ok(synth.includes('stage=prod') && synth.some(arg => /^deployProfileSha=[0-9a-f]{64}$/.test(arg)), 'the profile context and the deploy marker reach the CDK app');
  assert.equal(w.builds, 1);
  assert.equal(git(w.root, 'status', '--porcelain', '--untracked-files=all'), '', 'the assembly directory is ignored by Git');
  const sha = diffSha(w);
  assert.match(readFileSync(path.join(out(w), 'diff.txt'), 'utf8'), /\[~\] AWS::Lambda::Function ApiF70053CD/);
  assert.ok(w.logs.includes(`  npm run deploy:prod -- deploy --reviewed ${sha}`), w.logs.join('\n'));
  assert.ok(w.logs.some(line => line.includes('OPENFATTURE_SDI_READINESS_FILE set to the same value, OPENFATTURE_ALARM_EMAIL set to the same value')));
  const planned = readFileSync(path.join(out(w), 'diff.txt'), 'utf8');

  assert.equal(run(w, 'deploy', '--reviewed', sha), 0);
  assert.deepEqual(deploys(w), [['deploy', APP, '--app', out(w), '--exclusively', '--method', 'change-set', '--require-approval', 'never', '--no-notices', '--outputs-file', path.join(w.root, 'infra/cdk-outputs.json')]]);
  assert.equal(readFileSync(path.join(out(w), 'diff.txt'), 'utf8'), planned, 'deploy keeps the approved diff and writes the re-read one to recheck/');
  assert.ok(existsSync(path.join(out(w), 'recheck/diff.txt')));
  assert.ok(w.calls.flat().every(arg => !/hotswap|express/.test(arg)));
});

test('deploy refuses a wrong sha, a changed commit, assembly, environment or deployed state, and misplaced flags', () => {
  const planned = () => { const w = world(); appChange(w); assert.equal(run(w), 0); return { w, sha: diffSha(w) }; };
  let { w, sha } = planned();
  assert.throws(() => run(w, 'deploy', '--hotswap', '--reviewed', sha), /Unknown option '--hotswap'/);
  assert.throws(() => run(w, 'deploy', '--stacks', 'Data', '--reviewed', sha), /--stacks is not a deploy option/);
  assert.throws(() => run(w, 'plan', '--reviewed', sha), /--reviewed is not a plan option/);
  assert.throws(() => run(w, 'deploy', '--reviewed', 'b'.repeat(64)), /--reviewed does not match/);
  assert.throws(() => run(w, 'deploy', '--owner-approved', 'b'.repeat(64)), /--owner-approved does not match/);
  // Both variables are required (PR-04 made the alarms address required), so neither can be dropped between plan and deploy.
  const { OPENFATTURE_ALARM_EMAIL: alarms, ...withoutAlarms } = w.env;
  w.env = withoutAlarms;
  assert.throws(() => run(w, 'deploy', '--reviewed', sha), /set OPENFATTURE_ALARM_EMAIL \(alarmEmail\)/);
  w.env = { ...withoutAlarms, OPENFATTURE_ALARM_EMAIL: alarms };
  w.account = '111111111111';
  assert.throws(() => run(w, 'deploy', '--reviewed', sha), /credentials are for account 111111111111/);

  ({ w, sha } = planned());
  const approved = readFileSync(path.join(out(w), 'diff.txt'), 'utf8');
  w.deployed[APP]!.template.Resources!.ApiF70053CD.Properties!.Code.S3Key = '3333.zip';
  assert.throws(() => run(w, 'deploy', '--reviewed', sha), new RegExp(`planned diff hashes to ${sha}, the re-read diff to [0-9a-f]{64}`));
  assert.equal(readFileSync(path.join(out(w), 'diff.txt'), 'utf8'), approved, 'the approved evidence is never overwritten');

  ({ w, sha } = planned());
  appendFileSync(path.join(out(w), `${APP}.template.json`), ' ');
  assert.throws(() => run(w, 'deploy', '--reviewed', sha), /changed since the plan: deploys use the frozen assembly only/);

  ({ w, sha } = planned());
  writeFileSync(path.join(w.root, 'README.md'), 'next\n');
  git(w.root, 'add', '.'); git(w.root, 'commit', '--quiet', '-m', 'next'); git(w.root, 'push', '--quiet');
  assert.throws(() => run(w, 'deploy', '--reviewed', sha), /the plan was made at [0-9a-f]{40}; HEAD is/);

  w = world();
  appChange(w);
  assert.equal(run(w, 'plan', '--skip-build'), 0);
  assert.equal(w.builds, 0);
  assert.throws(() => run(w, 'deploy', '--reviewed', diffSha(w)), /made with --skip-build/);
  assert.deepEqual(deploys(w), []);
});

test('owner-gated diffs need the owner at an interactive terminal and keep the broadening prompt', () => {
  const w = world();
  w.synth[DATA].Resources!.DataKey17AFBB84.Properties!.EnableKeyRotation = false;
  assert.equal(run(w), 0);
  const sha = diffSha(w);
  assert.ok(w.logs.includes(`  npm run deploy:prod -- deploy --owner-approved ${sha}`));
  assert.ok(w.logs.some(line => line.startsWith('Only the owner may deploy this')));
  assert.throws(() => run(w, 'deploy', '--reviewed', sha), /owner approval of the saved diff is required/);
  assert.throws(() => run(w, 'deploy', '--owner-approved', sha), /needs the owner at an interactive terminal/, 'no TTY: an agent copying the printed command');
  w.answer = 'yes';
  assert.throws(() => run(w, 'deploy', '--owner-approved', sha), /confirmation did not match/);
  assert.deepEqual(deploys(w), []);
  w.answer = `deploy ${sha.slice(0, 12)}`;
  assert.equal(run(w, 'deploy', '--owner-approved', sha), 0);
  assert.deepEqual(deploys(w)[0].slice(0, 2), ['deploy', DATA]);
  assert.equal(option(deploys(w)[0], '--require-approval'), 'broadening');

  const named = world();
  const profileFile = path.join(named.root, 'infra/deploy/prod.context.json');
  writeFileSync(profileFile, JSON.stringify({ ...JSON.parse(readFileSync(profileFile, 'utf8')), ownerPrincipalArns: [`arn:aws:sts::${ACCOUNT}:assumed-role/Owner/`] }));
  git(named.root, 'commit', '--quiet', '-am', 'owner'); git(named.root, 'push', '--quiet');
  named.synth[DATA].Resources!.DataKey17AFBB84.Properties!.EnableKeyRotation = false;
  named.answer = 'anything';
  assert.equal(run(named), 0);
  assert.throws(() => run(named, 'deploy', '--owner-approved', diffSha(named)), new RegExp(`caller arn:aws:sts::${ACCOUNT}:assumed-role/Agent/session is not one of the profile's ownerPrincipalArns`));
});

test('a narrower key policy is not deployed while a log group outside it uses the key (ADR-0027)', () => {
  const w = world();
  const logsStatement = (pattern: string) => ({ Effect: 'Allow', Principal: { Service: 'logs.eu-south-1.amazonaws.com' }, Action: ['kms:Encrypt*', 'kms:Decrypt*', 'kms:ReEncrypt*', 'kms:GenerateDataKey*', 'kms:Describe*'], Resource: '*', Condition: { ArnLike: { 'kms:EncryptionContext:aws:logs:arn': { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:logs:eu-south-1:${ACCOUNT}:log-group:${pattern}`]] } } } });
  w.deployed[DATA]!.template.Resources!.DataKey17AFBB84.Properties!.KeyPolicy.Statement.push(logsStatement('*'));
  w.synth[DATA].Resources!.DataKey17AFBB84.Properties!.KeyPolicy.Statement.push(logsStatement('Openfatture-prod-*'));
  appChange(w);
  w.synth[SDI].Resources!.Receiver.Properties!.DesiredCount = 2;
  // The runbook plans Data alone: the pending App and SdiTest changes stay out of the diff and the deploy.
  assert.equal(run(w, 'plan', '--stacks', 'Data'), 0);
  assert.ok(w.logs.includes(`Changed stacks: ${DATA}`));
  assert.ok(w.logs.includes(`  [gate] key-log-groups ${DATA}`));
  assert.ok(!readFileSync(path.join(out(w), 'diff.txt'), 'utf8').includes(APP));
  const sha = diffSha(w);
  w.answer = `deploy ${sha.slice(0, 12)}`;
  w.keyLogGroups = ['Openfatture-prod-App-ApiLogs3D05D88B-kjNo3gjk5zU1', 'other-workload-logs'];
  assert.throws(() => run(w, 'deploy', '--owner-approved', sha), /deploy refused:\n {2}- log group other-workload-logs is encrypted with DataKey17AFBB84, but the new key policy refuses it/);
  assert.deepEqual(deploys(w), []);
  w.keyLogGroups = ['Openfatture-prod-App-ApiLogs3D05D88B-kjNo3gjk5zU1', 'Openfatture-prod-App-AccessLogs8B620ECA-CJZQ1LgfAL7m'];
  assert.equal(run(w, 'deploy', '--owner-approved', sha), 0);
  assert.deepEqual(deploys(w)[0].slice(0, 3), ['deploy', DATA, '--app']);
});

test('the first Identity deploy is owner-gated, deploys only that stack and points to npm run mail:check', () => {
  const w = world();
  w.deployed[IDENTITY] = null;
  assert.equal(run(w), 0);
  const report = JSON.parse(readFileSync(path.join(out(w), 'preflight.json'), 'utf8')).report;
  assert.deepEqual(report.changedStacks, [IDENTITY]);
  assert.deepEqual(report.findings.map((finding: { rule: string }) => finding.rule).sort(), ['dns', 'gated-context', 'identity-stack'], 'the first template to record signupGate is owner-gated too');
  assert.deepEqual(report.gates, []);
  w.answer = `deploy ${diffSha(w).slice(0, 12)}`;
  assert.equal(run(w, 'deploy', '--owner-approved', diffSha(w)), 0);
  assert.deepEqual(deploys(w)[0].slice(0, 2), ['deploy', IDENTITY]);
  assert.equal(w.logs.at(-1), '\nSES verifies the mail identity asynchronously. Wait for it: npm run mail:check -- --wait 60');
});

test('a first Identity plan blocks on an SES identity or a DNS record that already exists, and a failed create points to the recovery', () => {
  const w = world();
  w.deployed[IDENTITY] = null;
  w.sesIdentities = ['openfatture.com'];
  w.records = ['_dmarc.openfatture.com. TXT'];
  assert.equal(run(w, '--stacks', 'Identity'), 1);
  const blocked = JSON.parse(readFileSync(path.join(out(w), 'preflight.json'), 'utf8')).report.findings.filter((finding: { severity: string }) => finding.severity === 'blocked');
  assert.deepEqual(blocked.map((finding: { rule: string; logicalId: string }) => `${finding.rule} ${finding.logicalId}`), ['ses-identity-exists SesIdentity3ED17C37', 'dns-record-exists Dmarc65510571']);
  assert.ok(w.logs.some(line => line.includes('Route 53 already has a TXT record at _dmarc.openfatture.com.')), w.logs.join('\n'));
  const failed = world();
  failed.deployed[IDENTITY] = { template: identityTemplate(), status: 'ROLLBACK_COMPLETE', terminationProtection: true };
  failed.sesIdentities = ['openfatture.com'];
  failed.records = ['_dmarc.openfatture.com. TXT'];
  assert.equal(run(failed, '--stacks', 'Identity'), 1);
  assert.ok(failed.logs.some(line => /\[blocked\] stack-status Openfatture-prod-Identity: stack is ROLLBACK_COMPLETE: .*A failed first deploy/.test(line)), failed.logs.join('\n'));
  assert.ok(!failed.logs.some(line => line.includes('already has')), 'resources in the deployed template are not creations');
});

test('the next-step hint matches the diff: nothing to deploy, domain changes and blocked diffs', () => {
  const same = world();
  assert.equal(run(same), 0);
  assert.equal(same.logs.at(-1), '\nNo differences: nothing to deploy.');
  assert.ok(!same.logs.some(line => line.includes('--owner-approved')));

  const domain = world();
  domain.synth[APP].Resources!.ApiF70053CD.Properties!.Environment.Variables.CORS_ORIGINS = 'https://d111.cloudfront.net';
  assert.equal(run(domain), 0);
  assert.ok(domain.logs.includes(`  npm run deploy:prod -- deploy --owner-approved ${diffSha(domain)} --allow-domain-change`));

  const blocked = world();
  delete blocked.synth[DATA].Resources!.Artifacts82DD59A1;
  assert.equal(run(blocked), 1);
  assert.equal(blocked.logs.at(-1), '\nPreflight FAILED: this diff cannot be deployed.');

  const protection = world();
  protection.protection[APP] = false;
  protection.deployed[APP]!.terminationProtection = true;
  assert.equal(run(protection), 0);
  assert.match(readFileSync(path.join(out(protection), 'diff.txt'), 'utf8'), /Termination protection: true → false/, 'cdk diff does not show it, so the saved diff does');
  assert.ok(protection.logs.some(line => line.includes('[owner] termination-protection')));

  const region = world();
  region.environment = `aws://${ACCOUNT}/us-east-1`;
  assert.throws(() => run(region), new RegExp(`synthesized for aws://${ACCOUNT}/us-east-1, the profile deploys to aws://${ACCOUNT}/eu-south-1`));
  assert.equal(region.calls.find(args => args[0] === 'synth')!.length > 0, true);
});

test('the plan checks the SdI TEST pin list against its clock and the deployed list (PR-06)', () => {
  // Synthetic fingerprints; the clock is the plan's, so synthesis and CI never depend on it.
  const [old, next] = ['ab', 'cd'].map(byte => byte.repeat(32));
  const receiver = (pins: string, count = 1) => ({ Receiver: { Type: 'AWS::ECS::Service', Properties: { DesiredCount: count } }, ReceiverTask117FD5BA: { Type: 'AWS::ECS::TaskDefinition', Properties: { ContainerDefinitions: [{ Environment: [{ Name: 'SDI_TEST_PEER_SHA256', Value: pins }] }] } } });
  const typo = world();
  typo.deployed[SDI]!.template.Resources = receiver(old);
  typo.synth[SDI].Resources = receiver(`${old}@2026-12-05T10:24:02Z,${next}@2025-11-27T03:34:47Z`);
  typo.now = new Date('2026-12-01T00:00:00Z');
  assert.equal(run(typo), 1);
  assert.ok(typo.logs.includes(`  [blocked] sdi-peer-pins ${SDI}: sdiTestPeerSha256 entry 2 is new in this plan but already past its notAfter: check its date against the certificate's validUntil`));
  assert.equal(typo.logs.at(-1), '\nPreflight FAILED: this diff cannot be deployed.');

  const retire = world();
  const overlap = `${old}@2026-12-05T10:24:02Z,${next}@2029-11-27T03:34:47Z`;
  retire.deployed[SDI]!.template.Resources = receiver(overlap);
  retire.synth[SDI].Resources = receiver(overlap, 0);
  retire.now = new Date('2026-12-06T00:00:00Z');
  assert.equal(run(retire), 0, 'a scale-to-zero deploy with a stale entry stays deployable');
  assert.ok(retire.logs.includes('  [notice] sdiTestPeerSha256 entry 1 is past its notAfter and no longer authorizes its certificate: retire it in a reviewed PR (infra/SDI-TEST-GATEWAY.md#rotating-the-sdi-test-peer-pin)'));
  assert.ok(retire.logs.some(line => line.startsWith('Only the owner may deploy this')));
  assert.deepEqual(JSON.parse(readFileSync(path.join(out(retire), 'preflight.json'), 'utf8')).report.notices, [retire.logs.find(line => line.includes('[notice]'))!.replace('  [notice] ', '')]);
});

test('plans need a clean tree on top of origin/main, deploys run from origin/main, and --out stays out of the image context', () => {
  const w = world();
  writeFileSync(path.join(w.root, 'stray.txt'), 'x\n');
  assert.throws(() => run(w), /stray\.txt/, 'the refusal lists the dirty paths');
  git(w.root, 'checkout', '--quiet', '-b', 'feat/pr-99-example');
  git(w.root, 'add', '.'); git(w.root, 'commit', '--quiet', '-m', 'feature');
  appChange(w);
  assert.equal(run(w), 0, 'a PR branch on top of origin/main can be planned');
  assert.throws(() => run(w, 'deploy', '--reviewed', diffSha(w)), /deploys run from origin\/main only/);
  assert.throws(() => run(w, '--out', 'infra/review'), /must be under infra\/cdk\.out\//);
  assert.throws(() => run(w, '--out', 'infra/cdk.out'), /must be under infra\/cdk\.out\//);
  assert.throws(() => run(w, '--out', '..'), /contains the repository/);
  assert.equal(run(w, '--out', 'infra/cdk.out/review'), 0);
  const outside = mkdtempSync(path.join(os.tmpdir(), 'openfatture-out-'));
  assert.equal(run(w, '--out', path.join(outside, 'assembly')), 0);
});

test('--stacks takes roles or stack names, dedupes them, and blocks when a left-out dependency is not current', () => {
  const w = world();
  appChange(w);
  assert.equal(run(w, '--stacks', 'app,Openfatture-prod-App'), 0);
  assert.deepEqual(JSON.parse(readFileSync(path.join(out(w), 'preflight.json'), 'utf8')).selection, [APP]);
  assert.equal(readFileSync(path.join(out(w), 'diff.txt'), 'utf8').match(/^Stack /gm)!.length, 1);
  assert.throws(() => run(w, '--stacks', 'Foo'), /--stacks: Foo is not a stack of the deploy profile \(valid: Data, Identity, App, SdiTest/);
  w.synth[DATA].Resources!.Workspace1234ABCD = { Type: 'AWS::S3::Bucket', DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' };
  assert.equal(run(w, '--stacks', 'App'), 1);
  assert.ok(w.logs.some(line => line.includes(`[blocked] dependency-pending ${DATA}`)), w.logs.join('\n'));
  // A dependency mid-update or failed blocks too, even when its template already matches the synth.
  const busy = world();
  appChange(busy);
  for (const [status, advice] of [['UPDATE_IN_PROGRESS', 'wait for a stable state'], ['UPDATE_ROLLBACK_FAILED', 'it will not recover by itself: stop and ask the owner']]) {
    busy.deployed[DATA]!.status = status;
    assert.equal(run(busy, '--stacks', 'App'), 1, status);
    assert.ok(busy.logs.some(line => line.includes(`[blocked] stack-status ${DATA}: the selection depends on this stack, which is ${status}; ${advice}`)), busy.logs.join('\n'));
  }
});

test('--help prints every option and the profile variables', () => {
  const w = world();
  assert.equal(run(w, '--help'), 0);
  assert.equal(run(w, '-h'), 0);
  for (const text of ['--stacks', '--skip-build', '--out', '--reviewed', '--owner-approved', '--allow-domain-change', 'OPENFATTURE_SDI_READINESS_FILE', 'OPENFATTURE_ALARM_EMAIL']) assert.ok(w.logs[0].includes(text), text);
  assert.throws(() => run(w, 'ship'), /unknown command "ship"/);
});

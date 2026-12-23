import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { App, aws_lambda as lambda } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { createSyntheticIdentifiers } from '../../packages/domain/src/index.js';
import { buildOpenfattureApp } from '../src/build-app.js';
import { assertReviewNotice, assertSelfieNotice, changedPublishedVersions, CONTROLLER_FIELDS, defaultLegalDirectory, futureLegalVersions, LEGAL_DOCUMENTS, LEGAL_LOCALES, legalDigest, legalDigestProblems, legalProblems } from '../src/legal.js';
import { spaRouterCode } from '../src/spa-router.js';
import { approvalClass, runPreflight, type CfnTemplate } from '../../scripts/deploy/preflight.js';
import { synthProfile } from './support/synth-profile.js';
import { siteFixture } from './support/site.js';

const IDENTITY = 'Openfatture-dev-Identity';

/**
 * A copy of legal/ that is ready for an open gate: every document reviewed, a fictional controller (synthetic P.IVA),
 * each digest recomputed after `change` unless `stale` (a text edited without a new version).
 */
function readyLegal(change: (manifest: any, directory: string) => void = () => {}, stale = false) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'openfatture-legal-'));
  cpSync(defaultLegalDirectory, directory, { recursive: true });
  const manifest = JSON.parse(readFileSync(path.join(directory, 'legal.json'), 'utf8'));
  manifest.controller = {
    name: 'Esempio Software S.r.l.', address: 'Via dell\'Esempio 1, 00100 Roma', vat_number: createSyntheticIdentifiers(24).partitaIva(),
    email: 'privacy@example.invalid', dpo: { it: 'non designato', en: 'not designated' },
  };
  for (const document of LEGAL_DOCUMENTS) manifest.documents[document].reviewed = true;
  if (stale) for (const document of LEGAL_DOCUMENTS) manifest.documents[document].sha256 = legalDigest(directory, document, manifest.controller);
  change(manifest, directory);
  if (!stale) for (const document of LEGAL_DOCUMENTS) manifest.documents[document].sha256 = legalDigest(directory, document, manifest.controller);
  writeFileSync(path.join(directory, 'legal.json'), JSON.stringify(manifest));
  return directory;
}

/** A dev-stage app with the mail domain (so the Identity stack exists), offline. */
function devApp(context: Record<string, string>, legalDirectory?: string) {
  const app = new App({ outdir: mkdtempSync(path.join(os.tmpdir(), 'openfatture-legal-synth-')), context: {
    stage: 'dev', domainName: 'fatture.example.it', hostedZoneId: 'Z1234567890', certificateArn: 'arn:aws:acm:us-east-1:111111111111:certificate/12345678-1234-1234-1234-123456789abc', mailDomain: 'fatture.example.it', ...context,
  } });
  const code = lambda.Code.fromInline('exports.handler=async()=>({})');
  buildOpenfattureApp(app, { account: '111111111111', region: 'eu-south-1' }, { ...siteFixture('legal-web'), apiCode: code, opsCode: code, triggerCode: code, legalDirectory });
  return Object.fromEntries(app.synth().stacks.map(stack => [stack.stackName, stack.template as CfnTemplate]));
}

test('legal/: four documents in Italian and English with dated versions and known placeholders; drafts, so not ready to open sign-up', () => {
  const problems = legalProblems();
  const kinds = problems.map(problem => problem.replace(/documents\.\w+\.reviewed.*/, 'reviewed').replace(/controller\.\w+ is empty.*/, 'controller'));
  assert.deepEqual([...new Set(kinds)].sort(), ['legal.json: controller', 'legal.json: reviewed'], problems.join('\n'));
  for (const document of LEGAL_DOCUMENTS) assert.ok(problems.some(problem => problem.includes(`documents.${document}.reviewed`)), `${document} is an unreviewed draft`);
  for (const field of ['name', 'address', 'vat_number', 'email'] as const) assert.ok(problems.some(problem => problem.includes(`controller.${field} is empty`)), `the controller's ${field} is a placeholder (roadmap §9.3 Q-10)`);
  const manifest = JSON.parse(readFileSync(path.join(defaultLegalDirectory, 'legal.json'), 'utf8'));
  for (const field of CONTROLLER_FIELDS) assert.equal(manifest.controller[field], null, `no controller value is committed before Q-10 is answered (${field})`);
});

test('each version pins its text: legal.json records the sha256 of both languages and the controller values', () => {
  assert.deepEqual(legalDigestProblems(), [], 'the committed texts match their recorded digests');
  const edited = readyLegal((_, directory) => { writeFileSync(path.join(directory, 'privacy.it.md'), `${readFileSync(path.join(directory, 'privacy.it.md'), 'utf8')}\nUna riga in più.\n`); }, true);
  assert.deepEqual(legalDigestProblems(edited).map(problem => problem.replace(/ to [0-9a-f]{64}$/, '')), ['legal.json: documents.privacy changed (its text or the controller): publish it as a new version (today\'s date) and set its sha256']);
  // Naming the controller changes what every text says, so each one needs a new version and new acceptances.
  assert.equal(legalDigestProblems(readyLegal(manifest => { manifest.controller.name = 'Altro Esempio S.r.l.'; }, true)).length, LEGAL_DOCUMENTS.length);
});

test('a version already on the base branch keeps its text (CI: npm run legal:versions); none is dated after today', () => {
  const base = readyLegal();
  assert.deepEqual(changedPublishedVersions(base, readyLegal()), []);
  // A new digest under the same version passes the digest test, but not the comparison with the base.
  const sameVersion = readyLegal((_, directory) => { writeFileSync(path.join(directory, 'dpa.en.md'), `${readFileSync(path.join(directory, 'dpa.en.md'), 'utf8')}\nOne more clause.\n`); });
  assert.deepEqual(legalDigestProblems(sameVersion), []);
  assert.deepEqual(changedPublishedVersions(base, sameVersion), [
    'legal/dpa: version 2026-12-07 is already published with a different text or controller; give the change a later version (legal/README.md)',
    'legal/dpa: the DPA changes but the terms keep version 2026-12-07; give the terms a later version, so that accepting them covers the new DPA',
  ]);
  const edited = (dpa: string, terms: string) => readyLegal((manifest, directory) => {
    writeFileSync(path.join(directory, 'dpa.en.md'), `${readFileSync(path.join(directory, 'dpa.en.md'), 'utf8')}\nOne more clause.\n`);
    manifest.documents.dpa.version = dpa; manifest.documents.terms.version = terms;
  });
  const newVersion = edited('2026-12-09', '2026-12-09');
  assert.deepEqual(changedPublishedVersions(base, newVersion), []);
  // A back-dated version may be one users already accepted for another text; a DPA alone is not accepted by anyone.
  assert.deepEqual(changedPublishedVersions(base, edited('2026-12-01', '2026-12-09')), ['legal/dpa: version 2026-12-01 is older than the published 2026-12-07; a version never moves back (legal/README.md)']);
  assert.deepEqual(changedPublishedVersions(newVersion, edited('2026-12-09', '2026-12-07')), ['legal/terms: version 2026-12-07 is older than the published 2026-12-09; a version never moves back (legal/README.md)']);
  assert.deepEqual(changedPublishedVersions(base, readyLegal((manifest, directory) => {
    writeFileSync(path.join(directory, 'dpa.en.md'), `${readFileSync(path.join(directory, 'dpa.en.md'), 'utf8')}\nOne more clause.\n`);
    manifest.documents.dpa.version = '2026-12-08';
  })), ['legal/dpa: the DPA changes but the terms keep version 2026-12-07; give the terms a later version, so that accepting them covers the new DPA']);
  assert.deepEqual(futureLegalVersions('2026-12-08', newVersion), ['legal/terms: version 2026-12-09 is after today (2026-12-08); deploy it on that date, or date it today', 'legal/dpa: version 2026-12-09 is after today (2026-12-08); deploy it on that date, or date it today']);
  assert.deepEqual(futureLegalVersions('2026-12-09', newVersion), []);
  assert.deepEqual(futureLegalVersions(), [], 'the committed versions are not in the future');
});

test('a ready copy passes; each missing review, empty, stand-in or malformed value, unknown placeholder, missing file, bad version or DPA newer than the terms fails', () => {
  assert.deepEqual(legalProblems(readyLegal()), []);
  const failing: Array<[string, (manifest: any, directory: string) => void, RegExp]> = [
    ['a leftover placeholder as a value', manifest => { manifest.controller.name = '{{controller.name}}'; }, /controller\.name is empty or not a valid value/],
    ['a stand-in value', manifest => { manifest.controller.address = 'TBD'; }, /controller\.address is empty or not a valid value/],
    ['a P.IVA that is not 11 digits', manifest => { manifest.controller.vat_number = '1234'; }, /controller\.vat_number is empty or not a valid value/],
    ['a P.IVA with a wrong check digit', manifest => { const valid = String(manifest.controller.vat_number); manifest.controller.vat_number = valid.slice(0, 10) + String((Number(valid[10]) + 1) % 10); }, /controller\.vat_number is empty or not a valid value/],
    ['an address that is not an email', manifest => { manifest.controller.email = 'privacy at example'; }, /controller\.email is empty or not a valid value/],
    ['an unreviewed document', manifest => { manifest.documents.cookie.reviewed = 'yes'; }, /documents\.cookie\.reviewed is not true/],
    ['an empty controller field', manifest => { manifest.controller.address = '  '; }, /controller\.address is empty/],
    ['a value for one language only', manifest => { manifest.controller.dpo = { it: 'non designato' }; }, /controller\.dpo is empty/],
    ['an unknown placeholder', (_, directory) => { writeFileSync(path.join(directory, 'cookie.en.md'), '# Cookies\n\nAsk {{controller.phone}}.\n'); }, /cookie\.en\.md: unknown placeholder \{\{controller\.phone\}\}/],
    ['a missing translation', (_, directory) => { rmSync(path.join(directory, 'terms.en.md')); }, /terms\.en\.md is missing/],
    ['a malformed version', manifest => { manifest.documents.privacy.version = '7/12/2026'; }, /documents\.privacy\.version must be a YYYY-MM-DD date/],
    ['a DPA newer than the terms', manifest => { manifest.documents.dpa.version = '2027-01-15'; }, /DPA is newer than the terms/],
  ];
  for (const [label, change, expected] of failing) {
    const problems = legalProblems(readyLegal(change));
    assert.equal(problems.length, 1, `${label}: ${problems.join('; ')}`);
    assert.match(problems[0]!, expected, label);
  }
});

test('signupGate=open does not build on draft legal pages, and builds on reviewed ones with a named controller', () => {
  assert.throws(() => devApp({ signupGate: 'open' }), /signupGate=open needs reviewed legal pages with a named controller[\s\S]*controller\.name is empty/);
  const templates = devApp({ signupGate: 'open' }, readyLegal());
  const identity = Template.fromJSON(templates[IDENTITY] as Record<string, unknown>);
  assert.deepEqual(templates[IDENTITY]!.Metadata, { 'OpenFatture::GatedContext': { signupGate: 'open' } });
  identity.hasResourceProperties('AWS::Lambda::Function', { Environment: { Variables: Match.objectLike({ SIGNUP_GATE: 'open' }) } });
});

test('the production profile cannot open the gate on drafts: the profile loader refuses it before any AWS call', () => {
  assert.throws(() => synthProfile(undefined, { context: { signupGate: 'open' } }), /signupGate=open needs reviewed legal pages/);
});

test('opening the gate is an owner-approved Identity deploy: the preflight flags the gate key, never an agent-deployable diff', () => {
  const closed = devApp({});
  const open = devApp({ signupGate: 'open' }, readyLegal());
  assert.deepEqual(Object.keys(open).sort(), Object.keys(closed).sort());
  const stacks = Object.keys(open).map(name => ({ name, before: closed[name]!, after: open[name]! }));
  const report = runPreflight({ stacks, domainName: 'fatture.example.it' });
  assert.deepEqual(report.changedStacks, [IDENTITY], 'only the gate record and the trigger environment change');
  assert.ok(report.findings.some(finding => finding.severity === 'owner' && finding.rule === 'gated-context' && /signupGate changes from "invite" to "open"/.test(finding.message)), JSON.stringify(report.findings));
  assert.equal(report.appOnly, false);
  assert.equal(approvalClass(report), 'owner', '--reviewed (the agent path) cannot deploy it');
  // Closing it again needs the owner too.
  assert.equal(approvalClass(runPreflight({ stacks: stacks.map(stack => ({ ...stack, before: stack.after, after: stack.before })), domainName: 'fatture.example.it' })), 'owner');
});

test('/status is a static page: the router serves status.html, never the SPA', () => {
  const route = (uri: string) => runInNewContext(`${spaRouterCode('openfatture.com')}; handler(event);`, { event: { request: { uri, querystring: {}, headers: { host: { value: 'openfatture.com' } } } } }).uri;
  assert.equal(route('/status'), '/status.html');
  assert.equal(route('/status.html'), '/status.html');
  assert.equal(route('/.well-known/security.txt'), '/.well-known/security.txt');
  for (const page of ['/privacy', '/termini', '/dpa', '/cookie']) assert.equal(route(page), '/index.html', `${page} is an SPA route`);
});

test('App: the IP-hash key of acceptance records is a retained, generated secret that only the API reads', () => {
  const app = Template.fromJSON(devApp({})['Openfatture-dev-App'] as Record<string, unknown>);
  app.hasResource('AWS::SecretsManager::Secret', {
    DeletionPolicy: 'RetainExceptOnCreate', UpdateReplacePolicy: 'Retain',
    Properties: { Name: 'openfatture/dev/consent-ip-key', GenerateSecretString: { PasswordLength: 64, ExcludePunctuation: true, IncludeSpace: false } },
  });
  // The App stack has other secrets (the session cookie key, PR-19): this one by its name.
  const [secret] = Object.keys(app.findResources('AWS::SecretsManager::Secret', { Properties: { Name: 'openfatture/dev/consent-ip-key' } }));
  assert.ok(secret, 'the consent IP key');
  app.hasResourceProperties('AWS::Lambda::Function', { Environment: { Variables: Match.objectLike({ CONSENT_IP_KEY_SECRET_ARN: { Ref: secret } }) } });
  const readers = Object.values(app.findResources('AWS::IAM::Policy')).filter(policy => JSON.stringify(policy).includes(`"${secret}"`));
  assert.equal(readers.length, 1, 'one role reads the key');
  // The same policy also reads PR-19's session cookie key: check the statement on this key alone.
  const statements = readers[0]!.Properties.PolicyDocument.Statement.filter((statement: { Resource: unknown }) => JSON.stringify(statement.Resource) === JSON.stringify({ Ref: secret }));
  assert.deepEqual(statements.map((statement: { Action: string[] }) => [...statement.Action].sort()), [['secretsmanager:DescribeSecret', 'secretsmanager:GetSecretValue']]);
  assert.ok(readers[0]!.Properties.Roles.some((role: { Ref: string }) => /^ApiServiceRole/.test(role.Ref)), 'the API role');
});

test('a verification notice must be current, complete in both languages and explicitly reviewed', () => {
  const withNotice = (manifest: any, directory: string) => {
    manifest.documents.privacy.version = '2026-12-10';
    for (const locale of LEGAL_LOCALES) {
      const file = 'privacy.' + locale + '.md';
      const original = path.join(directory, file);
      writeFileSync(original, readFileSync(original, 'utf8') + '\n' + readFileSync(path.join(directory, 'vat-review', file), 'utf8'));
    }
  };
  assert.doesNotThrow(() => assertReviewNotice(readyLegal(withNotice)));
  for (const patch of [{ reviewed: false }, { version: '2026-12-07' }, { version: '2999-01-01' }]) {
    const dir = readyLegal((manifest, path) => { withNotice(manifest, path); Object.assign(manifest.documents.privacy, patch); });
    assert.throws(() => assertReviewNotice(dir), /reviewed/);
  }
  assert.throws(() => assertReviewNotice(readyLegal(withNotice, true)), /reviewed/);
  assert.throws(() => assertReviewNotice(readyLegal(m => { m.documents.privacy.version = '2026-12-10'; })), /reviewed/);
});

test('private review collection defaults off, requires a privacy contact, and keeps other gated context intact', () => {
  assert.throws(() => synthProfile(undefined, { context: { reviewUploads: 'yes' } }), /reviewUploads must/);
  assert.throws(() => synthProfile(undefined, { context: { reviewUploads: true } }), /privacy contact/);
  const stack = 'Openfatture-dev-App';
  const off = devApp({});
  assert.doesNotMatch(JSON.stringify(off[stack]), /VAT_REVIEW_BUCKET|VatReviewInbox/);
  const on = devApp({ reviewUploads: 'true', signupGate: 'invite' });
  const app = Template.fromJSON(on[stack] as Record<string, unknown>);
  app.hasResource('AWS::S3::Bucket', {
    DeletionPolicy: 'Retain', Properties: {
      OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
      PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
      BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }] },
      LifecycleConfiguration: { Rules: [Match.objectLike({ Status: 'Enabled', ExpirationInDays: 1 })] },
      CorsConfiguration: { CorsRules: [Match.objectLike({ AllowedMethods: ['POST'], AllowedOrigins: ['https://fatture.example.it'] })] },
      VersioningConfiguration: Match.absent(),
    },
  });
  const resources = on[stack]!.Resources!;
  const statements = Object.values(resources).filter(r => r.Type === 'AWS::IAM::Policy').flatMap(r => (r.Properties?.PolicyDocument as any).Statement)
    .filter(s => JSON.stringify(s.Resource).includes('VatReviewInbox'));
  assert.deepEqual(statements.flatMap(s => s.Action).sort(), ['s3:DeleteObject', 's3:ListBucket', 's3:PutObject']);
  assert.ok(statements.every(s => JSON.stringify(s.Resource).includes('proof/*') || s.Condition?.StringLike?.['s3:prefix'] === 'proof/vfy_*/'));
  assert.equal(statements.find(s => s.Action === 's3:PutObject').Condition.StringEquals['s3:x-amz-server-side-encryption'], 'AES256');
  assert.match(JSON.stringify(on[stack]), /VAT_REVIEW_BUCKET/);
  const dependsOnInbox = (type: string) => Object.values(resources).some(r => r.Type === type && JSON.stringify(r.Properties).includes('VatReviewInbox'));
  assert.ok(dependsOnInbox('Custom::CDKBucketDeployment'), 'the runtime configuration pins the inbox');
  assert.ok(dependsOnInbox('AWS::CloudFront::ResponseHeadersPolicy'), 'the browser CSP allows only the configured inbox');
  assert.deepEqual(on[stack]!.Metadata, { 'OpenFatture::GatedContext': { reviewUploads: true } });
  const report = runPreflight({ stacks: Object.keys(on).map(name => ({ name, before: off[name]!, after: on[name]! })), domainName: 'fatture.example.it' });
  assert.equal(approvalClass(report), 'owner');
});

test('hosted selfie checks require a separate bilingual notice, existing review inbox and a pinned broker version', () => {
  const withSelfie = (manifest: any, directory: string) => {
    manifest.documents.privacy.version = '2026-12-10';
    for (const locale of LEGAL_LOCALES) {
      const file = 'privacy.' + locale + '.md';
      const original = path.join(directory, file);
      writeFileSync(original, readFileSync(original, 'utf8') + '\n' + readFileSync(path.join(directory, 'identity', file), 'utf8'));
    }
  };
  assert.doesNotThrow(() => assertSelfieNotice(readyLegal(withSelfie)));
  for (const name of ['privacy.it.md', 'privacy.en.md']) {
    assert.throws(() => assertSelfieNotice(readyLegal((manifest, directory) => {
      withSelfie(manifest, directory);
      const file = path.join(directory, name);
      writeFileSync(file, readFileSync(file, 'utf8').replace('selfie-v1', 'outdated'));
    })), /reviewed bilingual/);
  }
  assert.throws(() => assertSelfieNotice(readyLegal(withSelfie, true)), /reviewed/);
  assert.throws(() => synthProfile(undefined, { context: { reviewIdentityVersion: '7' } }), /reviewUploads/);
  for (const version of ['0', 'latest', '09', '3:other', 'release', '*']) {
    assert.throws(() => devApp({ reviewUploads: 'true', reviewIdentityVersion: version }), /published function version/);
  }
  const stack = 'Openfatture-dev-App';
  const off = devApp({ reviewUploads: 'true' });
  assert.doesNotMatch(JSON.stringify(off), /IDENTITY_CHECK_ARN|identity-check:/);
  const on = devApp({ reviewUploads: 'true', reviewIdentityVersion: '17' });
  const arn = 'arn:aws:lambda:eu-south-1:111111111111:function:openfatture-dev-identity-check:17';
  const template = Template.fromJSON(on[stack] as Record<string, unknown>);
  template.hasResourceProperties('AWS::Lambda::Function', { Environment: { Variables: { IDENTITY_CHECK_ARN: arn } } });
  template.hasResourceProperties('AWS::IAM::Policy', { PolicyDocument: { Statement: Match.arrayWith([
    Match.objectLike({ Action: 'lambda:InvokeFunction', Resource: arn }),
  ]) } });
  assert.deepEqual(on[stack]!.Metadata, { 'OpenFatture::GatedContext': { reviewUploads: true, reviewIdentityVersion: '17' } });
  assert.doesNotMatch(JSON.stringify(on), /PROVIDER_SECRET|sk_live_|rk_live_/);
  const report = runPreflight({ stacks: Object.keys(on).map(name => ({ name, before: off[name]!, after: on[name]! })), domainName: 'fatture.example.it' });
  assert.equal(approvalClass(report), 'owner');
});

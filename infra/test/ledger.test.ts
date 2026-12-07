import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LEDGER_INDEXES } from '../../packages/storage/src/port.js';
import { API_TABLE_ACTIONS } from '../src/application-stack.js';
import { runPreflight, type CfnTemplate } from '../../scripts/deploy/preflight.js';
import { synthProfile } from './support/synth-profile.js';

// PR-14 (plan §4.5, ADR-0006, ARCH-04): TTL and a NEW_IMAGE stream on the retained Ledger, in place; the stream ARN
// exported for the PR-21 router; the API's cursor secret and its narrowed table grant.
const DATA = 'Openfatture-prod-Data', APP = 'Openfatture-prod-App';
const { templates } = synthProfile();
const data = templates[DATA] as CfnTemplate, app = templates[APP] as CfnTemplate;
const deployed = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/ledger.deployed.json'), 'utf8')) as CfnTemplate;
const STREAM_EXPORT = 'ExportsOutputFnGetAttLedgerB7379752StreamArn0BDFE758';
const { Metadata: _metadata, ...ledger } = data.Resources!.LedgerB7379752!;

test('the Ledger gains only the TTL and NEW_IMAGE stream specifications: same keys, no index, PITR and protection kept', () => {
  const { StreamSpecification, TimeToLiveSpecification, ...rest } = ledger.Properties!;
  assert.deepEqual(TimeToLiveSpecification, { AttributeName: 'ttl', Enabled: true });
  assert.deepEqual(StreamSpecification, { StreamViewType: 'NEW_IMAGE' });
  assert.deepEqual({ ...ledger, Properties: rest }, deployed.Resources!.LedgerB7379752, 'everything else is exactly as deployed');
  assert.equal(rest.GlobalSecondaryIndexes, undefined, 'no index change: GSI1 is PR-18, GSI2 PR-26');
  assert.deepEqual(data.Outputs![STREAM_EXPORT], { Value: { 'Fn::GetAtt': ['LedgerB7379752', 'StreamArn'] }, Export: { Name: `${DATA}:${STREAM_EXPORT}` } });
});

// A model, not the real plan: it starts from the synthesized templates with the Ledger and export rolled back, so the
// PR-11 buckets (merged, not yet deployed on 2026-12-07) are not part of it. The real plan is in the PR's Deploy impact.
test('PR-14 alone adds to the Data plan the in-place Ledger update and the stream export, owner-approved and never blocked', () => {
  const before = structuredClone(templates) as Record<string, CfnTemplate>;
  before[DATA].Resources!.LedgerB7379752 = { ...deployed.Resources!.LedgerB7379752!, Metadata: data.Resources!.LedgerB7379752!.Metadata };
  delete before[DATA].Outputs![STREAM_EXPORT];
  const appBefore = before[APP];
  const report = runPreflight({ stacks: [{ name: DATA, before: before[DATA], after: data }, { name: APP, before: appBefore, after: app }], domainName: 'openfatture.com' });
  assert.deepEqual(report.changedStacks, [DATA]);
  assert.deepEqual(report.findings.map(finding => `${finding.severity} ${finding.rule}`), ['owner data-stack']);
});

test('bundled with any other change (the undeployed PR-11 buckets, for one), the TTL change is blocked; the secret policy needs the owner', () => {
  const before = structuredClone(templates) as Record<string, CfnTemplate>;
  before[DATA].Resources!.LedgerB7379752 = { ...deployed.Resources!.LedgerB7379752!, Metadata: data.Resources!.LedgerB7379752!.Metadata };
  delete before[DATA].Outputs![STREAM_EXPORT];
  // PR-11's resources, as the live Data stack lacks them today.
  const pr11 = ['Workspace2F8C78CC', 'WorkspacePolicyE209BF59', 'FiscalArchiveF2BE8571', 'FiscalArchivePolicyED6E661E', 'FiscalArchiveBreakGlassB1982D9A', 'Backups9A29A52D', 'BackupsPolicy374D03D2'];
  assert.deepEqual(Object.keys(data.Resources!).filter(id => /^(Workspace|FiscalArchive|Backups)/.test(id)).sort(), [...pr11].sort());
  for (const id of pr11) delete before[DATA].Resources![id];
  const policy = Object.keys(app.Resources!).find(id => app.Resources![id]!.Type === 'AWS::SecretsManager::ResourcePolicy')!;
  delete before[APP].Resources![policy];
  const report = runPreflight({ stacks: [{ name: DATA, before: before[DATA], after: data }, { name: APP, before: before[APP], after: app }], domainName: 'openfatture.com' });
  const rules = (stack: string) => report.findings.filter(finding => finding.stack === stack).map(finding => `${finding.severity} ${finding.rule}`).sort();
  assert.deepEqual(rules(DATA), ['blocked ttl-alone', 'owner data-stack', 'owner iam-privileged']);
  assert.ok(rules(APP).includes('owner fiscal-credential'), rules(APP).join(', '));
});

test('the reserved index attributes match the key builders, and the table defines none of them yet', () => {
  assert.deepEqual(Object.values(LEDGER_INDEXES).flatMap(index => [index.pk, index.sk]), ['gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk']);
  assert.deepEqual(ledger.Properties!.AttributeDefinitions, [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }]);
});

test('the API reads the generated cursor secret, and its Ledger grant has no Scan, batch or stream action', () => {
  // The App stack's other secret is PR-19's session cookie key (session.test.ts).
  const secrets = Object.entries(app.Resources!).filter(([id, resource]) => resource.Type === 'AWS::SecretsManager::Secret' && id.startsWith('CursorHmac'));
  assert.equal(secrets.length, 1);
  const [secretId, secret] = secrets[0]!;
  assert.equal(secret.Properties!.Name, 'openfatture/prod/cursor-hmac');
  assert.deepEqual(secret.Properties!.GenerateSecretString, { ExcludePunctuation: true, IncludeSpace: false, PasswordLength: 64 });
  assert.equal(secret.Properties!.SecretString, undefined, 'no value in the template');
  const api = Object.values(app.Resources!).find(resource => resource.Type === 'AWS::Lambda::Function' && resource.Properties?.Environment?.Variables?.TABLE_NAME)!;
  assert.deepEqual(api.Properties!.Environment.Variables.CURSOR_HMAC_SECRET_ARN, { Ref: secretId });
  const statements = Object.values(app.Resources!).filter(resource => resource.Type === 'AWS::IAM::Policy').flatMap(resource => resource.Properties!.PolicyDocument.Statement as Array<Record<string, any>>);
  const readers = statements.filter(statement => JSON.stringify(statement.Resource).includes(secretId));
  assert.deepEqual(readers, [{ Action: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'], Effect: 'Allow', Resource: { Ref: secretId } }], 'only the API reads it');
  const table = statements.filter(statement => JSON.stringify(statement).includes('ExportsOutputFnGetAttLedgerB7379752Arn'));
  assert.deepEqual(table.map(statement => statement.Action), [[...API_TABLE_ACTIONS]]);
  assert.ok(!JSON.stringify(statements).includes('dynamodb:Scan'), 'no role in the App stack may scan');
  assert.ok(!JSON.stringify(app).includes('StreamArn'), 'the App stack does not read the stream yet (PR-21)');
  const policies = Object.values(app.Resources!).filter(resource => resource.Type === 'AWS::SecretsManager::ResourcePolicy');
  assert.deepEqual(policies.map(policy => [policy.Properties!.SecretId, policy.Properties!.ResourcePolicy.Statement]), [[{ Ref: secretId }, [{
    Sid: 'DenyReadExceptApi', Effect: 'Deny', Principal: { AWS: '*' }, Action: 'secretsmanager:GetSecretValue', Resource: '*',
    Condition: { ArnNotEquals: { 'aws:PrincipalArn': { 'Fn::GetAtt': [api.Properties!.Role['Fn::GetAtt'][0], 'Arn'] } } },
  }]]], 'nobody but the API role reads the value, administrators included');
});

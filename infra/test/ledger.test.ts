import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as iam from 'aws-cdk-lib/aws-iam';
import { LEDGER_INDEXES, type IndexName } from '../../packages/storage/src/port.js';
import { API_INDEXES, API_TABLE_ACTIONS } from '../src/application-stack.js';
import { LEDGER_GSIS } from '../src/ledger-indexes.js';
import { gateProblems, type AwsReader } from '../../scripts/deploy/aws.js';
import { runPreflight, type CfnResource, type CfnTemplate } from '../../scripts/deploy/preflight.js';
import { synthProfile } from './support/synth-profile.js';

// PR-14 (plan §4.5, ADR-0006, ARCH-04): TTL and a NEW_IMAGE stream on the retained Ledger, in place; the stream ARN
// exported for the PR-21 router; the API's cursor secret and its narrowed table grant. PR-18: GSI1 and the API's Query
// on it. PR-26: GSI2, and nothing else.
const DATA = 'Openfatture-prod-Data', APP = 'Openfatture-prod-App', IDENTITY = 'Openfatture-prod-Identity';
const { templates } = synthProfile();
const data = templates[DATA] as CfnTemplate, app = templates[APP] as CfnTemplate;
const deployed = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/ledger.deployed.json'), 'utf8')) as CfnTemplate;
const STREAM_EXPORT = 'ExportsOutputFnGetAttLedgerB7379752StreamArn0BDFE758';
const TABLE_ARN = { 'Fn::ImportValue': `${DATA}:ExportsOutputFnGetAttLedgerB7379752Arn8FB7B3DC` };
const API_POLICY = 'ApiServiceRoleDefaultPolicyB24862FE';
const { Metadata: _metadata, ...ledger } = data.Resources!.LedgerB7379752!;

/** A Ledger index as CloudFormation receives it, from its definition in packages/storage. */
function cfnIndex(name: IndexName) {
  const index = LEDGER_INDEXES[name];
  return {
    IndexName: name, KeySchema: [{ AttributeName: index.pk, KeyType: 'HASH' }, { AttributeName: index.sk, KeyType: 'RANGE' }],
    Projection: index.projection === 'keys' ? { ProjectionType: 'KEYS_ONLY' } : index.projection === 'all' ? { ProjectionType: 'ALL' } : { ProjectionType: 'INCLUDE', NonKeyAttributes: [...index.projection] },
  };
}
/** The Ledger without the named indexes and their key attributes: by default all of them, as PR-14 left it. */
function withoutIndexes(resource: CfnResource, names: readonly IndexName[] = LEDGER_GSIS): CfnResource {
  const { GlobalSecondaryIndexes: indexes = [], AttributeDefinitions, ...rest } = resource.Properties!;
  const kept = (indexes as Array<{ IndexName: IndexName }>).filter(index => !names.includes(index.IndexName));
  const dropped = new Set(names.flatMap(name => [LEDGER_INDEXES[name].pk, LEDGER_INDEXES[name].sk]));
  return { ...resource, Properties: { ...rest, AttributeDefinitions: (AttributeDefinitions as Array<{ AttributeName: string }>).filter(definition => !dropped.has(definition.AttributeName)), ...(kept.length ? { GlobalSecondaryIndexes: kept } : {}) } };
}
/**
 * The templates as PR-14 synthesizes them: the Ledger without its index, and the API's Ledger grant as CDK's table
 * grant rendered it (one statement on `[<table>]`). Equal to the PR-14 synth (9386203) when this PR was written.
 */
function pr14State(): Record<string, CfnTemplate> {
  const state = structuredClone(templates) as Record<string, CfnTemplate>;
  state[DATA].Resources!.LedgerB7379752 = withoutIndexes(state[DATA].Resources!.LedgerB7379752!);
  const document = state[APP].Resources![API_POLICY]!.Properties!.PolicyDocument;
  document.Statement = (document.Statement as Array<Record<string, any>>).filter(statement => !JSON.stringify(statement.Resource).includes('/index/'))
    .map(statement => (JSON.stringify(statement.Resource) === JSON.stringify(TABLE_ARN) ? { ...statement, Resource: [TABLE_ARN] } : statement));
  return state;
}
const pr14 = pr14State();
/** The templates as PR-18 synthesizes them: the Ledger without GSI2; the App stack is PR-26's. */
function pr18State(): Record<string, CfnTemplate> {
  const state = structuredClone(templates) as Record<string, CfnTemplate>;
  state[DATA].Resources!.LedgerB7379752 = withoutIndexes(state[DATA].Resources!.LedgerB7379752!, ['gsi2']);
  return state;
}
const pr18 = pr18State();
/** The Data template before PR-14: the Ledger as deployed (no TTL, stream or index) and no stream export. */
function beforePr14(state: Record<string, CfnTemplate>): Record<string, CfnTemplate> {
  const before = structuredClone(state);
  before[DATA].Resources!.LedgerB7379752 = { ...deployed.Resources!.LedgerB7379752!, Metadata: data.Resources!.LedgerB7379752!.Metadata };
  delete before[DATA].Outputs![STREAM_EXPORT];
  return before;
}
const rules = (report: ReturnType<typeof runPreflight>, stack?: string) => report.findings.filter(finding => !stack || finding.stack === stack).map(finding => `${finding.severity} ${finding.rule}`).sort();
const changedResources = (before: CfnTemplate, after: CfnTemplate) => Object.keys({ ...before.Resources, ...after.Resources })
  .filter(id => JSON.stringify(before.Resources![id]) !== JSON.stringify(after.Resources![id])).sort();

test('apart from its indexes, the Ledger is the PR-14 table: same keys, TTL and NEW_IMAGE stream, PITR and protection kept', () => {
  const { StreamSpecification, TimeToLiveSpecification, ...rest } = withoutIndexes(ledger).Properties!;
  assert.deepEqual(TimeToLiveSpecification, { AttributeName: 'ttl', Enabled: true });
  assert.deepEqual(StreamSpecification, { StreamViewType: 'NEW_IMAGE' });
  assert.deepEqual({ ...ledger, Properties: rest }, deployed.Resources!.LedgerB7379752, 'everything else is exactly as deployed');
  assert.deepEqual(data.Outputs![STREAM_EXPORT], { Value: { 'Fn::GetAtt': ['LedgerB7379752', 'StreamArn'] }, Export: { Name: `${DATA}:${STREAM_EXPORT}` } });
});

test('the Ledger has exactly the indexes of LEDGER_GSIS as LEDGER_INDEXES defines them: GSI1 ALL, GSI2 KEYS_ONLY', () => {
  assert.deepEqual(LEDGER_GSIS, ['gsi1', 'gsi2']);
  assert.deepEqual(ledger.Properties!.GlobalSecondaryIndexes, LEDGER_GSIS.map(cfnIndex));
  assert.deepEqual(ledger.Properties!.GlobalSecondaryIndexes[0], {
    IndexName: 'gsi1', KeySchema: [{ AttributeName: 'gsi1pk', KeyType: 'HASH' }, { AttributeName: 'gsi1sk', KeyType: 'RANGE' }],
    Projection: { ProjectionType: 'ALL' },
  }, 'every attribute (the orchestrator\'s decision in PR-18, amending D-06); on demand, so no throughput, warm throughput or contributor insights');
  assert.deepEqual(ledger.Properties!.GlobalSecondaryIndexes[1], {
    IndexName: 'gsi2', KeySchema: [{ AttributeName: 'gsi2pk', KeyType: 'HASH' }, { AttributeName: 'gsi2sk', KeyType: 'RANGE' }], Projection: { ProjectionType: 'KEYS_ONLY' },
  }, 'sparse (only work-queue items carry gsi2pk) and keys only: a reader gets the item key and reads the item from the table');
  assert.deepEqual(ledger.Properties!.AttributeDefinitions, ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk'].map(AttributeName => ({ AttributeName, AttributeType: 'S' })));
});

test('PR-26 alone adds to the Data plan one index and nothing else, in no other stack: owner-approved, gated on every index being ACTIVE', () => {
  assert.deepEqual(changedResources(pr18[DATA], data), ['LedgerB7379752']);
  const { GlobalSecondaryIndexes: before, ...restBefore } = pr18[DATA].Resources!.LedgerB7379752!.Properties!;
  const { GlobalSecondaryIndexes: after, ...restAfter } = data.Resources!.LedgerB7379752!.Properties!;
  assert.deepEqual([before, after.slice(0, 1)], [[cfnIndex('gsi1')], [cfnIndex('gsi1')]], 'GSI1 unchanged');
  assert.deepEqual({ ...restAfter, AttributeDefinitions: restAfter.AttributeDefinitions.slice(0, 4) }, restBefore, 'only the GSI2 key attributes are new');
  for (const name of Object.keys(templates).filter(name => name !== DATA)) assert.deepEqual(changedResources(pr18[name]!, templates[name] as CfnTemplate), [], `${name} unchanged`);
  const report = runPreflight({ stacks: Object.keys(templates).map(name => ({ name, before: pr18[name]!, after: templates[name] as CfnTemplate })), domainName: 'openfatture.com' });
  assert.deepEqual(report.changedStacks, [DATA]);
  assert.deepEqual(rules(report), ['owner data-stack'], 'no App part: even a plan of every stack has the index alone');
  assert.deepEqual(report.gates, [{ kind: 'indexes-active', stack: DATA, tables: ['LedgerB7379752'] }]);
});

test('GSI2 waits for GSI1: with PR-18 undeployed both indexes are blocked, and while GSI1 is not ACTIVE the deploy tool refuses', () => {
  assert.deepEqual(rules(runPreflight({ stacks: [{ name: DATA, before: pr14[DATA], after: data }] })), ['blocked gsi-count', 'owner data-stack']);
  const report = runPreflight({ stacks: [{ name: DATA, before: pr18[DATA], after: data }] });
  const reader = (indexes: Array<{ name: string; status: string }>) => ({ physicalId: () => 'Ledger-synthetic', table: () => ({ status: 'ACTIVE', indexes }), deployedStack: () => ({ template: pr18[DATA], status: 'UPDATE_COMPLETE', terminationProtection: true }) }) as unknown as AwsReader;
  assert.deepEqual(gateProblems(report.gates, reader([{ name: 'gsi1', status: 'CREATING' }])), ['GSI gsi1 on LedgerB7379752 is CREATING: this deploy waits until it is ACTIVE (npx tsx scripts/wait-gsi-active.ts gsi1)']);
  assert.deepEqual(gateProblems(report.gates, reader([{ name: 'gsi1', status: 'ACTIVE' }])), []);
});

// Models, not the real plans: they start from the synthesized templates with the later changes rolled back, so the
// merged, undeployed PR-11 buckets are not part of them. The real plans are in each PR's Deploy impact.
test('PR-18 alone adds to the Data plan the one index and nothing else, owner-approved and gated on every index being ACTIVE', () => {
  assert.deepEqual(changedResources(pr14[DATA], pr18[DATA]), ['LedgerB7379752']);
  const report = runPreflight({ stacks: [{ name: DATA, before: pr14[DATA], after: pr18[DATA] }] });
  assert.deepEqual(report.changedStacks, [DATA]);
  assert.deepEqual(rules(report), ['owner data-stack']);
  assert.deepEqual(report.gates, [{ kind: 'indexes-active', stack: DATA, tables: ['LedgerB7379752'] }]);
});

test('the App part (the API\'s Query on gsi1) is a reviewed App diff that waits for the Data deploy and gsi1 ACTIVE, and never rides with it', () => {
  assert.deepEqual(changedResources(pr14[APP], pr18[APP]), [API_POLICY]);
  // App also imports UsersV2 and its client from Identity (PR-15), modelled as deployed and unchanged.
  const identity = templates[IDENTITY] as CfnTemplate;
  const ingress = templates['Openfatture-prod-SdiTest'] as CfnTemplate;
  const plan = (dataBefore: CfnTemplate) => runPreflight({ stacks: [{ name: APP, before: pr14[APP], after: pr18[APP] }], dependencies: [{ name: DATA, before: dataBefore, after: pr18[DATA] }, { name: IDENTITY, before: identity, after: identity }, { name: 'Openfatture-prod-SdiTest', before: ingress, after: ingress }], domainName: 'openfatture.com' });
  assert.deepEqual(rules(plan(pr14[DATA])), ['blocked dependency-pending']);
  const afterData = plan(pr18[DATA]);
  assert.deepEqual([afterData.changedStacks, afterData.appOnly, afterData.findings], [[APP], true, []]);
  assert.deepEqual(afterData.gates, [{ kind: 'indexes-active', stack: DATA, tables: ['LedgerB7379752'] }], 'DynamoDB refuses queries on an index still CREATING');
  const together = runPreflight({ stacks: [{ name: DATA, before: pr14[DATA], after: pr18[DATA] }, { name: APP, before: pr14[APP], after: pr18[APP] }], domainName: 'openfatture.com' });
  assert.deepEqual(rules(together), ['blocked gsi-alone', 'owner data-stack'], 'a plan of every stack is blocked: plan --stacks Data first');
});

test('until PR-14\'s TTL change is deployed, the index is blocked with it: PR-18 merges after the PR-14 Data deploy', () => {
  const report = runPreflight({ stacks: [{ name: DATA, before: beforePr14(pr14)[DATA], after: pr18[DATA] }] });
  assert.deepEqual(rules(report), ['blocked gsi-alone', 'blocked ttl-alone', 'owner data-stack'], 'each must deploy alone, the other is a rider');
});

test('PR-14 alone adds to the Data plan the in-place Ledger update and the stream export, owner-approved and never blocked', () => {
  const before = beforePr14(pr14);
  const report = runPreflight({ stacks: [{ name: DATA, before: before[DATA], after: pr14[DATA] }, { name: APP, before: before[APP], after: pr14[APP] }], domainName: 'openfatture.com' });
  assert.deepEqual(report.changedStacks, [DATA]);
  assert.deepEqual(rules(report), ['owner data-stack']);
});

test('bundled with any other change (the undeployed PR-11 buckets, for one), the TTL change is blocked; the secret policy needs the owner', () => {
  const before = beforePr14(pr14);
  // PR-11's resources, as the live Data stack lacks them today.
  const pr11 = ['Workspace2F8C78CC', 'WorkspacePolicyE209BF59', 'FiscalArchiveF2BE8571', 'FiscalArchivePolicyED6E661E', 'FiscalArchiveBreakGlassB1982D9A', 'Backups9A29A52D', 'BackupsPolicy374D03D2'];
  assert.deepEqual(Object.keys(data.Resources!).filter(id => /^(Workspace|FiscalArchive|Backups)/.test(id)).sort(), [...pr11].sort());
  for (const id of pr11) delete before[DATA].Resources![id];
  const policy = Object.keys(app.Resources!).find(id => app.Resources![id]!.Type === 'AWS::SecretsManager::ResourcePolicy')!;
  delete before[APP].Resources![policy];
  const report = runPreflight({ stacks: [{ name: DATA, before: before[DATA], after: pr14[DATA] }, { name: APP, before: before[APP], after: pr14[APP] }], domainName: 'openfatture.com' });
  assert.deepEqual(rules(report, DATA), ['blocked ttl-alone', 'owner data-stack', 'owner iam-privileged']);
  assert.ok(rules(report, APP).includes('owner fiscal-credential'), rules(report, APP).join(', '));
});

test('the API reads the generated cursor secret; its Ledger grant is the table and GSI1 by name: no Scan, batch, stream or other index (the PR-21 router and scheduler have theirs)', () => {
  // The App stack's other secret is PR-19's session cookie key (session.test.ts).
  const secrets = Object.entries(app.Resources!).filter(([id, resource]) => resource.Type === 'AWS::SecretsManager::Secret' && id.startsWith('CursorHmac'));
  assert.equal(secrets.length, 1);
  const [secretId, secret] = secrets[0]!;
  assert.equal(secret.Properties!.Name, 'openfatture/prod/cursor-hmac');
  assert.deepEqual(secret.Properties!.GenerateSecretString, { ExcludePunctuation: true, IncludeSpace: false, PasswordLength: 64 });
  assert.equal(secret.Properties!.SecretString, undefined, 'no value in the template');
  const api = Object.values(app.Resources!).find(resource => resource.Type === 'AWS::Lambda::Function' && resource.Properties?.Environment?.Variables?.CURSOR_HMAC_SECRET_ARN)!;
  assert.deepEqual(api.Properties!.Environment.Variables.CURSOR_HMAC_SECRET_ARN, { Ref: secretId });
  const statements = Object.values(app.Resources!).filter(resource => resource.Type === 'AWS::IAM::Policy').flatMap(resource => resource.Properties!.PolicyDocument.Statement as Array<Record<string, any>>);
  const readers = statements.filter(statement => JSON.stringify(statement.Resource).includes(secretId));
  assert.deepEqual(readers, [{ Action: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'], Effect: 'Allow', Resource: { Ref: secretId } }], 'only the API reads it');
  const apiRole = api.Properties!.Role['Fn::GetAtt'][0];
  const apiStatements = Object.values(app.Resources!).filter(resource => resource.Type === 'AWS::IAM::Policy' && resource.Properties!.Roles.some((role: any) => role.Ref === apiRole))
    .flatMap(resource => resource.Properties!.PolicyDocument.Statement as Array<Record<string, any>>);
  const table = apiStatements.filter(statement => JSON.stringify(statement).includes('ExportsOutputFnGetAttLedgerB7379752Arn'));
  assert.deepEqual(table, [
    { Action: [...API_TABLE_ACTIONS], Effect: 'Allow', Resource: TABLE_ARN },
    { Action: 'dynamodb:Query', Effect: 'Allow', Resource: { 'Fn::Join': ['', [TABLE_ARN, '/index/gsi1']] } },
  ]);
  assert.deepEqual(API_INDEXES, ['gsi1'], 'never GSI2: its work queues span every tenant');
  assert.ok(!JSON.stringify(apiStatements).includes('/index/gsi2'), 'only the scheduler reads delivery keys due on gsi2');
  assert.ok(!JSON.stringify(statements).includes('index/*'), 'no role in the App stack holds every index');
  assert.ok(!JSON.stringify(apiStatements).includes('dynamodb:Scan'), 'the API never scans (only the scheduler, until GSI2: infra/test/events.test.ts)');
  assert.ok(!JSON.stringify(apiStatements).includes('StreamArn'), 'the API does not read the stream (the PR-21 router does)');
  const policies = Object.values(app.Resources!).filter(resource => resource.Type === 'AWS::SecretsManager::ResourcePolicy' && resource.Properties?.SecretId?.Ref === secretId);
  assert.deepEqual(policies.map(policy => [policy.Properties!.SecretId, policy.Properties!.ResourcePolicy.Statement]), [[{ Ref: secretId }, [{
    Sid: 'DenyReadExceptApi', Effect: 'Deny', Principal: { AWS: '*' }, Action: 'secretsmanager:GetSecretValue', Resource: '*',
    Condition: { ArnNotEquals: { 'aws:PrincipalArn': { 'Fn::GetAtt': [api.Properties!.Role['Fn::GetAtt'][0], 'Arn'] } } },
  }]]], 'nobody but the API role reads the value, administrators included');
});

test('an index grant names created Ledger indexes only; a work-queue reader in another stack gets Query on gsi2, GetItem and Decrypt via DynamoDB', () => {
  const { templates: granted } = synthProfile(({ data: stack, application }) => {
    assert.throws(() => stack.grantIndexQuery(stack.fiscalArchiveBreakGlass, []), /no index is not a Ledger index \(gsi1, gsi2\)/);
    assert.throws(() => stack.grantIndexQuery(stack.fiscalArchiveBreakGlass, ['gsi3' as IndexName]), /gsi3 is not a Ledger index \(gsi1, gsi2\)/);
    stack.grantWorkQueueRead(new iam.Role(application, 'SyntheticQueueReader', { assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com') }));
  });
  assert.deepEqual(granted[DATA], templates[DATA], 'the Data stack is unchanged: no key-policy statement, no new export');
  const policy = Object.values((granted[APP] as CfnTemplate).Resources!).find(resource => resource.Type === 'AWS::IAM::Policy' && JSON.stringify(resource.Properties!.Roles).includes('SyntheticQueueReader'))!;
  const dataKeyArn = JSON.stringify(policy.Properties!.PolicyDocument.Statement[2].Resource);
  assert.match(dataKeyArn, /"Fn::ImportValue":"Openfatture-prod-Data:ExportsOutputFnGetAttDataKey17AFBB84Arn/);
  assert.deepEqual(policy.Properties!.PolicyDocument.Statement, [
    { Action: 'dynamodb:Query', Effect: 'Allow', Resource: { 'Fn::Join': ['', [TABLE_ARN, '/index/gsi2']] } },
    { Action: 'dynamodb:GetItem', Effect: 'Allow', Resource: TABLE_ARN },
    { Action: 'kms:Decrypt', Condition: { StringEquals: { 'kms:ViaService': 'dynamodb.eu-south-1.amazonaws.com' } }, Effect: 'Allow', Resource: JSON.parse(dataKeyArn) },
  ]);
});

/**
 * An Allow statement that may grant DynamoDB access: any `NotAction` (it allows every other action), `*`, or a
 * `dynamodb:` action other than exactly `dynamodb:ListStreams`, which has no resource-level permission, so a stream
 * reader (the PR-21 router) holds it on `*`. ListStreams next to another DynamoDB action still counts.
 */
function dynamoGrant(statement: any): boolean {
  return statement.Effect === 'Allow' && (statement.NotAction !== undefined
    || ([statement.Action ?? []].flat() as string[]).some(action => /^(dynamodb:|\*$)/i.test(action) && action !== 'dynamodb:ListStreams'));
}

test('the grant filter exempts ListStreams alone, never with another DynamoDB action, as NotAction or as a wildcard', () => {
  const onEverything = (statement: Record<string, unknown>) => dynamoGrant({ Effect: 'Allow', Resource: '*', ...statement });
  assert.equal(onEverything({ Action: 'dynamodb:ListStreams' }), false);
  assert.equal(onEverything({ Action: ['dynamodb:ListStreams'] }), false);
  for (const statement of [{ Action: ['dynamodb:ListStreams', 'dynamodb:GetRecords'] }, { NotAction: 'dynamodb:ListStreams' }, { NotAction: 's3:*' }, { Action: 'dynamodb:List*' }, { Action: 'DynamoDB:ListStreams' }, { Action: '*' }]) {
    assert.equal(onEverything(statement), true, JSON.stringify(statement));
  }
  assert.equal(dynamoGrant({ Effect: 'Deny', Action: 'dynamodb:*', Resource: '*' }), false);
});

test('in every stack, whatever carries the policy, only the API and scheduler can query their named indexes and none is a wildcard', () => {
  const documents: Array<[string, any]> = [];
  for (const [stack, template] of Object.entries(templates) as Array<[string, CfnTemplate]>) {
    for (const [id, resource] of Object.entries(template.Resources ?? {})) {
      if (resource.Type === 'AWS::IAM::Policy' || resource.Type === 'AWS::IAM::ManagedPolicy') documents.push([`${stack}/${id}`, resource.Properties!.PolicyDocument]);
      if (resource.Type === 'AWS::IAM::Role') for (const inline of resource.Properties?.Policies ?? []) documents.push([`${stack}/${id}`, inline.PolicyDocument]);
    }
  }
  assert.ok(documents.length > 0);
  const dynamo = documents.flatMap(([owner, document]) => [document.Statement].flat().filter(dynamoGrant)
    .flatMap((statement: any) => [statement.Resource ?? '*'].flat().map((resource: unknown) => [owner, JSON.stringify(resource)])));
  assert.deepEqual(dynamo.filter(([, resource]) => resource.includes('/index/')), [
    [`${APP}/${API_POLICY}`, JSON.stringify({ 'Fn::Join': ['', [TABLE_ARN, '/index/gsi1']] })],
    [`${APP}/SchedulerServiceRoleDefaultPolicyFA0D8235`, JSON.stringify({ 'Fn::Join': ['', [TABLE_ARN, '/index/gsi2']] })],
  ]);
  assert.deepEqual(dynamo.filter(([, resource]) => resource.includes('*')), [], 'no `*`, `index/*` or wildcard ARN');
});

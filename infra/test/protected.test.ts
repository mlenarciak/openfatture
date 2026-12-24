import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROTECTED_RESOURCES, protectedEntry, stackRole } from '../src/protected.js';
import { retains, runPreflight, type CfnTemplate } from '../../scripts/deploy/preflight.js';
import { synthProfile } from './support/synth-profile.js';

const STATEFUL = new Set(['AWS::DynamoDB::Table', 'AWS::S3::Bucket', 'AWS::KMS::Key', 'AWS::SQS::Queue', 'AWS::Cognito::UserPool', 'AWS::SES::EmailIdentity']);
const { templates } = synthProfile();

test('every deployed protected resource keeps its logical ID and Retain policies', () => {
  for (const entry of PROTECTED_RESOURCES) {
    const [stackName, template] = Object.entries(templates).find(([name]) => stackRole(name) === entry.stack) ?? [];
    const matches = Object.entries((template as CfnTemplate | undefined)?.Resources ?? {}).filter(([id, resource]) => protectedEntry(stackName!, id, resource) === entry);
    if (entry.plannedIn) { assert.ok(matches.length <= 1, `${entry.id} is unique`); continue; }
    assert.equal(matches.length, 1, `${entry.id} is synthesized exactly once in ${entry.stack}`);
    const [logicalId, resource] = matches[0];
    assert.equal(logicalId, entry.deployedLogicalId, `${entry.id} keeps the deployed logical ID (a moved construct would orphan the retained resource)`);
    assert.ok(retains(resource.DeletionPolicy), `${entry.id} keeps DeletionPolicy Retain (or RetainExceptOnCreate)`);
    assert.equal(resource.UpdateReplacePolicy, 'Retain');
  }
});

test('every stateful resource in the Data and Identity stacks is on the protected list', () => {
  for (const [stackName, template] of Object.entries(templates)) {
    if (!['Data', 'Identity'].includes(stackRole(stackName) ?? '')) continue;
    for (const [id, resource] of Object.entries((template as CfnTemplate).Resources ?? {})) {
      if (STATEFUL.has(resource.Type)) assert.ok(protectedEntry(stackName, id, resource), `${stackName}/${id} (${resource.Type}) must be added to infra/src/protected.ts`);
    }
  }
  const alarm = (templates['Openfatture-prod-App'] as CfnTemplate).Resources!.OutboxDeadLettersA73F12D9;
  assert.equal(alarm.Type, 'AWS::CloudWatch::Alarm');
  assert.equal(protectedEntry('Openfatture-prod-App', 'OutboxDeadLettersA73F12D9', alarm), undefined, 'an App alarm sharing the queue logical ID is not protected');
});

test('the preflight passes the synthesized stacks unchanged and blocks a Ledger replacement in them', () => {
  const stacks = Object.entries(templates).map(([name, template]) => ({ name, before: template as CfnTemplate, after: template as CfnTemplate }));
  assert.deepEqual(runPreflight({ stacks, domainName: 'openfatture.com' }), { changedStacks: [], appOnly: false, findings: [], gates: [] });
  const replaced = stacks.map(stack => ({ ...stack, after: structuredClone(stack.after) }));
  const data = replaced.find(stack => stack.name === 'Openfatture-prod-Data')!;
  data.after!.Resources!.LedgerB7379752.Properties!.KeySchema[1].AttributeName = 'sort';
  const report = runPreflight({ stacks: replaced, domainName: 'openfatture.com' });
  assert.ok(report.findings.some(finding => finding.rule === 'protected-resource' && finding.logicalId === 'LedgerB7379752' && finding.severity === 'blocked'));
});

test('retained webhook and SdI inbox resources cannot be removed, replaced or lose retention', () => {
  for (const id of ['WebhookSigningKey', 'WebhookDeliveries', 'WebhookDeliveriesDeadLetters', 'InboxKey', 'Inbox', 'IngressLogs']) {
    const entry = PROTECTED_RESOURCES.find(resource => resource.id === id);
    assert.ok(entry?.deployedLogicalId, id);
    const logicalId = entry.deployedLogicalId;
    const name = 'Openfatture-prod-' + entry.stack;
    const before = templates[name] as CfnTemplate;
    const check = (mutate: (resources: NonNullable<CfnTemplate['Resources']>) => void, rule: string) => {
      const after = structuredClone(before);
      mutate(after.Resources!);
      const report = runPreflight({ stacks: [{ name, before, after }], domainName: 'openfatture.com' });
      assert.ok(report.findings.some(f => f.severity === 'blocked' && f.rule === rule && f.logicalId === logicalId), id + ' ' + rule);
    };
    check(resources => { delete resources[logicalId]; }, 'protected-resource');
    check(resources => { resources[logicalId].UpdateReplacePolicy = 'Delete'; }, 'protected-retain');
    check(resources => { resources[logicalId].DeletionPolicy = 'Delete'; }, 'protected-retain');
    check(resources => {
      const changed = entry.type === 'AWS::KMS::Key' ? { KeyUsage: 'SIGN_VERIFY' }
        : entry.type === 'AWS::SQS::Queue' ? { QueueName: 'fixture-queue' } : { BucketName: 'fixture-bucket' };
      Object.assign(resources[logicalId].Properties!, changed);
    }, 'protected-resource');
  }
});

test('each new grant on the signing key requires owner review even for an App-only update', () => {
  const name = 'Openfatture-prod-App';
  const after = templates[name] as CfnTemplate;
  const before = structuredClone(after);
  const key = PROTECTED_RESOURCES.find(entry => entry.id === 'WebhookSigningKey')!.deployedLogicalId!;
  const grants = new Set<string>();
  for (const [id, resource] of Object.entries(before.Resources!)) {
    if (resource.Type !== 'AWS::IAM::Policy') continue;
    const policy = resource.Properties!.PolicyDocument;
    policy.Statement = policy.Statement.filter((statement: { Resource: unknown }) => {
      if (!JSON.stringify(statement.Resource)?.includes(key)) return true;
      grants.add(id);
      return false;
    });
  }
  assert.equal(grants.size, 2);
  const report = runPreflight({ stacks: [{ name, before, after }], domainName: 'openfatture.com' });
  assert.deepEqual(new Set(report.findings.filter(f => f.rule === 'protected-data-grant' && f.severity === 'owner'
    && f.message.includes('WebhookSigningKey')).map(f => f.logicalId)), grants);
});

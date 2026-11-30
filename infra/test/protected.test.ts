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

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FATTURAPA_WORKER } from '../src/fatturapa-worker.js';
import { synthProfile } from './support/synth-profile.js';

type Resource = { Type: string; Properties?: Record<string, any>; DeletionPolicy?: string };
const { templates } = synthProfile();
const app = Object.entries(templates).find(([name]) => name.endsWith('-App'))![1] as { Resources: Record<string, Resource> };
const resources = Object.entries(app.Resources);
const byPrefix = (prefix: string, type: string) => {
  const found = resources.filter(([id, resource]) => resource.Type === type && new RegExp(`^${prefix}[0-9A-F]{8}$`).test(id));
  assert.equal(found.length, 1, `${prefix} ${type}`);
  return found[0]!;
};
/** Every statement any policy attached to `roleId` grants, inline or as an AWS::IAM::Policy. */
const statementsOf = (roleId: string) => [
  ...(app.Resources[roleId]!.Properties!.Policies ?? []).flatMap((policy: any) => policy.PolicyDocument.Statement),
  ...resources.filter(([, resource]) => resource.Type === 'AWS::IAM::Policy' && JSON.stringify(resource.Properties!.Roles).includes(`"${roleId}"`))
    .flatMap(([, resource]) => resource.Properties!.PolicyDocument.Statement),
];
const actionsOf = (statements: any[]) => statements.flatMap(statement => [statement.Action].flat() as string[]);

const [workerId, worker] = byPrefix('FatturapaWorker', 'AWS::Lambda::Function');
const workerRole = worker.Properties!.Role['Fn::GetAtt'][0] as string;

test('the fatturapa worker has no data access: no DynamoDB, Secrets Manager, KMS or S3 action, only its own logs and traces (SEC-12)', () => {
  const statements = statementsOf(workerRole);
  const actions = actionsOf(statements);
  for (const service of ['dynamodb', 'secretsmanager', 'kms', 's3', 'sqs', 'ses', 'iam', 'lambda']) {
    assert.deepEqual(actions.filter(action => action.toLowerCase().startsWith(`${service}:`) || action === '*'), [], `no ${service} action`);
  }
  assert.deepEqual([...new Set(actions)].sort(), ['logs:CreateLogStream', 'logs:PutLogEvents', 'xray:PutTelemetryRecords', 'xray:PutTraceSegments']);
  // No managed policy: AWSLambdaBasicExecutionRole grants logs on every log group of the account.
  assert.equal(app.Resources[workerRole]!.Properties!.ManagedPolicyArns, undefined);
  const [logsId] = byPrefix('FatturapaWorkerLogs', 'AWS::Logs::LogGroup');
  for (const statement of statements) {
    if (actionsOf([statement]).some(action => action.startsWith('logs:'))) assert.deepEqual(statement.Resource, { 'Fn::GetAtt': [logsId, 'Arn'] }, 'its own log group only');
    else assert.deepEqual(actionsOf([statement]).sort(), ['xray:PutTelemetryRecords', 'xray:PutTraceSegments'], 'the only `*` resource is X-Ray, which has no narrower one');
  }
  assert.doesNotMatch(JSON.stringify(worker.Properties!.Environment ?? {}), /TABLE|BUCKET|QUEUE|SECRET/i, 'no data resource is even named to it');
});

test('the worker is sized and reserved as the plan says: 1024 MB, 20 executions, 25 s (under the API\'s 29 s), its own encrypted log group', () => {
  const properties = worker.Properties!;
  assert.deepEqual([properties.MemorySize, properties.Timeout, properties.ReservedConcurrentExecutions], [1024, 25, 20]);
  assert.deepEqual(FATTURAPA_WORKER, { memorySize: 1024, timeoutSeconds: 25 });
  const [, api] = byPrefix('Api', 'AWS::Lambda::Function');
  assert.ok(properties.Timeout < api.Properties!.Timeout, 'the worker gives up before its caller');
  assert.deepEqual([properties.Runtime, properties.Architectures, properties.Handler, properties.TracingConfig], ['nodejs24.x', ['arm64'], 'index.handler', { Mode: 'Active' }]);
  const [logsId, logs] = byPrefix('FatturapaWorkerLogs', 'AWS::Logs::LogGroup');
  assert.deepEqual(properties.LoggingConfig.LogGroup, { Ref: logsId });
  assert.equal(logs.DeletionPolicy, 'Retain');
  assert.equal(logs.Properties!.LogGroupName, undefined, 'a generated name, which the DataKey admits by prefix (ADR-0027)');
  assert.ok(logs.Properties!.KmsKeyId);
});

test('only the API may invoke the worker, on its unqualified ARN, and it learns the ARN from its environment', () => {
  const [, api] = byPrefix('Api', 'AWS::Lambda::Function');
  const apiRole = api.Properties!.Role['Fn::GetAtt'][0] as string;
  const invoke = statementsOf(apiRole).filter(statement => actionsOf([statement]).some(action => action.startsWith('lambda:')));
  assert.deepEqual(invoke, [{ Action: 'lambda:InvokeFunction', Effect: 'Allow', Resource: { 'Fn::GetAtt': [workerId, 'Arn'] } }]);
  assert.deepEqual(api.Properties!.Environment.Variables.FATTURAPA_WORKER_FUNCTION, { 'Fn::GetAtt': [workerId, 'Arn'] });
  const grants = resources.filter(([, resource]) => resource.Type === 'AWS::IAM::Policy' && JSON.stringify(resource.Properties!.PolicyDocument).includes(`"${workerId}"`));
  assert.equal(grants.length, 1, 'no other role is granted the worker');
  assert.equal(resources.filter(([, resource]) => resource.Type === 'AWS::Lambda::Permission' && JSON.stringify(resource.Properties).includes(`"${workerId}"`)).length, 0, 'no resource-based permission: no service or account can invoke it');
});

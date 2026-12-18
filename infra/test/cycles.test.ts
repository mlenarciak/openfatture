import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CfnOutput, aws_s3 as s3 } from 'aws-cdk-lib';
import { dependencyProblems, stackDependencies } from '../src/stack-graph.js';
import { synthProfile } from './support/synth-profile.js';

/** Synthesizes and returns every cross-stack problem; CDK itself throws on a reference cycle. */
function problems(mutate?: Parameters<typeof synthProfile>[0]): string[] {
  try {
    const { assembly, templates } = synthProfile(mutate);
    return dependencyProblems(stackDependencies(assembly.manifest, templates));
  } catch (error) {
    if (/cyclic reference/i.test((error as Error).message)) return [`cross-stack cycle: ${(error as Error).message}`];
    throw error;
  }
}

test('all production stacks synthesize without a cross-stack cycle and keep the Data → Identity → App order (ARCH-01)', () => {
  const { assembly, templates } = synthProfile();
  const graph = stackDependencies(assembly.manifest, templates);
  assert.deepEqual([...graph.keys()].sort(), ['Openfatture-prod-App', 'Openfatture-prod-Data', 'Openfatture-prod-Identity', 'Openfatture-prod-SdiTest']);
  assert.deepEqual([...graph.get('Openfatture-prod-App')!].sort(), ['Openfatture-prod-Data', 'Openfatture-prod-Identity', 'Openfatture-prod-SdiTest'], 'App reads UsersV2 and consumes the production ingress');
  assert.deepEqual([...graph.get('Openfatture-prod-Identity')!], ['Openfatture-prod-Data'], 'Identity reads the Ledger and the DataKey (PR-15)');
  assert.deepEqual([...graph.get('Openfatture-prod-Data')!], [], 'Data reads nothing');
  assert.equal(graph.get('Openfatture-prod-SdiTest')!.size, 0, 'the SdI TEST gateway stands alone');
  assert.deepEqual(dependencyProblems(graph), []);
});

test('a Data → App reference fails the cycle test', () => {
  const found = problems(({ data, application }) => {
    new CfnOutput(data, 'BackReference', { value: (application.node.findChild('Web') as s3.Bucket).bucketName });
  });
  assert.equal(found.length, 1);
  assert.match(found[0], /cross-stack cycle/);
});

test('an Identity → App reference fails the cycle test (the WAF association and the pool IDs live in App for this reason)', () => {
  const found = problems(({ identity, application }) => {
    new CfnOutput(identity!, 'BackReference', { value: (application.node.findChild('Web') as s3.Bucket).bucketName });
  });
  assert.ok(found.length >= 1);
  assert.match(found.join('\n'), /cross-stack cycle|must not depend/);
});

test('the dependency check rejects reversed layers and cycles even without CDK references', () => {
  const graph = (edges: Record<string, string[]>) => new Map(Object.entries(edges).map(([stack, deps]) => [stack, new Set(deps)]));
  assert.match(dependencyProblems(graph({ 'Openfatture-prod-Data': ['Openfatture-prod-App'], 'Openfatture-prod-App': [] }))[0], /Data must not depend on Openfatture-prod-App/);
  assert.match(dependencyProblems(graph({ 'Openfatture-prod-Identity': ['Openfatture-prod-App'], 'Openfatture-prod-App': ['Openfatture-prod-Identity'] })).join('\n'), /cycle: .*Identity.*App.*Identity|cycle: .*App.*Identity.*App/);
  assert.match(dependencyProblems(graph({ 'Openfatture-prod-SdiTest': ['Openfatture-prod-Data'], 'Openfatture-prod-Data': [] }))[0], /SdiTest stands alone/);
  assert.deepEqual(dependencyProblems(graph({ 'Openfatture-prod-App': ['Openfatture-prod-Identity', 'Openfatture-prod-Data'], 'Openfatture-prod-Identity': ['Openfatture-prod-Data'], 'Openfatture-prod-Data': [] })), []);
  const manifest = { artifacts: { 'Openfatture-prod-Data': { type: 'aws:cloudformation:stack' }, 'Openfatture-prod-App': { type: 'aws:cloudformation:stack', dependencies: ['Openfatture-prod-App.assets'] } } };
  const imports = stackDependencies(manifest, {
    'Openfatture-prod-Data': { Outputs: { X: { Value: { Ref: 'Bucket' }, Export: { Name: 'Openfatture-prod-App:Bucket' } } }, Resources: {} },
    'Openfatture-prod-App': { Outputs: { Y: { Value: 'v', Export: { Name: 'Openfatture-prod-App:Bucket2' } } }, Resources: { Q: { Properties: { Name: { 'Fn::ImportValue': 'Openfatture-prod-App:Bucket' } } } } },
  });
  assert.deepEqual([...imports.get('Openfatture-prod-App')!], ['Openfatture-prod-Data'], 'Fn::ImportValue adds an edge; asset manifests do not');
});

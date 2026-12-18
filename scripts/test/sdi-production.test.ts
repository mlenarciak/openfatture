import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { argumentsFor, bindingReview } from '../sdi-production.js';
import { production, workerHealth } from '../sdi-production/channel.js';
import { initializeEmptySecret, privateText, validateCustody } from '../sdi-production/identity.js';

const account = '111111111111';
const arn = 'arn:aws:secretsmanager:eu-south-1:' + account + ':secret:openfatture/prod/sdicoop-client-abc123';
const role = 'arn:aws:iam::' + account + ':role/Openfatture-prod-App-SdiSenderServiceRoleABCD';
const deny = { Effect: 'Deny', Principal: '*', Action: 'secretsmanager:GetSecretValue', Resource: '*',
  Condition: { ArnNotEquals: { 'aws:PrincipalArn': role } } };

test('operator commands default to inspection and refuse inline secrets, target overrides and partial reviews', () => {
  assert.equal(argumentsFor([]).command, 'status');
  assert.equal(argumentsFor(['binding', '--review', '/private/review.json']).command, 'binding');
  for (const args of [['send'], ['verify', '--company', 'wrong'], ['bootstrap', '--secret', 'bad'],
    ['bootstrap', '--certificate', 'one'], ['binding', '--vat', 'unreviewed'], ['status', '--endpoint', 'wrong'], ['status', 'verify']]) {
    assert.throws(() => argumentsFor(args));
  }
  const input = {
    action: 'activate', account: 'acct_' + 'A'.repeat(26), company: 'cmp_' + 'B'.repeat(26), vat: '01234567897',
    taxCode: '01234567897', companyVersion: 1, profileVersion: 2, evidenceSha256: 'a'.repeat(64),
  };
  assert.deepEqual(bindingReview.parse(input), input);
  for (const patch of [{ account: 'wrong' }, { company: 'bad' }, { vat: 'IT01234567897' }, { evidenceSha256: undefined },
    { profileVersion: 0 }, { action: 'overwrite' }, { bypass: true }]) assert.equal(bindingReview.safeParse({ ...input, ...patch }).success, false);
});

test('operator files are local, regular, owner-only and not symlinks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openfatture-sdi-owner-'));
  const file = join(dir, 'review.json');
  try {
    writeFileSync(file, 'fixture', { mode: 0o600 });
    assert.equal(privateText(file), 'fixture');
    symlinkSync(file, file + '.link');
    assert.throws(() => privateText(file + '.link'));
    assert.throws(() => privateText('relative.json'));
    chmodSync(file, 0o640);
    assert.throws(() => privateText(file));
    assert.throws(() => privateText(dir));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('operator metadata checks stop on an unexpected AWS account or a client secret not restricted to the sender', () => {
  const profile = { account, region: 'eu-south-1', context: { stage: 'prod', sdiProduction: true } };
  const calls: string[] = [];
  assert.throws(() => production(args => {
    calls.push(args[0]);
    return JSON.stringify({ Account: '222222222222' });
  }, profile), /AWS account/);
  assert.deepEqual(calls, ['sts']);
  const actual = { Statement: [deny] };
  validateCustody(account, arn, role, actual);
  assert.throws(() => validateCustody(account, arn.replace('prod', 'test'), role, actual));
  assert.throws(() => validateCustody(account, arn, role.replace('SdiSender', 'Api'), actual));
  for (const patch of [{ Effect: 'Allow' }, { Principal: 'arn' }, { Condition: {} }, { Action: 'secretsmanager:*' }]) {
    assert.throws(() => validateCustody(account, arn, role, { Statement: [{ ...deny, ...patch }] }));
  }
});

test('bootstrap refuses any previous version and cannot replace a racing AWSCURRENT', async () => {
  const identity = { secret: 'synthetic', token: 'f'.repeat(64) };
  const calls: any[] = [];
  const client = { send: async (cmd: any) => {
    calls.push(cmd);
    return { ARN: arn, VersionId: identity.token, VersionStages: ['OF-SdICoop-Initial'] };
  } } as any;
  await assert.rejects(initializeEmptySecret(client, arn, ['old'], identity), /overwrite/);
  assert.equal(calls.length, 0);
  await initializeEmptySecret(client, arn, [], identity);
  assert.deepEqual(calls.map(c => c.constructor.name), ['PutSecretValueCommand', 'UpdateSecretVersionStageCommand']);
  assert.deepEqual(calls[0].input.VersionStages, ['OF-SdICoop-Initial']);
  assert.deepEqual(calls[1].input, { SecretId: arn, VersionStage: 'AWSCURRENT', MoveToVersionId: identity.token });
});

test('post-deploy probes only check signature rejection, an empty batch and TLS', async () => {
  const prefix = 'Openfatture-prod-App-Sdi';
  const app = { SdiSignatureFunctionName: prefix + 'Signature-A', SdiReceiptFunctionName: prefix + 'Receipts-B', SdiSenderFunctionName: prefix + 'Sender-C' };
  const payloads: any[] = [];
  const client = { send: async (cmd: any) => {
    payloads.push(JSON.parse(cmd.input.Payload.toString()));
    return { StatusCode: 200, Payload: Buffer.from(JSON.stringify([{ valid: false }, { batchItemFailures: [] }, { ok: true, tls: 'TLSv1.2' }][payloads.length - 1])) };
  } } as any;
  assert.equal((await workerHealth(client, app)).tls, 'TLSv1.2');
  assert.equal(Buffer.from(payloads[0].xml, 'base64').toString(), '<Unsigned/>');
  assert.deepEqual(payloads.slice(1), [{ Records: [] }, { type: 'tls-check' }]);
  await assert.rejects(workerHealth({ send: async () => ({ StatusCode: 200, Payload: Buffer.from('{"valid":true}') }) } as any, app), /unsigned/);
});

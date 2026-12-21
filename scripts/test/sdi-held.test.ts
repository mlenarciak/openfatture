import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { GetObjectCommand, ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import { captureArrival } from '../../apps/sdi-gateway/src/intake.js';
import { MemoryInbox, nextPeerPin, request } from '../../apps/sdi-gateway/test/fixtures.js';
import { argumentsFor } from '../sdi-production.js';
import { inspectHeld } from '../sdi-production/held.js';

const day = '2027-01-02';
const now = new Date(day + 'T09:10:11.012Z');
const profile = { account: '111111111111', region: 'eu-south-1', context: { sdiProviderContext: 'operator', sdiProdPeerSha256: nextPeerPin } };

async function setup() {
  const inbox = new MemoryInbox();
  const valid = request('TrasmissioneFatture');
  const held = await captureArrival(inbox, 'operator', 'TrasmissioneFatture', nextPeerPin, now.toISOString(), valid, valid.headers, false);
  await held.hold('soap_header');
  const other = { ...valid, headers: { ...valid.headers, soapaction: 'never-print-this' }, body: Buffer.from('never-print-body') };
  await (await captureArrival(inbox, 'operator', 'TrasmissioneFatture', nextPeerPin, now.toISOString(), other, other.headers, false)).hold('soap_action');
  const client = {
    async send(cmd: ListObjectsV2Command | GetObjectCommand) {
      assert.equal(cmd.input.Bucket, 'bucket');
      assert.equal(cmd.input.ExpectedBucketOwner, profile.account);
      if (cmd instanceof ListObjectsV2Command) {
        const { Prefix, ContinuationToken } = cmd.input;
        assert.match(Prefix!, /^prod\/operator\/intake\/(TrasmissioneFatture|RicezioneFatture)\/held\/2027-01-02\/$/);
        const keys = [...inbox.objects.keys()].filter(k => k.startsWith(Prefix!));
        const start = Number(ContinuationToken ?? 0);
        const more = keys.length > start + 1;
        return { Contents: keys.slice(start, start + 1).map(Key => ({ Key })), IsTruncated: more, NextContinuationToken: more ? String(start + 1) : undefined };
      }
      assert.ok(cmd instanceof GetObjectCommand);
      assert.equal(cmd.input.ChecksumMode, 'ENABLED');
      const data = inbox.objects.get(cmd.input.Key!)!;
      return { ServerSideEncryption: 'aws:kms', ContentLength: data.length, Body: { transformToByteArray: async () => data },
        ChecksumSHA256: createHash('sha256').update(data).digest('base64') };
    },
  } as unknown as Pick<S3Client, 'send'>;
  return { client, inbox };
}

test('operator diagnostics read only the selected UTC day and emit bounded findings without raw data', async () => {
  assert.equal(argumentsFor(['held', '--day', day]).command, 'held');
  for (const args of [['held'], ['held', '--day', day, '--out', '/tmp'], ['held', '--day', day, '--send'], ['verify', '--day', day]]) {
    assert.throws(() => argumentsFor(args));
  }
  const { client } = await setup();
  const result = await inspectHeld(client, profile, 'bucket', day, now);
  assert.equal(result.count, 2);
  assert.deepEqual(result.rows.map(r => [r.original, r.decoder]), [['soap_header', 'decodable'], ['soap_action', 'soap_action']]);
  assert.doesNotMatch(JSON.stringify(result), /never-print|[a-f0-9]{64}|operator|\bIT\d+|bucket/);
  await assert.rejects(inspectHeld(client, profile, 'bucket', '../unsafe', now));
  await assert.rejects(inspectHeld(client, { ...profile, context: { ...profile.context, sdiProdPeerSha256: '0'.repeat(64) } }, 'bucket', day, now));
  await assert.rejects(inspectHeld(client, profile, 'bucket', day, new Date('2027-01-01T00:00:00Z')));
});

test('operator diagnostics refuse corrupt raw, arrival and hold data even with a matching S3 checksum', async () => {
  for (const part of ['held', 'arrivals', 'raw']) {
    const { client, inbox } = await setup();
    const key = [...inbox.objects.keys()].find(k => k.includes('/' + part + '/'))!;
    const original = inbox.objects.get(key)!;
    const tampered = Buffer.from(original);
    tampered[0] = 0xff;
    inbox.objects.set(key, tampered);
    await assert.rejects(inspectHeld(client, profile, 'bucket', day, now));
  }
});
